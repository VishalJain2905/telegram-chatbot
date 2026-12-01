import { createApp } from './app';
import { env, telegramAdminIds } from './config/env';
import { connectMongo } from './config/database';
import { connectRedis, redisAvailable } from './config/redis';
import { logger } from './utils/logger';
import { ensureCollection } from './services/ai/vectors';
import { isTelegramConfigured, setWebhook, sendMessage } from './services/telegram/client';
import { seedDefaults } from './seed';
import { KnowledgeChunk, KnowledgeDocument } from './models';
import { startInlineWorkers } from './workers/startWorkers';
import { initQueues } from './services/jobs/queues';
import { restoreLiveSyncOnBoot } from './services/personalTelegram/liveSync';

async function bootstrap() {
  await connectMongo();
  await connectRedis();
  initQueues();
  await seedDefaults();
  await ensureCollection();

  if (process.env.RUN_WORKERS === 'true' && redisAvailable) {
    startInlineWorkers();
  } else if (process.env.RUN_WORKERS === 'true' && !redisAvailable) {
    logger.warn('RUN_WORKERS=true but Redis is down — using inline job processing');
  }

  const app = createApp();
  const port = env.PORT;
  app.listen(port, '0.0.0.0', () => {
    logger.info(`API listening on port ${port}`, { redis: redisAvailable });
  });

  // Restore personal Telegram live sync listeners (MTProto) if previously enabled
  void restoreLiveSyncOnBoot().catch((error) => {
    logger.warn('Personal Telegram live sync restore skipped', {
      error: error instanceof Error ? error.message : String(error),
    });
  });

  // Prefer APP_URL; on Render fall back to RENDER_EXTERNAL_URL so webhooks still register
  const publicBase = [env.APP_URL, process.env.RENDER_EXTERNAL_URL]
    .map((u) => (u || '').replace(/\/$/, ''))
    .find((u) => u && !u.includes('localhost'));

  if (isTelegramConfigured() && publicBase) {
    try {
      const url = `${publicBase}${env.TELEGRAM_WEBHOOK_PATH}`;
      await setWebhook(url, env.TELEGRAM_WEBHOOK_SECRET);
      logger.info('Telegram webhook configured', { url });

      const docs = await KnowledgeDocument.countDocuments({ status: 'COMPLETED' });
      const chunks = await KnowledgeChunk.countDocuments();
      const startedMsg = `AI Telegram chatbot is live on Render!\n\nKnowledge: ${docs} docs, ${chunks} chunks\nSend /start or ask anything.`;
      for (const adminId of telegramAdminIds) {
        try {
          await sendMessage(adminId, startedMsg);
        } catch {
          /* ignore */
        }
      }
    } catch (error) {
      logger.warn('Failed to set Telegram webhook automatically', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

bootstrap().catch((error) => {
  logger.error('Failed to start server', {
    error: error instanceof Error ? error.message : String(error),
  });
  process.exit(1);
});
