import { createApp } from './app';
import { env, telegramAdminIds } from './config/env';
import { connectMongo } from './config/database';
import { connectRedis } from './config/redis';
import { logger } from './utils/logger';
import { ensureCollection } from './services/ai/vectors';
import { isTelegramConfigured, setWebhook, sendMessage } from './services/telegram/client';
import { seedDefaults } from './seed';
import { KnowledgeChunk, KnowledgeDocument } from './models';
import { startInlineWorkers } from './workers/startWorkers';

async function bootstrap() {
  await connectMongo();
  await connectRedis();
  await seedDefaults();
  await ensureCollection();

  if (process.env.RUN_WORKERS === 'true') {
    startInlineWorkers();
  }

  const app = createApp();
  const port = env.PORT;
  app.listen(port, '0.0.0.0', () => {
    logger.info(`API listening on port ${port}`);
  });

  if (isTelegramConfigured() && env.APP_URL && !env.APP_URL.includes('localhost')) {
    try {
      const url = `${env.APP_URL.replace(/\/$/, '')}${env.TELEGRAM_WEBHOOK_PATH}`;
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
