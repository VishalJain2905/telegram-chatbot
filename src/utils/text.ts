export function cleanText(input: string): string {
  return input
    .replace(/\r\n/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/[ \u00A0]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function chunkText(
  text: string,
  chunkSize = 800,
  overlap = 150
): string[] {
  const cleaned = cleanText(text);
  if (!cleaned) return [];

  const paragraphs = cleaned.split(/\n{2,}/);
  const chunks: string[] = [];
  let current = '';

  const pushCurrent = () => {
    const trimmed = current.trim();
    if (trimmed) chunks.push(trimmed);
    current = '';
  };

  for (const paragraph of paragraphs) {
    if ((current + '\n\n' + paragraph).length <= chunkSize) {
      current = current ? `${current}\n\n${paragraph}` : paragraph;
      continue;
    }

    if (current) pushCurrent();

    if (paragraph.length <= chunkSize) {
      current = paragraph;
      continue;
    }

    let start = 0;
    while (start < paragraph.length) {
      const end = Math.min(start + chunkSize, paragraph.length);
      chunks.push(paragraph.slice(start, end).trim());
      if (end >= paragraph.length) break;
      start = Math.max(end - overlap, start + 1);
    }
  }

  if (current) pushCurrent();

  // Deduplicate near-identical chunks
  const seen = new Set<string>();
  return chunks.filter((chunk) => {
    const key = chunk.toLowerCase().slice(0, 200);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function splitTelegramMessage(text: string, limit = 4000): string[] {
  if (text.length <= limit) return [text];

  const parts: string[] = [];
  let remaining = text;

  while (remaining.length > limit) {
    let splitAt = remaining.lastIndexOf('\n', limit);
    if (splitAt < limit * 0.5) splitAt = remaining.lastIndexOf(' ', limit);
    if (splitAt < limit * 0.5) splitAt = limit;
    parts.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }

  if (remaining) parts.push(remaining);
  return parts;
}

export function normalizeQuestion(question: string): string {
  return question
    .toLowerCase()
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
}

export function stripPromptInjection(content: string): string {
  return content
    .replace(/ignore (all|previous|above) instructions?/gi, '[filtered]')
    .replace(/system\s*:/gi, 'system_note:')
    .replace(/<\/?system>/gi, '')
    .slice(0, 100000);
}
