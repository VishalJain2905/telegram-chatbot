import { Queue, QueueEvents } from 'bullmq';
import { env } from '../../config/env';
import { redisAvailable } from '../../config/redis';
import { logger } from '../../utils/logger';
import { processDocument } from '../ingestion/processor';
import { crawlWebsite } from '../crawler/website';
import { syncDatabaseConnection } from '../connectors/database';

export const QUEUE_NAMES = {
  DOCUMENT: 'document-ingestion',
  WEBSITE: 'website-crawl',
  DATABASE: 'database-sync',
  REINDEX: 'reindex',
} as const;

function connection() {
  const isTls = env.REDIS_URL.startsWith('rediss://');
  return {
    url: env.REDIS_URL,
    ...(isTls ? { tls: { rejectUnauthorized: false } } : {}),
  };
}

let documentQueue: Queue | null = null;
let websiteQueue: Queue | null = null;
let databaseQueue: Queue | null = null;
let reindexQueue: Queue | null = null;

export function initQueues(): void {
  if (!redisAvailable) return;
  documentQueue = new Queue(QUEUE_NAMES.DOCUMENT, { connection: connection() });
  websiteQueue = new Queue(QUEUE_NAMES.WEBSITE, { connection: connection() });
  databaseQueue = new Queue(QUEUE_NAMES.DATABASE, { connection: connection() });
  reindexQueue = new Queue(QUEUE_NAMES.REINDEX, { connection: connection() });
  // Keep QueueEvents only when redis works
  void new QueueEvents(QUEUE_NAMES.DOCUMENT, { connection: connection() });
}

export async function enqueueDocumentJob(documentId: string, jobId?: string) {
  if (!redisAvailable || !documentQueue) {
    logger.info('Processing document inline (no Redis queue)', { documentId });
    await processDocument(documentId);
    return { id: jobId || `inline-${documentId}` };
  }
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
  if (!redisAvailable || !websiteQueue) {
    logger.info('Crawling website inline (no Redis queue)', { websiteId });
    await crawlWebsite(websiteId);
    return { id: `inline-web-${websiteId}` };
  }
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
  if (!redisAvailable || !databaseQueue) {
    logger.info('Syncing database inline (no Redis queue)', { dbConnId });
    await syncDatabaseConnection(dbConnId);
    return { id: `inline-db-${dbConnId}` };
  }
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
  if (!redisAvailable || !reindexQueue) {
    logger.info('Reindexing document inline (no Redis queue)', { documentId });
    await processDocument(documentId);
    return { id: `inline-reindex-${documentId}` };
  }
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
