import { Types } from 'mongoose';
import { Conversation, Message, MessageRole, TelegramUser } from '../../models';
import { estimateTokens } from '../../utils/text';
import { summarizeConversation } from '../ai/openai';
import { env } from '../../config/env';

export async function getOrCreateTelegramUser(data: {
  telegramId: string;
  username?: string;
  firstName?: string;
  lastName?: string;
  languageCode?: string;
  isAdmin?: boolean;
}) {
  const user = await TelegramUser.findOneAndUpdate(
    { telegramId: data.telegramId },
    {
      $set: {
        username: data.username,
        firstName: data.firstName,
        lastName: data.lastName,
        languageCode: data.languageCode,
        isAdmin: data.isAdmin ?? false,
      },
      $setOnInsert: {
        telegramId: data.telegramId,
      },
    },
    { upsert: true, new: true }
  );
  return user;
}

export async function getOrCreateActiveConversation(telegramUserId: string, chatId: string) {
  const existing = await Conversation.findOne({
    telegramUserId: new Types.ObjectId(telegramUserId),
    chatId,
    isActive: true,
  }).sort({ lastMessageAt: -1 });

  if (existing) return existing;

  return Conversation.create({
    telegramUserId: new Types.ObjectId(telegramUserId),
    chatId,
    isActive: true,
  });
}

export async function resetConversation(telegramUserId: string, chatId: string) {
  await Conversation.updateMany(
    { telegramUserId: new Types.ObjectId(telegramUserId), chatId, isActive: true },
    { $set: { isActive: false } }
  );

  return Conversation.create({
    telegramUserId: new Types.ObjectId(telegramUserId),
    chatId,
    isActive: true,
  });
}

export async function loadContextMessages(
  conversationId: string,
  maxTokens = env.MAX_CONTEXT_TOKENS
) {
  const conversation = await Conversation.findById(conversationId);
  const messages = await Message.find({
    conversationId: new Types.ObjectId(conversationId),
    role: { $in: ['USER', 'ASSISTANT'] },
  })
    .sort({ createdAt: -1 })
    .limit(40);

  const chronological = messages.reverse();
  let used = estimateTokens(conversation?.summary || '');
  const selected: Array<{ role: 'user' | 'assistant'; content: string }> = [];

  for (let i = chronological.length - 1; i >= 0; i--) {
    const msg = chronological[i];
    const tokens = estimateTokens(msg.content);
    if (used + tokens > maxTokens * 0.35) break;
    selected.unshift({
      role: msg.role === 'USER' ? 'user' : 'assistant',
      content: msg.content,
    });
    used += tokens;
  }

  if (chronological.length > selected.length + 4 && !conversation?.summary) {
    const older = chronological.slice(0, chronological.length - selected.length);
    const summary = await summarizeConversation(older);
    if (conversation) {
      conversation.summary = summary;
      await conversation.save();
    }
    return { history: selected, summary };
  }

  return { history: selected, summary: conversation?.summary || null };
}

export async function saveMessage(params: {
  conversationId: string;
  role: MessageRole;
  content: string;
  telegramMessageId?: string;
  tokensUsed?: number;
  latencyMs?: number;
  retrievedChunks?: unknown;
  sources?: unknown;
  model?: string;
  isUnanswered?: boolean;
}) {
  const message = await Message.create({
    conversationId: new Types.ObjectId(params.conversationId),
    role: params.role,
    content: params.content,
    telegramMessageId: params.telegramMessageId,
    tokensUsed: params.tokensUsed,
    latencyMs: params.latencyMs,
    retrievedChunks: params.retrievedChunks,
    sources: params.sources,
    model: params.model,
    isUnanswered: params.isUnanswered || false,
  });

  await Conversation.findByIdAndUpdate(params.conversationId, {
    $set: { lastMessageAt: new Date() },
    $inc: { messageCount: 1 },
  });

  return message;
}
