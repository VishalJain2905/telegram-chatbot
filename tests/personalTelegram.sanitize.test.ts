import { describe, expect, it } from 'vitest';
import {
  formatMessagesForKnowledge,
  isUsefulMessage,
  sanitizePersonalMessage,
} from '../src/services/personalTelegram/sanitize';
import {
  normalizeApiHash,
  normalizeApiId,
  normalizePhone,
} from '../src/services/personalTelegram/auth';
import { humanReplyDelayMs } from '../src/services/personalTelegram/autoReply';

describe('personal telegram sanitize', () => {
  it('redacts emails, phones, and secrets', () => {
    const input =
      'Contact me at user@example.com or +1 555-123-4567 password: hunter2 sk-proj-ABCDEFGHIJKLMNOPQRSTUV';
    const out = sanitizePersonalMessage(input);
    expect(out).toContain('[email redacted]');
    expect(out).toContain('[phone redacted]');
    expect(out).toContain('[credential redacted]');
    expect(out).toContain('[secret redacted]');
    expect(out).not.toContain('user@example.com');
    expect(out).not.toContain('hunter2');
  });

  it('filters noise messages', () => {
    expect(isUsefulMessage('ok')).toBe(false);
    expect(isUsefulMessage('thanks')).toBe(false);
    expect(isUsefulMessage('We discussed the deployment plan for Render')).toBe(true);
  });

  it('scales human reply delay with message length and stays in range', () => {
    const short = humanReplyDelayMs(5, 20);
    const long = humanReplyDelayMs(200, 400);
    expect(short).toBeGreaterThanOrEqual(4000);
    expect(short).toBeLessThanOrEqual(18000);
    expect(long).toBeGreaterThanOrEqual(4000);
    expect(long).toBeLessThanOrEqual(18000);
    // Long messages should tend to wait at least as long on average floor of formula
    expect(long).toBeGreaterThanOrEqual(short - 9000); // allow jitter overlap
  });

  it('strips env-style prefixes and normalizes phone', () => {
    expect(normalizeApiHash('TELEGRAM_API_HASH=e528ccde056fffba2b8823bd693f8e03')).toBe(
      'e528ccde056fffba2b8823bd693f8e03'
    );
    expect(normalizeApiId('TELEGRAM_API_ID=25421290')).toBe(25421290);
    expect(normalizePhone('9993746976')).toBe('+919993746976');
    expect(normalizePhone('+919993746976')).toBe('+919993746976');
  });

  it('formats knowledge text with timestamps', () => {
    const text = formatMessagesForKnowledge({
      chatTitle: 'Project Team',
      chatType: 'GROUP',
      messages: [
        {
          messageDate: new Date('2024-01-01T10:00:00Z'),
          senderName: 'Ada',
          sanitizedText: 'Ship the RAG pipeline tomorrow morning.',
        },
        {
          messageDate: new Date('2024-01-01T10:01:00Z'),
          senderName: 'Bob',
          sanitizedText: 'ok',
        },
      ],
    });
    expect(text).toContain('Personal Telegram conversation: Project Team');
    expect(text).toContain('Ada: Ship the RAG pipeline tomorrow morning.');
    expect(text).not.toContain('Bob: ok');
  });
});
