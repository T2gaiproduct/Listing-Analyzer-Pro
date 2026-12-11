import {
  boolean,
  integer,
  jsonb,
  pgTable,
  real,
  serial,
  text,
  timestamp,
  uniqueIndex,
  index,
  vector,
} from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

/** OpenAI text-embedding-3-small default size. */
export const BUSINESS_ADVISOR_EMBEDDING_DIMENSIONS = 1536 as const;

export const BUSINESS_GOAL_TYPES = [
  "increase_revenue",
  "improve_profit",
  "reduce_ad_waste",
  "improve_conversion",
  "reduce_returns",
  "improve_inventory_health",
] as const;
export type BusinessGoalType = (typeof BUSINESS_GOAL_TYPES)[number];

export const BUSINESS_REPORT_TYPES = [
  "amazon_advertising",
  "amazon_business_sales",
  "unknown",
] as const;
export type BusinessReportType = (typeof BUSINESS_REPORT_TYPES)[number];

export const BUSINESS_DOCUMENT_STATUSES = [
  "pending",
  "processing",
  "needs_confirmation",
  "completed",
  "failed",
] as const;
export type BusinessDocumentStatus = (typeof BUSINESS_DOCUMENT_STATUSES)[number];

export const BUSINESS_JOB_STATUSES = [
  "queued",
  "running",
  "completed",
  "failed",
] as const;
export type BusinessJobStatus = (typeof BUSINESS_JOB_STATUSES)[number];

export const BUSINESS_GOAL_STATUSES = [
  "active",
  "achieved",
  "paused",
  "cancelled",
] as const;
export type BusinessGoalStatus = (typeof BUSINESS_GOAL_STATUSES)[number];

export type BusinessAsinSkuScope = {
  asins?: string[];
  skus?: string[];
};

/** One business context profile per workspace. */
export const businessProfilesTable = pgTable(
  "business_profiles",
  {
    id: serial("id").primaryKey(),
    workspaceId: integer("workspace_id").notNull(),
    brandName: text("brand_name").notNull().default(""),
    marketplace: text("marketplace").notNull().default("amazon"),
    region: text("region").notNull().default(""),
    storeIdentifier: text("store_identifier"),
    businessModel: text("business_model"),
    reportingCurrency: text("reporting_currency").notNull().default("USD"),
    reportingPeriodStart: timestamp("reporting_period_start"),
    reportingPeriodEnd: timestamp("reporting_period_end"),
    asinSkuScope: jsonb("asin_sku_scope").$type<BusinessAsinSkuScope>().notNull().default({}),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    workspaceUniq: uniqueIndex("business_profiles_workspace_uniq").on(t.workspaceId),
  }),
);

export const businessGoalsTable = pgTable(
  "business_goals",
  {
    id: serial("id").primaryKey(),
    workspaceId: integer("workspace_id").notNull(),
    goalType: text("goal_type").notNull(),
    targetValue: real("target_value"),
    targetPeriod: text("target_period"),
    priority: integer("priority").notNull().default(0),
    status: text("status").notNull().default("active"),
    notes: text("notes").notNull().default(""),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    workspaceIdx: index("business_goals_workspace_idx").on(t.workspaceId),
  }),
);

export const businessDocumentsTable = pgTable(
  "business_documents",
  {
    id: serial("id").primaryKey(),
    workspaceId: integer("workspace_id").notNull(),
    uploadedBy: text("uploaded_by").notNull(),
    fileName: text("file_name").notNull(),
    mimeType: text("mime_type").notNull().default("application/octet-stream"),
    fileSize: integer("file_size").notNull().default(0),
    checksum: text("checksum").notNull(),
    storageKey: text("storage_key").notNull(),
    fileType: text("file_type").notNull().default(""),
    reportType: text("report_type").notNull().default("unknown"),
    classificationConfidence: real("classification_confidence"),
    periodStart: timestamp("period_start"),
    periodEnd: timestamp("period_end"),
    status: text("status").notNull().default("pending"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    /** Admin may mark for AI training / corpus export. */
    trainingEligible: boolean("training_eligible").notNull().default(false),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    workspaceIdx: index("business_documents_workspace_idx").on(t.workspaceId),
    checksumIdx: index("business_documents_workspace_checksum_idx").on(t.workspaceId, t.checksum),
    trainingIdx: index("business_documents_training_idx").on(t.trainingEligible),
  }),
);

export const businessProcessingJobsTable = pgTable(
  "business_processing_jobs",
  {
    id: serial("id").primaryKey(),
    documentId: integer("document_id").notNull(),
    workspaceId: integer("workspace_id").notNull(),
    jobType: text("job_type").notNull().default("validate_classify_extract"),
    status: text("status").notNull().default("queued"),
    attemptCount: integer("attempt_count").notNull().default(0),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    startedAt: timestamp("started_at"),
    completedAt: timestamp("completed_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    documentIdx: index("business_processing_jobs_document_idx").on(t.documentId),
    workspaceIdx: index("business_processing_jobs_workspace_idx").on(t.workspaceId),
  }),
);

export const businessDataQualityIssuesTable = pgTable(
  "business_data_quality_issues",
  {
    id: serial("id").primaryKey(),
    documentId: integer("document_id").notNull(),
    workspaceId: integer("workspace_id").notNull(),
    sheetName: text("sheet_name"),
    rowNumber: integer("row_number"),
    fieldName: text("field_name"),
    issueType: text("issue_type").notNull(),
    details: text("details").notNull().default(""),
    resolutionStatus: text("resolution_status").notNull().default("open"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    documentIdx: index("business_data_quality_issues_document_idx").on(t.documentId),
    workspaceIdx: index("business_data_quality_issues_workspace_idx").on(t.workspaceId),
  }),
);

export const businessMetricFactsTable = pgTable(
  "business_metric_facts",
  {
    id: serial("id").primaryKey(),
    workspaceId: integer("workspace_id").notNull(),
    documentId: integer("document_id").notNull(),
    marketplace: text("marketplace"),
    asin: text("asin"),
    sku: text("sku"),
    metricName: text("metric_name").notNull(),
    metricValue: real("metric_value").notNull(),
    currency: text("currency"),
    metricDate: timestamp("metric_date"),
    sourceRow: integer("source_row"),
    sourceSheet: text("source_sheet"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    workspaceMetricDateIdx: index("business_metric_facts_ws_metric_date_idx").on(
      t.workspaceId,
      t.metricName,
      t.metricDate,
    ),
    documentIdx: index("business_metric_facts_document_idx").on(t.documentId),
  }),
);

/**
 * One ChatGPT-style conversation thread per workspace.
 * Always filtered by workspace_id — never cross tenants.
 */
export const businessAdvisorChatsTable = pgTable(
  "business_advisor_chats",
  {
    id: serial("id").primaryKey(),
    workspaceId: integer("workspace_id").notNull(),
    userId: text("user_id").notNull(),
    title: text("title").notNull().default("New chat"),
    pinned: boolean("pinned").notNull().default(false),
    /** Admin may mark chat thread for AI training / corpus export. */
    trainingEligible: boolean("training_eligible").notNull().default(false),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    workspaceUpdatedIdx: index("business_advisor_chats_ws_updated_idx").on(
      t.workspaceId,
      t.updatedAt,
    ),
    workspacePinnedIdx: index("business_advisor_chats_ws_pinned_idx").on(
      t.workspaceId,
      t.pinned,
    ),
    trainingIdx: index("business_advisor_chats_training_idx").on(t.trainingEligible),
  }),
);

/** Durable chat history — always filtered by workspace_id (+ chat_id). */
export const businessAdvisorMessagesTable = pgTable(
  "business_advisor_messages",
  {
    id: serial("id").primaryKey(),
    workspaceId: integer("workspace_id").notNull(),
    /** Null only for pre-migration rows; backfilled into a default chat on read. */
    chatId: integer("chat_id"),
    userId: text("user_id").notNull(),
    role: text("role").notNull(),
    content: text("content").notNull(),
    documentId: integer("document_id"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    workspaceCreatedIdx: index("business_advisor_messages_ws_created_idx").on(
      t.workspaceId,
      t.createdAt,
    ),
    chatCreatedIdx: index("business_advisor_messages_chat_created_idx").on(
      t.chatId,
      t.createdAt,
    ),
  }),
);

/**
 * Workspace-scoped semantic memory (pgvector).
 * Never query without workspace_id — tenant boundary for RAG.
 * Chunks may come from chat messages or processed documents (OCR / metrics).
 */
export const businessAdvisorChunksTable = pgTable(
  "business_advisor_chunks",
  {
    id: serial("id").primaryKey(),
    workspaceId: integer("workspace_id").notNull(),
    /** Null for document-sourced chunks. */
    messageId: integer("message_id"),
    /** Null for chat-message chunks. */
    documentId: integer("document_id"),
    /** message | document_ocr | document_metrics | document_summary */
    sourceType: text("source_type").notNull().default("message"),
    chunkText: text("chunk_text").notNull(),
    embedding: vector("embedding", { dimensions: BUSINESS_ADVISOR_EMBEDDING_DIMENSIONS }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    workspaceIdx: index("business_advisor_chunks_workspace_idx").on(t.workspaceId),
    messageIdx: index("business_advisor_chunks_message_idx").on(t.messageId),
    documentIdx: index("business_advisor_chunks_document_idx").on(t.documentId),
    sourceIdx: index("business_advisor_chunks_source_idx").on(t.workspaceId, t.sourceType),
  }),
);

export const insertBusinessProfileSchema = createInsertSchema(businessProfilesTable).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export const insertBusinessGoalSchema = createInsertSchema(businessGoalsTable).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type BusinessProfile = typeof businessProfilesTable.$inferSelect;
export type InsertBusinessProfile = z.infer<typeof insertBusinessProfileSchema>;
export type BusinessGoal = typeof businessGoalsTable.$inferSelect;
export type InsertBusinessGoal = z.infer<typeof insertBusinessGoalSchema>;
export type BusinessDocument = typeof businessDocumentsTable.$inferSelect;
export type BusinessProcessingJob = typeof businessProcessingJobsTable.$inferSelect;
export type BusinessDataQualityIssue = typeof businessDataQualityIssuesTable.$inferSelect;
export type BusinessMetricFact = typeof businessMetricFactsTable.$inferSelect;
export type BusinessAdvisorChat = typeof businessAdvisorChatsTable.$inferSelect;
export type BusinessAdvisorMessage = typeof businessAdvisorMessagesTable.$inferSelect;
export type BusinessAdvisorChunk = typeof businessAdvisorChunksTable.$inferSelect;
