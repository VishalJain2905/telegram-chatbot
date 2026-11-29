import { Redis } from '@upstash/redis';

/**
 * Upstash Redis REST client.
 * Credentials from UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN.
 */
export const redis = Redis.fromEnv();

export default redis;
