import { Api } from 'telegram';
import type { TelegramClient } from 'telegram';
import type { NewMessageEvent } from 'telegram/events';
import {
  PersonalTelegramAccount,
  PersonalTelegramChat,
  PersonalTelegramMessage,
} from '../../models';
import { generateRagAnswer } from '../rag/rag';
import { logger } from '../../utils/logger';
import { env } from '../../config/env';

const recentReplies = new Map<string, number>(); // chatKey -> last reply ts
const RATE_MS = 2500;

function shouldRateLimit(key: string): boolean {
  const last = recentReplies.get(key) || 0;
  if (Date.now() - last < RATE_MS) return true;
  recentReplies.set(key, Date.now());
  return false;
}

export async function maybeAutoReply(params: {
  accountId: string;
  client: TelegramClient;
  event: NewMessageEvent;
}): Promise<boolean> {
  const { accountId, client, event } = params;
  const message = event.message;
  if (!message?.id) return false;

  // Never reply to our own outgoing messages
  if (message.out) return false;

  const text = (message.message || '').trim();
  if (!text || text.length < 1) return false;
  // Ignore very short noise / stickers-only already filtered by empty text

  const account = await PersonalTelegramAccount.findById(accountId);
  if (!account || account.authStatus !== 'CONNECTED' || !account.autoReplyEnabled) {
    return false;
  }

  const telegramChatId = String(message.chatId);
  let chat = await PersonalTelegramChat.findOne({ accountId, telegramChatId });

  // Auto-create PRIVATE chat row on first DM so replies work without manual sync
  if (!chat) {
    const isPrivate = !telegramChatId.startsWith('-');
    chat = await PersonalTelegramChat.create({
      accountId,
      telegramChatId,
      title: isPrivate ? `User ${telegramChatId}` : telegramChatId,
      chatType: isPrivate ? 'PRIVATE' : 'UNKNOWN',
      autoReplyEnabled: isPrivate,
      isSelected: isPrivate,
    });
  }

  if (chat.isExcluded) return false;

  const scope = account.autoReplyScope || 'private';
  const isPrivate = chat.chatType === 'PRIVATE' || !telegramChatId.startsWith('-');

  if (scope === 'private' && !isPrivate) return false;
  if (scope === 'selected' && !chat.autoReplyEnabled) return false;
  // all_incoming: allow unless excluded

  const rateKey = `${accountId}:${telegramChatId}`;
  if (shouldRateLimit(rateKey)) return false;

  // Load short history for context
  const historyDocs = await PersonalTelegramMessage.find({
    chatId: chat._id,
    isDeleted: { $ne: true },
  })
    .sort({ messageDate: -1 })
    .limit(8)
    .lean();

  const history = historyDocs
    .reverse()
    .map((m) => {
      const mine =
        account.telegramUserId && m.senderId && String(m.senderId) === String(account.telegramUserId);
      return {
        role: (mine ? 'assistant' : 'user') as 'user' | 'assistant',
        content: (m.sanitizedText || m.text || '').slice(0, 1500),
      };
    })
    .filter((m) => m.content.trim().length > 0);

  history.push({ role: 'user', content: text.slice(0, 2000) });

  try {
    // Typing indicator (best-effort)
    try {
      const peer = await client.getInputEntity(message.peerId || message.chatId!);
      await client.invoke(
        new Api.messages.SetTyping({
          peer,
          action: new Api.SendMessageTypingAction(),
        })
      );
    } catch {
      /* ignore */
    }

    const rag = await generateRagAnswer({
      question: text,
      history: history.slice(0, -1),
    });

    let answer = (rag.answer || '').trim();
    if (!answer) {
      answer =
        "Thanks for your message — I'll get back to you shortly.";
    }
    // Cap length for personal chat UX
    if (answer.length > 3500) answer = `${answer.slice(0, 3490)}…`;

    await client.sendMessage(message.chatId!, {
      message: answer,
      replyTo: message.id,
    });

    // Persist outbound reply for history (dedupe by synthetic id)
    const replyId = `out-${message.id}-${Date.now()}`;
    await PersonalTelegramMessage.updateOne(
      { chatId: chat._id, telegramMessageId: replyId },
      {
        $setOnInsert: {
          accountId: chat.accountId,
          chatId: chat._id,
          telegramMessageId: replyId,
          contentHash: `auto-reply:${replyId}`,
        },
        $set: {
          senderId: account.telegramUserId || undefined,
          senderName: account.firstName || 'Me',
          text: answer,
          sanitizedText: answer,
          messageDate: new Date(),
          hasMedia: false,
          metadata: { autoReply: true, inReplyTo: String(message.id) },
        },
      },
      { upsert: true }
    );

    chat.lastMessageId = String(message.id);
    await chat.save();

    logger.info('Personal Telegram AI auto-reply sent', {
      accountId,
      telegramChatId,
      unanswered: rag.isUnanswered,
      model: rag.model,
      latencyMs: rag.latencyMs,
    });
    return true;
  } catch (error) {
    logger.error('Personal Telegram AI auto-reply failed', {
      accountId,
      telegramChatId,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

export async function setAutoReply(params: {
  accountId: string;
  enabled: boolean;
  scope?: 'private' | 'selected' | 'all_incoming';
}) {
  const account = await PersonalTelegramAccount.findById(params.accountId);
  if (!account) throw new Error('Account not found');
  account.autoReplyEnabled = params.enabled;
  if (params.scope) account.autoReplyScope = params.scope;
  await account.save();
  return {
    autoReplyEnabled: account.autoReplyEnabled,
    autoReplyScope: account.autoReplyScope,
  };
}

void env;
