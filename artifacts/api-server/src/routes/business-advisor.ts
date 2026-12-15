import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { and, desc, eq, gte, lte, sql } from "drizzle-orm";
import {
  db,
  businessDataQualityIssuesTable,
  businessDocumentsTable,
  businessGoalsTable,
  businessMetricFactsTable,
  businessProfilesTable,
  BUSINESS_GOAL_TYPES,
  type BusinessAsinSkuScope,
  type BusinessReportType,
} from "@workspace/db";
import { requireAuth } from "../lib/require-auth.js";
import { type WorkspaceAuthedRequest } from "../middlewares/workspace-auth.js";
import { resolveWorkspaceContext } from "../lib/workspace-context.js";
import {
  requireWorkspaceAction,
  requireWorkspaceView,
  getWorkspaceCtx,
} from "../lib/workspace-route-helpers.js";
import {
  BUSINESS_DOCUMENT_ACCEPT_LABEL,
  BUSINESS_DOCUMENT_MAX_BYTES,
  buildBusinessDocumentStorageKey,
  checksumBuffer,
  isAllowedBusinessDocumentFilename,
  mimeForBusinessDocument,
  readBusinessDocumentFile,
  writeBusinessDocumentFile,
} from "../lib/business-document-storage.js";
import {
  confirmBusinessDocumentReportType,
  enqueueBusinessDocumentProcessing,
  processBusinessDocument as runBusinessDocumentProcessing,
} from "../lib/business-document-processor.js";
import {
  buildAdvisorDocumentInsightReply,
  buildAdvisorRecommendationReply,
  createBusinessAdvisorChat,
  deleteBusinessAdvisorChat,
  documentHasIndexedAnalysis,
  ensureLegacyMessagesHaveChat,
  getBusinessAdvisorChatInWorkspace,
  listBusinessAdvisorChats,
  listBusinessAdvisorMessages,
  retrieveSimilarWorkspaceChunks,
  saveBusinessAdvisorMessage,
  updateBusinessAdvisorChat,
} from "../lib/business-advisor-embeddings.js";

const router: IRouter = Router();

interface AuthedRequest extends Request {
  userId: string;
}

async function requireWorkspaceParamAccess(req: Request, res: Response, next: NextFunction): Promise<void> {
  const userId = (req as AuthedRequest).userId;
  const workspaceId = Number(req.params.workspaceId ?? req.params.id);
  if (!workspaceId || Number.isNaN(workspaceId)) {
    res.status(400).json({ error: "Invalid workspace id" });
    return;
  }
  const ctx = await resolveWorkspaceContext(userId, workspaceId);
  if (!ctx || ctx.workspaceId !== workspaceId) {
    res.status(403).json({ error: "Workspace not found or access denied" });
    return;
  }
  (req as WorkspaceAuthedRequest).workspace = ctx;
  next();
}

function parseAsinSkuScope(raw: unknown): BusinessAsinSkuScope {
  if (!raw || typeof raw !== "object") return {};
  const obj = raw as Record<string, unknown>;
  const asins = Array.isArray(obj.asins)
    ? obj.asins.map((v) => String(v).trim()).filter(Boolean)
    : undefined;
  const skus = Array.isArray(obj.skus)
    ? obj.skus.map((v) => String(v).trim()).filter(Boolean)
    : undefined;
  return { asins, skus };
}

function parseOptionalDate(raw: unknown): Date | null {
  if (raw == null || raw === "") return null;
  const d = new Date(String(raw));
  return Number.isNaN(d.getTime()) ? null : d;
}

// ─── Business profile ────────────────────────────────────────────────────────

router.get(
  "/workspaces/:workspaceId/business-profile",
  requireAuth,
  requireWorkspaceParamAccess,
  requireWorkspaceView("business_advisor"),
  async (req, res): Promise<void> => {
    const workspaceId = getWorkspaceCtx(req).workspaceId;
    const [profile] = await db
      .select()
      .from(businessProfilesTable)
      .where(eq(businessProfilesTable.workspaceId, workspaceId))
      .limit(1);
    res.json({ profile: profile ?? null });
  },
);

router.put(
  "/workspaces/:workspaceId/business-profile",
  requireAuth,
  requireWorkspaceParamAccess,
  requireWorkspaceAction("business_advisor", "edit"),
  async (req, res): Promise<void> => {
    const workspaceId = getWorkspaceCtx(req).workspaceId;
    const userId = (req as AuthedRequest).userId;
    const body = req.body ?? {};
    const values = {
      workspaceId,
      brandName: String(body.brandName ?? "").trim(),
      marketplace: String(body.marketplace ?? "amazon").trim() || "amazon",
      region: String(body.region ?? "").trim(),
      storeIdentifier: body.storeIdentifier != null ? String(body.storeIdentifier).trim() : null,
      businessModel: body.businessModel != null ? String(body.businessModel).trim() : null,
      reportingCurrency: String(body.reportingCurrency ?? "USD").trim() || "USD",
      reportingPeriodStart: parseOptionalDate(body.reportingPeriodStart),
      reportingPeriodEnd: parseOptionalDate(body.reportingPeriodEnd),
      asinSkuScope: parseAsinSkuScope(body.asinSkuScope),
      createdBy: userId,
      updatedAt: new Date(),
    };

    const [existing] = await db
      .select()
      .from(businessProfilesTable)
      .where(eq(businessProfilesTable.workspaceId, workspaceId))
      .limit(1);

    let profile;
    if (existing) {
      [profile] = await db
        .update(businessProfilesTable)
        .set({
          brandName: values.brandName,
          marketplace: values.marketplace,
          region: values.region,
          storeIdentifier: values.storeIdentifier,
          businessModel: values.businessModel,
          reportingCurrency: values.reportingCurrency,
          reportingPeriodStart: values.reportingPeriodStart,
          reportingPeriodEnd: values.reportingPeriodEnd,
          asinSkuScope: values.asinSkuScope,
          updatedAt: values.updatedAt,
        })
        .where(eq(businessProfilesTable.id, existing.id))
        .returning();
    } else {
      [profile] = await db.insert(businessProfilesTable).values(values).returning();
    }
    res.json({ profile });
  },
);

// ─── Goals ───────────────────────────────────────────────────────────────────

router.get(
  "/workspaces/:workspaceId/business-goals",
  requireAuth,
  requireWorkspaceParamAccess,
  requireWorkspaceView("business_advisor"),
  async (req, res): Promise<void> => {
    const workspaceId = getWorkspaceCtx(req).workspaceId;
    const goals = await db
      .select()
      .from(businessGoalsTable)
      .where(eq(businessGoalsTable.workspaceId, workspaceId))
      .orderBy(desc(businessGoalsTable.priority), desc(businessGoalsTable.id));
    res.json({ goals });
  },
);

router.post(
  "/workspaces/:workspaceId/business-goals",
  requireAuth,
  requireWorkspaceParamAccess,
  requireWorkspaceAction("business_advisor", "create"),
  async (req, res): Promise<void> => {
    const workspaceId = getWorkspaceCtx(req).workspaceId;
    const userId = (req as AuthedRequest).userId;
    const goalType = String(req.body?.goalType ?? "").trim();
    if (!(BUSINESS_GOAL_TYPES as readonly string[]).includes(goalType)) {
      res.status(400).json({ error: "Invalid goalType", allowed: BUSINESS_GOAL_TYPES });
      return;
    }
    const [goal] = await db
      .insert(businessGoalsTable)
      .values({
        workspaceId,
        goalType,
        targetValue: req.body?.targetValue != null ? Number(req.body.targetValue) : null,
        targetPeriod: req.body?.targetPeriod != null ? String(req.body.targetPeriod) : null,
        priority: Number.isFinite(Number(req.body?.priority)) ? Number(req.body.priority) : 0,
        status: String(req.body?.status ?? "active"),
        notes: String(req.body?.notes ?? ""),
        createdBy: userId,
      })
      .returning();
    res.status(201).json({ goal });
  },
);

router.patch(
  "/workspaces/:workspaceId/business-goals/:goalId",
  requireAuth,
  requireWorkspaceParamAccess,
  requireWorkspaceAction("business_advisor", "edit"),
  async (req, res): Promise<void> => {
    const workspaceId = getWorkspaceCtx(req).workspaceId;
    const goalId = Number(req.params.goalId);
    if (!goalId || Number.isNaN(goalId)) {
      res.status(400).json({ error: "Invalid goal id" });
      return;
    }
    const [existing] = await db
      .select()
      .from(businessGoalsTable)
      .where(and(eq(businessGoalsTable.id, goalId), eq(businessGoalsTable.workspaceId, workspaceId)))
      .limit(1);
    if (!existing) {
      res.status(404).json({ error: "Goal not found" });
      return;
    }
    const patch: Record<string, unknown> = { updatedAt: new Date() };
    if (req.body?.goalType != null) {
      const goalType = String(req.body.goalType).trim();
      if (!(BUSINESS_GOAL_TYPES as readonly string[]).includes(goalType)) {
        res.status(400).json({ error: "Invalid goalType", allowed: BUSINESS_GOAL_TYPES });
        return;
      }
      patch.goalType = goalType;
    }
    if (req.body?.targetValue !== undefined) {
      patch.targetValue = req.body.targetValue == null ? null : Number(req.body.targetValue);
    }
    if (req.body?.targetPeriod !== undefined) {
      patch.targetPeriod = req.body.targetPeriod == null ? null : String(req.body.targetPeriod);
    }
    if (req.body?.priority !== undefined) patch.priority = Number(req.body.priority) || 0;
    if (req.body?.status !== undefined) patch.status = String(req.body.status);
    if (req.body?.notes !== undefined) patch.notes = String(req.body.notes);

    const [goal] = await db
      .update(businessGoalsTable)
      .set(patch)
      .where(eq(businessGoalsTable.id, goalId))
      .returning();
    res.json({ goal });
  },
);

// ─── Documents ───────────────────────────────────────────────────────────────

router.get(
  "/workspaces/:workspaceId/business-documents",
  requireAuth,
  requireWorkspaceParamAccess,
  requireWorkspaceView("business_advisor"),
  async (req, res): Promise<void> => {
    const workspaceId = getWorkspaceCtx(req).workspaceId;
    const documents = await db
      .select({
        id: businessDocumentsTable.id,
        workspaceId: businessDocumentsTable.workspaceId,
        uploadedBy: businessDocumentsTable.uploadedBy,
        fileName: businessDocumentsTable.fileName,
        mimeType: businessDocumentsTable.mimeType,
        fileSize: businessDocumentsTable.fileSize,
        checksum: businessDocumentsTable.checksum,
        fileType: businessDocumentsTable.fileType,
        reportType: businessDocumentsTable.reportType,
        classificationConfidence: businessDocumentsTable.classificationConfidence,
        periodStart: businessDocumentsTable.periodStart,
        periodEnd: businessDocumentsTable.periodEnd,
        status: businessDocumentsTable.status,
        errorCode: businessDocumentsTable.errorCode,
        errorMessage: businessDocumentsTable.errorMessage,
        createdAt: businessDocumentsTable.createdAt,
        updatedAt: businessDocumentsTable.updatedAt,
      })
      .from(businessDocumentsTable)
      .where(eq(businessDocumentsTable.workspaceId, workspaceId))
      .orderBy(desc(businessDocumentsTable.id));
    res.json({ documents });
  },
);

router.get(
  "/business-documents/:documentId/content",
  requireAuth,
  async (req, res): Promise<void> => {
    const userId = (req as AuthedRequest).userId;
    const documentId = Number(req.params.documentId);
    if (!documentId || Number.isNaN(documentId)) {
      res.status(400).json({ error: "Invalid document id" });
      return;
    }
    const [doc] = await db
      .select()
      .from(businessDocumentsTable)
      .where(eq(businessDocumentsTable.id, documentId))
      .limit(1);
    if (!doc) {
      res.status(404).json({ error: "Document not found" });
      return;
    }
    const ctx = await resolveWorkspaceContext(userId, doc.workspaceId);
    if (!ctx) {
      res.status(403).json({ error: "Workspace not found or access denied" });
      return;
    }
    const canView = ctx.isAccountOwner
      || Boolean(ctx.permissions?.business_advisor?.viewGlobal)
      || Boolean(ctx.permissions?.business_advisor?.viewOwn)
      || Boolean(ctx.permissions?.business_advisor?.edit)
      || Boolean(ctx.permissions?.business_advisor?.create);
    if (!canView) {
      res.status(403).json({ error: "Forbidden: insufficient workspace permission" });
      return;
    }
    if (!doc.storageKey || doc.storageKey === "pending") {
      res.status(404).json({ error: "File not available yet" });
      return;
    }
    try {
      const buffer = readBusinessDocumentFile(doc.storageKey);
      const mime = doc.mimeType || mimeForBusinessDocument(doc.fileName) || "application/octet-stream";
      res.setHeader("Content-Type", mime);
      res.setHeader("Content-Length", String(buffer.length));
      res.setHeader(
        "Content-Disposition",
        `inline; filename="${doc.fileName.replace(/"/g, "")}"`,
      );
      res.setHeader("Cache-Control", "private, max-age=300");
      res.send(buffer);
    } catch {
      res.status(404).json({ error: "File missing on disk" });
    }
  },
);

router.post(
  "/workspaces/:workspaceId/business-documents",
  requireAuth,
  requireWorkspaceParamAccess,
  requireWorkspaceAction("business_advisor", "create"),
  async (req, res): Promise<void> => {
    const workspaceId = getWorkspaceCtx(req).workspaceId;
    const userId = (req as AuthedRequest).userId;
    const fileName = String(req.body?.fileName ?? "").trim();
    const fileBase64 = String(req.body?.fileBase64 ?? "");
    if (!fileName || !fileBase64) {
      res.status(400).json({ error: "fileName and fileBase64 are required" });
      return;
    }
    if (!isAllowedBusinessDocumentFilename(fileName)) {
      res.status(400).json({
        error: `Unsupported file type. Allowed: ${BUSINESS_DOCUMENT_ACCEPT_LABEL}.`,
      });
      return;
    }

    let buffer: Buffer;
    try {
      const raw = fileBase64.includes(",") ? fileBase64.split(",").pop()! : fileBase64;
      buffer = Buffer.from(raw, "base64");
    } catch {
      res.status(400).json({ error: "Invalid base64 file payload" });
      return;
    }
    if (!buffer.length) {
      res.status(400).json({ error: "Empty file" });
      return;
    }
    if (buffer.length > BUSINESS_DOCUMENT_MAX_BYTES) {
      res.status(400).json({ error: `File exceeds ${BUSINESS_DOCUMENT_MAX_BYTES} byte limit` });
      return;
    }

    const checksum = checksumBuffer(buffer);
    const [duplicate] = await db
      .select()
      .from(businessDocumentsTable)
      .where(and(
        eq(businessDocumentsTable.workspaceId, workspaceId),
        eq(businessDocumentsTable.checksum, checksum),
        eq(businessDocumentsTable.status, "completed"),
      ))
      .limit(1);
    if (duplicate) {
      const hasAnalysis = await documentHasIndexedAnalysis(workspaceId, duplicate.id);
      res.status(200).json({
        document: sanitizeDocument(duplicate),
        deduplicated: true,
        needsReprocess: !hasAnalysis,
      });
      return;
    }

    const ext = fileName.includes(".") ? fileName.slice(fileName.lastIndexOf(".")).toLowerCase() : "";
    const [created] = await db
      .insert(businessDocumentsTable)
      .values({
        workspaceId,
        uploadedBy: userId,
        fileName,
        mimeType: mimeForBusinessDocument(fileName),
        fileSize: buffer.length,
        checksum,
        storageKey: "pending",
        fileType: ext.replace(".", ""),
        reportType: "unknown",
        status: "pending",
      })
      .returning();

    const storageKey = buildBusinessDocumentStorageKey(workspaceId, created!.id, fileName);
    writeBusinessDocumentFile(storageKey, buffer);
    const [document] = await db
      .update(businessDocumentsTable)
      .set({ storageKey, updatedAt: new Date() })
      .where(eq(businessDocumentsTable.id, created!.id))
      .returning();

    res.status(201).json({ document: sanitizeDocument(document!), deduplicated: false });
  },
);

router.post(
  "/business-documents/:documentId/process",
  requireAuth,
  async (req, res): Promise<void> => {
    const userId = (req as AuthedRequest).userId;
    const documentId = Number(req.params.documentId);
    if (!documentId || Number.isNaN(documentId)) {
      res.status(400).json({ error: "Invalid document id" });
      return;
    }
    const [doc] = await db
      .select()
      .from(businessDocumentsTable)
      .where(eq(businessDocumentsTable.id, documentId))
      .limit(1);
    if (!doc) {
      res.status(404).json({ error: "Document not found" });
      return;
    }
    const ctx = await resolveWorkspaceContext(userId, doc.workspaceId);
    if (!ctx) {
      res.status(403).json({ error: "Workspace not found or access denied" });
      return;
    }
    (req as WorkspaceAuthedRequest).workspace = ctx;
    // permission check
    const canEdit = ctx.isAccountOwner
      || Boolean(ctx.permissions?.business_advisor?.edit)
      || Boolean(ctx.permissions?.business_advisor?.create);
    if (!canEdit) {
      res.status(403).json({ error: "Forbidden: insufficient workspace permission" });
      return;
    }

    await db
      .update(businessDocumentsTable)
      .set({ status: "pending", updatedAt: new Date(), errorCode: null, errorMessage: null })
      .where(eq(businessDocumentsTable.id, documentId));

    const wait = req.body?.wait === true || req.query.wait === "1" || req.query.wait === "true";
    if (wait) {
      await runBusinessDocumentProcessing(documentId);
      const [fresh] = await db
        .select()
        .from(businessDocumentsTable)
        .where(eq(businessDocumentsTable.id, documentId))
        .limit(1);
      res.json({
        ok: true,
        documentId,
        status: fresh?.status ?? "completed",
        document: fresh ? sanitizeDocument(fresh) : null,
      });
      return;
    }

    enqueueBusinessDocumentProcessing(documentId);
    res.json({ ok: true, documentId, status: "queued" });
  },
);

router.post(
  "/business-documents/:documentId/confirm-type",
  requireAuth,
  async (req, res): Promise<void> => {
    const userId = (req as AuthedRequest).userId;
    const documentId = Number(req.params.documentId);
    const reportType = String(req.body?.reportType ?? "") as BusinessReportType;
    if (!documentId || Number.isNaN(documentId)) {
      res.status(400).json({ error: "Invalid document id" });
      return;
    }
    if (reportType !== "amazon_advertising" && reportType !== "amazon_business_sales") {
      res.status(400).json({
        error: "reportType must be amazon_advertising or amazon_business_sales",
      });
      return;
    }
    const [doc] = await db
      .select()
      .from(businessDocumentsTable)
      .where(eq(businessDocumentsTable.id, documentId))
      .limit(1);
    if (!doc) {
      res.status(404).json({ error: "Document not found" });
      return;
    }
    const ctx = await resolveWorkspaceContext(userId, doc.workspaceId);
    if (!ctx) {
      res.status(403).json({ error: "Workspace not found or access denied" });
      return;
    }
    const canEdit = ctx.isAccountOwner
      || Boolean(ctx.permissions?.business_advisor?.edit)
      || Boolean(ctx.permissions?.business_advisor?.create);
    if (!canEdit) {
      res.status(403).json({ error: "Forbidden: insufficient workspace permission" });
      return;
    }

    try {
      await confirmBusinessDocumentReportType(documentId, doc.workspaceId, reportType);
      const [updated] = await db
        .select()
        .from(businessDocumentsTable)
        .where(eq(businessDocumentsTable.id, documentId))
        .limit(1);
      res.json({ document: updated ? sanitizeDocument(updated) : null });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Confirm failed" });
    }
  },
);

// ─── Metrics ─────────────────────────────────────────────────────────────────

router.get(
  "/workspaces/:workspaceId/business-metrics",
  requireAuth,
  requireWorkspaceParamAccess,
  requireWorkspaceView("business_advisor"),
  async (req, res): Promise<void> => {
    const workspaceId = getWorkspaceCtx(req).workspaceId;
    const metricName = typeof req.query.metricName === "string" ? req.query.metricName : undefined;
    const documentId = req.query.documentId ? Number(req.query.documentId) : undefined;
    const from = typeof req.query.from === "string" ? parseOptionalDate(req.query.from) : null;
    const to = typeof req.query.to === "string" ? parseOptionalDate(req.query.to) : null;

    const conditions = [eq(businessMetricFactsTable.workspaceId, workspaceId)];
    if (metricName) conditions.push(eq(businessMetricFactsTable.metricName, metricName));
    if (documentId && !Number.isNaN(documentId)) {
      conditions.push(eq(businessMetricFactsTable.documentId, documentId));
    }
    if (from) conditions.push(gte(businessMetricFactsTable.metricDate, from));
    if (to) conditions.push(lte(businessMetricFactsTable.metricDate, to));

    const facts = await db
      .select()
      .from(businessMetricFactsTable)
      .where(and(...conditions))
      .orderBy(desc(businessMetricFactsTable.metricDate), desc(businessMetricFactsTable.id))
      .limit(5000);

    const [totals] = await db
      .select({
        count: sql<number>`count(*)::int`,
        sumValue: sql<number>`coalesce(sum(${businessMetricFactsTable.metricValue}), 0)`,
      })
      .from(businessMetricFactsTable)
      .where(and(...conditions));

    const issues = await db
      .select()
      .from(businessDataQualityIssuesTable)
      .where(eq(businessDataQualityIssuesTable.workspaceId, workspaceId))
      .orderBy(desc(businessDataQualityIssuesTable.id))
      .limit(200);

    res.json({
      facts,
      summary: {
        factCount: totals?.count ?? facts.length,
        sumValue: totals?.sumValue ?? 0,
      },
      qualityIssues: issues,
    });
  },
);

// ─── Chat threads (ChatGPT-style) + message memory (workspace-isolated) ──────

router.get(
  "/workspaces/:workspaceId/business-advisor/chats",
  requireAuth,
  requireWorkspaceParamAccess,
  requireWorkspaceView("business_advisor"),
  async (req, res): Promise<void> => {
    const workspaceId = getWorkspaceCtx(req).workspaceId;
    const userId = (req as AuthedRequest).userId;
    await ensureLegacyMessagesHaveChat(workspaceId, userId);
    const chats = await listBusinessAdvisorChats(workspaceId);
    res.json({ chats, workspaceId });
  },
);

router.post(
  "/workspaces/:workspaceId/business-advisor/chats",
  requireAuth,
  requireWorkspaceParamAccess,
  requireWorkspaceAction("business_advisor", "create"),
  async (req, res): Promise<void> => {
    const workspaceId = getWorkspaceCtx(req).workspaceId;
    const userId = (req as AuthedRequest).userId;
    const title = req.body?.title != null ? String(req.body.title) : undefined;
    const chat = await createBusinessAdvisorChat({ workspaceId, userId, title });
    res.status(201).json({ chat, workspaceId });
  },
);

router.patch(
  "/workspaces/:workspaceId/business-advisor/chats/:chatId",
  requireAuth,
  requireWorkspaceParamAccess,
  requireWorkspaceAction("business_advisor", "edit"),
  async (req, res): Promise<void> => {
    const workspaceId = getWorkspaceCtx(req).workspaceId;
    const chatId = Number(req.params.chatId);
    if (!chatId || Number.isNaN(chatId)) {
      res.status(400).json({ error: "Invalid chat id" });
      return;
    }
    const title = req.body?.title != null ? String(req.body.title) : undefined;
    const pinned = typeof req.body?.pinned === "boolean" ? req.body.pinned : undefined;
    if (title === undefined && pinned === undefined) {
      res.status(400).json({ error: "Provide title and/or pinned" });
      return;
    }
    const chat = await updateBusinessAdvisorChat({ chatId, workspaceId, title, pinned });
    if (!chat) {
      res.status(404).json({ error: "Chat not found in this workspace" });
      return;
    }
    res.json({ chat, workspaceId });
  },
);

router.delete(
  "/workspaces/:workspaceId/business-advisor/chats/:chatId",
  requireAuth,
  requireWorkspaceParamAccess,
  requireWorkspaceAction("business_advisor", "delete"),
  async (req, res): Promise<void> => {
    const workspaceId = getWorkspaceCtx(req).workspaceId;
    const chatId = Number(req.params.chatId);
    if (!chatId || Number.isNaN(chatId)) {
      res.status(400).json({ error: "Invalid chat id" });
      return;
    }
    const ok = await deleteBusinessAdvisorChat(chatId, workspaceId);
    if (!ok) {
      res.status(404).json({ error: "Chat not found in this workspace" });
      return;
    }
    res.json({ ok: true, workspaceId, chatId });
  },
);

router.get(
  "/workspaces/:workspaceId/business-advisor/chats/:chatId/messages",
  requireAuth,
  requireWorkspaceParamAccess,
  requireWorkspaceView("business_advisor"),
  async (req, res): Promise<void> => {
    const workspaceId = getWorkspaceCtx(req).workspaceId;
    const chatId = Number(req.params.chatId);
    if (!chatId || Number.isNaN(chatId)) {
      res.status(400).json({ error: "Invalid chat id" });
      return;
    }
    const chat = await getBusinessAdvisorChatInWorkspace(chatId, workspaceId);
    if (!chat) {
      res.status(404).json({ error: "Chat not found in this workspace" });
      return;
    }
    const limit = req.query.limit ? Number(req.query.limit) : 100;
    const messages = await listBusinessAdvisorMessages(workspaceId, chatId, limit);
    res.json({ messages, chat, workspaceId });
  },
);

/** @deprecated Prefer /chats/:chatId/messages — kept for older clients. */
router.get(
  "/workspaces/:workspaceId/business-advisor/messages",
  requireAuth,
  requireWorkspaceParamAccess,
  requireWorkspaceView("business_advisor"),
  async (req, res): Promise<void> => {
    const workspaceId = getWorkspaceCtx(req).workspaceId;
    const userId = (req as AuthedRequest).userId;
    await ensureLegacyMessagesHaveChat(workspaceId, userId);
    const chatId = req.query.chatId != null ? Number(req.query.chatId) : NaN;
    if (!chatId || Number.isNaN(chatId)) {
      res.status(400).json({ error: "chatId query param is required" });
      return;
    }
    const chat = await getBusinessAdvisorChatInWorkspace(chatId, workspaceId);
    if (!chat) {
      res.status(404).json({ error: "Chat not found in this workspace" });
      return;
    }
    const limit = req.query.limit ? Number(req.query.limit) : 100;
    const messages = await listBusinessAdvisorMessages(workspaceId, chatId, limit);
    res.json({ messages, chat, workspaceId });
  },
);

router.post(
  "/workspaces/:workspaceId/business-advisor/document-insight",
  requireAuth,
  requireWorkspaceParamAccess,
  requireWorkspaceAction("business_advisor", "create"),
  async (req, res): Promise<void> => {
    const workspaceId = getWorkspaceCtx(req).workspaceId;
    const userId = (req as AuthedRequest).userId;
    const documentId = Number(req.body?.documentId);
    const chatId = req.body?.chatId != null ? Number(req.body.chatId) : undefined;
    const prompt = req.body?.prompt != null ? String(req.body.prompt) : undefined;
    if (!documentId || Number.isNaN(documentId)) {
      res.status(400).json({ error: "documentId is required" });
      return;
    }

    const [doc] = await db
      .select()
      .from(businessDocumentsTable)
      .where(and(
        eq(businessDocumentsTable.id, documentId),
        eq(businessDocumentsTable.workspaceId, workspaceId),
      ))
      .limit(1);
    if (!doc) {
      res.status(404).json({ error: "Document not found in this workspace" });
      return;
    }

    let hasAnalysis = await documentHasIndexedAnalysis(workspaceId, documentId);
    if (!hasAnalysis || doc.status !== "completed") {
      await db
        .update(businessDocumentsTable)
        .set({ status: "pending", updatedAt: new Date(), errorCode: null, errorMessage: null })
        .where(eq(businessDocumentsTable.id, documentId));
      await runBusinessDocumentProcessing(documentId);
      hasAnalysis = await documentHasIndexedAnalysis(workspaceId, documentId);
    }

    const [fresh] = await db
      .select()
      .from(businessDocumentsTable)
      .where(eq(businessDocumentsTable.id, documentId))
      .limit(1);

    const built = await buildAdvisorDocumentInsightReply({
      workspaceId,
      documentId,
      fileName: fresh?.fileName ?? doc.fileName,
      userPrompt: prompt,
      chatId: chatId && !Number.isNaN(chatId) ? chatId : undefined,
    });

    let assistantMessage = null;
    if (chatId && !Number.isNaN(chatId)) {
      const chat = await getBusinessAdvisorChatInWorkspace(chatId, workspaceId);
      if (chat) {
        assistantMessage = await saveBusinessAdvisorMessage({
          workspaceId,
          chatId,
          userId,
          role: "assistant",
          content: built.reply,
          documentId,
          metadata: {
            replyMode: built.mode,
            similarChunkIds: built.similar.map((s) => s.id),
            insight: true,
          },
          embed: true,
        });
      }
    }

    res.json({
      reply: built.reply,
      mode: built.mode,
      similar: built.similar,
      document: fresh ? sanitizeDocument(fresh) : sanitizeDocument(doc),
      assistantMessage,
      workspaceId,
    });
  },
);

router.post(
  "/workspaces/:workspaceId/business-advisor/messages",
  requireAuth,
  requireWorkspaceParamAccess,
  requireWorkspaceAction("business_advisor", "create"),
  async (req, res): Promise<void> => {
    const workspaceId = getWorkspaceCtx(req).workspaceId;
    const userId = (req as AuthedRequest).userId;
    const content = String(req.body?.content ?? "").trim();
    const role = String(req.body?.role ?? "user");
    const chatId = Number(req.body?.chatId);
    if (!chatId || Number.isNaN(chatId)) {
      res.status(400).json({ error: "chatId is required" });
      return;
    }
    if (!content) {
      res.status(400).json({ error: "content is required" });
      return;
    }
    if (role !== "user" && role !== "assistant" && role !== "system") {
      res.status(400).json({ error: "role must be user, assistant, or system" });
      return;
    }

    const chat = await getBusinessAdvisorChatInWorkspace(chatId, workspaceId);
    if (!chat) {
      res.status(404).json({ error: "Chat not found in this workspace" });
      return;
    }

    const documentId = req.body?.documentId != null ? Number(req.body.documentId) : null;
    const userMessage = await saveBusinessAdvisorMessage({
      workspaceId,
      chatId,
      userId,
      role: role as "user" | "assistant" | "system",
      content,
      documentId: documentId && !Number.isNaN(documentId) ? documentId : null,
      metadata: typeof req.body?.metadata === "object" && req.body.metadata ? req.body.metadata : {},
      embed: true,
      maybeSetChatTitle: role === "user",
    });

    let assistantMessage = null;
    let similar: Awaited<ReturnType<typeof retrieveSimilarWorkspaceChunks>> = [];
    if (role === "user" && req.body?.autoReply !== false) {
      const built = await buildAdvisorRecommendationReply(workspaceId, content, { chatId });
      similar = built.similar;
      assistantMessage = await saveBusinessAdvisorMessage({
        workspaceId,
        chatId,
        userId,
        role: "assistant",
        content: built.reply,
        metadata: {
          similarChunkIds: similar.map((s) => s.id),
          replyMode: built.mode,
        },
        embed: true,
      });
    }

    const refreshedChat = await getBusinessAdvisorChatInWorkspace(chatId, workspaceId);

    res.status(201).json({
      message: userMessage,
      assistantMessage,
      similar,
      chat: refreshedChat,
      workspaceId,
    });
  },
);

router.post(
  "/workspaces/:workspaceId/business-advisor/retrieve",
  requireAuth,
  requireWorkspaceParamAccess,
  requireWorkspaceView("business_advisor"),
  async (req, res): Promise<void> => {
    const workspaceId = getWorkspaceCtx(req).workspaceId;
    const query = String(req.body?.query ?? "").trim();
    if (!query) {
      res.status(400).json({ error: "query is required" });
      return;
    }
    const limit = req.body?.limit != null ? Number(req.body.limit) : 5;
    const chunks = await retrieveSimilarWorkspaceChunks(workspaceId, query, limit);
    res.json({ workspaceId, chunks });
  },
);

function sanitizeDocument(doc: typeof businessDocumentsTable.$inferSelect) {
  const { storageKey: _storageKey, ...rest } = doc;
  return rest;
}

export default router;
