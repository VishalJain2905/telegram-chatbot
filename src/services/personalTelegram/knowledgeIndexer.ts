import { Types } from 'mongoose';
import {
  PersonalTelegramChat,
  PersonalTelegramMessage,
  KnowledgeDocument,
} from '../../models';
import { indexRawText, deleteDocumentKnowledge } from '../ingestion/processor';
import { formatMessagesForKnowledge, isUsefulMessage } from './sanitize';
import { logger } from '../../utils/logger';

export async function indexChatToKnowledge(chatId: string, opts?: { force?: boolean }) {
  const chat = await PersonalTelegramChat.findById(chatId);
  if (!chat) throw new Error('Chat not found');
  if (!opts?.force && !chat.reviewApproved) {
    throw new Error('Chat must be approved for indexing before adding to the knowledge base');
  }

  const messages = await PersonalTelegramMessage.find({
    chatId: chat._id,
    isDeleted: { $ne: true },
  })
    .sort({ messageDate: 1 })
    .lean();

  const useful = messages.filter((m) => isUsefulMessage(m.sanitizedText || m.text || ''));
  if (!useful.length) {
    throw new Error('No useful messages to index after sanitization');
  }

  const text = formatMessagesForKnowledge({
    chatTitle: chat.title || chat.telegramChatId,
    chatType: chat.chatType || 'UNKNOWN',
    messages: useful.map((m) => ({
      messageDate: m.messageDate,
      senderName: m.senderName,
      sanitizedText: m.sanitizedText,
      text: m.text,
    })),
  });

  if (chat.knowledgeDocumentId) {
    try {
      await deleteDocumentKnowledge(String(chat.knowledgeDocumentId));
    } catch {
      /* continue */
    }
  }

  chat.indexStatus = 'PROCESSING';
  await chat.save();

  try {
    const documentId = await indexRawText({
      text,
      fileName: `personal-telegram-${chat.telegramChatId}.txt`,
      sourceType: 'PERSONAL_TELEGRAM',
      category: 'personal-telegram',
      uploadedBy: 'personal-telegram',
      metadata: {
        personalTelegramChatId: String(chat._id),
        telegramChatId: chat.telegramChatId,
        chatTitle: chat.title,
        chatType: chat.chatType,
        messageCount: useful.length,
        sourceMessageIds: useful.slice(0, 500).map((m) => m.telegramMessageId),
      },
    });

    chat.knowledgeDocumentId = new Types.ObjectId(documentId);
    chat.indexStatus = 'COMPLETED';
    await chat.save();

    await PersonalTelegramMessage.updateMany(
      { chatId: chat._id, telegramMessageId: { $in: useful.map((m) => m.telegramMessageId) } },
      { $set: { indexed: true } }
    );

    return { documentId, messageCount: useful.length };
  } catch (error) {
    chat.indexStatus = 'FAILED';
    await chat.save();
    logger.error('Personal Telegram index failed', {
      chatId,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

export async function deleteChatKnowledge(chatId: string) {
  const chat = await PersonalTelegramChat.findById(chatId);
  if (!chat) throw new Error('Chat not found');
  if (chat.knowledgeDocumentId) {
    await deleteDocumentKnowledge(String(chat.knowledgeDocumentId));
  }
  chat.knowledgeDocumentId = undefined;
  chat.indexStatus = 'DELETED';
  chat.reviewApproved = false;
  await chat.save();
  await PersonalTelegramMessage.updateMany({ chatId: chat._id }, { $set: { indexed: false } });
  return { success: true };
}

export async function listIndexedChats(accountId: string) {
  const chats = await PersonalTelegramChat.find({
    accountId,
    knowledgeDocumentId: { $exists: true, $ne: null },
  })
    .sort({ updatedAt: -1 })
    .lean();

  const docs = await KnowledgeDocument.find({
    _id: { $in: chats.map((c) => c.knowledgeDocumentId).filter(Boolean) },
  }).lean();

  const byId = new Map(docs.map((d) => [String(d._id), d]));

  return {
    items: chats.map((c) => {
      const doc = c.knowledgeDocumentId ? byId.get(String(c.knowledgeDocumentId)) : null;
      return {
        chatId: String(c._id),
        title: c.title,
        chatType: c.chatType,
        documentId: c.knowledgeDocumentId ? String(c.knowledgeDocumentId) : null,
        indexStatus: c.indexStatus,
        reviewApproved: c.reviewApproved,
        importedMessageCount: c.importedMessageCount,
        documentStatus: doc?.status || null,
        chunkCount: doc?.chunkCount || 0,
      };
    }),
  };
}
