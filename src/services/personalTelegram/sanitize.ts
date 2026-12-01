/**
 * Strip sensitive patterns before indexing personal Telegram chats into RAG.
 * Never stores OTPs/passwords — those never reach this layer.
 */
const PATTERNS: Array<{ name: string; re: RegExp; replace: string }> = [
  { name: 'email', re: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, replace: '[email redacted]' },
  {
    name: 'phone',
    re: /(?:\+?\d{1,3}[\s-]?)?(?:\(?\d{2,4}\)?[\s-]?)?\d{3,4}[\s-]?\d{3,4}\b/g,
    replace: '[phone redacted]',
  },
  {
    name: 'card',
    re: /\b(?:\d[ -]*?){13,19}\b/g,
    replace: '[card redacted]',
  },
  {
    name: 'api_key',
    re: /\b(?:sk-|pk_|rk_|ghp_|xox[baprs]-|AIza)[A-Za-z0-9_\-]{16,}\b/g,
    replace: '[secret redacted]',
  },
  {
    name: 'jwt',
    re: /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
    replace: '[token redacted]',
  },
  {
    name: 'password_line',
    re: /(?:password|passwd|pwd|otp|2fa|verification code)\s*[:=]\s*\S+/gi,
    replace: '[credential redacted]',
  },
];

const NOISE = [
  /^ok\.?$/i,
  /^thanks?\.?$/i,
  /^thank you\.?$/i,
  /^\+$/,
  /^👍+$/,
  /^sticker$/i,
  /^\[?(photo|video|voice|audio|document|gif)\]?$/i,
];

export function sanitizePersonalMessage(text: string): string {
  let out = (text || '').replace(/\u0000/g, '').trim();
  if (!out) return '';
  for (const { re, replace } of PATTERNS) {
    out = out.replace(re, replace);
  }
  return out.replace(/[ \t]{2,}/g, ' ').trim();
}

export function isUsefulMessage(text: string): boolean {
  const t = (text || '').trim();
  if (t.length < 8) return false;
  if (NOISE.some((re) => re.test(t))) return false;
  if (/^\[.+ redacted\]$/i.test(t)) return false;
  return true;
}

export function formatMessagesForKnowledge(params: {
  chatTitle: string;
  chatType: string;
  messages: Array<{
    messageDate: Date;
    senderName?: string | null;
    sanitizedText?: string | null;
    text?: string | null;
  }>;
}): string {
  const lines = [
    `Personal Telegram conversation: ${params.chatTitle}`,
    `Type: ${params.chatType}`,
    '',
  ];
  for (const m of params.messages) {
    const body = (m.sanitizedText || m.text || '').trim();
    if (!isUsefulMessage(body)) continue;
    const when = m.messageDate.toISOString();
    const who = m.senderName || 'Unknown';
    lines.push(`[${when}] ${who}: ${body}`);
  }
  return lines.join('\n');
}
