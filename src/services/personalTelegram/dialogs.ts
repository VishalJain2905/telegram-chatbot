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

    // Skip bots and self-only noise when possible
    if (entity instanceof Api.User && entity.bot) continue;

    // Users: positive id (DM). Channels/groups: dialog.id already negative / -100…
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

    upserts.push(
      PersonalTelegramChat.findOneAndUpdate(
        { accountId, telegramChatId },
        {
          $set: {
            title,
            username,
            accessHash,
            chatType: mapChatType(entity),
            lastMessageId: dialog.message?.id ? String(dialog.message.id) : undefined,
          },
          $setOnInsert: {
            accountId,
            telegramChatId,
            isSelected: false,
            isExcluded: false,
            syncEnabled: false,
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
  opts?: { search?: string; selectedOnly?: boolean }
) {
  const filter: Record<string, unknown> = { accountId };
  if (opts?.selectedOnly) filter.isSelected = true;
  if (opts?.search) {
    filter.$or = [
      { title: { $regex: opts.search, $options: 'i' } },
      { username: { $regex: opts.search, $options: 'i' } },
    ];
  }

  const items = await PersonalTelegramChat.find(filter).sort({ title: 1 }).lean();
  return {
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
      importedMessageCount: c.importedMessageCount,
      lastSyncedMessageId: c.lastSyncedMessageId,
      knowledgeDocumentId: c.knowledgeDocumentId ? String(c.knowledgeDocumentId) : null,
      indexStatus: c.indexStatus,
      reviewApproved: c.reviewApproved,
      lastImportedAt: c.lastImportedAt,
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
  }
) {
  const chat = await PersonalTelegramChat.findOne({ _id: chatId, accountId });
  if (!chat) throw new Error('Chat not found');

  if (typeof patch.isSelected === 'boolean') chat.isSelected = patch.isSelected;
  if (typeof patch.isExcluded === 'boolean') chat.isExcluded = patch.isExcluded;
  if (typeof patch.syncEnabled === 'boolean') chat.syncEnabled = patch.syncEnabled;
  if (typeof patch.autoReplyEnabled === 'boolean') chat.autoReplyEnabled = patch.autoReplyEnabled;
  if (typeof patch.reviewApproved === 'boolean') chat.reviewApproved = patch.reviewApproved;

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
