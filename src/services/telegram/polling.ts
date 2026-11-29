import { env } from '../../config/env';
import { logger } from '../../utils/logger';
import { deleteWebhook, telegramRequest } from './client';
import { handleTelegramUpdate } from './handler';

interface TelegramUpdate {
  update_id: number;
  message?: unknown;
}

export async function startPolling(): Promise<void> {
  if (!env.TELEGRAM_BOT_TOKEN) {
    throw new Error('TELEGRAM_BOT_TOKEN is required for polling');
  }

  await deleteWebhook();
  logger.info('Telegram webhook deleted; starting long polling');

  let offset = 0;

  for (;;) {
    try {
      const updates = await telegramRequest<TelegramUpdate[]>('getUpdates', {
        offset,
        timeout: 30,
        allowed_updates: ['message'],
      });

      for (const update of updates) {
        offset = update.update_id + 1;
        try {
          await handleTelegramUpdate(update as Parameters<typeof handleTelegramUpdate>[0]);
        } catch (error) {
          logger.error('Failed to process polled update', {
            updateId: update.update_id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    } catch (error) {
      logger.error('Polling error', {
        error: error instanceof Error ? error.message : String(error),
      });
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
}
