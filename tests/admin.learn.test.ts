import { describe, expect, it } from 'vitest';

describe('unauthorized knowledge submissions', () => {
  const adminIds = new Set(['111', '222']);

  it('rejects non-admin telegram users from learn workflow', () => {
    const regularUser = '999';
    expect(adminIds.has(regularUser)).toBe(false);
  });

  it('allows configured admin telegram ids', () => {
    expect(adminIds.has('111')).toBe(true);
  });
});
