import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

vi.mock('../src/services/telegram/handler', () => ({
  handleTelegramUpdate: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../src/config/redis', () => ({
  redis: {
    incr: vi.fn(),
    expire: vi.fn(),
    get: vi.fn(),
    set: vi.fn(),
    del: vi.fn(),
    connect: vi.fn(),
    on: vi.fn(),
    status: 'ready',
  },
  connectRedis: vi.fn(),
}));

process.env.JWT_SECRET = 'test-secret-key-minimum-16';
process.env.MONGODB_URI = 'mongodb://localhost:27017/telegram_chatbot_test';
process.env.TELEGRAM_WEBHOOK_SECRET = 'test-secret';

describe('telegram webhook', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects invalid webhook secret', async () => {
    const { createApp } = await import('../src/app');
    const app = createApp();
    const res = await request(app)
      .post('/api/telegram/webhook')
      .set('x-telegram-bot-api-secret-token', 'wrong')
      .send({ update_id: 1 });
    expect(res.status).toBe(401);
  });

  it('accepts valid webhook and returns ok', async () => {
    const { createApp } = await import('../src/app');
    const { handleTelegramUpdate } = await import('../src/services/telegram/handler');
    const app = createApp();
    const res = await request(app)
      .post('/api/telegram/webhook')
      .set('x-telegram-bot-api-secret-token', 'test-secret')
      .send({
        update_id: 42,
        message: {
          message_id: 1,
          date: Date.now(),
          chat: { id: 1, type: 'private' },
          from: { id: 99, first_name: 'Test' },
          text: 'Hello',
        },
      });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(handleTelegramUpdate).toHaveBeenCalled();
  });

  it('health endpoint works', async () => {
    const { createApp } = await import('../src/app');
    const app = createApp();
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });
});
