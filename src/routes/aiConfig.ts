import { Router } from 'express';
import { z } from 'zod';
import { AIConfiguration } from '../models';
import { requireAuth, requireRole } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { audit } from '../middleware/audit';
import { NotFoundError } from '../utils/errors';
import { generateRagAnswer } from '../services/rag/rag';

const router = Router();
router.use(requireAuth);

router.get('/', async (_req, res, next) => {
  try {
    const items = await AIConfiguration.find().sort({ updatedAt: -1 });
    res.json({ items: items.map((i) => i.toJSON()) });
  } catch (error) {
    next(error);
  }
});

router.get('/active', async (_req, res, next) => {
  try {
    const config = await AIConfiguration.findOne({ isActive: true }).sort({ updatedAt: -1 });
    res.json(config ? config.toJSON() : null);
  } catch (error) {
    next(error);
  }
});

const configSchema = z.object({
  name: z.string().default('default'),
  model: z.string().min(1),
  systemInstructions: z.string().min(20),
  responseStyle: z.string().default('professional'),
  temperature: z.number().min(0).max(2).default(0.3),
  maxTokens: z.number().int().min(100).max(8000).default(2048),
  retrievalTopK: z.number().int().min(1).max(20).default(6),
  retrievalThreshold: z.number().min(0).max(1).default(0.35),
  fallbackResponse: z.string().min(10),
  language: z.string().default('en'),
  includeSources: z.boolean().default(true),
  maxContextTokens: z.number().int().min(1000).max(20000).default(6000),
  isActive: z.boolean().default(true),
});

router.put(
  '/',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('ai.update', 'AIConfiguration'),
  validate(configSchema),
  async (req, res, next) => {
    try {
      const body = req.body as z.infer<typeof configSchema>;
      if (body.isActive) {
        await AIConfiguration.updateMany({ isActive: true }, { $set: { isActive: false } });
      }

      const config = await AIConfiguration.findOneAndUpdate(
        { name: body.name },
        { $set: body },
        { upsert: true, new: true }
      );

      res.json(config.toJSON());
    } catch (error) {
      next(error);
    }
  }
);

router.get('/:id', async (req, res, next) => {
  try {
    const config = await AIConfiguration.findById(req.params.id);
    if (!config) throw new NotFoundError('Configuration not found');
    res.json(config.toJSON());
  } catch (error) {
    next(error);
  }
});

const playgroundSchema = z.object({
  question: z.string().min(2),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string(),
      })
    )
    .default([]),
});

router.post('/playground', validate(playgroundSchema), async (req, res, next) => {
  try {
    const body = req.body as z.infer<typeof playgroundSchema>;
    const result = await generateRagAnswer({
      question: body.question,
      history: body.history,
    });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

export default router;
