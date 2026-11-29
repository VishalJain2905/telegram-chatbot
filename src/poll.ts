import { connectMongo } from './config/database';
import { connectRedis } from './config/redis';
import { seedDefaults } from './seed';
import { logger } from './utils/logger';
import { startPolling } from './services/telegram/polling';
import { createApp } from './app';
import { env, telegramAdminIds } from './config/env';
import { sendMessage } from './services/telegram/client';
import { KnowledgeDocument, KnowledgeChunk } from './models';

async function main() {
  await connectMongo();
  await connectRedis();
  await seedDefaults();

  const app = createApp();
  app.listen(env.PORT, () => {
    logger.info(`API listening on port ${env.PORT}`);
  });

  const docs = await KnowledgeDocument.countDocuments({ status: 'COMPLETED' });
  const chunks = await KnowledgeChunk.countDocuments();
  const startedMsg =
    `AI Telegram chatbot started successfully!\n\nKnowledge ready: ${docs} docs, ${chunks} chunks\nSend /start or ask anything.`;

  for (const adminId of telegramAdminIds) {
    try {
      await sendMessage(adminId, startedMsg);
    } catch (error) {
      logger.warn('Failed to send startup message to admin', {
        adminId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  await startPolling();
}

main().catch((error) => {
  logger.error('Failed to start polling bot', {
    error: error instanceof Error ? error.message : String(error),
  });
  process.exit(1);
});
