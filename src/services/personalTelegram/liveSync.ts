import { NewMessage, NewMessageEvent } from 'telegram/events';
import { Types } from 'mongoose';
import {
  PersonalTelegramAccount,
  PersonalTelegramChat,
  PersonalTelegramMessage,
  PersonalTelegramSyncJob,
} from '../../models';
import { sha256 } from '../../utils/crypto';
import { logger } from '../../utils/logger';
import { getOrRestoreClient } from './clientManager';
import { sanitizePersonalMessage } from './sanitize';
import { indexChatToKnowledge } from './knowledgeIndexer';
import { maybeAutoReply } from './autoReply';

const handlers = new Map<string, { stop: () => void }>();

export function isListenerRunning(accountId: string): boolean {
  return handlers.has(accountId);
}

/**
 * Start MTProto listener on the personal account.
 * - AI auto-reply for incoming chats when account.autoReplyEnabled
 * - Optional knowledge sync when chat.syncEnabled
 */
export async function startLiveSync(accountId: string) {
  const account = await PersonalTelegramAccount.findById(accountId);
  if (!account || account.authStatus !== 'CONNECTED') {
    throw new Error('Personal Telegram account is not connected');
  }

  if (handlers.has(accountId)) {
    return {
      running: true,
      autoReplyEnabled: !!account.autoReplyEnabled,
      message: 'Listener already running',
    };
  }

  const client = await getOrRestoreClient(accountId);

  const job = await PersonalTelegramSyncJob.create({
    accountId,
    kind: 'LIVE_SYNC',
    status: 'RUNNING',
    startedAt: new Date(),
    logs: [
      account.autoReplyEnabled
        ? 'Listener started (AI auto-reply ON)'
        : 'Listener started (AI auto-reply OFF — enable from admin)',
    ],
  });

  const handler = async (event: NewMessageEvent) => {
    try {
      const message = event.message;
      if (!message || !message.id) return;

      // 1) AI auto-reply from personal account (incoming only)
      await maybeAutoReply({ accountId, client, event });

      // 2) Knowledge sync path (selected chats only)
      if (message.out) return;
      const chatIdNum = message.chatId;
      if (chatIdNum === undefined || chatIdNum === null) return;

      const telegramChatId = String(chatIdNum);
      const chat = await PersonalTelegramChat.findOne({
        accountId,
        telegramChatId,
        syncEnabled: true,
        isExcluded: { $ne: true },
      });
      if (!chat) return;

      const text = message.message || '';
      if (!text.trim() && !message.media) return;

      const sanitized = sanitizePersonalMessage(text);
      const telegramMessageId = String(message.id);
      const contentHash = sha256(`${telegramChatId}:${telegramMessageId}:${text}`);
      const senderId = message.senderId ? String(message.senderId) : undefined;

      await PersonalTelegramMessage.updateOne(
        { chatId: chat._id, telegramMessageId },
        {
          $setOnInsert: {
            accountId: new Types.ObjectId(accountId),
            chatId: chat._id,
            telegramMessageId,
            contentHash,
          },
          $set: {
            senderId,
            senderName: senderId,
            text,
            sanitizedText: sanitized,
            hasMedia: !!message.media,
            mediaType: message.media
              ? (message.media as { className?: string }).className
              : undefined,
            messageDate: new Date((message.date || 0) * 1000),
            isEdited: false,
            isDeleted: false,
          },
        },
        { upsert: true }
      );

      chat.lastSyncedMessageId = telegramMessageId;
      chat.lastMessageId = telegramMessageId;
      chat.importedMessageCount = (chat.importedMessageCount || 0) + 1;
      await chat.save();

      if (chat.reviewApproved && chat.knowledgeDocumentId) {
        void indexChatToKnowledge(String(chat._id), { force: true }).catch(() => undefined);
      }

      await PersonalTelegramAccount.findByIdAndUpdate(accountId, { lastSyncAt: new Date() });
      await PersonalTelegramSyncJob.findByIdAndUpdate(job._id, {
        $inc: { processedItems: 1, successCount: 1 },
        $push: {
          logs: {
            $each: [
              `${new Date().toISOString()} synced msg ${telegramMessageId} @ ${chat.title}`,
            ],
            $slice: -200,
          },
        },
      });
    } catch (error) {
      logger.warn('Personal Telegram listener error', {
        accountId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  client.addEventHandler(handler, new NewMessage({}));
  handlers.set(accountId, {
    stop: () => {
      try {
        client.removeEventHandler(handler, new NewMessage({}));
      } catch {
        /* ignore */
      }
    },
  });

  account.liveSyncEnabled = true;
  await account.save();

  logger.info('Personal Telegram listener started', {
    accountId,
    autoReplyEnabled: account.autoReplyEnabled,
  });
  return {
    running: true,
    jobId: String(job._id),
    autoReplyEnabled: !!account.autoReplyEnabled,
  };
}

export async function stopLiveSync(accountId: string) {
  const live = handlers.get(accountId);
  if (live) {
    live.stop();
    handlers.delete(accountId);
  }

  await PersonalTelegramAccount.findByIdAndUpdate(accountId, {
    liveSyncEnabled: false,
    autoReplyEnabled: false,
  });
  await PersonalTelegramSyncJob.updateMany(
    { accountId, kind: 'LIVE_SYNC', status: 'RUNNING' },
    {
      $set: { status: 'CANCELLED', completedAt: new Date() },
      $push: { logs: `${new Date().toISOString()} Listener stopped` },
    }
  );

  return { running: false, autoReplyEnabled: false };
}

export async function restoreLiveSyncOnBoot() {
  const accounts = await PersonalTelegramAccount.find({
    authStatus: 'CONNECTED',
    $or: [{ liveSyncEnabled: true }, { autoReplyEnabled: true }],
  });
  for (const account of accounts) {
    try {
      await startLiveSync(String(account._id));
    } catch (error) {
      logger.warn('Failed to restore personal Telegram listener', {
        accountId: String(account._id),
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
