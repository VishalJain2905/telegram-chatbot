import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireRole } from '../middleware/auth';
import { audit } from '../middleware/audit';
import { validate } from '../middleware/validate';
import { AppError } from '../utils/errors';
import {
  disconnectAccount,
  getAccountStatus,
  startLogin,
  verify2FA,
  verifyOtp,
  wipeAccountLocalData,
} from '../services/personalTelegram/auth';
import {
  bulkSelectChats,
  listDialogs,
  refreshDialogs,
  updateChatSettings,
} from '../services/personalTelegram/dialogs';
import {
  cancelJob,
  createImportJob,
  listJobs,
  pauseJob,
  resumeJob,
} from '../services/personalTelegram/importMessages';
import {
  deleteChatKnowledge,
  indexChatToKnowledge,
  listIndexedChats,
} from '../services/personalTelegram/knowledgeIndexer';
import { startLiveSync, stopLiveSync, isListenerRunning } from '../services/personalTelegram/liveSync';
import { setAutoReply } from '../services/personalTelegram/autoReply';
import { previewChatMessages } from '../services/personalTelegram/preview';
import { DEFAULT_STATEMENT, recordConsent, revokeConsent } from '../services/personalTelegram/consent';
import { PersonalTelegramAccount, PersonalTelegramImportHistory } from '../models';
import { env } from '../config/env';

const router = Router();

router.use(requireAuth);

async function resolveAccountId(adminUserId: string, explicit?: string) {
  if (explicit) {
    const found = await PersonalTelegramAccount.findOne({ _id: explicit, adminUserId });
    if (!found) throw new AppError(404, 'Account not found');
    return String(found._id);
  }
  const account = await PersonalTelegramAccount.findOne({ adminUserId }).sort({ updatedAt: -1 });
  if (!account) throw new AppError(400, 'No personal Telegram account — connect first');
  return String(account._id);
}

router.get('/status', async (req, res, next) => {
  try {
    const status = await getAccountStatus(req.admin!.sub);
    res.json({
      ...status,
      credentialsHint: {
        needApiId: !env.TELEGRAM_API_ID,
        needApiHash: !env.TELEGRAM_API_HASH,
        docs: 'https://my.telegram.org/ — create an app to get api_id and api_hash',
      },
    });
  } catch (error) {
    next(error);
  }
});

router.post(
  '/connect/start',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('personal_telegram.connect_start', 'personal_telegram'),
  validate(
    z.object({
      apiId: z.coerce.number().int().positive(),
      apiHash: z.string().min(8),
      phone: z.string().min(6),
    })
  ),
  async (req, res, next) => {
    try {
      const result = await startLogin({
        adminUserId: req.admin!.sub,
        apiId: req.body.apiId,
        apiHash: req.body.apiHash,
        phone: req.body.phone,
      });
      res.json(result);
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  '/connect/verify-otp',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('personal_telegram.verify_otp', 'personal_telegram'),
  validate(
    z.object({
      accountId: z.string().min(1),
      code: z.string().min(2).max(12),
    })
  ),
  async (req, res, next) => {
    try {
      // OTP is used once and never persisted
      const result = await verifyOtp({
        accountId: req.body.accountId,
        code: req.body.code,
      });
      res.json(result);
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  '/connect/verify-2fa',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('personal_telegram.verify_2fa', 'personal_telegram'),
  validate(
    z.object({
      accountId: z.string().min(1),
      password: z.string().min(1),
    })
  ),
  async (req, res, next) => {
    try {
      // Password is used once and never persisted
      const result = await verify2FA({
        accountId: req.body.accountId,
        password: req.body.password,
      });
      res.json(result);
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  '/disconnect',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('personal_telegram.disconnect', 'personal_telegram'),
  async (req, res, next) => {
    try {
      await stopLiveSync(await resolveAccountId(req.admin!.sub, req.body?.accountId)).catch(
        () => undefined
      );
      const accountId = await resolveAccountId(req.admin!.sub, req.body?.accountId);
      const result = await disconnectAccount(accountId);
      res.json(result);
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  '/chats/refresh',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('personal_telegram.refresh_chats', 'personal_telegram'),
  async (req, res, next) => {
    try {
      const accountId = await resolveAccountId(req.admin!.sub, req.body?.accountId);
      const result = await refreshDialogs(accountId);
      res.json(result);
    } catch (error) {
      next(error);
    }
  }
);

router.get('/chats', requireRole('SUPER_ADMIN', 'ADMIN', 'VIEWER'), async (req, res, next) => {
  try {
    const accountId = await resolveAccountId(
      req.admin!.sub,
      typeof req.query.accountId === 'string' ? req.query.accountId : undefined
    );
    const result = await listDialogs(accountId, {
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      selectedOnly: req.query.selectedOnly === 'true',
      chatType: typeof req.query.chatType === 'string' ? req.query.chatType : undefined,
      importedOnly: req.query.importedOnly === 'true',
      notImportedOnly: req.query.notImportedOnly === 'true',
    });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

router.get(
  '/chats/:chatId/preview',
  requireRole('SUPER_ADMIN', 'ADMIN', 'VIEWER'),
  async (req, res, next) => {
    try {
      const accountId = await resolveAccountId(
        req.admin!.sub,
        typeof req.query.accountId === 'string' ? req.query.accountId : undefined
      );
      const result = await previewChatMessages({
        accountId,
        chatId: req.params.chatId,
        limit: req.query.limit ? Number(req.query.limit) : 40,
      });
      res.json(result);
    } catch (error) {
      next(error);
    }
  }
);

router.patch(
  '/chats/:chatId',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('personal_telegram.update_chat', 'personal_telegram_chat'),
  validate(
    z.object({
      isSelected: z.boolean().optional(),
      isExcluded: z.boolean().optional(),
      syncEnabled: z.boolean().optional(),
      autoReplyEnabled: z.boolean().optional(),
      reviewApproved: z.boolean().optional(),
      consentGranted: z.boolean().optional(),
      accountId: z.string().optional(),
    })
  ),
  async (req, res, next) => {
    try {
      const accountId = await resolveAccountId(req.admin!.sub, req.body.accountId);
      const result = await updateChatSettings(accountId, req.params.chatId, req.body);
      res.json(result);
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  '/consent',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('personal_telegram.consent', 'personal_telegram'),
  validate(
    z.object({
      chatIds: z.array(z.string()).min(1),
      statement: z.string().optional(),
      accountId: z.string().optional(),
    })
  ),
  async (req, res, next) => {
    try {
      const accountId = await resolveAccountId(req.admin!.sub, req.body.accountId);
      const result = await recordConsent({
        accountId,
        adminUserId: req.admin!.sub,
        chatIds: req.body.chatIds,
        statement: req.body.statement,
      });
      res.json({ ...result, defaultStatement: DEFAULT_STATEMENT });
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  '/consent/revoke',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('personal_telegram.consent_revoke', 'personal_telegram'),
  validate(
    z.object({
      chatIds: z.array(z.string()).min(1),
      accountId: z.string().optional(),
    })
  ),
  async (req, res, next) => {
    try {
      const accountId = await resolveAccountId(req.admin!.sub, req.body.accountId);
      res.json(await revokeConsent({ accountId, chatIds: req.body.chatIds }));
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  '/chats/bulk-select',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('personal_telegram.bulk_select', 'personal_telegram'),
  validate(
    z.object({
      chatIds: z.array(z.string()).min(1),
      selected: z.boolean(),
      accountId: z.string().optional(),
    })
  ),
  async (req, res, next) => {
    try {
      const accountId = await resolveAccountId(req.admin!.sub, req.body.accountId);
      const result = await bulkSelectChats(accountId, req.body.chatIds, req.body.selected);
      res.json(result);
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  '/import',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('personal_telegram.import', 'personal_telegram'),
  validate(
    z.object({
      accountId: z.string().optional(),
      chatIds: z.array(z.string()).optional(),
      dateFrom: z.string().optional(),
      dateTo: z.string().optional(),
      autoIndex: z.boolean().optional(),
      consentAccepted: z.boolean().optional(),
    })
  ),
  async (req, res, next) => {
    try {
      if (!req.body.consentAccepted) {
        throw new AppError(
          400,
          'Confirm consent before starting AI knowledge processing'
        );
      }
      const accountId = await resolveAccountId(req.admin!.sub, req.body.accountId);
      const result = await createImportJob({
        accountId,
        chatIds: req.body.chatIds,
        dateFrom: req.body.dateFrom,
        dateTo: req.body.dateTo,
        autoIndex: req.body.autoIndex ?? true,
        requireConsent: true,
      });
      res.status(202).json(result);
    } catch (error) {
      next(error);
    }
  }
);

router.get('/jobs', requireRole('SUPER_ADMIN', 'ADMIN', 'VIEWER'), async (req, res, next) => {
  try {
    const accountId = await resolveAccountId(
      req.admin!.sub,
      typeof req.query.accountId === 'string' ? req.query.accountId : undefined
    );
    res.json(await listJobs(accountId));
  } catch (error) {
    next(error);
  }
});

router.post(
  '/jobs/:jobId/pause',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('personal_telegram.pause_job', 'personal_telegram_job'),
  async (req, res, next) => {
    try {
      res.json(await pauseJob(req.params.jobId));
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  '/jobs/:jobId/resume',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('personal_telegram.resume_job', 'personal_telegram_job'),
  async (req, res, next) => {
    try {
      res.json(await resumeJob(req.params.jobId));
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  '/jobs/:jobId/cancel',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('personal_telegram.cancel_job', 'personal_telegram_job'),
  async (req, res, next) => {
    try {
      res.json(await cancelJob(req.params.jobId));
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  '/sync/start',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('personal_telegram.sync_start', 'personal_telegram'),
  async (req, res, next) => {
    try {
      const accountId = await resolveAccountId(req.admin!.sub, req.body?.accountId);
      res.json(await startLiveSync(accountId));
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  '/sync/stop',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('personal_telegram.sync_stop', 'personal_telegram'),
  async (req, res, next) => {
    try {
      const accountId = await resolveAccountId(req.admin!.sub, req.body?.accountId);
      res.json(await stopLiveSync(accountId));
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  '/auto-reply',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('personal_telegram.auto_reply', 'personal_telegram'),
  validate(
    z.object({
      enabled: z.boolean(),
      scope: z.enum(['private', 'selected', 'all_incoming']).optional(),
      accountId: z.string().optional(),
    })
  ),
  async (req, res, next) => {
    try {
      const accountId = await resolveAccountId(req.admin!.sub, req.body.accountId);
      const settings = await setAutoReply({
        accountId,
        enabled: req.body.enabled,
        scope: req.body.scope,
      });

      if (req.body.enabled) {
        const listener = await startLiveSync(accountId);
        res.json({
          ...settings,
          listenerRunning: true,
          listener,
          message:
            'AI auto-reply ON. Incoming personal chats get RAG answers from this account (scope: ' +
            (settings.autoReplyScope || 'private') +
            ').',
        });
        return;
      }

      res.json({
        ...settings,
        listenerRunning: isListenerRunning(accountId),
        message: 'AI auto-reply OFF (listener may still run for knowledge sync).',
      });
    } catch (error) {
      next(error);
    }
  }
);

router.get('/knowledge', requireRole('SUPER_ADMIN', 'ADMIN', 'VIEWER'), async (req, res, next) => {
  try {
    const accountId = await resolveAccountId(
      req.admin!.sub,
      typeof req.query.accountId === 'string' ? req.query.accountId : undefined
    );
    res.json(await listIndexedChats(accountId));
  } catch (error) {
    next(error);
  }
});

router.post(
  '/knowledge/index',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('personal_telegram.index', 'personal_telegram'),
  validate(
    z.object({
      chatIds: z.array(z.string()).min(1),
      force: z.boolean().optional(),
      accountId: z.string().optional(),
    })
  ),
  async (req, res, next) => {
    try {
      const accountId = await resolveAccountId(req.admin!.sub, req.body.accountId);
      const results = [];
      for (const chatId of req.body.chatIds) {
        // Approve then index
        await updateChatSettings(accountId, chatId, { reviewApproved: true });
        results.push(await indexChatToKnowledge(chatId, { force: !!req.body.force }));
      }
      res.json({ items: results });
    } catch (error) {
      next(error);
    }
  }
);

router.delete(
  '/knowledge/:chatId',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('personal_telegram.delete_knowledge', 'personal_telegram'),
  async (req, res, next) => {
    try {
      res.json(await deleteChatKnowledge(req.params.chatId));
    } catch (error) {
      next(error);
    }
  }
);

router.get('/import-history', requireRole('SUPER_ADMIN', 'ADMIN', 'VIEWER'), async (req, res, next) => {
  try {
    const accountId = await resolveAccountId(
      req.admin!.sub,
      typeof req.query.accountId === 'string' ? req.query.accountId : undefined
    );
    const items = await PersonalTelegramImportHistory.find({ accountId })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    res.json({
      items: items.map((i) => ({
        id: String(i._id),
        chatId: i.chatId ? String(i.chatId) : null,
        jobId: i.jobId ? String(i.jobId) : null,
        messagesImported: i.messagesImported,
        messagesSkipped: i.messagesSkipped,
        status: i.status,
        errorMessage: i.errorMessage,
        createdAt: (i as { createdAt?: Date }).createdAt,
      })),
    });
  } catch (error) {
    next(error);
  }
});

router.post(
  '/data/wipe',
  requireRole('SUPER_ADMIN'),
  audit('personal_telegram.wipe', 'personal_telegram'),
  async (req, res, next) => {
    try {
      const accountId = await resolveAccountId(req.admin!.sub, req.body?.accountId);
      await stopLiveSync(accountId).catch(() => undefined);
      const knowledge = await listIndexedChats(accountId);
      for (const item of knowledge.items) {
        if (item.chatId) await deleteChatKnowledge(item.chatId).catch(() => undefined);
      }
      await wipeAccountLocalData(accountId);
      res.json({ success: true });
    } catch (error) {
      next(error);
    }
  }
);

export default router;
