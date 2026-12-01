import bigInt from 'big-integer';
import { Api } from 'telegram';
import {
  PersonalTelegramAccount,
  PersonalTelegramChat,
  PersonalTelegramMessage,
} from '../../models';
import { getOrRestoreClient } from './clientManager';

export async function previewChatMessages(params: {
  accountId: string;
  chatId: string;
  limit?: number;
}) {
  const account = await PersonalTelegramAccount.findById(params.accountId);
  if (!account || account.authStatus !== 'CONNECTED') {
    throw new Error('Personal Telegram account is not connected');
  }

  const chat = await PersonalTelegramChat.findOne({
    _id: params.chatId,
    accountId: params.accountId,
  });
  if (!chat) throw new Error('Chat not found');

  const limit = Math.min(Math.max(params.limit || 40, 1), 100);

  // Prefer already-imported messages when available
  const stored = await PersonalTelegramMessage.find({ chatId: chat._id })
    .sort({ messageDate: -1 })
    .limit(limit)
    .lean();

  if (stored.length >= Math.min(10, limit)) {
    return {
      chat: serializeChat(chat),
      source: 'database' as const,
      items: stored.reverse().map((m) => ({
        id: String(m._id),
        telegramMessageId: m.telegramMessageId,
        senderId: m.senderId,
        senderName: m.senderName,
        text: m.text,
        hasMedia: m.hasMedia,
        mediaType: m.mediaType,
        messageDate: m.messageDate,
        indexed: m.indexed,
      })),
    };
  }

  const client = await getOrRestoreClient(params.accountId);
  const entity = await client.getEntity(chat.telegramChatId);
  const history = (await client.invoke(
    new Api.messages.GetHistory({
      peer: entity,
      offsetId: 0,
      offsetDate: 0,
      addOffset: 0,
      limit,
      maxId: 0,
      minId: 0,
      hash: bigInt(0),
    })
  )) as Api.messages.Messages | Api.messages.MessagesSlice | Api.messages.ChannelMessages;

  const messages = 'messages' in history ? history.messages : [];
  const items = [];
  for (const raw of messages) {
    if (!(raw instanceof Api.Message)) continue;
    items.push({
      id: String(raw.id),
      telegramMessageId: String(raw.id),
      senderId: raw.fromId && 'userId' in raw.fromId ? String(raw.fromId.userId) : undefined,
      senderName: undefined as string | undefined,
      text: raw.message || '',
      hasMedia: !!raw.media,
      mediaType: raw.media ? raw.media.className : undefined,
      messageDate: new Date((raw.date || 0) * 1000),
      indexed: false,
    });
  }

  items.reverse();
  return {
    chat: serializeChat(chat),
    source: 'telegram' as const,
    items,
  };
}

function serializeChat(chat: InstanceType<typeof PersonalTelegramChat>) {
  return {
    id: String(chat._id),
    title: chat.title,
    chatType: chat.chatType,
    username: chat.username,
    importedMessageCount: chat.importedMessageCount,
    indexStatus: chat.indexStatus,
    lastImportedAt: chat.lastImportedAt,
    lastActivityAt: chat.lastActivityAt,
    lastMessagePreview: chat.lastMessagePreview,
    consentGranted: chat.consentGranted,
    reviewApproved: chat.reviewApproved,
    syncEnabled: chat.syncEnabled,
    isSelected: chat.isSelected,
    knowledgeDocumentId: chat.knowledgeDocumentId ? String(chat.knowledgeDocumentId) : null,
  };
}
