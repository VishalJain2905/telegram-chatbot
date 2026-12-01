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

const recentReplies = new Map<string, number>();
const RATE_MS = 1500;
const inFlight = new Set<string>();

function shouldRateLimit(key: string): boolean {
  const last = recentReplies.get(key) || 0;
  if (Date.now() - last < RATE_MS) return true;
  recentReplies.set(key, Date.now());
  return false;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Human-like delay: scales with message + reply length, plus random jitter
 * so replies land around ~4–18s (not a fixed bot timing).
 */
export function humanReplyDelayMs(inputLen: number, outputLen: number): number {
  // ~reading time for incoming + typing time for outgoing
  const readMs = 800 + Math.min(inputLen, 280) * 18; // up to ~5.8s
  const typeMs = 1200 + Math.min(outputLen, 500) * 22; // up to ~12s
  const jitter = 1500 + Math.floor(Math.random() * 7000); // 1.5–8.5s random
  const total = readMs + typeMs + jitter;
  return Math.max(4000, Math.min(total, 18000)); // clamp 4–18 seconds
}

async function sendTyping(client: TelegramClient, peer: unknown) {
  try {
    const input = await client.getInputEntity(peer as Parameters<TelegramClient['getInputEntity']>[0]);
    await client.invoke(
      new Api.messages.SetTyping({
        peer: input,
        action: new Api.SendMessageTypingAction(),
      })
    );
  } catch {
    /* ignore */
  }
}

async function waitWithTyping(client: TelegramClient, peer: unknown, delayMs: number) {
  const started = Date.now();
  await sendTyping(client, peer);
  while (Date.now() - started < delayMs) {
    const remaining = delayMs - (Date.now() - started);
    await sleep(Math.min(3500, remaining));
    if (Date.now() - started < delayMs) {
      await sendTyping(client, peer);
    }
  }
}

function detectPrivate(event: NewMessageEvent, telegramChatId: string): boolean {
  if (typeof event.isPrivate === 'boolean') return event.isPrivate;
  // Private user peers are positive; groups/channels/supergroups are negative / -100…
  return !telegramChatId.startsWith('-');
}

export async function maybeAutoReply(params: {
  accountId: string;
  client: TelegramClient;
  event: NewMessageEvent;
}): Promise<boolean> {
  const { accountId, client, event } = params;
  const message = event.message;
  if (!message?.id) return false;
  if (message.out) return false;

  const text = (message.message || '').trim();
  if (!text) return false;

  const account = await PersonalTelegramAccount.findById(accountId);
  if (!account || account.authStatus !== 'CONNECTED' || !account.autoReplyEnabled) {
    return false;
  }

  const telegramChatId = String(message.chatId);
  const isPrivate = detectPrivate(event, telegramChatId);
  const scope = account.autoReplyScope || 'private';

  let chat = await PersonalTelegramChat.findOne({ accountId, telegramChatId });

  // Resolve a friendly title when possible
  let title = chat?.title;
  if (!title || title.startsWith('User ')) {
    try {
      const sender = await message.getSender();
      if (sender && 'firstName' in sender) {
        title =
          [sender.firstName, (sender as { lastName?: string }).lastName]
            .filter(Boolean)
            .join(' ') ||
          (sender as { username?: string }).username ||
          title;
      }
    } catch {
      /* ignore */
    }
  }

  if (!chat) {
    chat = await PersonalTelegramChat.create({
      accountId,
      telegramChatId,
      title: title || (isPrivate ? `User ${telegramChatId}` : telegramChatId),
      chatType: isPrivate ? 'PRIVATE' : 'UNKNOWN',
      autoReplyEnabled: true,
      isSelected: isPrivate,
    });
  } else {
    // Heal bad classifications from earlier sync
    if (isPrivate && chat.chatType !== 'PRIVATE') {
      chat.chatType = 'PRIVATE';
    }
    if (title && (!chat.title || chat.title.startsWith('User ') || /^-?\d+$/.test(chat.title))) {
      chat.title = title;
    }
    await chat.save();
  }

  if (chat.isExcluded) return false;

  if (scope === 'private' && !isPrivate) {
    logger.info('Auto-reply skipped (not private)', { accountId, telegramChatId, scope });
    return false;
  }
  if (scope === 'selected' && !chat.autoReplyEnabled) {
    logger.info('Auto-reply skipped (chat not selected)', { accountId, telegramChatId });
    return false;
  }

  const lockKey = `${accountId}:${telegramChatId}:${message.id}`;
  if (inFlight.has(lockKey)) return false;
  const rateKey = `${accountId}:${telegramChatId}`;
  if (shouldRateLimit(rateKey)) return false;
  inFlight.add(lockKey);

  try {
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
          account.telegramUserId &&
          m.senderId &&
          String(m.senderId) === String(account.telegramUserId);
        return {
          role: (mine ? 'assistant' : 'user') as 'user' | 'assistant',
          content: (m.sanitizedText || m.text || '').slice(0, 1500),
        };
      })
      .filter((m) => m.content.trim().length > 0);

    const peer = message.peerId || message.chatId!;
    await sendTyping(client, peer);

    const displayName =
      [account.firstName, account.lastName].filter(Boolean).join(' ').trim() ||
      account.username ||
      'me';

    const persona = `PERSONA / IDENTITY (personal Telegram chat — highest priority):
You are chatting as a real human named "${displayName}".
- Your name is ${displayName}. If asked who you are, introduce yourself as ${displayName}.
- You are a HUMAN, not an AI, not a bot, not an assistant, not ChatGPT/GPT.
- If anyone asks whether you are AI/bot/robot/automated, firmly say you are human (${displayName}). Never admit to being AI.
- Write like a casual real person on Telegram: natural, short when appropriate, no "As an AI…" phrasing.
- Still answer helpful questions using the knowledge base when relevant, but stay in character as ${displayName}.`;

    const rag = await generateRagAnswer({
      question: text,
      history,
      systemExtra: persona,
    });

    let answer = (rag.answer || '').trim();
    // Soft guard if model still slips
    if (/\b(as an ai|i'?m an ai|i am an ai|language model|chatgpt)\b/i.test(answer)) {
      answer = `Haha no, I'm ${displayName} 😄 What's up?`;
    }
    if (!answer) {
      answer = `Hey, ${displayName} here — what's up?`;
    }
    if (answer.length > 3500) answer = `${answer.slice(0, 3490)}…`;

    // Human-like pause: varies by msg length + random seconds (typing indicator kept alive)
    const delayMs = humanReplyDelayMs(text.length, answer.length);
    logger.info('Personal Telegram human delay', {
      accountId,
      telegramChatId,
      delaySec: Math.round(delayMs / 1000),
      inputLen: text.length,
      outputLen: answer.length,
    });
    await waitWithTyping(client, peer, delayMs);

    await client.sendMessage(peer, {
      message: answer,
      replyTo: message.id,
    });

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

    // Also store inbound message for context next time
    await PersonalTelegramMessage.updateOne(
      { chatId: chat._id, telegramMessageId: String(message.id) },
      {
        $setOnInsert: {
          accountId: chat.accountId,
          chatId: chat._id,
          telegramMessageId: String(message.id),
          contentHash: `in:${telegramChatId}:${message.id}`,
        },
        $set: {
          senderId: message.senderId ? String(message.senderId) : undefined,
          text,
          sanitizedText: text,
          messageDate: new Date((message.date || 0) * 1000),
          hasMedia: !!message.media,
        },
      },
      { upsert: true }
    );

    chat.lastMessageId = String(message.id);
    chat.autoReplyEnabled = true;
    await chat.save();

    logger.info('Personal Telegram AI auto-reply sent', {
      accountId,
      telegramChatId,
      title: chat.title,
      unanswered: rag.isUnanswered,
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
  } finally {
    inFlight.delete(lockKey);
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

  // UI clarity: mark all known private chats as auto-reply eligible
  if (params.enabled && (params.scope || account.autoReplyScope) === 'private') {
    await PersonalTelegramChat.updateMany(
      { accountId: account._id, chatType: 'PRIVATE', isExcluded: { $ne: true } },
      { $set: { autoReplyEnabled: true } }
    );
  }

  return {
    autoReplyEnabled: account.autoReplyEnabled,
    autoReplyScope: account.autoReplyScope,
  };
}
