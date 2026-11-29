import { env } from '../../config/env';
import { logger } from '../../utils/logger';
import { splitTelegramMessage } from '../../utils/text';

const API_BASE = 'https://api.telegram.org';

interface TelegramResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
  parameters?: { retry_after?: number };
}

async function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function telegramRequest<T>(
  method: string,
  body?: Record<string, unknown>,
  retries = 3
): Promise<T> {
  if (!env.TELEGRAM_BOT_TOKEN) {
    throw new Error('TELEGRAM_BOT_TOKEN is not configured');
  }

  for (let attempt = 0; attempt <= retries; attempt++) {
    const response = await fetch(`${API_BASE}/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });

    const data = (await response.json()) as TelegramResponse<T>;

    if (data.ok && data.result !== undefined) {
      return data.result;
    }

    if (data.error_code === 429 && data.parameters?.retry_after) {
      const wait = (data.parameters.retry_after + 1) * 1000;
      logger.warn('Telegram rate limited', { method, wait });
      await sleep(wait);
      continue;
    }

    if (attempt < retries && (data.error_code === 500 || data.error_code === 502)) {
      await sleep(1000 * (attempt + 1));
      continue;
    }

    throw new Error(data.description || `Telegram API error: ${method}`);
  }

  throw new Error(`Telegram API failed after retries: ${method}`);
}

export async function sendChatAction(chatId: number | string, action = 'typing') {
  try {
    await telegramRequest('sendChatAction', { chat_id: chatId, action });
  } catch (error) {
    logger.warn('Failed to send chat action', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function sendMessage(
  chatId: number | string,
  text: string,
  options?: { replyToMessageId?: number; parseMode?: string }
) {
  const parts = splitTelegramMessage(text);
  const results = [];

  for (const part of parts) {
    const result = await telegramRequest('sendMessage', {
      chat_id: chatId,
      text: part,
      reply_to_message_id: options?.replyToMessageId,
      parse_mode: options?.parseMode,
      disable_web_page_preview: true,
    });
    results.push(result);
  }

  return results;
}

export async function setWebhook(url: string, secretToken?: string) {
  return telegramRequest('setWebhook', {
    url,
    secret_token: secretToken || env.TELEGRAM_WEBHOOK_SECRET || undefined,
    allowed_updates: ['message', 'callback_query'],
    drop_pending_updates: false,
  });
}

export async function deleteWebhook() {
  return telegramRequest('deleteWebhook', { drop_pending_updates: false });
}

export async function getWebhookInfo() {
  return telegramRequest('getWebhookInfo');
}

export async function getFile(fileId: string): Promise<{ file_path?: string }> {
  return telegramRequest('getFile', { file_id: fileId });
}

export async function downloadTelegramFile(filePath: string): Promise<Buffer> {
  const url = `${API_BASE}/file/bot${env.TELEGRAM_BOT_TOKEN}/${filePath}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error('Failed to download Telegram file');
  const arrayBuffer = await response.arrayBuffer();
  return Buffer.from(arrayBuffer);
}

export function isTelegramConfigured(): boolean {
  return Boolean(env.TELEGRAM_BOT_TOKEN);
}
