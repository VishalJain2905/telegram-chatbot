import { randomUUID } from 'crypto';
import { Types } from 'mongoose';
import { KnowledgeDocument, KnowledgeChunk, KnowledgeSourceType, ProcessingStatus } from '../../models';
import { env } from '../../config/env';
import { logger } from '../../utils/logger';
import { chunkText, estimateTokens } from '../../utils/text';
import { sha256 } from '../../utils/crypto';
import { downloadToBuffer, deleteObject, uploadBuffer } from '../storage/cloudinary';
import { createEmbeddings } from '../ai/openai';
import { deleteByDocumentId, ensureCollection, upsertPoints } from '../ai/vectors';
import { extractText, parseChatHistoryExport, parseQaDataset } from './extractors';

export async function processDocument(documentId: string): Promise<void> {
  const document = await KnowledgeDocument.findById(documentId);
  if (!document || !document.storageKey) {
    throw new Error(`Document ${documentId} not found or missing storage`);
  }

  document.status = 'PROCESSING';
  document.errorMessage = undefined;
  await document.save();

  try {
    await ensureCollection();

    let buffer: Buffer;
    if (document.storageUrl?.startsWith('http')) {
      const res = await fetch(document.storageUrl);
      if (!res.ok) throw new Error('Failed to download stored document');
      buffer = Buffer.from(await res.arrayBuffer());
    } else {
      buffer = await downloadToBuffer(document.storageKey);
    }

    let text = await extractText(buffer, document.originalName);

    if (document.sourceType === 'CHAT_HISTORY') {
      const format = (document.metadata as { format?: string } | null)?.format || 'generic';
      if (format === 'qa') {
        text = parseQaDataset(text);
      } else {
        text = parseChatHistoryExport(
          text,
          format === 'whatsapp' || format === 'telegram' ? format : 'generic'
        );
      }
    }

    if (!text || text.length < 20) {
      throw new Error('Extracted text is empty or too short');
    }

    const checksum = sha256(text);
    const chunks = chunkText(text, env.CHUNK_SIZE, env.CHUNK_OVERLAP);

    await deleteByDocumentId(documentId);

    const embeddings = await createEmbeddings(chunks);
    const chunkIds: string[] = [];

    for (let index = 0; index < chunks.length; index++) {
      const created = await KnowledgeChunk.create({
        documentId: new Types.ObjectId(documentId),
        chunkIndex: index,
        content: chunks[index],
        tokenCount: estimateTokens(chunks[index]),
        embedding: embeddings[index],
        metadata: {
          fileName: document.originalName,
          sourceType: document.sourceType,
          category: document.category,
          documentId,
        },
      });
      chunkIds.push(String(created._id));
    }

    await upsertPoints(
      chunkIds.map((chunkId, index) => ({
        documentId,
        chunkId,
        chunkIndex: index,
        content: chunks[index],
        sourceType: document.sourceType,
        fileName: document.originalName,
        category: document.category,
        embedding: embeddings[index],
      }))
    );

    document.status = 'COMPLETED';
    document.chunkCount = chunks.length;
    document.checksum = checksum;
    document.lastIndexedAt = new Date();
    document.vectorStoreId = 'mongodb';
    document.errorMessage = undefined;
    await document.save();

    logger.info('Document processed', { documentId, chunks: chunks.length });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    document.status = 'FAILED';
    document.errorMessage = message;
    await document.save();
    logger.error('Document processing failed', { documentId, error: message });
    throw error;
  }
}

export async function deleteDocumentKnowledge(documentId: string): Promise<void> {
  const document = await KnowledgeDocument.findById(documentId);
  if (!document) return;

  await deleteByDocumentId(documentId);

  if (document.storageKey) {
    await deleteObject(document.storageKey);
  }

  document.status = 'DELETED';
  document.chunkCount = 0;
  await document.save();
}

export async function indexRawText(params: {
  text: string;
  fileName: string;
  sourceType: KnowledgeSourceType;
  category?: string;
  uploadedBy?: string;
  metadata?: Record<string, unknown>;
}): Promise<string> {
  const storageKey = `inline/${randomUUID()}.txt`;
  const uploaded = await uploadBuffer(storageKey, Buffer.from(params.text, 'utf8'), 'text/plain');

  const document = await KnowledgeDocument.create({
    fileName: params.fileName,
    originalName: params.fileName,
    mimeType: 'text/plain',
    fileSize: Buffer.byteLength(params.text),
    sourceType: params.sourceType,
    category: params.category,
    status: 'PROCESSING' as ProcessingStatus,
    uploadedBy: params.uploadedBy,
    metadata: params.metadata || {},
    storageKey: uploaded.key,
    storageUrl: uploaded.url,
  });

  await processDocument(String(document._id));
  return String(document._id);
}
