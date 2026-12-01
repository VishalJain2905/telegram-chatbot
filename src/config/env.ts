import dotenv from 'dotenv';
import { z } from 'zod';
import path from 'path';

// Load backend/.env only (frontend has its own env)
dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(3000),
  APP_URL: z.string().default('http://localhost:3000'),
  FRONTEND_URL: z.string().default('http://localhost:5173'),
  JWT_SECRET: z.string().min(16),
  JWT_EXPIRES_IN: z.string().default('7d'),
  ADMIN_DEFAULT_EMAIL: z.string().email().default('admin@example.com'),
  ADMIN_DEFAULT_PASSWORD: z.string().min(8).default('ChangeMe123!'),

  TELEGRAM_BOT_TOKEN: z.string().optional().default(''),
  TELEGRAM_ADMIN_IDS: z.string().optional().default(''),
  TELEGRAM_WEBHOOK_SECRET: z.string().optional().default(''),
  TELEGRAM_WEBHOOK_PATH: z.string().default('/api/telegram/webhook'),

  // Personal Telegram (MTProto / GramJS) — optional defaults; per-account credentials preferred
  TELEGRAM_API_ID: z.coerce.number().optional().default(0),
  TELEGRAM_API_HASH: z.string().optional().default(''),
  PERSONAL_TELEGRAM_SYNC_ENABLED: z
    .string()
    .optional()
    .default('false')
    .transform((v) => v === 'true' || v === '1'),

  OPENAI_API_KEY: z.string().optional().default(''),
  OPENAI_MODEL: z.string().default('gpt-4o-mini'),
  OPENAI_EMBEDDING_MODEL: z.string().default('text-embedding-3-small'),
  OPENAI_MAX_TOKENS: z.coerce.number().default(2048),

  MONGODB_URI: z.string().default('mongodb://localhost:27017/telegram_chatbot'),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  UPSTASH_REDIS_REST_URL: z.string().optional().default(''),
  UPSTASH_REDIS_REST_TOKEN: z.string().optional().default(''),

  CLOUDINARY_CLOUD_NAME: z.string().optional().default(''),
  CLOUDINARY_API_KEY: z.string().optional().default(''),
  CLOUDINARY_API_SECRET: z.string().optional().default(''),
  CLOUDINARY_FOLDER: z.string().default('telegram-chatbot'),

  CHUNK_SIZE: z.coerce.number().default(800),
  CHUNK_OVERLAP: z.coerce.number().default(150),
  RETRIEVAL_TOP_K: z.coerce.number().default(6),
  RETRIEVAL_SCORE_THRESHOLD: z.coerce.number().default(0.35),
  MAX_CONTEXT_TOKENS: z.coerce.number().default(6000),
  MAX_UPLOAD_SIZE_MB: z.coerce.number().default(25),

  RATE_LIMIT_WINDOW_MS: z.coerce.number().default(60000),
  RATE_LIMIT_MAX: z.coerce.number().default(100),
  TELEGRAM_RATE_LIMIT_PER_USER: z.coerce.number().default(20),

  LOG_LEVEL: z.string().default('info'),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('Invalid environment configuration');
  }
}

export const env = (parsed.success
  ? parsed.data
  : envSchema.parse({
      JWT_SECRET: 'test-secret-key-minimum-16',
      MONGODB_URI:
        process.env.MONGODB_URI || 'mongodb://localhost:27017/telegram_chatbot_test',
    })) as z.infer<typeof envSchema>;

export const telegramAdminIds = new Set(
  env.TELEGRAM_ADMIN_IDS.split(',')
    .map((id) => id.trim())
    .filter(Boolean)
);

export const isProduction = env.NODE_ENV === 'production';
