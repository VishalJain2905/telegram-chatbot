import { Queue, QueueEvents } from 'bullmq';
import { env } from '../../config/env';

export const QUEUE_NAMES = {
  DOCUMENT: 'document-ingestion',
  WEBSITE: 'website-crawl',
  DATABASE: 'database-sync',
  REINDEX: 'reindex',
} as const;

function connection() {
  return { url: env.REDIS_URL };
}

export const documentQueue = new Queue(QUEUE_NAMES.DOCUMENT, { connection: connection() });
export const websiteQueue = new Queue(QUEUE_NAMES.WEBSITE, { connection: connection() });
export const databaseQueue = new Queue(QUEUE_NAMES.DATABASE, { connection: connection() });
export const reindexQueue = new Queue(QUEUE_NAMES.REINDEX, { connection: connection() });

export const documentEvents = new QueueEvents(QUEUE_NAMES.DOCUMENT, { connection: connection() });

export async function enqueueDocumentJob(documentId: string, jobId?: string) {
  return documentQueue.add(
    'process-document',
    { documentId },
    {
      jobId,
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: 100,
      removeOnFail: 200,
    }
  );
}

export async function enqueueWebsiteCrawl(websiteId: string) {
  return websiteQueue.add(
    'crawl-website',
    { websiteId },
    {
      attempts: 2,
      backoff: { type: 'exponential', delay: 10000 },
      removeOnComplete: 50,
      removeOnFail: 100,
    }
  );
}

export async function enqueueDatabaseSync(dbConnId: string) {
  return databaseQueue.add(
    'sync-database',
    { dbConnId },
    {
      attempts: 2,
      backoff: { type: 'exponential', delay: 10000 },
      removeOnComplete: 50,
      removeOnFail: 100,
    }
  );
}

export async function enqueueReindex(documentId: string) {
  return reindexQueue.add(
    'reindex-document',
    { documentId },
    {
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: 50,
      removeOnFail: 100,
    }
  );
}
