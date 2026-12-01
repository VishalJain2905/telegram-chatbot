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
import {
  createClient,
  disconnectClient,
  registerClient,
  saveSession,
} from './clientManager';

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
  const phone = params.phone.trim();
  const apiId = Number(params.apiId);
  const apiHash = params.apiHash.trim();
  if (!apiId || !apiHash || !phone) {
    throw new Error('apiId, apiHash, and phone are required');
  }

  // Tear down any previous pending/connected account for this admin
  const existing = await PersonalTelegramAccount.findOne({ adminUserId: params.adminUserId });
  if (existing) {
    await disconnectClient(String(existing._id));
  }

  const client = await createClient({ apiId, apiHash });
  const sent = await client.invoke(
    new Api.auth.SendCode({
      phoneNumber: phone,
      apiId,
      apiHash,
      settings: new Api.CodeSettings({}),
    })
  );

  const phoneCodeHash =
    'phoneCodeHash' in sent ? String((sent as { phoneCodeHash: string }).phoneCodeHash) : '';
  if (!phoneCodeHash) throw new Error('Failed to start Telegram login');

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
