import { Router, type IRouter } from "express";
import { and, asc, count, desc, eq, sql } from "drizzle-orm";
import fs from "node:fs";
import path from "node:path";
import {
  db,
  businessAdvisorChatsTable,
  businessAdvisorMessagesTable,
  businessDocumentsTable,
  businessMetricFactsTable,
  workspacesTable,
} from "@workspace/db";
import { requireAdmin } from "../lib/admin-auth.js";
import {
  absolutePathForStorageKey,
} from "../lib/business-document-storage.js";

const router: IRouter = Router();

router.get("/admin/business-advisor/overview", requireAdmin, async (_req, res): Promise<void> => {
  const [docs] = await db.select({ n: count() }).from(businessDocumentsTable);
  const [docsTrain] = await db
    .select({ n: count() })
    .from(businessDocumentsTable)
    .where(eq(businessDocumentsTable.trainingEligible, true));
  const [chats] = await db.select({ n: count() }).from(businessAdvisorChatsTable);
  const [chatsTrain] = await db
    .select({ n: count() })
    .from(businessAdvisorChatsTable)
    .where(eq(businessAdvisorChatsTable.trainingEligible, true));
  const [messages] = await db.select({ n: count() }).from(businessAdvisorMessagesTable);
  const [facts] = await db.select({ n: count() }).from(businessMetricFactsTable);

  res.json({
    documents: docs?.n ?? 0,
    documentsTrainingEligible: docsTrain?.n ?? 0,
    chats: chats?.n ?? 0,
    chatsTrainingEligible: chatsTrain?.n ?? 0,
    messages: messages?.n ?? 0,
    metricFacts: facts?.n ?? 0,
  });
});

router.get("/admin/business-advisor/documents", requireAdmin, async (req, res): Promise<void> => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const trainingOnly = req.query.trainingOnly === "1" || req.query.trainingOnly === "true";
  const workspaceId = req.query.workspaceId != null ? Number(req.query.workspaceId) : null;

  const conditions = [];
  if (trainingOnly) conditions.push(eq(businessDocumentsTable.trainingEligible, true));
  if (workspaceId && !Number.isNaN(workspaceId)) {
    conditions.push(eq(businessDocumentsTable.workspaceId, workspaceId));
  }
  const where = conditions.length ? and(...conditions) : undefined;

  const [totalRow] = await db
    .select({ n: count() })
    .from(businessDocumentsTable)
    .where(where);

  const rows = await db
    .select({
      id: businessDocumentsTable.id,
      workspaceId: businessDocumentsTable.workspaceId,
      workspaceName: workspacesTable.name,
      accountOwnerId: workspacesTable.accountOwnerId,
      uploadedBy: businessDocumentsTable.uploadedBy,
      fileName: businessDocumentsTable.fileName,
      mimeType: businessDocumentsTable.mimeType,
      fileSize: businessDocumentsTable.fileSize,
      fileType: businessDocumentsTable.fileType,
      reportType: businessDocumentsTable.reportType,
      status: businessDocumentsTable.status,
      trainingEligible: businessDocumentsTable.trainingEligible,
      errorMessage: businessDocumentsTable.errorMessage,
      createdAt: businessDocumentsTable.createdAt,
      updatedAt: businessDocumentsTable.updatedAt,
    })
    .from(businessDocumentsTable)
    .leftJoin(workspacesTable, eq(workspacesTable.id, businessDocumentsTable.workspaceId))
    .where(where)
    .orderBy(desc(businessDocumentsTable.id))
    .limit(limit)
    .offset(offset);

  res.json({ documents: rows, total: totalRow?.n ?? 0, limit, offset });
});

router.patch("/admin/business-advisor/documents/:id", requireAdmin, async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!id || Number.isNaN(id)) {
    res.status(400).json({ error: "Invalid document id" });
    return;
  }
  if (typeof req.body?.trainingEligible !== "boolean") {
    res.status(400).json({ error: "trainingEligible boolean required" });
    return;
  }
  const [updated] = await db
    .update(businessDocumentsTable)
    .set({
      trainingEligible: req.body.trainingEligible,
      updatedAt: new Date(),
    })
    .where(eq(businessDocumentsTable.id, id))
    .returning();
  if (!updated) {
    res.status(404).json({ error: "Document not found" });
    return;
  }
  const { storageKey: _s, ...rest } = updated;
  res.json({ document: rest });
});

router.get("/admin/business-advisor/documents/:id/download", requireAdmin, async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!id || Number.isNaN(id)) {
    res.status(400).json({ error: "Invalid document id" });
    return;
  }
  const [doc] = await db
    .select()
    .from(businessDocumentsTable)
    .where(eq(businessDocumentsTable.id, id))
    .limit(1);
  if (!doc) {
    res.status(404).json({ error: "Document not found" });
    return;
  }
  try {
    const abs = absolutePathForStorageKey(doc.storageKey);
    if (!fs.existsSync(abs)) {
      res.status(404).json({ error: "File missing on disk" });
      return;
    }
    res.setHeader("Content-Type", doc.mimeType || "application/octet-stream");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${path.basename(doc.fileName).replace(/"/g, "")}"`,
    );
    fs.createReadStream(abs).pipe(res);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : "Download failed",
    });
  }
});

router.get("/admin/business-advisor/chats", requireAdmin, async (req, res): Promise<void> => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const trainingOnly = req.query.trainingOnly === "1" || req.query.trainingOnly === "true";
  const workspaceId = req.query.workspaceId != null ? Number(req.query.workspaceId) : null;

  const conditions = [];
  if (trainingOnly) conditions.push(eq(businessAdvisorChatsTable.trainingEligible, true));
  if (workspaceId && !Number.isNaN(workspaceId)) {
    conditions.push(eq(businessAdvisorChatsTable.workspaceId, workspaceId));
  }
  const where = conditions.length ? and(...conditions) : undefined;

  const [totalRow] = await db
    .select({ n: count() })
    .from(businessAdvisorChatsTable)
    .where(where);

  const rows = await db
    .select({
      id: businessAdvisorChatsTable.id,
      workspaceId: businessAdvisorChatsTable.workspaceId,
      workspaceName: workspacesTable.name,
      accountOwnerId: workspacesTable.accountOwnerId,
      userId: businessAdvisorChatsTable.userId,
      title: businessAdvisorChatsTable.title,
      pinned: businessAdvisorChatsTable.pinned,
      trainingEligible: businessAdvisorChatsTable.trainingEligible,
      createdAt: businessAdvisorChatsTable.createdAt,
      updatedAt: businessAdvisorChatsTable.updatedAt,
      messageCount: sql<number>`coalesce((
        select count(*)::int from business_advisor_messages m
        where m.chat_id = ${businessAdvisorChatsTable.id}
      ), 0)`,
    })
    .from(businessAdvisorChatsTable)
    .leftJoin(workspacesTable, eq(workspacesTable.id, businessAdvisorChatsTable.workspaceId))
    .where(where)
    .orderBy(desc(businessAdvisorChatsTable.updatedAt))
    .limit(limit)
    .offset(offset);

  res.json({
    chats: rows.map((r) => ({ ...r, messageCount: Number(r.messageCount) || 0 })),
    total: totalRow?.n ?? 0,
    limit,
    offset,
  });
});

router.patch("/admin/business-advisor/chats/:id", requireAdmin, async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!id || Number.isNaN(id)) {
    res.status(400).json({ error: "Invalid chat id" });
    return;
  }
  if (typeof req.body?.trainingEligible !== "boolean") {
    res.status(400).json({ error: "trainingEligible boolean required" });
    return;
  }
  const [updated] = await db
    .update(businessAdvisorChatsTable)
    .set({
      trainingEligible: req.body.trainingEligible,
      updatedAt: new Date(),
    })
    .where(eq(businessAdvisorChatsTable.id, id))
    .returning();
  if (!updated) {
    res.status(404).json({ error: "Chat not found" });
    return;
  }
  res.json({ chat: updated });
});

router.get("/admin/business-advisor/chats/:id/messages", requireAdmin, async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!id || Number.isNaN(id)) {
    res.status(400).json({ error: "Invalid chat id" });
    return;
  }
  const [chat] = await db
    .select()
    .from(businessAdvisorChatsTable)
    .where(eq(businessAdvisorChatsTable.id, id))
    .limit(1);
  if (!chat) {
    res.status(404).json({ error: "Chat not found" });
    return;
  }
  const messages = await db
    .select()
    .from(businessAdvisorMessagesTable)
    .where(eq(businessAdvisorMessagesTable.chatId, id))
    .orderBy(asc(businessAdvisorMessagesTable.createdAt))
    .limit(500);
  res.json({ chat, messages });
});

/**
 * Export training corpus as JSONL.
 * Only includes rows marked trainingEligible unless includeAll=true (admin escape hatch).
 */
router.get("/admin/business-advisor/export", requireAdmin, async (req, res): Promise<void> => {
  const kind = String(req.query.kind || "all");
  const includeAll = req.query.includeAll === "1" || req.query.includeAll === "true";
  const trainingFilter = includeAll ? undefined : true;

  const lines: string[] = [];

  if (kind === "documents" || kind === "all") {
    const docs = await db
      .select({
        id: businessDocumentsTable.id,
        workspaceId: businessDocumentsTable.workspaceId,
        uploadedBy: businessDocumentsTable.uploadedBy,
        fileName: businessDocumentsTable.fileName,
        fileType: businessDocumentsTable.fileType,
        reportType: businessDocumentsTable.reportType,
        status: businessDocumentsTable.status,
        trainingEligible: businessDocumentsTable.trainingEligible,
        createdAt: businessDocumentsTable.createdAt,
      })
      .from(businessDocumentsTable)
      .where(
        trainingFilter == null
          ? undefined
          : eq(businessDocumentsTable.trainingEligible, true),
      )
      .orderBy(desc(businessDocumentsTable.id))
      .limit(5000);

    for (const doc of docs) {
      lines.push(JSON.stringify({
        type: "business_document",
        ...doc,
        createdAt: doc.createdAt?.toISOString?.() ?? doc.createdAt,
      }));
    }
  }

  if (kind === "messages" || kind === "chats" || kind === "all") {
    const chatConditions = trainingFilter == null
      ? undefined
      : eq(businessAdvisorChatsTable.trainingEligible, true);
    const chats = await db
      .select()
      .from(businessAdvisorChatsTable)
      .where(chatConditions)
      .orderBy(desc(businessAdvisorChatsTable.id))
      .limit(2000);

    for (const chat of chats) {
      const messages = await db
        .select({
          id: businessAdvisorMessagesTable.id,
          role: businessAdvisorMessagesTable.role,
          content: businessAdvisorMessagesTable.content,
          documentId: businessAdvisorMessagesTable.documentId,
          createdAt: businessAdvisorMessagesTable.createdAt,
        })
        .from(businessAdvisorMessagesTable)
        .where(eq(businessAdvisorMessagesTable.chatId, chat.id))
        .orderBy(businessAdvisorMessagesTable.createdAt)
        .limit(500);

      lines.push(JSON.stringify({
        type: "business_advisor_chat",
        chatId: chat.id,
        workspaceId: chat.workspaceId,
        userId: chat.userId,
        title: chat.title,
        trainingEligible: chat.trainingEligible,
        messages: messages.map((m) => ({
          ...m,
          createdAt: m.createdAt?.toISOString?.() ?? m.createdAt,
        })),
      }));
    }
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="business-advisor-training-${kind}-${stamp}.jsonl"`,
  );
  res.send(lines.join("\n") + (lines.length ? "\n" : ""));
});

export default router;
