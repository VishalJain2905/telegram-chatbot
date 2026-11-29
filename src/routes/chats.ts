import { Router } from 'express';
import { z } from 'zod';
import { Types } from 'mongoose';
import { Conversation, Message, TelegramUser, UserFeedback } from '../models';
import { requireAuth, requireRole } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { NotFoundError } from '../utils/errors';

const router = Router();
router.use(requireAuth);

router.get('/users', async (req, res, next) => {
  try {
    const search = String(req.query.search || '').trim();
    const where = search
      ? {
          $or: [
            { username: { $regex: search, $options: 'i' } },
            { firstName: { $regex: search, $options: 'i' } },
            { lastName: { $regex: search, $options: 'i' } },
            { telegramId: { $regex: search } },
          ],
        }
      : {};

    const items = await TelegramUser.find(where).sort({ updatedAt: -1 }).limit(100);
    const withCounts = await Promise.all(
      items.map(async (user) => ({
        ...user.toJSON(),
        _count: {
          conversations: await Conversation.countDocuments({ telegramUserId: user._id }),
        },
      }))
    );
    res.json({ items: withCounts });
  } catch (error) {
    next(error);
  }
});

router.get('/conversations', async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Number(req.query.limit) || 20);
    const userId = req.query.userId ? String(req.query.userId) : undefined;
    const where = userId ? { telegramUserId: new Types.ObjectId(userId) } : {};

    const [items, total] = await Promise.all([
      Conversation.find(where)
        .sort({ lastMessageAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate('telegramUserId'),
      Conversation.countDocuments(where),
    ]);

    const enriched = await Promise.all(
      items.map(async (c) => {
        const last = await Message.find({ conversationId: c._id })
          .sort({ createdAt: -1 })
          .limit(1);
        const telegramUser = c.telegramUserId as unknown as {
          toJSON?: () => unknown;
          _id?: unknown;
        };
        return {
          ...c.toJSON(),
          telegramUser:
            telegramUser && typeof telegramUser.toJSON === 'function'
              ? telegramUser.toJSON()
              : { id: String(c.telegramUserId) },
          messages: last.map((m) => ({ content: m.content, role: m.role })),
        };
      })
    );

    res.json({ items: enriched, total, page, limit });
  } catch (error) {
    next(error);
  }
});

router.get('/conversations/:id', async (req, res, next) => {
  try {
    const conversation = await Conversation.findById(req.params.id).populate('telegramUserId');
    if (!conversation) throw new NotFoundError('Conversation not found');
    const messages = await Message.find({ conversationId: conversation._id }).sort({
      createdAt: 1,
    });
    const feedback = await UserFeedback.find({ conversationId: conversation._id });
    const telegramUser = conversation.telegramUserId as unknown as { toJSON?: () => unknown };

    res.json({
      ...conversation.toJSON(),
      telegramUser:
        telegramUser && typeof telegramUser.toJSON === 'function'
          ? telegramUser.toJSON()
          : { id: String(conversation.telegramUserId) },
      messages: messages.map((m) => m.toJSON()),
      feedback: feedback.map((f) => f.toJSON()),
    });
  } catch (error) {
    next(error);
  }
});

router.get('/unanswered', async (_req, res, next) => {
  try {
    const items = await Message.find({ isUnanswered: true, role: 'ASSISTANT' })
      .sort({ createdAt: -1 })
      .limit(50)
      .populate({
        path: 'conversationId',
        populate: { path: 'telegramUserId' },
      });

    res.json({
      items: items.map((m) => {
        const conversation = m.conversationId as unknown as {
          toJSON?: () => Record<string, unknown>;
          telegramUserId?: { toJSON?: () => unknown };
        };
        return {
          ...m.toJSON(),
          conversation: conversation?.toJSON
            ? {
                ...conversation.toJSON(),
                telegramUser: conversation.telegramUserId?.toJSON?.() || null,
              }
            : null,
        };
      }),
    });
  } catch (error) {
    next(error);
  }
});

const feedbackSchema = z.object({
  conversationId: z.string().optional(),
  messageId: z.string().optional(),
  rating: z.number().int().min(1).max(5).optional(),
  comment: z.string().optional(),
  isHelpful: z.boolean().optional(),
});

router.post('/feedback', validate(feedbackSchema), async (req, res, next) => {
  try {
    const body = req.body as z.infer<typeof feedbackSchema>;
    const feedback = await UserFeedback.create({
      ...body,
      adminUserId: req.admin!.sub,
    });
    res.status(201).json(feedback.toJSON());
  } catch (error) {
    next(error);
  }
});

router.patch('/users/:id/block', requireRole('SUPER_ADMIN', 'ADMIN'), async (req, res, next) => {
  try {
    const user = await TelegramUser.findByIdAndUpdate(
      req.params.id,
      { isBlocked: Boolean(req.body.blocked) },
      { new: true }
    );
    res.json(user?.toJSON());
  } catch (error) {
    next(error);
  }
});

export default router;
