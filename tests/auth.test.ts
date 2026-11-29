import { describe, expect, it, vi, beforeAll } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';

const mockUser = {
  _id: 'admin-1',
  email: 'admin@example.com',
  passwordHash: '',
  name: 'Admin',
  role: 'SUPER_ADMIN',
  isActive: true,
  save: vi.fn(async () => mockUser),
};

vi.mock('../src/models', async () => {
  return {
    AdminUser: {
      findOne: vi.fn(async ({ email }: { email: string }) =>
        email === mockUser.email ? mockUser : null
      ),
      findById: vi.fn(async (id: string) => (id === mockUser._id ? mockUser : null)),
    },
    AuditLog: { create: vi.fn() },
  };
});

vi.mock('../src/config/redis', () => ({
  redis: { on: vi.fn(), status: 'ready' },
  connectRedis: vi.fn(),
}));

process.env.JWT_SECRET = 'test-secret-key-minimum-16';
process.env.MONGODB_URI = 'mongodb://localhost:27017/telegram_chatbot_test';

describe('admin authentication', () => {
  beforeAll(async () => {
    mockUser.passwordHash = await bcrypt.hash('ChangeMe123!', 10);
  });

  it('logs in with valid credentials', async () => {
    const { createApp } = await import('../src/app');
    const app = createApp();
    const res = await request(app).post('/api/auth/login').send({
      email: 'admin@example.com',
      password: 'ChangeMe123!',
    });
    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
    expect(res.body.user.email).toBe('admin@example.com');
  });

  it('rejects invalid credentials', async () => {
    const { createApp } = await import('../src/app');
    const app = createApp();
    const res = await request(app).post('/api/auth/login').send({
      email: 'admin@example.com',
      password: 'wrong-password',
    });
    expect(res.status).toBe(401);
  });

  it('protects authenticated routes', async () => {
    const { createApp } = await import('../src/app');
    const app = createApp();
    const res = await request(app).get('/api/analytics/overview');
    expect(res.status).toBe(401);
  });
});
