import { NewMessage, NewMessageEvent } from 'telegram/events';
import { Api } from 'telegram';
import { Types } from 'mongoose';
import {
  PersonalTelegramAccount,
  PersonalTelegramChat,
  PersonalTelegramMessage,
  PersonalTelegramSyncJob,
} from '../../models';
import { sha256 } from '../../utils/crypto';
import { logger } from '../../utils/logger';
import { getOrRestoreClient, disconnectClient } from './clientManager';
import { sanitizePersonalMessage } from './sanitize';
import { indexChatToKnowledge } from './knowledgeIndexer';

const handlers = new Map<string, { stop: () => void }>();

export async function startLiveSync(accountId: string) {
  const account = await PersonalTelegramAccount.findById(accountId);
  if (!account || account.authStatus !== 'CONNECTED') {
    throw new Error('Personal Telegram account is not connected');
  }

  if (handlers.has(accountId)) {
    return { running: true, message: 'Live sync already running' };
  }

  const client = await getOrRestoreClient(accountId);

  const job = await PersonalTelegramSyncJob.create({
    accountId,
    kind: 'LIVE_SYNC',
    status: 'RUNNING',
    startedAt: new Date(),
    logs: ['Live sync started'],
  });

  const handler = async (event: NewMessageEvent) => {
    try {
      const message = event.message;
      if (!message || !message.id) return;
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
            mediaType: message.media ? (message.media as { className?: string }).className : undefined,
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
        // Re-index approved chats incrementally (best-effort)
        void indexChatToKnowledge(String(chat._id), { force: true }).catch(() => undefined);
      }

      await PersonalTelegramAccount.findByIdAndUpdate(accountId, { lastSyncAt: new Date() });
      await PersonalTelegramSyncJob.findByIdAndUpdate(job._id, {
        $inc: { processedItems: 1, successCount: 1 },
        $set: { progress: 0 },
        $push: { logs: { $each: [`${new Date().toISOString()} synced msg ${telegramMessageId} @ ${chat.title}`], $slice: -200 } },
      });
    } catch (error) {
      logger.warn('Live sync message handling failed', {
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

  logger.info('Personal Telegram live sync started', { accountId });
  return { running: true, jobId: String(job._id) };
}

export async function stopLiveSync(accountId: string) {
  const live = handlers.get(accountId);
  if (live) {
    live.stop();
    handlers.delete(accountId);
  }

  await PersonalTelegramAccount.findByIdAndUpdate(accountId, { liveSyncEnabled: false });
  await PersonalTelegramSyncJob.updateMany(
    { accountId, kind: 'LIVE_SYNC', status: 'RUNNING' },
    {
      $set: { status: 'CANCELLED', completedAt: new Date() },
      $push: { logs: `${new Date().toISOString()} Live sync stopped` },
    }
  );

  return { running: false };
}

export async function restoreLiveSyncOnBoot() {
  const accounts = await PersonalTelegramAccount.find({
    authStatus: 'CONNECTED',
    liveSyncEnabled: true,
  });
  for (const account of accounts) {
    try {
      await startLiveSync(String(account._id));
    } catch (error) {
      logger.warn('Failed to restore personal Telegram live sync', {
        accountId: String(account._id),
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

export async function handleEditedOrDeleted(
  accountId: string,
  opts: { telegramChatId: string; telegramMessageId: string; deleted?: boolean; newText?: string }
) {
  const chat = await PersonalTelegramChat.findOne({ accountId, telegramChatId: opts.telegramChatId });
  if (!chat) return;
  const msg = await PersonalTelegramMessage.findOne({
    chatId: chat._id,
    telegramMessageId: opts.telegramMessageId,
  });
  if (!msg) return;

  if (opts.deleted) {
    msg.isDeleted = true;
    await msg.save();
    return;
  }
  if (typeof opts.newText === 'string') {
    msg.text = opts.newText;
    msg.sanitizedText = sanitizePersonalMessage(opts.newText);
    msg.isEdited = true;
    await msg.save();
  }
  void Api;
  void disconnectClient;
}
