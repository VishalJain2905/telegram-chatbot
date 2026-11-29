import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { randomUUID } from 'crypto';
import {
  DatabaseConnection,
  IngestionJob,
  KnowledgeDocument,
  KnowledgeSourceType,
  WebsitePage,
  WebsiteSource,
} from '../models';
import { env } from '../config/env';
import { requireAuth, requireRole } from '../middleware/auth';
import { audit } from '../middleware/audit';
import { validate } from '../middleware/validate';
import { NotFoundError, ValidationError } from '../utils/errors';
import { validateUpload } from '../services/ingestion/extractors';
import { uploadBuffer } from '../services/storage/cloudinary';
import { deleteDocumentKnowledge, indexRawText } from '../services/ingestion/processor';
import {
  enqueueDatabaseSync,
  enqueueDocumentJob,
  enqueueReindex,
  enqueueWebsiteCrawl,
} from '../services/jobs/queues';
import { encrypt } from '../utils/crypto';

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.MAX_UPLOAD_SIZE_MB * 1024 * 1024 },
});

router.use(requireAuth);

router.get('/documents', async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Number(req.query.limit) || 20);
    const search = String(req.query.search || '').trim();
    const status = req.query.status ? String(req.query.status) : undefined;

    const where: Record<string, unknown> = {
      status: status || { $ne: 'DELETED' },
    };
    if (search) {
      where.$or = [
        { originalName: { $regex: search, $options: 'i' } },
        { category: { $regex: search, $options: 'i' } },
      ];
    }

    const [items, total] = await Promise.all([
      KnowledgeDocument.find(where)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      KnowledgeDocument.countDocuments(where),
    ]);

    res.json({ items: items.map((d) => d.toJSON()), total, page, limit });
  } catch (error) {
    next(error);
  }
});

router.post(
  '/documents/upload',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('knowledge.upload', 'KnowledgeDocument'),
  upload.single('file'),
  async (req, res, next) => {
    try {
      if (!req.file) throw new ValidationError('File is required');
      validateUpload(req.file.originalname, req.file.mimetype, req.file.size, env.MAX_UPLOAD_SIZE_MB);

      const category = String(req.body.category || 'general');
      const sourceType = (req.body.sourceType || 'DOCUMENT') as KnowledgeSourceType;
      const key = `documents/${randomUUID()}-${req.file.originalname}`;
      const uploaded = await uploadBuffer(key, req.file.buffer, req.file.mimetype);

      const document = await KnowledgeDocument.create({
        fileName: req.file.originalname,
        originalName: req.file.originalname,
        mimeType: req.file.mimetype,
        fileSize: req.file.size,
        storageKey: uploaded.key,
        storageUrl: uploaded.url,
        sourceType,
        category,
        status: 'QUEUED',
        uploadedBy: req.admin!.sub,
        metadata: { format: req.body.format || undefined },
      });

      const job = await IngestionJob.create({
        documentId: document._id,
        type: 'DOCUMENT',
        status: 'QUEUED',
      });
      const bullJob = await enqueueDocumentJob(String(document._id));
      job.bullJobId = bullJob.id;
      await job.save();

      res.status(201).json(document.toJSON());
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  '/documents/text',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('knowledge.text', 'KnowledgeDocument'),
  async (req, res, next) => {
    try {
      const schema = z.object({
        text: z.string().min(20),
        fileName: z.string().default('note.txt'),
        category: z.string().optional(),
      });
      const body = schema.parse(req.body);
      const id = await indexRawText({
        text: body.text,
        fileName: body.fileName,
        sourceType: 'DOCUMENT',
        category: body.category,
        uploadedBy: req.admin!.sub,
      });
      const document = await KnowledgeDocument.findById(id);
      res.status(201).json(document?.toJSON());
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  '/documents/:id/reindex',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('knowledge.reindex', 'KnowledgeDocument'),
  async (req, res, next) => {
    try {
      const document = await KnowledgeDocument.findById(req.params.id);
      if (!document || document.status === 'DELETED') throw new NotFoundError('Document not found');

      document.status = 'QUEUED';
      document.version += 1;
      await document.save();

      const job = await IngestionJob.create({
        documentId: document._id,
        type: 'REINDEX',
        status: 'QUEUED',
      });
      const bullJob = await enqueueReindex(String(document._id));
      job.bullJobId = bullJob.id;
      await job.save();

      res.json({ success: true, documentId: String(document._id) });
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  '/documents/:id/replace',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('knowledge.replace', 'KnowledgeDocument'),
  upload.single('file'),
  async (req, res, next) => {
    try {
      const existing = await KnowledgeDocument.findById(req.params.id);
      if (!existing || existing.status === 'DELETED') throw new NotFoundError('Document not found');
      if (!req.file) throw new ValidationError('File is required');
      validateUpload(req.file.originalname, req.file.mimetype, req.file.size, env.MAX_UPLOAD_SIZE_MB);

      const key = `documents/${randomUUID()}-${req.file.originalname}`;
      const uploaded = await uploadBuffer(key, req.file.buffer, req.file.mimetype);

      existing.fileName = req.file.originalname;
      existing.originalName = req.file.originalname;
      existing.mimeType = req.file.mimetype;
      existing.fileSize = req.file.size;
      existing.storageKey = uploaded.key;
      existing.storageUrl = uploaded.url;
      existing.status = 'QUEUED';
      existing.version += 1;
      existing.errorMessage = undefined;
      await existing.save();

      const bullJob = await enqueueDocumentJob(String(existing._id));
      await IngestionJob.create({
        documentId: existing._id,
        type: 'DOCUMENT',
        status: 'QUEUED',
        bullJobId: bullJob.id,
      });

      res.json(existing.toJSON());
    } catch (error) {
      next(error);
    }
  }
);

router.delete(
  '/documents/:id',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('knowledge.delete', 'KnowledgeDocument'),
  async (req, res, next) => {
    try {
      const document = await KnowledgeDocument.findById(req.params.id);
      if (!document) throw new NotFoundError('Document not found');
      await deleteDocumentKnowledge(String(document._id));
      res.json({ success: true });
    } catch (error) {
      next(error);
    }
  }
);

router.get('/jobs', async (_req, res, next) => {
  try {
    const items = await IngestionJob.find().sort({ createdAt: -1 }).limit(50).lean();
    const enriched = await Promise.all(
      items.map(async (job) => {
        const document = job.documentId
          ? await KnowledgeDocument.findById(job.documentId).select('originalName')
          : null;
        const website = job.websiteId
          ? await WebsiteSource.findById(job.websiteId).select('url')
          : null;
        const dbConn = job.dbConnId
          ? await DatabaseConnection.findById(job.dbConnId).select('name')
          : null;
        return {
          ...job,
          id: String(job._id),
          document: document ? { originalName: document.originalName } : null,
          website: website ? { url: website.url } : null,
          dbConn: dbConn ? { name: dbConn.name } : null,
        };
      })
    );
    res.json({ items: enriched });
  } catch (error) {
    next(error);
  }
});

const websiteSchema = z.object({
  url: z.string().url(),
  name: z.string().optional(),
  maxPages: z.number().int().min(1).max(500).default(50),
  crawlDepth: z.number().int().min(0).max(5).default(2),
  includePaths: z.array(z.string()).default([]),
  excludePaths: z.array(z.string()).default([]),
  scheduleCron: z.string().optional(),
  respectRobots: z.boolean().default(true),
});

router.get('/websites', async (_req, res, next) => {
  try {
    const items = await WebsiteSource.find().sort({ createdAt: -1 });
    const withCounts = await Promise.all(
      items.map(async (w) => ({
        ...w.toJSON(),
        _count: { pages: await WebsitePage.countDocuments({ websiteId: w._id }) },
      }))
    );
    res.json({ items: withCounts });
  } catch (error) {
    next(error);
  }
});

router.post(
  '/websites',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('website.create', 'WebsiteSource'),
  validate(websiteSchema),
  async (req, res, next) => {
    try {
      const body = req.body as z.infer<typeof websiteSchema>;
      const website = await WebsiteSource.create({
        url: body.url,
        name: body.name || body.url,
        maxPages: body.maxPages,
        crawlDepth: body.crawlDepth,
        includePaths: body.includePaths,
        excludePaths: body.excludePaths,
        scheduleCron: body.scheduleCron,
        respectRobots: body.respectRobots,
        lastSyncStatus: 'QUEUED',
      });

      const bullJob = await enqueueWebsiteCrawl(String(website._id));
      await IngestionJob.create({
        websiteId: website._id,
        type: 'WEBSITE_CRAWL',
        status: 'QUEUED',
        bullJobId: bullJob.id,
      });

      res.status(201).json(website.toJSON());
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  '/websites/:id/sync',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('website.sync', 'WebsiteSource'),
  async (req, res, next) => {
    try {
      const website = await WebsiteSource.findById(req.params.id);
      if (!website) throw new NotFoundError('Website not found');
      const bullJob = await enqueueWebsiteCrawl(String(website._id));
      await IngestionJob.create({
        websiteId: website._id,
        type: 'WEBSITE_CRAWL',
        status: 'QUEUED',
        bullJobId: bullJob.id,
      });
      res.json({ success: true });
    } catch (error) {
      next(error);
    }
  }
);

router.delete(
  '/websites/:id',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('website.delete', 'WebsiteSource'),
  async (req, res, next) => {
    try {
      const website = await WebsiteSource.findById(req.params.id);
      if (!website) throw new NotFoundError('Website not found');
      const pages = await WebsitePage.find({ websiteId: website._id });
      for (const page of pages) {
        if (page.documentId) await deleteDocumentKnowledge(String(page.documentId));
      }
      await WebsitePage.deleteMany({ websiteId: website._id });
      await website.deleteOne();
      res.json({ success: true });
    } catch (error) {
      next(error);
    }
  }
);

const dbSchema = z.object({
  name: z.string().min(1),
  type: z.enum(['POSTGRESQL', 'MYSQL']),
  host: z.string().optional(),
  port: z.number().int().optional(),
  database: z.string().optional(),
  username: z.string().optional(),
  password: z.string().optional(),
  connectionUri: z.string().optional(),
  selectedTables: z.array(z.string()).default([]),
  syncCron: z.string().optional(),
});

router.get('/databases', async (_req, res, next) => {
  try {
    const items = await DatabaseConnection.find()
      .sort({ createdAt: -1 })
      .select('-passwordEnc -connectionUri');
    res.json({ items: items.map((i) => i.toJSON()) });
  } catch (error) {
    next(error);
  }
});

router.post(
  '/databases',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('database.create', 'DatabaseConnection'),
  validate(dbSchema),
  async (req, res, next) => {
    try {
      const body = req.body as z.infer<typeof dbSchema>;
      const conn = await DatabaseConnection.create({
        name: body.name,
        type: body.type,
        host: body.host,
        port: body.port,
        database: body.database,
        username: body.username,
        passwordEnc: body.password ? encrypt(body.password) : null,
        connectionUri: body.connectionUri ? encrypt(body.connectionUri) : null,
        selectedTables: body.selectedTables,
        syncCron: body.syncCron,
        isReadOnly: true,
        lastSyncStatus: 'QUEUED',
      });

      const bullJob = await enqueueDatabaseSync(String(conn._id));
      await IngestionJob.create({
        dbConnId: conn._id,
        type: 'DATABASE_SYNC',
        status: 'QUEUED',
        bullJobId: bullJob.id,
      });

      res.status(201).json({ id: String(conn._id), name: conn.name, type: conn.type });
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  '/databases/:id/sync',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('database.sync', 'DatabaseConnection'),
  async (req, res, next) => {
    try {
      const conn = await DatabaseConnection.findById(req.params.id);
      if (!conn) throw new NotFoundError('Database connection not found');
      const bullJob = await enqueueDatabaseSync(String(conn._id));
      await IngestionJob.create({
        dbConnId: conn._id,
        type: 'DATABASE_SYNC',
        status: 'QUEUED',
        bullJobId: bullJob.id,
      });
      res.json({ success: true });
    } catch (error) {
      next(error);
    }
  }
);

router.delete(
  '/databases/:id',
  requireRole('SUPER_ADMIN', 'ADMIN'),
  audit('database.delete', 'DatabaseConnection'),
  async (req, res, next) => {
    try {
      await DatabaseConnection.findByIdAndDelete(req.params.id);
      res.json({ success: true });
    } catch (error) {
      next(error);
    }
  }
);

export default router;
