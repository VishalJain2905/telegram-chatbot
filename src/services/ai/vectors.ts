import { Types } from 'mongoose';
import { env } from '../../config/env';
import { KnowledgeChunk, KnowledgeDocument } from '../../models';
import { createEmbedding } from './openai';

export interface VectorPoint {
  documentId: string;
  chunkId: string;
  chunkIndex: number;
  content: string;
  sourceType: string;
  fileName: string;
  category?: string | null;
  embedding: number[];
}

export interface RetrievedChunk {
  id: string;
  score: number;
  content: string;
  documentId: string;
  chunkId: string;
  fileName: string;
  sourceType: string;
  category?: string | null;
}

function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (!normA || !normB) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export async function ensureCollection(): Promise<void> {
  // No external vector DB — embeddings live in MongoDB KnowledgeChunk
}

export async function upsertPoints(points: VectorPoint[]): Promise<void> {
  for (const point of points) {
    await KnowledgeChunk.updateOne(
      { _id: point.chunkId },
      {
        $set: {
          embedding: point.embedding,
          content: point.content,
          chunkIndex: point.chunkIndex,
          metadata: {
            fileName: point.fileName,
            sourceType: point.sourceType,
            category: point.category,
            documentId: point.documentId,
          },
        },
      }
    );
  }
}

export async function deleteByDocumentId(documentId: string): Promise<void> {
  await KnowledgeChunk.deleteMany({ documentId: new Types.ObjectId(documentId) });
}

export async function searchSimilar(
  query: string,
  topK = env.RETRIEVAL_TOP_K,
  scoreThreshold = env.RETRIEVAL_SCORE_THRESHOLD
): Promise<RetrievedChunk[]> {
  const queryEmbedding = await createEmbedding(query);

  const chunks = await KnowledgeChunk.find({
    embedding: { $exists: true, $ne: [] },
  })
    .select('content embedding metadata documentId chunkIndex')
    .lean();

  const scored = chunks
    .map((chunk) => {
      const embedding = (chunk.embedding || []) as number[];
      const score = cosineSimilarity(queryEmbedding, embedding);
      const metadata = (chunk.metadata || {}) as Record<string, unknown>;
      return {
        id: String(chunk._id),
        score,
        content: chunk.content,
        documentId: String(chunk.documentId),
        chunkId: String(chunk._id),
        fileName: String(metadata.fileName || 'unknown'),
        sourceType: String(metadata.sourceType || 'DOCUMENT'),
        category: (metadata.category as string | null | undefined) ?? null,
      };
    })
    .filter((item) => item.score >= scoreThreshold)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);

  return scored;
}

export async function countPoints(): Promise<number> {
  return KnowledgeChunk.countDocuments({ embedding: { $exists: true, $type: 'array' } });
}

export async function getDocumentFileName(documentId: string): Promise<string> {
  const doc = await KnowledgeDocument.findById(documentId).select('originalName');
  return doc?.originalName || 'unknown';
}
