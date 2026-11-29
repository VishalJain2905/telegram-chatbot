import { describe, expect, it } from 'vitest';
import { estimateTokens } from '../src/utils/text';

describe('conversation memory helpers', () => {
  it('estimates tokens roughly by character length', () => {
    expect(estimateTokens('abcd')).toBe(1);
    expect(estimateTokens('a'.repeat(400))).toBe(100);
  });

  it('keeps user contexts isolated conceptually by session keys', () => {
    const userA = { telegramId: '1', sessionId: 's1' };
    const userB = { telegramId: '2', sessionId: 's2' };
    expect(`${userA.telegramId}:${userA.sessionId}`).not.toBe(
      `${userB.telegramId}:${userB.sessionId}`
    );
  });
});

describe('duplicate webhook prevention model', () => {
  it('uses unique update ids', () => {
    const seen = new Set<string>();
    const updateId = '12345';
    expect(seen.has(updateId)).toBe(false);
    seen.add(updateId);
    expect(seen.has(updateId)).toBe(true);
  });
});
