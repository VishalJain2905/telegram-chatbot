import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { env } from './config/env';
import { errorHandler } from './middleware/errorHandler';
import authRoutes from './routes/auth';
import telegramRoutes from './routes/telegram';
import knowledgeRoutes from './routes/knowledge';
import chatRoutes from './routes/chats';
import analyticsRoutes from './routes/analytics';
import aiConfigRoutes from './routes/aiConfig';
import personalTelegramRoutes from './routes/personalTelegram';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  // Allow cross-origin browser clients (Vercel admin → Render API)
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    })
  );
  app.use(
    cors({
      origin: (origin, callback) => {
        // Non-browser clients (curl, Telegram, server-to-server)
        if (!origin) {
          callback(null, true);
          return;
        }
        const allowList = new Set([
          env.FRONTEND_URL,
          'https://telegram-chatbot-admin.vercel.app',
          'http://localhost:5173',
          'http://127.0.0.1:5173',
        ].filter(Boolean));
        if (allowList.has(origin)) {
          callback(null, true);
          return;
        }
        try {
          const host = new URL(origin).hostname;
          if (
            host.endsWith('.vercel.app') ||
            host.endsWith('.onrender.com') ||
            host === 'localhost' ||
            host === '127.0.0.1'
          ) {
            callback(null, true);
            return;
          }
        } catch {
          /* ignore */
        }
        // Don't throw — throwing surfaces as opaque "Failed to fetch" in browsers
        callback(null, false);
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization'],
    })
  );
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true }));

  app.use(
    rateLimit({
      windowMs: env.RATE_LIMIT_WINDOW_MS,
      max: env.RATE_LIMIT_MAX,
      standardHeaders: true,
      legacyHeaders: false,
      skip: (req) => req.path === '/health' || req.path.startsWith('/api/telegram/webhook'),
    })
  );

  app.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      service: 'telegram-chatbot-api',
    });
  });

  app.get('/ready', async (_req, res) => {
    try {
      const { mongoose } = await import('./config/database');
      if (mongoose.connection.readyState !== 1) {
        res.status(503).json({ status: 'not_ready' });
        return;
      }
      res.json({ status: 'ready' });
    } catch {
      res.status(503).json({ status: 'not_ready' });
    }
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/telegram', telegramRoutes);
  app.use('/api/knowledge', knowledgeRoutes);
  app.use('/api/chats', chatRoutes);
  app.use('/api/analytics', analyticsRoutes);
  app.use('/api/ai', aiConfigRoutes);
  app.use('/api/personal-telegram', personalTelegramRoutes);

  app.use(errorHandler);
  return app;
}
