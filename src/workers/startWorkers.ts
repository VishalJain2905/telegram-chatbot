import { Worker } from 'bullmq';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import { processDocument } from '../services/ingestion/processor';
import { crawlWebsite } from '../services/crawler/website';
import { syncDatabaseConnection } from '../services/connectors/database';
import { QUEUE_NAMES } from '../services/jobs/queues';
import { IngestionJob, KnowledgeDocument } from '../models';

async function updateJobStatus(
  bullJobId: string | undefined,
  status: 'PROCESSING' | 'COMPLETED' | 'FAILED',
  errorMessage?: string
) {
  if (!bullJobId) return;
  await IngestionJob.updateMany(
    { bullJobId },
    {
      $set: {
        status,
        errorMessage,
        ...(status === 'PROCESSING' ? { startedAt: new Date() } : {}),
        ...(status === 'COMPLETED' || status === 'FAILED'
          ? { completedAt: new Date(), ...(status === 'COMPLETED' ? { progress: 100 } : {}) }
          : {}),
      },
    }
  );
}

/** Start BullMQ workers inside the API process (useful on Render free tier). */
export function startInlineWorkers(): void {
  const connection = { url: env.REDIS_URL };

  const documentWorker = new Worker(
    QUEUE_NAMES.DOCUMENT,
    async (job) => {
      const { documentId } = job.data as { documentId: string };
      await updateJobStatus(job.id, 'PROCESSING');
      await KnowledgeDocument.findByIdAndUpdate(documentId, { status: 'PROCESSING' });
      await processDocument(documentId);
      await updateJobStatus(job.id, 'COMPLETED');
    },
    { connection, concurrency: 2 }
  );

  const websiteWorker = new Worker(
    QUEUE_NAMES.WEBSITE,
    async (job) => {
      const { websiteId } = job.data as { websiteId: string };
      await crawlWebsite(websiteId);
    },
    { connection, concurrency: 1 }
  );

  const databaseWorker = new Worker(
    QUEUE_NAMES.DATABASE,
    async (job) => {
      const { dbConnId } = job.data as { dbConnId: string };
      await syncDatabaseConnection(dbConnId);
    },
    { connection, concurrency: 1 }
  );

  const reindexWorker = new Worker(
    QUEUE_NAMES.REINDEX,
    async (job) => {
      const { documentId } = job.data as { documentId: string };
      await processDocument(documentId);
    },
    { connection, concurrency: 2 }
  );

  for (const worker of [documentWorker, websiteWorker, databaseWorker, reindexWorker]) {
    worker.on('failed', (job, err) => {
      logger.error('Job failed', { queue: worker.name, jobId: job?.id, error: err.message });
      void updateJobStatus(job?.id, 'FAILED', err.message);
    });
  }

  logger.info('Inline workers started');
}
