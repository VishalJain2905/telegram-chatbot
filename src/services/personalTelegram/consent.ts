import { PersonalTelegramChat, PersonalTelegramConsent } from '../../models';

const DEFAULT_STATEMENT =
  'I confirm that all required participants have provided explicit, informed and ongoing consent for using selected Telegram conversations as AI knowledge. Content without permission will not be processed.';

export async function recordConsent(params: {
  accountId: string;
  adminUserId: string;
  chatIds: string[];
  statement?: string;
}) {
  if (!params.chatIds.length) throw new Error('Select at least one chat for consent');

  await PersonalTelegramChat.updateMany(
    { accountId: params.accountId, _id: { $in: params.chatIds } },
    { $set: { consentGranted: true, reviewApproved: true } }
  );

  const doc = await PersonalTelegramConsent.create({
    accountId: params.accountId,
    adminUserId: params.adminUserId,
    chatIds: params.chatIds,
    statement: params.statement || DEFAULT_STATEMENT,
    granted: true,
    grantedAt: new Date(),
  });

  return {
    id: String(doc._id),
    chatIds: params.chatIds,
    statement: doc.statement,
    grantedAt: doc.grantedAt,
  };
}

export async function revokeConsent(params: { accountId: string; chatIds: string[] }) {
  await PersonalTelegramChat.updateMany(
    { accountId: params.accountId, _id: { $in: params.chatIds } },
    { $set: { consentGranted: false } }
  );
  return { success: true };
}

export { DEFAULT_STATEMENT };
