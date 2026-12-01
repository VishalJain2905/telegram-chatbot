import { TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions';
import { decrypt } from '../../utils/crypto';
import { logger } from '../../utils/logger';
import { PersonalTelegramAccount } from '../../models';

type LiveClient = {
  client: TelegramClient;
  accountId: string;
};

const clients = new Map<string, LiveClient>();

export function getLiveClient(accountId: string): TelegramClient | null {
  return clients.get(accountId)?.client || null;
}

export async function createClient(params: {
  apiId: number;
  apiHash: string;
  session?: string;
}): Promise<TelegramClient> {
  const session = new StringSession(params.session || '');
  const client = new TelegramClient(session, params.apiId, params.apiHash, {
    connectionRetries: 5,
    useWSS: true,
  });
  await client.connect();
  return client;
}

export async function getOrRestoreClient(accountId: string): Promise<TelegramClient> {
  const existing = clients.get(accountId);
  if (existing?.client.connected) return existing.client;

  const account = await PersonalTelegramAccount.findById(accountId);
  if (!account) throw new Error('Personal Telegram account not found');
  if (account.authStatus !== 'CONNECTED' || !account.sessionEnc) {
    throw new Error('Personal Telegram account is not connected');
  }

  const apiHash = decrypt(account.apiHashEnc);
  const session = decrypt(account.sessionEnc);
  const client = await createClient({
    apiId: account.apiId,
    apiHash,
    session,
  });

  if (!(await client.isUserAuthorized())) {
    account.authStatus = 'DISCONNECTED';
    account.lastError = 'Session expired or unauthorized';
    await account.save();
    throw new Error('Session expired — reconnect your personal Telegram account');
  }

  clients.set(accountId, { client, accountId });
  return client;
}

export async function saveSession(accountId: string, client: TelegramClient): Promise<void> {
  const raw = (client.session as StringSession).save();
  const session = typeof raw === 'string' ? raw : String(raw || '');
  const { encrypt } = await import('../../utils/crypto');
  await PersonalTelegramAccount.findByIdAndUpdate(accountId, {
    sessionEnc: encrypt(session),
  });
  clients.set(accountId, { client, accountId });
}

export async function disconnectClient(accountId: string): Promise<void> {
  const live = clients.get(accountId);
  if (!live) return;
  try {
    await live.client.disconnect();
  } catch (error) {
    logger.warn('Error disconnecting personal Telegram client', {
      accountId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  clients.delete(accountId);
}

export function registerClient(accountId: string, client: TelegramClient): void {
  clients.set(accountId, { client, accountId });
}
