import { Router } from 'express';
import {
  Conversation,
  FaqStat,
  IngestionJob,
  KnowledgeDocument,
  Message,
  TelegramUser,
  UsageAnalytics,
} from '../models';
import { requireAuth } from '../middleware/auth';
import { countPoints } from '../services/ai/vectors';

const router = Router();
router.use(requireAuth);

router.get('/overview', async (_req, res, next) => {
  try {
    const [
      totalUsers,
      totalConversations,
      totalMessages,
      knowledgeDocs,
      failedJobs,
      unanswered,
      usage,
      vectorCount,
    ] = await Promise.all([
      TelegramUser.countDocuments(),
      Conversation.countDocuments(),
      Message.countDocuments(),
      KnowledgeDocument.countDocuments({ status: 'COMPLETED' }),
      IngestionJob.countDocuments({ status: 'FAILED' }),
      Message.countDocuments({ isUnanswered: true }),
      UsageAnalytics.find().sort({ date: -1 }).limit(30),
      countPoints().catch(() => 0),
    ]);

    const totals = usage.reduce(
      (acc, day) => {
        acc.promptTokens += day.promptTokens;
        acc.completionTokens += day.completionTokens;
        acc.estimatedCostUsd += day.estimatedCostUsd;
        acc.aiRequestCount += day.aiRequestCount;
        return acc;
      },
      { promptTokens: 0, completionTokens: 0, estimatedCostUsd: 0, aiRequestCount: 0 }
    );

    res.json({
      totalUsers,
      totalConversations,
      totalMessages,
      knowledgeDocs,
      knowledgeChunks: vectorCount,
      failedJobs,
      unanswered,
      aiUsage: totals,
      daily: usage.reverse().map((d) => d.toJSON()),
    });
  } catch (error) {
    next(error);
  }
});

router.get('/faqs', async (_req, res, next) => {
  try {
    const items = await FaqStat.find().sort({ count: -1 }).limit(30);
    res.json({ items: items.map((i) => i.toJSON()) });
  } catch (error) {
    next(error);
  }
});

router.get('/usage', async (_req, res, next) => {
  try {
    const items = await UsageAnalytics.find().sort({ date: -1 }).limit(90);
    res.json({ items: items.reverse().map((i) => i.toJSON()) });
  } catch (error) {
    next(error);
  }
});

export default router;
