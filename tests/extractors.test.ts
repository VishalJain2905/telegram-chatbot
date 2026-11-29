import { describe, expect, it } from 'vitest';
import {
  extractText,
  parseChatHistoryExport,
  parseQaDataset,
  validateUpload,
} from '../src/services/ingestion/extractors';
import { ValidationError } from '../src/utils/errors';

describe('extractors', () => {
  it('validates allowed uploads', () => {
    expect(() => validateUpload('guide.pdf', 'application/pdf', 1024, 25)).not.toThrow();
  });

  it('rejects unsupported types', () => {
    expect(() => validateUpload('virus.exe', 'application/octet-stream', 1024, 25)).toThrow(
      ValidationError
    );
  });

  it('rejects oversized files', () => {
    expect(() =>
      validateUpload('big.pdf', 'application/pdf', 30 * 1024 * 1024, 25)
    ).toThrow(ValidationError);
  });

  it('extracts plain text', async () => {
    const text = await extractText(Buffer.from('Hello knowledge base'), 'note.txt');
    expect(text).toContain('Hello knowledge base');
  });

  it('parses whatsapp-like chat exports', () => {
    const raw = `[01/01/2024, 10:00:00] Alice: How much is shipping?
[01/01/2024, 10:01:00] Support: Shipping is free over $50.`;
    const parsed = parseChatHistoryExport(raw, 'whatsapp');
    expect(parsed).toContain('Alice');
    expect(parsed).toContain('Shipping is free');
  });

  it('parses QA datasets', () => {
    const raw = JSON.stringify([
      { question: 'Hours?', answer: '9am-5pm' },
      { q: 'Refund?', a: '30 days' },
    ]);
    const parsed = parseQaDataset(raw);
    expect(parsed).toContain('Q: Hours?');
    expect(parsed).toContain('A: 30 days');
  });
});
