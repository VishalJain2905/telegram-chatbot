import { Router } from 'express';
import { env } from '../config/env';
import { handleTelegramUpdate } from '../services/telegram/handler';
import { getWebhookInfo, isTelegramConfigured, setWebhook } from '../services/telegram/client';
import { requireAuth, requireRole } from '../middleware/auth';
import { logger } from '../utils/logger';

const router = Router();

router.post('/webhook', async (req, res) => {
  try {
    const secret = req.get('x-telegram-bot-api-secret-token');
    if (env.TELEGRAM_WEBHOOK_SECRET && secret !== env.TELEGRAM_WEBHOOK_SECRET) {
      res.status(401).json({ error: 'Invalid webhook secret' });
      return;
    }

    // Acknowledge immediately to avoid Telegram retries
    res.json({ ok: true });

    void handleTelegramUpdate(req.body).catch((error) => {
      logger.error('Webhook processing error', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  } catch (error) {
    logger.error('Webhook handler error', {
      error: error instanceof Error ? error.message : String(error),
    });
    if (!res.headersSent) res.status(500).json({ error: 'Webhook failed' });
  }
});

router.post('/setup-webhook', requireAuth, requireRole('SUPER_ADMIN', 'ADMIN'), async (req, res, next) => {
  try {
    if (!isTelegramConfigured()) {
      res.status(400).json({ error: 'TELEGRAM_BOT_TOKEN not configured' });
      return;
    }
    const publicBase = [env.APP_URL, process.env.RENDER_EXTERNAL_URL]
      .map((u) => (u || '').replace(/\/$/, ''))
      .find((u) => u && !u.includes('localhost'));
    if (!publicBase) {
      res.status(400).json({ error: 'APP_URL (or RENDER_EXTERNAL_URL) not configured' });
      return;
    }
    const url = `${publicBase}${env.TELEGRAM_WEBHOOK_PATH}`;
    const result = await setWebhook(url, env.TELEGRAM_WEBHOOK_SECRET);
    res.json({ success: true, url, result });
  } catch (error) {
    next(error);
  }
});

router.get('/webhook-info', requireAuth, async (_req, res, next) => {
  try {
    if (!isTelegramConfigured()) {
      res.json({ configured: false });
      return;
    }
    const info = await getWebhookInfo();
    res.json({ configured: true, info });
  } catch (error) {
    next(error);
  }
});

export default router;
