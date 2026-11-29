import Redis from 'ioredis';
import { env } from './env';
import { logger } from '../utils/logger';

export let redisAvailable = false;

const isTls = env.REDIS_URL.startsWith('rediss://');
const isLocalhost =
  env.REDIS_URL.includes('localhost') || env.REDIS_URL.includes('127.0.0.1');

export const redis = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: null,
  enableReadyCheck: true,
  lazyConnect: true,
  enableOfflineQueue: false,
  // Upstash / managed Redis over TLS
  ...(isTls ? { tls: { rejectUnauthorized: false } } : {}),
  retryStrategy(times) {
    if (times > 3) return null;
    return Math.min(times * 200, 1000);
  },
});

redis.on('error', (err) => {
  // Expected when Redis is missing on Render — do not treat as fatal
  if (!redisAvailable) {
    logger.warn('Redis error (non-fatal)', { error: err.message || String(err) });
    return;
  }
  logger.error('Redis error', { error: err.message || String(err) });
});

export async function connectRedis(): Promise<boolean> {
  if (env.NODE_ENV === 'production' && isLocalhost) {
    logger.warn(
      'REDIS_URL points to localhost on production. Set an Upstash/Render Redis URL (rediss://...). Continuing without Redis.'
    );
    redisAvailable = false;
    return false;
  }

  if (redis.status === 'ready') {
    redisAvailable = true;
    return true;
  }

  try {
    if (redis.status !== 'connecting') {
      await redis.connect();
    }
    await redis.ping();
    redisAvailable = true;
    logger.info('Redis connected', { tls: isTls });
    return true;
  } catch (error) {
    redisAvailable = false;
    logger.warn('Redis unavailable — bot will run with inline jobs (no queue)', {
      error: error instanceof Error ? error.message : String(error),
      hint: 'Create free Redis at https://upstash.com and set REDIS_URL=rediss://...',
    });
    try {
      redis.disconnect();
    } catch {
      /* ignore */
    }
    return false;
  }
}
