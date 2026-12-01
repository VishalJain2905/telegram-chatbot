import mongoose, { Schema, Types } from 'mongoose';

export type AdminRole = 'SUPER_ADMIN' | 'ADMIN' | 'VIEWER';
export type KnowledgeSourceType =
  | 'DOCUMENT'
  | 'CHAT_HISTORY'
  | 'WEBSITE'
  | 'DATABASE'
  | 'TELEGRAM_LEARN'
  | 'PERSONAL_TELEGRAM'
  | 'API';
export type ProcessingStatus =
  | 'PENDING'
  | 'QUEUED'
  | 'PROCESSING'
  | 'COMPLETED'
  | 'FAILED'
  | 'DELETED';
export type MessageRole = 'USER' | 'ASSISTANT' | 'SYSTEM';
export type DbConnectionType = 'POSTGRESQL' | 'MYSQL';
export type IngestionJobType =
  | 'DOCUMENT'
  | 'CHAT_HISTORY'
  | 'WEBSITE_CRAWL'
  | 'DATABASE_SYNC'
  | 'REINDEX'
  | 'DELETE'
  | 'PERSONAL_TELEGRAM_IMPORT'
  | 'PERSONAL_TELEGRAM_SYNC';
export type PersonalTelegramAuthStatus =
  | 'DISCONNECTED'
  | 'PENDING_OTP'
  | 'PENDING_2FA'
  | 'CONNECTED'
  | 'ERROR';
export type PersonalTelegramChatType = 'PRIVATE' | 'GROUP' | 'CHANNEL' | 'SUPERGROUP' | 'UNKNOWN';
export type PersonalTelegramJobKind = 'HISTORICAL_IMPORT' | 'LIVE_SYNC' | 'INDEX';
export type PersonalTelegramJobStatus =
  | 'QUEUED'
  | 'RUNNING'
  | 'PAUSED'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

const adminUserSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true },
    passwordHash: { type: String, required: true },
    name: { type: String, required: true },
    role: { type: String, enum: ['SUPER_ADMIN', 'ADMIN', 'VIEWER'], default: 'ADMIN' },
    isActive: { type: Boolean, default: true },
    lastLoginAt: Date,
  },
  { timestamps: true }
);

const telegramUserSchema = new Schema(
  {
    telegramId: { type: String, required: true, unique: true },
    username: String,
    firstName: String,
    lastName: String,
    languageCode: String,
    isAdmin: { type: Boolean, default: false },
    isBlocked: { type: Boolean, default: false },
    metadata: Schema.Types.Mixed,
  },
  { timestamps: true }
);

const conversationSchema = new Schema(
  {
    telegramUserId: { type: Schema.Types.ObjectId, ref: 'TelegramUser', required: true, index: true },
    chatId: { type: String, required: true, index: true },
    sessionId: { type: String, default: () => new Types.ObjectId().toString() },
    title: String,
    summary: String,
    isActive: { type: Boolean, default: true },
    lastMessageAt: { type: Date, default: Date.now, index: true },
    messageCount: { type: Number, default: 0 },
    metadata: Schema.Types.Mixed,
  },
  { timestamps: true }
);

const messageSchema = new Schema(
  {
    conversationId: { type: Schema.Types.ObjectId, ref: 'Conversation', required: true, index: true },
    telegramMessageId: String,
    role: { type: String, enum: ['USER', 'ASSISTANT', 'SYSTEM'], required: true },
    content: { type: String, required: true },
    tokensUsed: Number,
    latencyMs: Number,
    retrievedChunks: Schema.Types.Mixed,
    sources: Schema.Types.Mixed,
    model: String,
    isUnanswered: { type: Boolean, default: false, index: true },
    metadata: Schema.Types.Mixed,
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

const knowledgeDocumentSchema = new Schema(
  {
    sourceId: { type: Schema.Types.ObjectId, ref: 'KnowledgeSource' },
    fileName: { type: String, required: true },
    originalName: { type: String, required: true },
    mimeType: String,
    fileSize: Number,
    storageKey: String,
    storageUrl: String,
    sourceType: {
      type: String,
      enum: [
        'DOCUMENT',
        'CHAT_HISTORY',
        'WEBSITE',
        'DATABASE',
        'TELEGRAM_LEARN',
        'PERSONAL_TELEGRAM',
        'API',
      ],
      required: true,
    },
    category: String,
    version: { type: Number, default: 1 },
    checksum: String,
    status: {
      type: String,
      enum: ['PENDING', 'QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED', 'DELETED'],
      default: 'PENDING',
      index: true,
    },
    chunkCount: { type: Number, default: 0 },
    vectorStoreId: String,
    errorMessage: String,
    metadata: Schema.Types.Mixed,
    uploadedBy: String,
    uploadedAt: { type: Date, default: Date.now },
    lastIndexedAt: Date,
  },
  { timestamps: true }
);

const knowledgeChunkSchema = new Schema(
  {
    documentId: { type: Schema.Types.ObjectId, ref: 'KnowledgeDocument', required: true, index: true },
    chunkIndex: { type: Number, required: true },
    content: { type: String, required: true },
    tokenCount: Number,
    embedding: { type: [Number], default: undefined },
    metadata: Schema.Types.Mixed,
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
knowledgeChunkSchema.index({ documentId: 1, chunkIndex: 1 }, { unique: true });

const websiteSourceSchema = new Schema(
  {
    sourceId: { type: Schema.Types.ObjectId, ref: 'KnowledgeSource' },
    url: { type: String, required: true, index: true },
    name: String,
    maxPages: { type: Number, default: 50 },
    crawlDepth: { type: Number, default: 2 },
    includePaths: { type: [String], default: [] },
    excludePaths: { type: [String], default: [] },
    scheduleCron: String,
    lastCrawledAt: Date,
    lastSyncStatus: {
      type: String,
      enum: ['PENDING', 'QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED', 'DELETED'],
      default: 'PENDING',
    },
    pageCount: { type: Number, default: 0 },
    respectRobots: { type: Boolean, default: true },
    isActive: { type: Boolean, default: true },
    metadata: Schema.Types.Mixed,
  },
  { timestamps: true }
);

const websitePageSchema = new Schema(
  {
    websiteId: { type: Schema.Types.ObjectId, ref: 'WebsiteSource', required: true, index: true },
    url: { type: String, required: true },
    title: String,
    contentHash: String,
    status: {
      type: String,
      enum: ['PENDING', 'QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED', 'DELETED'],
      default: 'PENDING',
    },
    documentId: { type: Schema.Types.ObjectId, ref: 'KnowledgeDocument' },
    lastFetchedAt: Date,
    isDeleted: { type: Boolean, default: false },
  },
  { timestamps: true }
);
websitePageSchema.index({ websiteId: 1, url: 1 }, { unique: true });

const databaseConnectionSchema = new Schema(
  {
    sourceId: { type: Schema.Types.ObjectId, ref: 'KnowledgeSource' },
    name: { type: String, required: true },
    type: { type: String, enum: ['POSTGRESQL', 'MYSQL'], required: true },
    host: String,
    port: Number,
    database: String,
    username: String,
    passwordEnc: String,
    connectionUri: String,
    selectedTables: { type: [String], default: [] },
    syncCron: String,
    lastSyncedAt: Date,
    lastSyncStatus: {
      type: String,
      enum: ['PENDING', 'QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED', 'DELETED'],
      default: 'PENDING',
    },
    isReadOnly: { type: Boolean, default: true },
    isActive: { type: Boolean, default: true },
    metadata: Schema.Types.Mixed,
  },
  { timestamps: true }
);

const ingestionJobSchema = new Schema(
  {
    sourceId: { type: Schema.Types.ObjectId, ref: 'KnowledgeSource' },
    documentId: { type: Schema.Types.ObjectId, ref: 'KnowledgeDocument' },
    websiteId: { type: Schema.Types.ObjectId, ref: 'WebsiteSource' },
    dbConnId: { type: Schema.Types.ObjectId, ref: 'DatabaseConnection' },
    type: {
      type: String,
      enum: [
        'DOCUMENT',
        'CHAT_HISTORY',
        'WEBSITE_CRAWL',
        'DATABASE_SYNC',
        'REINDEX',
        'DELETE',
        'PERSONAL_TELEGRAM_IMPORT',
        'PERSONAL_TELEGRAM_SYNC',
      ],
      required: true,
    },
    status: {
      type: String,
      enum: ['PENDING', 'QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED', 'DELETED'],
      default: 'PENDING',
      index: true,
    },
    progress: { type: Number, default: 0 },
    totalItems: { type: Number, default: 0 },
    processedItems: { type: Number, default: 0 },
    errorMessage: String,
    result: Schema.Types.Mixed,
    bullJobId: String,
    startedAt: Date,
    completedAt: Date,
  },
  { timestamps: true }
);

const aiConfigurationSchema = new Schema(
  {
    name: { type: String, default: 'default', unique: true },
    isActive: { type: Boolean, default: true },
    model: { type: String, default: 'gpt-4o-mini' },
    systemInstructions: { type: String, required: true },
    responseStyle: { type: String, default: 'professional' },
    temperature: { type: Number, default: 0.3 },
    maxTokens: { type: Number, default: 2048 },
    retrievalTopK: { type: Number, default: 6 },
    retrievalThreshold: { type: Number, default: 0.35 },
    fallbackResponse: {
      type: String,
      default:
        "I don't have enough information in our knowledge base to answer that accurately. Please contact support for more help.",
    },
    language: { type: String, default: 'en' },
    includeSources: { type: Boolean, default: true },
    maxContextTokens: { type: Number, default: 6000 },
    metadata: Schema.Types.Mixed,
  },
  { timestamps: true }
);

const userFeedbackSchema = new Schema(
  {
    conversationId: { type: Schema.Types.ObjectId, ref: 'Conversation' },
    messageId: { type: Schema.Types.ObjectId, ref: 'Message' },
    adminUserId: { type: Schema.Types.ObjectId, ref: 'AdminUser' },
    telegramUserId: String,
    rating: Number,
    comment: String,
    isHelpful: Boolean,
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

const auditLogSchema = new Schema(
  {
    adminUserId: { type: Schema.Types.ObjectId, ref: 'AdminUser' },
    action: { type: String, required: true, index: true },
    resource: String,
    resourceId: String,
    details: Schema.Types.Mixed,
    ipAddress: String,
    userAgent: String,
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

const usageAnalyticsSchema = new Schema(
  {
    date: { type: Date, required: true, unique: true },
    activeUsers: { type: Number, default: 0 },
    messageCount: { type: Number, default: 0 },
    aiRequestCount: { type: Number, default: 0 },
    promptTokens: { type: Number, default: 0 },
    completionTokens: { type: Number, default: 0 },
    estimatedCostUsd: { type: Number, default: 0 },
    avgLatencyMs: { type: Number, default: 0 },
    unansweredCount: { type: Number, default: 0 },
    ingestionCount: { type: Number, default: 0 },
    metadata: Schema.Types.Mixed,
  },
  { timestamps: true }
);

const webhookEventSchema = new Schema(
  {
    updateId: { type: String, required: true, unique: true },
    processedAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, required: true, index: true },
  },
  { timestamps: false }
);

const faqStatSchema = new Schema(
  {
    question: { type: String, required: true },
    normalized: { type: String, required: true, unique: true },
    count: { type: Number, default: 1, index: true },
    lastAskedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

const knowledgeSourceSchema = new Schema(
  {
    name: { type: String, required: true },
    type: {
      type: String,
      enum: [
        'DOCUMENT',
        'CHAT_HISTORY',
        'WEBSITE',
        'DATABASE',
        'TELEGRAM_LEARN',
        'PERSONAL_TELEGRAM',
        'API',
      ],
      required: true,
    },
    description: String,
    config: Schema.Types.Mixed,
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

/** Personal Telegram (MTProto) account — session encrypted at rest */
const personalTelegramAccountSchema = new Schema(
  {
    adminUserId: { type: Schema.Types.ObjectId, ref: 'AdminUser', index: true },
    phone: { type: String, required: true },
    apiId: { type: Number, required: true },
    apiHashEnc: { type: String, required: true },
    sessionEnc: { type: String, default: '' },
    phoneCodeHashEnc: { type: String, default: '' },
    authStatus: {
      type: String,
      enum: ['DISCONNECTED', 'PENDING_OTP', 'PENDING_2FA', 'CONNECTED', 'ERROR'],
      default: 'DISCONNECTED',
      index: true,
    },
    telegramUserId: String,
    username: String,
    firstName: String,
    lastName: String,
    liveSyncEnabled: { type: Boolean, default: false },
    /** When true, AI replies from this personal account to incoming chats */
    autoReplyEnabled: { type: Boolean, default: false, index: true },
    /** private = only DMs; selected = only chats with autoReplyEnabled; all = DMs+groups selected */
    autoReplyScope: {
      type: String,
      enum: ['private', 'selected', 'all_incoming'],
      default: 'private',
    },
    lastSyncAt: Date,
    lastError: String,
    connectedAt: Date,
    disconnectedAt: Date,
    metadata: Schema.Types.Mixed,
  },
  { timestamps: true }
);
personalTelegramAccountSchema.index({ phone: 1, adminUserId: 1 });

const personalTelegramChatSchema = new Schema(
  {
    accountId: {
      type: Schema.Types.ObjectId,
      ref: 'PersonalTelegramAccount',
      required: true,
      index: true,
    },
    telegramChatId: { type: String, required: true },
    accessHash: String,
    title: String,
    username: String,
    chatType: {
      type: String,
      enum: ['PRIVATE', 'GROUP', 'CHANNEL', 'SUPERGROUP', 'UNKNOWN'],
      default: 'UNKNOWN',
    },
    isSelected: { type: Boolean, default: false, index: true },
    isExcluded: { type: Boolean, default: false },
    syncEnabled: { type: Boolean, default: false },
    /** Per-chat AI auto-reply (used when account scope is "selected") */
    autoReplyEnabled: { type: Boolean, default: false, index: true },
    lastMessageId: { type: String, default: '' },
    lastSyncedMessageId: { type: String, default: '' },
    importedMessageCount: { type: Number, default: 0 },
    knowledgeDocumentId: { type: Schema.Types.ObjectId, ref: 'KnowledgeDocument' },
    indexStatus: {
      type: String,
      enum: ['PENDING', 'QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED', 'DELETED'],
      default: 'PENDING',
    },
    reviewApproved: { type: Boolean, default: false },
    consentGranted: { type: Boolean, default: false },
    lastImportedAt: Date,
    lastActivityAt: Date,
    lastMessagePreview: String,
    unreadCount: { type: Number, default: 0 },
    photoUrl: String,
    metadata: Schema.Types.Mixed,
  },
  { timestamps: true }
);
personalTelegramChatSchema.index({ accountId: 1, telegramChatId: 1 }, { unique: true });

const personalTelegramConsentSchema = new Schema(
  {
    accountId: {
      type: Schema.Types.ObjectId,
      ref: 'PersonalTelegramAccount',
      required: true,
      index: true,
    },
    adminUserId: { type: Schema.Types.ObjectId, ref: 'AdminUser', index: true },
    chatIds: [{ type: Schema.Types.ObjectId, ref: 'PersonalTelegramChat' }],
    statement: { type: String, required: true },
    granted: { type: Boolean, default: true },
    grantedAt: { type: Date, default: Date.now },
    revokedAt: Date,
    metadata: Schema.Types.Mixed,
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

const personalTelegramMessageSchema = new Schema(
  {
    accountId: {
      type: Schema.Types.ObjectId,
      ref: 'PersonalTelegramAccount',
      required: true,
      index: true,
    },
    chatId: {
      type: Schema.Types.ObjectId,
      ref: 'PersonalTelegramChat',
      required: true,
      index: true,
    },
    telegramMessageId: { type: String, required: true },
    senderId: String,
    senderName: String,
    text: { type: String, default: '' },
    hasMedia: { type: Boolean, default: false },
    mediaType: String,
    caption: String,
    messageDate: { type: Date, required: true, index: true },
    contentHash: { type: String, required: true, index: true },
    isDeleted: { type: Boolean, default: false },
    isEdited: { type: Boolean, default: false },
    sanitizedText: String,
    indexed: { type: Boolean, default: false },
    metadata: Schema.Types.Mixed,
  },
  { timestamps: { createdAt: true, updatedAt: true } }
);
personalTelegramMessageSchema.index(
  { chatId: 1, telegramMessageId: 1 },
  { unique: true }
);

const personalTelegramSyncJobSchema = new Schema(
  {
    accountId: {
      type: Schema.Types.ObjectId,
      ref: 'PersonalTelegramAccount',
      required: true,
      index: true,
    },
    kind: {
      type: String,
      enum: ['HISTORICAL_IMPORT', 'LIVE_SYNC', 'INDEX'],
      required: true,
    },
    status: {
      type: String,
      enum: ['QUEUED', 'RUNNING', 'PAUSED', 'COMPLETED', 'FAILED', 'CANCELLED'],
      default: 'QUEUED',
      index: true,
    },
    chatIds: [{ type: Schema.Types.ObjectId, ref: 'PersonalTelegramChat' }],
    dateFrom: Date,
    dateTo: Date,
    autoIndex: { type: Boolean, default: false },
    progress: { type: Number, default: 0 },
    totalItems: { type: Number, default: 0 },
    processedItems: { type: Number, default: 0 },
    successCount: { type: Number, default: 0 },
    failCount: { type: Number, default: 0 },
    errorMessage: String,
    logs: { type: [String], default: [] },
    startedAt: Date,
    completedAt: Date,
    pausedAt: Date,
    metadata: Schema.Types.Mixed,
  },
  { timestamps: true }
);

const personalTelegramImportHistorySchema = new Schema(
  {
    accountId: {
      type: Schema.Types.ObjectId,
      ref: 'PersonalTelegramAccount',
      required: true,
      index: true,
    },
    jobId: { type: Schema.Types.ObjectId, ref: 'PersonalTelegramSyncJob', index: true },
    chatId: { type: Schema.Types.ObjectId, ref: 'PersonalTelegramChat', index: true },
    messagesImported: { type: Number, default: 0 },
    messagesSkipped: { type: Number, default: 0 },
    documentId: { type: Schema.Types.ObjectId, ref: 'KnowledgeDocument' },
    status: {
      type: String,
      enum: ['PENDING', 'QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED', 'DELETED'],
      default: 'COMPLETED',
    },
    errorMessage: String,
    dateFrom: Date,
    dateTo: Date,
    metadata: Schema.Types.Mixed,
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

function toJSONTransform(_doc: unknown, ret: Record<string, unknown>) {
  ret.id = String(ret._id);
  delete ret._id;
  delete ret.__v;
  return ret;
}

for (const schema of [
  adminUserSchema,
  telegramUserSchema,
  conversationSchema,
  messageSchema,
  knowledgeDocumentSchema,
  knowledgeChunkSchema,
  websiteSourceSchema,
  websitePageSchema,
  databaseConnectionSchema,
  ingestionJobSchema,
  aiConfigurationSchema,
  userFeedbackSchema,
  auditLogSchema,
  usageAnalyticsSchema,
  webhookEventSchema,
  faqStatSchema,
  knowledgeSourceSchema,
  personalTelegramAccountSchema,
  personalTelegramChatSchema,
  personalTelegramMessageSchema,
  personalTelegramSyncJobSchema,
  personalTelegramImportHistorySchema,
  personalTelegramConsentSchema,
]) {
  schema.set('toJSON', { transform: toJSONTransform });
  schema.set('toObject', { transform: toJSONTransform });
}

export const AdminUser = mongoose.models.AdminUser || mongoose.model('AdminUser', adminUserSchema);
export const TelegramUser =
  mongoose.models.TelegramUser || mongoose.model('TelegramUser', telegramUserSchema);
export const Conversation =
  mongoose.models.Conversation || mongoose.model('Conversation', conversationSchema);
export const Message = mongoose.models.Message || mongoose.model('Message', messageSchema);
export const KnowledgeSource =
  mongoose.models.KnowledgeSource || mongoose.model('KnowledgeSource', knowledgeSourceSchema);
export const KnowledgeDocument =
  mongoose.models.KnowledgeDocument || mongoose.model('KnowledgeDocument', knowledgeDocumentSchema);
export const KnowledgeChunk =
  mongoose.models.KnowledgeChunk || mongoose.model('KnowledgeChunk', knowledgeChunkSchema);
export const WebsiteSource =
  mongoose.models.WebsiteSource || mongoose.model('WebsiteSource', websiteSourceSchema);
export const WebsitePage =
  mongoose.models.WebsitePage || mongoose.model('WebsitePage', websitePageSchema);
export const DatabaseConnection =
  mongoose.models.DatabaseConnection ||
  mongoose.model('DatabaseConnection', databaseConnectionSchema);
export const IngestionJob =
  mongoose.models.IngestionJob || mongoose.model('IngestionJob', ingestionJobSchema);
export const AIConfiguration =
  mongoose.models.AIConfiguration || mongoose.model('AIConfiguration', aiConfigurationSchema);
export const UserFeedback =
  mongoose.models.UserFeedback || mongoose.model('UserFeedback', userFeedbackSchema);
export const AuditLog = mongoose.models.AuditLog || mongoose.model('AuditLog', auditLogSchema);
export const UsageAnalytics =
  mongoose.models.UsageAnalytics || mongoose.model('UsageAnalytics', usageAnalyticsSchema);
export const WebhookEvent =
  mongoose.models.WebhookEvent || mongoose.model('WebhookEvent', webhookEventSchema);
export const FaqStat = mongoose.models.FaqStat || mongoose.model('FaqStat', faqStatSchema);
export const PersonalTelegramAccount =
  mongoose.models.PersonalTelegramAccount ||
  mongoose.model('PersonalTelegramAccount', personalTelegramAccountSchema);
export const PersonalTelegramChat =
  mongoose.models.PersonalTelegramChat ||
  mongoose.model('PersonalTelegramChat', personalTelegramChatSchema);
export const PersonalTelegramMessage =
  mongoose.models.PersonalTelegramMessage ||
  mongoose.model('PersonalTelegramMessage', personalTelegramMessageSchema);
export const PersonalTelegramSyncJob =
  mongoose.models.PersonalTelegramSyncJob ||
  mongoose.model('PersonalTelegramSyncJob', personalTelegramSyncJobSchema);
export const PersonalTelegramImportHistory =
  mongoose.models.PersonalTelegramImportHistory ||
  mongoose.model('PersonalTelegramImportHistory', personalTelegramImportHistorySchema);
export const PersonalTelegramConsent =
  mongoose.models.PersonalTelegramConsent ||
  mongoose.model('PersonalTelegramConsent', personalTelegramConsentSchema);

export function idOf(doc: { id?: string; _id?: Types.ObjectId | string }): string {
  return String(doc.id || doc._id);
}
