import { Api } from 'telegram';
import { PersonalTelegramAccount, PersonalTelegramChat } from '../../models';
import { getOrRestoreClient } from './clientManager';

function mapChatType(entity: unknown): string {
  if (!entity) return 'UNKNOWN';
  if (entity instanceof Api.User) return 'PRIVATE';
  if (entity instanceof Api.Chat) return 'GROUP';
  if (entity instanceof Api.Channel) {
    return entity.megagroup ? 'SUPERGROUP' : 'CHANNEL';
  }
  return 'UNKNOWN';
}

function previewFromMessage(msg: { message?: string } | null | undefined): string {
  const text = (msg?.message || '').trim();
  if (!text) return '[media / empty]';
  return text.length > 120 ? `${text.slice(0, 117)}…` : text;
}

export async function refreshDialogs(accountId: string) {
  const account = await PersonalTelegramAccount.findById(accountId);
  if (!account || account.authStatus !== 'CONNECTED') {
    throw new Error('Personal Telegram account is not connected');
  }

  const client = await getOrRestoreClient(accountId);
  const dialogs = await client.getDialogs({ limit: 200 });
  const upserts = [];

  for (const dialog of dialogs) {
    const entity = dialog.entity;
    if (!entity) continue;
    if (entity instanceof Api.User && entity.bot) continue;

    const telegramChatId =
      entity instanceof Api.User ? String(entity.id) : String(dialog.id);
    const title =
      dialog.title ||
      (entity instanceof Api.User
        ? [entity.firstName, entity.lastName].filter(Boolean).join(' ') ||
          entity.username ||
          telegramChatId
        : telegramChatId);

    const accessHash =
      entity instanceof Api.User || entity instanceof Api.Channel
        ? String(entity.accessHash || '')
        : undefined;

    const username =
      entity instanceof Api.User || entity instanceof Api.Channel
        ? entity.username || undefined
        : undefined;

    const lastMsg = dialog.message;
    const lastActivityAt =
      lastMsg && 'date' in lastMsg && lastMsg.date
        ? new Date(Number(lastMsg.date) * 1000)
        : undefined;

    upserts.push(
      PersonalTelegramChat.findOneAndUpdate(
        { accountId, telegramChatId },
        {
          $set: {
            title,
            username,
            accessHash,
            chatType: mapChatType(entity),
            lastMessageId: lastMsg && 'id' in lastMsg && lastMsg.id ? String(lastMsg.id) : undefined,
            lastMessagePreview: previewFromMessage(
              lastMsg && 'message' in lastMsg ? (lastMsg as { message?: string }) : null
            ),
            lastActivityAt,
            unreadCount: typeof dialog.unreadCount === 'number' ? dialog.unreadCount : 0,
          },
          $setOnInsert: {
            accountId,
            telegramChatId,
            isSelected: false,
            isExcluded: false,
            syncEnabled: false,
            autoReplyEnabled: false,
            consentGranted: false,
          },
        },
        { upsert: true, new: true }
      )
    );
  }

  await Promise.all(upserts);
  return listDialogs(accountId);
}

export async function listDialogs(
  accountId: string,
  opts?: {
    search?: string;
    selectedOnly?: boolean;
    chatType?: string;
    importedOnly?: boolean;
    notImportedOnly?: boolean;
  }
) {
  const filter: Record<string, unknown> = { accountId };
  if (opts?.selectedOnly) filter.isSelected = true;
  if (opts?.chatType && opts.chatType !== 'ALL') filter.chatType = opts.chatType;
  if (opts?.importedOnly) filter.importedMessageCount = { $gt: 0 };
  if (opts?.notImportedOnly) {
    filter.$or = [{ importedMessageCount: { $exists: false } }, { importedMessageCount: 0 }];
  }
  if (opts?.search) {
    filter.$and = [
      ...(Array.isArray(filter.$and) ? (filter.$and as object[]) : []),
      {
        $or: [
          { title: { $regex: opts.search, $options: 'i' } },
          { username: { $regex: opts.search, $options: 'i' } },
        ],
      },
    ];
  }

  const items = await PersonalTelegramChat.find(filter)
    .sort({ lastActivityAt: -1, title: 1 })
    .lean();

  const selectedCount = await PersonalTelegramChat.countDocuments({
    accountId,
    isSelected: true,
    isExcluded: { $ne: true },
  });
  const totalCount = await PersonalTelegramChat.countDocuments({ accountId });

  return {
    selectedCount,
    totalCount,
    items: items.map((c) => ({
      id: String(c._id),
      telegramChatId: c.telegramChatId,
      title: c.title,
      username: c.username,
      chatType: c.chatType,
      isSelected: c.isSelected,
      isExcluded: c.isExcluded,
      syncEnabled: c.syncEnabled,
      autoReplyEnabled: c.autoReplyEnabled,
      importedMessageCount: c.importedMessageCount || 0,
      lastSyncedMessageId: c.lastSyncedMessageId,
      knowledgeDocumentId: c.knowledgeDocumentId ? String(c.knowledgeDocumentId) : null,
      indexStatus: c.indexStatus,
      reviewApproved: c.reviewApproved,
      consentGranted: !!c.consentGranted,
      lastImportedAt: c.lastImportedAt,
      lastActivityAt: c.lastActivityAt,
      lastMessagePreview: c.lastMessagePreview,
      unreadCount: c.unreadCount || 0,
      photoUrl: c.photoUrl || null,
      alreadyImported: (c.importedMessageCount || 0) > 0 || !!c.knowledgeDocumentId,
    })),
  };
}

export async function updateChatSettings(
  accountId: string,
  chatId: string,
  patch: {
    isSelected?: boolean;
    isExcluded?: boolean;
    syncEnabled?: boolean;
    autoReplyEnabled?: boolean;
    reviewApproved?: boolean;
    consentGranted?: boolean;
  }
) {
  const chat = await PersonalTelegramChat.findOne({ _id: chatId, accountId });
  if (!chat) throw new Error('Chat not found');

  if (typeof patch.isSelected === 'boolean') chat.isSelected = patch.isSelected;
  if (typeof patch.isExcluded === 'boolean') chat.isExcluded = patch.isExcluded;
  if (typeof patch.syncEnabled === 'boolean') chat.syncEnabled = patch.syncEnabled;
  if (typeof patch.autoReplyEnabled === 'boolean') chat.autoReplyEnabled = patch.autoReplyEnabled;
  if (typeof patch.reviewApproved === 'boolean') chat.reviewApproved = patch.reviewApproved;
  if (typeof patch.consentGranted === 'boolean') chat.consentGranted = patch.consentGranted;

  if (chat.isExcluded) {
    chat.isSelected = false;
    chat.syncEnabled = false;
    chat.autoReplyEnabled = false;
  }

  await chat.save();
  return {
    id: String(chat._id),
    isSelected: chat.isSelected,
    isExcluded: chat.isExcluded,
    syncEnabled: chat.syncEnabled,
    autoReplyEnabled: chat.autoReplyEnabled,
    reviewApproved: chat.reviewApproved,
    consentGranted: chat.consentGranted,
  };
}

export async function bulkSelectChats(
  accountId: string,
  chatIds: string[],
  selected: boolean
) {
  await PersonalTelegramChat.updateMany(
    { accountId, _id: { $in: chatIds }, isExcluded: { $ne: true } },
    { $set: { isSelected: selected } }
  );
  return listDialogs(accountId);
}
