import { Api } from 'telegram';
import { computeCheck } from 'telegram/Password';
import {
  PersonalTelegramAccount,
  PersonalTelegramChat,
  PersonalTelegramMessage,
  PersonalTelegramSyncJob,
  PersonalTelegramImportHistory,
} from '../../models';
import { encrypt, decrypt } from '../../utils/crypto';
import { logger } from '../../utils/logger';
import { AppError } from '../../utils/errors';
import {
  createClient,
  disconnectClient,
  registerClient,
  saveSession,
} from './clientManager';

/** Strip accidental `KEY=` prefixes pasted from .env files. */
export function normalizeApiHash(raw: string): string {
  let v = (raw || '').trim().replace(/^["']|["']$/g, '');
  v = v.replace(/^TELEGRAM_API_HASH\s*=\s*/i, '').trim();
  return v;
}

export function normalizeApiId(raw: string | number): number {
  let v = String(raw ?? '').trim().replace(/^["']|["']$/g, '');
  v = v.replace(/^TELEGRAM_API_ID\s*=\s*/i, '').trim();
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) {
    throw new AppError(400, 'Invalid API ID — paste only the number from my.telegram.org');
  }
  return n;
}

/** Normalize phone to E.164-ish form Telegram expects. */
export function normalizePhone(raw: string): string {
  let phone = (raw || '').trim().replace(/[\s()-]/g, '');
  if (!phone) throw new AppError(400, 'Phone number is required');
  if (!phone.startsWith('+')) {
    // Common India case: 10-digit mobile without country code
    if (/^[6-9]\d{9}$/.test(phone)) phone = `+91${phone}`;
    else phone = `+${phone.replace(/^\+/, '')}`;
  }
  if (!/^\+\d{8,15}$/.test(phone)) {
    throw new AppError(400, 'Phone must be international format, e.g. +919993746976');
  }
  return phone;
}

function publicAccount(doc: InstanceType<typeof PersonalTelegramAccount>) {
  return {
    id: String(doc._id),
    phone: doc.phone,
    authStatus: doc.authStatus,
    telegramUserId: doc.telegramUserId || null,
    username: doc.username || null,
    firstName: doc.firstName || null,
    lastName: doc.lastName || null,
    liveSyncEnabled: !!doc.liveSyncEnabled,
    autoReplyEnabled: !!doc.autoReplyEnabled,
    autoReplyScope: doc.autoReplyScope || 'private',
    lastSyncAt: doc.lastSyncAt || null,
    connectedAt: doc.connectedAt || null,
    lastError: doc.lastError || null,
    // Never expose apiHash, session, phoneCodeHash
  };
}

export async function getAccountStatus(adminUserId?: string) {
  const query = adminUserId ? { adminUserId } : {};
  const account = await PersonalTelegramAccount.findOne(query).sort({ updatedAt: -1 });
  if (!account) return { connected: false, account: null };
  return {
    connected: account.authStatus === 'CONNECTED',
    account: publicAccount(account),
  };
}

export async function startLogin(params: {
  adminUserId: string;
  apiId: number;
  apiHash: string;
  phone: string;
}) {
  const phone = normalizePhone(params.phone);
  const apiId = normalizeApiId(params.apiId);
  const apiHash = normalizeApiHash(params.apiHash);
  if (!apiHash || apiHash.length < 16) {
    throw new AppError(
      400,
      'Invalid API Hash — paste only the hash value (not TELEGRAM_API_HASH=...)'
    );
  }

  // Tear down any previous pending/connected account for this admin
  const existing = await PersonalTelegramAccount.findOne({ adminUserId: params.adminUserId });
  if (existing) {
    await disconnectClient(String(existing._id));
  }

  let client;
  try {
    client = await createClient({ apiId, apiHash });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    logger.warn('Personal Telegram client connect failed', { error: msg });
    throw new AppError(400, 'Could not connect to Telegram with these API credentials');
  }

  let sent;
  try {
    sent = await client.invoke(
      new Api.auth.SendCode({
        phoneNumber: phone,
        apiId,
        apiHash,
        settings: new Api.CodeSettings({}),
      })
    );
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const errCode =
      error && typeof error === 'object' && 'errorMessage' in error
        ? String((error as { errorMessage?: string }).errorMessage || '')
        : '';
    logger.warn('Personal Telegram SendCode failed', { error: msg, errCode });
    if (msg.includes('API_ID_INVALID') || errCode.includes('API_ID_INVALID')) {
      throw new AppError(
        400,
        'API_ID_INVALID — check api_id/api_hash from my.telegram.org (paste hash only, no TELEGRAM_API_HASH=)'
      );
    }
    if (msg.includes('PHONE_NUMBER_INVALID') || errCode.includes('PHONE_NUMBER_INVALID')) {
      throw new AppError(400, 'Invalid phone number — use international format like +919993746976');
    }
    throw new AppError(400, 'Failed to request OTP from Telegram');
  }

  const phoneCodeHash =
    'phoneCodeHash' in sent ? String((sent as { phoneCodeHash: string }).phoneCodeHash) : '';
  if (!phoneCodeHash) throw new AppError(400, 'Failed to start Telegram login');

  const account =
    existing ||
    new PersonalTelegramAccount({
      adminUserId: params.adminUserId,
      phone,
      apiId,
      apiHashEnc: encrypt(apiHash),
    });

  account.phone = phone;
  account.apiId = apiId;
  account.apiHashEnc = encrypt(apiHash);
  account.phoneCodeHashEnc = encrypt(phoneCodeHash);
  account.sessionEnc = encrypt(String((client.session as unknown as { save: () => string }).save() || ''));
  account.authStatus = 'PENDING_OTP';
  account.lastError = undefined;
  await account.save();

  registerClient(String(account._id), client);

  logger.info('Personal Telegram OTP requested', {
    accountId: String(account._id),
    phone: phone.replace(/\d(?=\d{4})/g, '*'),
  });

  return {
    accountId: String(account._id),
    authStatus: account.authStatus,
    message: 'OTP sent to Telegram. Enter the code to continue.',
  };
}

export async function verifyOtp(params: { accountId: string; code: string }) {
  const account = await PersonalTelegramAccount.findById(params.accountId);
  if (!account) throw new Error('Account not found');
  if (account.authStatus !== 'PENDING_OTP' && account.authStatus !== 'PENDING_2FA') {
    throw new Error('No pending OTP verification');
  }

  const code = params.code.trim().replace(/\s+/g, '');
  if (!code) throw new Error('OTP code is required');

  const apiHash = decrypt(account.apiHashEnc);
  const phoneCodeHash = decrypt(account.phoneCodeHashEnc);
  const session = account.sessionEnc ? decrypt(account.sessionEnc) : '';

  let client = (await import('./clientManager')).getLiveClient(params.accountId);
  if (!client) {
    client = await createClient({ apiId: account.apiId, apiHash, session });
    registerClient(params.accountId, client);
  }

  try {
    await client.invoke(
      new Api.auth.SignIn({
        phoneNumber: account.phone,
        phoneCodeHash,
        phoneCode: code,
      })
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const errCode =
      error && typeof error === 'object' && 'errorMessage' in error
        ? String((error as { errorMessage?: string }).errorMessage || '')
        : '';
    if (message.includes('SESSION_PASSWORD_NEEDED') || errCode.includes('SESSION_PASSWORD_NEEDED')) {
      account.authStatus = 'PENDING_2FA';
      account.phoneCodeHashEnc = '';
      await saveSession(params.accountId, client);
      await account.save();
      return {
        accountId: params.accountId,
        authStatus: 'PENDING_2FA' as const,
        requires2FA: true,
        message: 'Two-step verification required. Enter your Telegram cloud password.',
      };
    }
    account.authStatus = 'ERROR';
    account.lastError = 'OTP verification failed';
    await account.save();
    // Do not log OTP or full Telegram error text that might echo the code
    logger.warn('Personal Telegram OTP verification failed', { accountId: params.accountId });
    throw new Error('Invalid or expired OTP');
  }

  return finalizeConnected(params.accountId, client);
}

export async function verify2FA(params: { accountId: string; password: string }) {
  const account = await PersonalTelegramAccount.findById(params.accountId);
  if (!account) throw new Error('Account not found');
  if (account.authStatus !== 'PENDING_2FA') {
    throw new Error('No pending two-step verification');
  }
  if (!params.password) throw new Error('Password is required');

  let client = (await import('./clientManager')).getLiveClient(params.accountId);
  if (!client) {
    const apiHash = decrypt(account.apiHashEnc);
    const session = account.sessionEnc ? decrypt(account.sessionEnc) : '';
    client = await createClient({ apiId: account.apiId, apiHash, session });
    registerClient(params.accountId, client);
  }

  try {
    const pwd = await client.invoke(new Api.account.GetPassword());
    await client.invoke(
      new Api.auth.CheckPassword({
        password: await computeCheck(pwd, params.password),
      })
    );
  } catch {
    account.lastError = 'Two-step verification failed';
    await account.save();
    logger.warn('Personal Telegram 2FA failed', { accountId: params.accountId });
    throw new Error('Invalid two-step verification password');
  }

  return finalizeConnected(params.accountId, client);
}

async function finalizeConnected(accountId: string, client: import('telegram').TelegramClient) {
  const me = await client.getMe();
  const account = await PersonalTelegramAccount.findById(accountId);
  if (!account) throw new Error('Account not found');

  account.authStatus = 'CONNECTED';
  account.phoneCodeHashEnc = '';
  account.telegramUserId = String(me.id);
  account.username = 'username' in me ? (me.username as string) || undefined : undefined;
  account.firstName = 'firstName' in me ? (me.firstName as string) || undefined : undefined;
  account.lastName = 'lastName' in me ? (me.lastName as string) || undefined : undefined;
  account.connectedAt = new Date();
  account.disconnectedAt = undefined;
  account.lastError = undefined;
  await saveSession(accountId, client);
  await account.save();

  logger.info('Personal Telegram connected', {
    accountId,
    telegramUserId: account.telegramUserId,
  });

  return {
    accountId,
    authStatus: 'CONNECTED' as const,
    requires2FA: false,
    account: publicAccount(account),
    message: 'Personal Telegram account connected.',
  };
}

export async function disconnectAccount(accountId: string) {
  const account = await PersonalTelegramAccount.findById(accountId);
  if (!account) throw new Error('Account not found');

  try {
    const client = (await import('./clientManager')).getLiveClient(accountId);
    if (client) {
      try {
        await client.invoke(new Api.auth.LogOut());
      } catch {
        /* ignore logout errors */
      }
    }
  } finally {
    await disconnectClient(accountId);
  }

  account.authStatus = 'DISCONNECTED';
  account.sessionEnc = '';
  account.phoneCodeHashEnc = '';
  account.liveSyncEnabled = false;
  account.disconnectedAt = new Date();
  account.lastError = undefined;
  await account.save();

  return { success: true, account: publicAccount(account) };
}

/** Wipe imported personal Telegram data for an account (messages + optional knowledge docs left to caller). */
export async function wipeAccountLocalData(accountId: string) {
  await PersonalTelegramMessage.deleteMany({ accountId });
  await PersonalTelegramChat.deleteMany({ accountId });
  await PersonalTelegramSyncJob.deleteMany({ accountId });
  await PersonalTelegramImportHistory.deleteMany({ accountId });
}
