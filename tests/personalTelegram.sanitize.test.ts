import { describe, expect, it } from 'vitest';
import {
  formatMessagesForKnowledge,
  isUsefulMessage,
  sanitizePersonalMessage,
} from '../src/services/personalTelegram/sanitize';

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
