import bigInt from 'big-integer';
import { Api } from 'telegram';
import { Types } from 'mongoose';
import {
  PersonalTelegramAccount,
  PersonalTelegramChat,
  PersonalTelegramMessage,
  PersonalTelegramSyncJob,
  PersonalTelegramImportHistory,
} from '../../models';
import { sha256 } from '../../utils/crypto';
import { logger } from '../../utils/logger';
import { getOrRestoreClient } from './clientManager';
import { sanitizePersonalMessage } from './sanitize';
import { indexChatToKnowledge } from './knowledgeIndexer';

function appendLog(job: InstanceType<typeof PersonalTelegramSyncJob>, line: string) {
  const logs = Array.isArray(job.logs) ? job.logs : [];
  logs.push(`${new Date().toISOString()} ${line}`);
  job.logs = logs.slice(-200);
}

export async function createImportJob(params: {
  accountId: string;
  chatIds?: string[];
  dateFrom?: string;
  dateTo?: string;
  autoIndex?: boolean;
  requireConsent?: boolean;
}) {
  const account = await PersonalTelegramAccount.findById(params.accountId);
  if (!account || account.authStatus !== 'CONNECTED') {
    throw new Error('Personal Telegram account is not connected');
  }

  let chats;
  if (params.chatIds?.length) {
    chats = await PersonalTelegramChat.find({
      accountId: params.accountId,
      _id: { $in: params.chatIds },
      isExcluded: { $ne: true },
    });
  } else {
    chats = await PersonalTelegramChat.find({
      accountId: params.accountId,
      isSelected: true,
      isExcluded: { $ne: true },
    });
  }

  if (!chats.length) throw new Error('No chats selected for import');

  if (params.requireConsent !== false) {
    const missing = chats.filter((c) => !c.consentGranted);
    if (missing.length) {
      throw new Error(
        `Consent required for ${missing.length} chat(s). Grant consent before AI knowledge processing.`
      );
    }
  }

  const job = await PersonalTelegramSyncJob.create({
    accountId: params.accountId,
    kind: 'HISTORICAL_IMPORT',
    status: 'QUEUED',
    chatIds: chats.map((c) => c._id),
    dateFrom: params.dateFrom ? new Date(params.dateFrom) : undefined,
    dateTo: params.dateTo ? new Date(params.dateTo) : undefined,
    autoIndex: !!params.autoIndex,
    totalItems: chats.length,
    processedItems: 0,
    progress: 0,
    logs: [`Queued knowledge processing for ${chats.length} chat(s)`],
    metadata: { requireConsent: params.requireConsent !== false },
  });

  // Run async — do not block HTTP
  void runImportJob(String(job._id)).catch((error) => {
    logger.error('Personal Telegram import failed', {
      jobId: String(job._id),
      error: error instanceof Error ? error.message : String(error),
    });
  });

  return { id: String(job._id), status: job.status, totalItems: job.totalItems };
}

export async function pauseJob(jobId: string) {
  const job = await PersonalTelegramSyncJob.findById(jobId);
  if (!job) throw new Error('Job not found');
  if (job.status !== 'RUNNING' && job.status !== 'QUEUED') {
    throw new Error('Job cannot be paused');
  }
  job.status = 'PAUSED';
  job.pausedAt = new Date();
  appendLog(job, 'Paused by admin');
  await job.save();
  return { id: String(job._id), status: job.status };
}

export async function resumeJob(jobId: string) {
  const job = await PersonalTelegramSyncJob.findById(jobId);
  if (!job) throw new Error('Job not found');
  if (job.status !== 'PAUSED') throw new Error('Job is not paused');
  job.status = 'QUEUED';
  appendLog(job, 'Resumed by admin');
  await job.save();
  void runImportJob(jobId).catch(() => undefined);
  return { id: String(job._id), status: job.status };
}

export async function cancelJob(jobId: string) {
  const job = await PersonalTelegramSyncJob.findById(jobId);
  if (!job) throw new Error('Job not found');
  if (['COMPLETED', 'CANCELLED', 'FAILED'].includes(job.status)) {
    throw new Error('Job already finished');
  }
  job.status = 'CANCELLED';
  job.completedAt = new Date();
  appendLog(job, 'Cancelled by admin');
  await job.save();
  return { id: String(job._id), status: job.status };
}

export async function listJobs(accountId: string) {
  const items = await PersonalTelegramSyncJob.find({ accountId })
    .sort({ createdAt: -1 })
    .limit(50)
    .lean();
  return {
    items: items.map((j) => ({
      id: String(j._id),
      kind: j.kind,
      status: j.status,
      progress: j.progress,
      totalItems: j.totalItems,
      processedItems: j.processedItems,
      successCount: j.successCount,
      failCount: j.failCount,
      errorMessage: j.errorMessage,
      logs: j.logs?.slice(-20) || [],
      dateFrom: j.dateFrom,
      dateTo: j.dateTo,
      autoIndex: j.autoIndex,
      startedAt: j.startedAt,
      completedAt: j.completedAt,
      createdAt: (j as { createdAt?: Date }).createdAt,
    })),
  };
}

async function waitIfPaused(jobId: string): Promise<boolean> {
  for (;;) {
    const job = await PersonalTelegramSyncJob.findById(jobId);
    if (!job) return false;
    if (job.status === 'CANCELLED' || job.status === 'FAILED' || job.status === 'COMPLETED') {
      return false;
    }
    if (job.status === 'PAUSED') {
      await new Promise((r) => setTimeout(r, 1500));
      continue;
    }
    if (job.status === 'QUEUED') {
      job.status = 'RUNNING';
      job.startedAt = job.startedAt || new Date();
      await job.save();
      return true;
    }
    return job.status === 'RUNNING';
  }
}

export async function runImportJob(jobId: string) {
  const job = await PersonalTelegramSyncJob.findById(jobId);
  if (!job) return;

  job.status = 'RUNNING';
  job.startedAt = new Date();
  appendLog(job, 'Import started');
  await job.save();

  const client = await getOrRestoreClient(String(job.accountId));
  const chats = await PersonalTelegramChat.find({
    _id: { $in: job.chatIds },
    accountId: job.accountId,
  });

  let processed = 0;
  for (const chat of chats) {
    const cont = await waitIfPaused(jobId);
    if (!cont) {
      const latest = await PersonalTelegramSyncJob.findById(jobId);
      if (latest?.status === 'PAUSED') return;
      break;
    }

    try {
      const result = await importChatMessages({
        accountId: String(job.accountId),
        chat,
        client,
        dateFrom: job.dateFrom || undefined,
        dateTo: job.dateTo || undefined,
      });

      await PersonalTelegramImportHistory.create({
        accountId: job.accountId,
        jobId: job._id,
        chatId: chat._id,
        messagesImported: result.imported,
        messagesSkipped: result.skipped,
        status: 'COMPLETED',
        dateFrom: job.dateFrom,
        dateTo: job.dateTo,
      });

      if (job.autoIndex && result.imported > 0) {
        chat.reviewApproved = true;
        await chat.save();
        await indexChatToKnowledge(String(chat._id));
      }

      job.successCount = (job.successCount || 0) + 1;
      appendLog(job, `Imported ${result.imported} messages from "${chat.title}"`);
    } catch (error) {
      job.failCount = (job.failCount || 0) + 1;
      const msg = error instanceof Error ? error.message : String(error);
      appendLog(job, `Failed "${chat.title}": ${msg}`);
      await PersonalTelegramImportHistory.create({
        accountId: job.accountId,
        jobId: job._id,
        chatId: chat._id,
        status: 'FAILED',
        errorMessage: msg,
      });
    }

    processed += 1;
    job.processedItems = processed;
    job.progress = Math.round((processed / Math.max(job.totalItems || 1, 1)) * 100);
    await job.save();
  }

  const latest = await PersonalTelegramSyncJob.findById(jobId);
  if (!latest || latest.status === 'PAUSED' || latest.status === 'CANCELLED') return;

  latest.status = 'COMPLETED';
  latest.progress = 100;
  latest.completedAt = new Date();
  appendLog(latest, 'Import completed');
  await latest.save();

  await PersonalTelegramAccount.findByIdAndUpdate(job.accountId, {
    lastSyncAt: new Date(),
  });
}

async function importChatMessages(params: {
  accountId: string;
  chat: InstanceType<typeof PersonalTelegramChat>;
  client: import('telegram').TelegramClient;
  dateFrom?: Date;
  dateTo?: Date;
}) {
  const { chat, client, dateFrom, dateTo, accountId } = params;
  const entity = await client.getEntity(chat.telegramChatId);
  let offsetId = 0;
  let imported = 0;
  let skipped = 0;
  let minId = Number.POSITIVE_INFINITY;
  let maxId = 0;

  for (let page = 0; page < 50; page++) {
    const history = (await client.invoke(
      new Api.messages.GetHistory({
        peer: entity,
        offsetId,
        offsetDate: 0,
        addOffset: 0,
        limit: 100,
        maxId: 0,
        minId: 0,
        hash: bigInt(0),
      })
    )) as Api.messages.Messages | Api.messages.MessagesSlice | Api.messages.ChannelMessages;

    const messages = 'messages' in history ? history.messages : [];
    if (!messages.length) break;

    for (const raw of messages) {
      if (!(raw instanceof Api.Message)) continue;
      const messageDate = new Date((raw.date || 0) * 1000);
      if (dateFrom && messageDate < dateFrom) continue;
      if (dateTo && messageDate > dateTo) continue;

      const text = (raw.message || raw.message === '' ? raw.message : '') || '';
      const caption = '';
      const body = text || caption;
      const sanitized = sanitizePersonalMessage(body);
      if (!body.trim()) {
        skipped += 1;
        continue;
      }

      const telegramMessageId = String(raw.id);
      const contentHash = sha256(`${chat.telegramChatId}:${telegramMessageId}:${body}`);
      const senderId = raw.fromId && 'userId' in raw.fromId ? String(raw.fromId.userId) : undefined;

      const result = await PersonalTelegramMessage.updateOne(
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
            senderName: senderId || undefined,
            text: body,
            sanitizedText: sanitized,
            hasMedia: !!raw.media,
            mediaType: raw.media ? raw.media.className : undefined,
            caption: caption || undefined,
            messageDate,
            isEdited: !!raw.editDate,
            isDeleted: false,
          },
        },
        { upsert: true }
      );

      if (result.upsertedCount) imported += 1;
      else skipped += 1;

      maxId = Math.max(maxId, raw.id);
      minId = Math.min(minId, raw.id);
    }

    const last = messages[messages.length - 1];
    if (!last || !('id' in last)) break;
    offsetId = Number(last.id);
    if (messages.length < 100) break;

    // Respect rate limits
    await new Promise((r) => setTimeout(r, 350));
  }

  // Resolve sender names in a second pass for stored messages missing names
  const needNames = await PersonalTelegramMessage.find({
    chatId: chat._id,
    senderId: { $exists: true, $ne: null },
    $or: [{ senderName: { $exists: false } }, { senderName: null }, { senderName: '' }],
  }).limit(200);

  for (const m of needNames) {
    if (!m.senderId) continue;
    try {
      const user = await client.getEntity(m.senderId);
      if (user instanceof Api.User) {
        m.senderName =
          [user.firstName, user.lastName].filter(Boolean).join(' ') || user.username || m.senderId;
        await m.save();
      }
    } catch {
      /* privacy / access */
    }
  }

  const count = await PersonalTelegramMessage.countDocuments({ chatId: chat._id });
  chat.importedMessageCount = count;
  if (Number.isFinite(maxId) && maxId > 0) {
    chat.lastSyncedMessageId = String(maxId);
    chat.lastMessageId = String(maxId);
  }
  chat.lastImportedAt = new Date();
  await chat.save();

  return { imported, skipped };
}
