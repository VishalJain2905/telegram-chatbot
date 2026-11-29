import { randomUUID } from 'crypto';
import {
  FaqStat,
  IngestionJob,
  KnowledgeDocument,
  UsageAnalytics,
  WebhookEvent,
} from '../../models';
import { env, telegramAdminIds } from '../../config/env';
import { redis, redisAvailable } from '../../config/redis';
import { logger } from '../../utils/logger';
import { normalizeQuestion } from '../../utils/text';
import { generateRagAnswer } from '../rag/rag';
import {
  getOrCreateActiveConversation,
  getOrCreateTelegramUser,
  loadContextMessages,
  resetConversation,
  saveMessage,
} from '../memory/conversation';
import {
  downloadTelegramFile,
  getFile,
  sendChatAction,
  sendMessage,
} from './client';
import { uploadBuffer } from '../storage/cloudinary';
import { enqueueDocumentJob } from '../jobs/queues';
import { indexRawText } from '../ingestion/processor';

interface TelegramUserPayload {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
}

interface TelegramMessage {
  message_id: number;
  from?: TelegramUserPayload;
  chat: { id: number; type: string };
  date: number;
  text?: string;
  caption?: string;
  document?: {
    file_id: string;
    file_name?: string;
    mime_type?: string;
    file_size?: number;
  };
}

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
}

const LEARN_STATE_PREFIX = 'telegram:learn:';
const RATE_PREFIX = 'telegram:rate:';
const memoryStore = new Map<string, { value: string; expiresAt: number }>();
const memoryCounters = new Map<string, { count: number; expiresAt: number }>();

function memoryGet(key: string): string | null {
  const row = memoryStore.get(key);
  if (!row) return null;
  if (Date.now() > row.expiresAt) {
    memoryStore.delete(key);
    return null;
  }
  return row.value;
}

function memorySet(key: string, value: string, ttlSeconds: number): void {
  memoryStore.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
}

function memoryDel(key: string): void {
  memoryStore.delete(key);
}

async function checkRateLimit(telegramId: string): Promise<boolean> {
  const key = `${RATE_PREFIX}${telegramId}`;
  if (!redisAvailable) {
    const now = Date.now();
    const row = memoryCounters.get(key);
    if (!row || now > row.expiresAt) {
      memoryCounters.set(key, { count: 1, expiresAt: now + 60_000 });
      return true;
    }
    row.count += 1;
    return row.count <= env.TELEGRAM_RATE_LIMIT_PER_USER;
  }
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, 60);
  return count <= env.TELEGRAM_RATE_LIMIT_PER_USER;
}

async function kvGet(key: string): Promise<string | null> {
  if (!redisAvailable) return memoryGet(key);
  return redis.get(key);
}

async function kvSet(key: string, value: string, ttlSeconds: number): Promise<void> {
  if (!redisAvailable) {
    memorySet(key, value, ttlSeconds);
    return;
  }
  await redis.set(key, value, 'EX', ttlSeconds);
}

async function kvDel(key: string): Promise<void> {
  if (!redisAvailable) {
    memoryDel(key);
    return;
  }
  await redis.del(key);
}

async function markUpdateProcessed(updateId: number): Promise<boolean> {
  try {
    await WebhookEvent.create({
      updateId: String(updateId),
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    });
    return true;
  } catch {
    return false;
  }
}

function isAdmin(telegramId: string): boolean {
  return telegramAdminIds.has(telegramId);
}

async function trackFaq(question: string) {
  const normalized = normalizeQuestion(question);
  if (!normalized) return;
  await FaqStat.findOneAndUpdate(
    { normalized },
    {
      $set: { question: question.slice(0, 500), lastAskedAt: new Date() },
      $inc: { count: 1 },
      $setOnInsert: { normalized },
    },
    { upsert: true }
  );
}

async function trackUsage(stats: {
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  unanswered: boolean;
}) {
  const day = new Date();
  day.setUTCHours(0, 0, 0, 0);
  const cost = (stats.promptTokens * 0.00015 + stats.completionTokens * 0.0006) / 1000;

  await UsageAnalytics.findOneAndUpdate(
    { date: day },
    {
      $inc: {
        messageCount: 1,
        aiRequestCount: 1,
        promptTokens: stats.promptTokens,
        completionTokens: stats.completionTokens,
        estimatedCostUsd: cost,
        unansweredCount: stats.unanswered ? 1 : 0,
      },
      $setOnInsert: { date: day, activeUsers: 1 },
    },
    { upsert: true }
  );
}

async function handleLearnFlow(
  user: { id: string; telegramId: string },
  chatId: number,
  message: TelegramMessage
): Promise<boolean> {
  const stateKey = `${LEARN_STATE_PREFIX}${user.telegramId}`;
  const state = await kvGet(stateKey);

  if (message.text?.trim() === '/learn') {
    if (!isAdmin(user.telegramId)) {
      await sendMessage(chatId, 'Only authorized administrators can add knowledge.');
      return true;
    }
    await kvSet(stateKey, 'awaiting', 600);
    await sendMessage(
      chatId,
      'Please upload your document or send the information you want to add.\nSupported: PDF, DOCX, TXT, MD, CSV, XLSX, or plain text.\nSend /cancel to abort.'
    );
    return true;
  }

  if (message.text?.trim() === '/cancel' && state) {
    await kvDel(stateKey);
    await sendMessage(chatId, 'Knowledge submission cancelled.');
    return true;
  }

  if (!state) return false;

  if (!isAdmin(user.telegramId)) {
    await kvDel(stateKey);
    await sendMessage(chatId, 'Unauthorized.');
    return true;
  }

  try {
    if (message.document) {
      const fileMeta = await getFile(message.document.file_id);
      if (!fileMeta.file_path) throw new Error('Unable to fetch file');
      const buffer = await downloadTelegramFile(fileMeta.file_path);
      const fileName = message.document.file_name || `telegram-${Date.now()}.bin`;
      const key = `telegram-learn/${randomUUID()}-${fileName}`;
      const uploaded = await uploadBuffer(key, buffer, message.document.mime_type);

      const document = await KnowledgeDocument.create({
        fileName,
        originalName: fileName,
        mimeType: message.document.mime_type,
        fileSize: message.document.file_size,
        storageKey: uploaded.key,
        storageUrl: uploaded.url,
        sourceType: 'TELEGRAM_LEARN',
        category: 'telegram-admin',
        status: 'QUEUED',
        uploadedBy: user.telegramId,
      });

      const job = await IngestionJob.create({
        documentId: document._id,
        type: 'DOCUMENT',
        status: 'QUEUED',
      });

      const bullJob = await enqueueDocumentJob(String(document._id));
      job.bullJobId = bullJob.id;
      await job.save();

      await kvDel(stateKey);
      await sendMessage(
        chatId,
        `Document received and queued for indexing.\nDocument ID: ${document._id}\nI will make it available once processing completes.`
      );
      return true;
    }

    const text = (message.text || message.caption || '').trim();
    if (text) {
      await sendChatAction(chatId, 'typing');
      const documentId = await indexRawText({
        text,
        fileName: `telegram-note-${Date.now()}.txt`,
        sourceType: 'TELEGRAM_LEARN',
        category: 'telegram-admin',
        uploadedBy: user.telegramId,
      });
      await kvDel(stateKey);
      await sendMessage(chatId, `Information indexed successfully.\nDocument ID: ${documentId}`);
      return true;
    }
  } catch (error) {
    await kvDel(stateKey);
    await sendMessage(
      chatId,
      `Failed to process knowledge submission: ${error instanceof Error ? error.message : 'unknown error'}`
    );
    return true;
  }

  return false;
}

async function handleCommand(
  command: string,
  user: { id: string; telegramId: string; firstName?: string | null },
  chatId: number
) {
  switch (command) {
    case '/start':
      await sendMessage(
        chatId,
        `Hello${user.firstName ? `, ${user.firstName}` : ''}! I'm your AI business assistant.\n\nAsk me anything about our products, services, or policies.\n\nCommands:\n/help – show help\n/reset – start a new conversation\n/status – check bot status${
          isAdmin(user.telegramId) ? '\n/learn – add knowledge (admin)' : ''
        }`
      );
      return;
    case '/help':
      await sendMessage(
        chatId,
        'I answer questions using our internal knowledge base.\n\nTips:\n• Ask clear, specific questions\n• Follow-up questions are supported\n• /reset clears conversation context\n• /status shows system status'
      );
      return;
    case '/reset': {
      await resetConversation(user.id, String(chatId));
      await sendMessage(chatId, 'Conversation reset. How can I help you?');
      return;
    }
    case '/status': {
      const docs = await KnowledgeDocument.countDocuments({ status: 'COMPLETED' });
      const { KnowledgeChunk } = await import('../../models');
      const chunks = await KnowledgeChunk.countDocuments();
      await sendMessage(
        chatId,
        `Status: online\nIndexed documents: ${docs}\nKnowledge chunks: ${chunks}\nModel: ${env.OPENAI_MODEL}`
      );
      return;
    }
    default:
      await sendMessage(chatId, 'Unknown command. Try /help.');
  }
}

export async function handleTelegramUpdate(update: TelegramUpdate): Promise<void> {
  const alreadyProcessed = await WebhookEvent.findOne({ updateId: String(update.update_id) });
  if (alreadyProcessed) {
    logger.info('Skipping duplicate webhook update', { updateId: update.update_id });
    return;
  }

  const message = update.message;
  if (!message?.from || message.from.is_bot) {
    await markUpdateProcessed(update.update_id);
    return;
  }

  const telegramId = String(message.from.id);
  const chatId = message.chat.id;

  if (!(await checkRateLimit(telegramId))) {
    await sendMessage(chatId, 'You are sending messages too quickly. Please wait a moment.');
    await markUpdateProcessed(update.update_id);
    return;
  }

  const userDoc = await getOrCreateTelegramUser({
    telegramId,
    username: message.from.username,
    firstName: message.from.first_name,
    lastName: message.from.last_name,
    languageCode: message.from.language_code,
    isAdmin: isAdmin(telegramId),
  });

  const user = {
    id: String(userDoc._id),
    telegramId: userDoc.telegramId,
    firstName: userDoc.firstName,
  };

  if (userDoc.isBlocked) {
    await sendMessage(chatId, 'Your access has been restricted.');
    await markUpdateProcessed(update.update_id);
    return;
  }

  const text = (message.text || '').trim();
  const command = text.split(/\s+/)[0]?.split('@')[0];

  if (command === '/learn' || (await kvGet(`${LEARN_STATE_PREFIX}${telegramId}`))) {
    const handled = await handleLearnFlow(user, chatId, message);
    if (handled) {
      await markUpdateProcessed(update.update_id);
      return;
    }
  }

  if (command?.startsWith('/')) {
    await handleCommand(command, user, chatId);
    await markUpdateProcessed(update.update_id);
    return;
  }

  const question = text || message.caption;
  if (!question) {
    if (message.document && isAdmin(telegramId)) {
      await sendMessage(chatId, 'To add documents to the knowledge base, use /learn first.');
    }
    await markUpdateProcessed(update.update_id);
    return;
  }

  const conversation = await getOrCreateActiveConversation(user.id, String(chatId));
  await saveMessage({
    conversationId: String(conversation._id),
    role: 'USER',
    content: question,
    telegramMessageId: String(message.message_id),
  });

  await trackFaq(question);
  await sendChatAction(chatId, 'typing');

  const typingInterval = setInterval(() => {
    void sendChatAction(chatId, 'typing');
  }, 4000);

  try {
    const { history, summary } = await loadContextMessages(String(conversation._id));
    const rag = await generateRagAnswer({
      question,
      history,
      conversationSummary: summary,
    });

    await saveMessage({
      conversationId: String(conversation._id),
      role: 'ASSISTANT',
      content: rag.answer,
      tokensUsed: rag.promptTokens + rag.completionTokens,
      latencyMs: rag.latencyMs,
      retrievedChunks: rag.chunks,
      sources: rag.sources,
      model: rag.model,
      isUnanswered: rag.isUnanswered,
    });

    await trackUsage({
      promptTokens: rag.promptTokens,
      completionTokens: rag.completionTokens,
      latencyMs: rag.latencyMs,
      unanswered: rag.isUnanswered,
    });

    await sendMessage(chatId, rag.answer, { replyToMessageId: message.message_id });
    await markUpdateProcessed(update.update_id);
  } catch (error) {
    logger.error('Failed to handle Telegram message', {
      error: error instanceof Error ? error.message : String(error),
      telegramId,
    });
    await sendMessage(
      chatId,
      'Sorry, I encountered an error while processing your message. Please try again shortly.'
    );
  } finally {
    clearInterval(typingInterval);
  }
}
