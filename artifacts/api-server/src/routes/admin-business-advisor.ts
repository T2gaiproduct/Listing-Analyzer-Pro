import { Router, type IRouter } from "express";
import { and, asc, count, desc, eq, inArray, sql } from "drizzle-orm";
import fs from "node:fs";
import path from "node:path";
import {
  db,
  authCredentialsTable,
  businessAdvisorChatsTable,
  businessAdvisorMessagesTable,
  businessDocumentsTable,
  businessMetricFactsTable,
  userProfilesTable,
  workspacesTable,
} from "@workspace/db";
import { requireAdmin } from "../lib/admin-auth.js";
import { absolutePathForStorageKey } from "../lib/business-document-storage.js";
import {
  chatToFineTuneExample,
  examplesToJsonl,
  type FineTuneExample,
  validateFineTuneExample,
} from "../lib/business-advisor-finetune.js";

const router: IRouter = Router();

type CustomerLabel = {
  customerName: string | null;
  customerEmail: string | null;
  companyName: string | null;
};

async function resolveCustomerLabels(userIds: string[]): Promise<Map<string, CustomerLabel>> {
  const unique = [...new Set(userIds.filter(Boolean))];
  const out = new Map<string, CustomerLabel>();
  if (!unique.length) return out;

  const profiles = await db
    .select({
      userId: userProfilesTable.userId,
      fullName: userProfilesTable.fullName,
      loginEmail: userProfilesTable.loginEmail,
      companyName: userProfilesTable.companyName,
    })
    .from(userProfilesTable)
    .where(inArray(userProfilesTable.userId, unique));
  const profileById = new Map(profiles.map((p) => [p.userId, p]));

  const creds = await db
    .select({
      userId: authCredentialsTable.userId,
      email: authCredentialsTable.email,
    })
    .from(authCredentialsTable)
    .where(inArray(authCredentialsTable.userId, unique));
  const credById = new Map(creds.map((c) => [c.userId, c.email]));

  for (const userId of unique) {
    const profile = profileById.get(userId);
    let customerName = profile?.fullName?.trim() || null;
    const customerEmail = (profile?.loginEmail?.trim() || credById.get(userId) || null) as string | null;
    const companyName = profile?.companyName?.trim() || null;
    if (!customerName && customerEmail) customerName = customerEmail;
    out.set(userId, { customerName, customerEmail, companyName });
  }

  return out;
}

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
  const [accounts] = await db
    .select({
      n: sql<number>`count(distinct ${workspacesTable.accountOwnerId})::int`,
    })
    .from(workspacesTable)
    .where(
      sql`${workspacesTable.id} in (
        select workspace_id from business_documents
        union
        select workspace_id from business_advisor_chats
      )`,
    );

  res.json({
    accounts: Number(accounts?.n) || 0,
    documents: docs?.n ?? 0,
    documentsTrainingEligible: docsTrain?.n ?? 0,
    chats: chats?.n ?? 0,
    chatsTrainingEligible: chatsTrain?.n ?? 0,
    messages: messages?.n ?? 0,
    metricFacts: facts?.n ?? 0,
  });
});

/**
 * Account-wise tree for agency plans: customer → workspaces → uploads/chats.
 */
router.get("/admin/business-advisor/accounts", requireAdmin, async (req, res): Promise<void> => {
  const trainingOnly = req.query.trainingOnly === "1" || req.query.trainingOnly === "true";
  const q = String(req.query.q ?? "").trim().toLowerCase();

  const docConditions = trainingOnly
    ? [eq(businessDocumentsTable.trainingEligible, true)]
    : [];
  const chatConditions = trainingOnly
    ? [eq(businessAdvisorChatsTable.trainingEligible, true)]
    : [];

  const documents = await db
    .select({
      id: businessDocumentsTable.id,
      workspaceId: businessDocumentsTable.workspaceId,
      workspaceName: workspacesTable.name,
      accountOwnerId: workspacesTable.accountOwnerId,
      isDefault: workspacesTable.isDefault,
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
    })
    .from(businessDocumentsTable)
    .innerJoin(workspacesTable, eq(workspacesTable.id, businessDocumentsTable.workspaceId))
    .where(docConditions.length ? and(...docConditions) : undefined)
    .orderBy(desc(businessDocumentsTable.id))
    .limit(5000);

  const chats = await db
    .select({
      id: businessAdvisorChatsTable.id,
      workspaceId: businessAdvisorChatsTable.workspaceId,
      workspaceName: workspacesTable.name,
      accountOwnerId: workspacesTable.accountOwnerId,
      isDefault: workspacesTable.isDefault,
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
    .innerJoin(workspacesTable, eq(workspacesTable.id, businessAdvisorChatsTable.workspaceId))
    .where(chatConditions.length ? and(...chatConditions) : undefined)
    .orderBy(desc(businessAdvisorChatsTable.updatedAt))
    .limit(5000);

  const ownerIds = [
    ...new Set([
      ...documents.map((d) => d.accountOwnerId).filter(Boolean),
      ...chats.map((c) => c.accountOwnerId).filter(Boolean),
    ]),
  ] as string[];

  const labels = await resolveCustomerLabels(ownerIds);

  type WsBucket = {
    workspaceId: number;
    workspaceName: string;
    isDefault: boolean;
    documents: typeof documents;
    chats: Array<(typeof chats)[number] & { messageCount: number }>;
  };

  type AccountBucket = {
    accountOwnerId: string;
    customerName: string | null;
    customerEmail: string | null;
    companyName: string | null;
    workspaces: Map<number, WsBucket>;
  };

  const accountsMap = new Map<string, AccountBucket>();

  function ensureAccount(ownerId: string): AccountBucket {
    let acc = accountsMap.get(ownerId);
    if (!acc) {
      const label = labels.get(ownerId);
      acc = {
        accountOwnerId: ownerId,
        customerName: label?.customerName ?? null,
        customerEmail: label?.customerEmail ?? null,
        companyName: label?.companyName ?? null,
        workspaces: new Map(),
      };
      accountsMap.set(ownerId, acc);
    }
    return acc;
  }

  function ensureWorkspace(
    acc: AccountBucket,
    workspaceId: number,
    workspaceName: string | null,
    isDefault: boolean | null,
  ): WsBucket {
    let ws = acc.workspaces.get(workspaceId);
    if (!ws) {
      ws = {
        workspaceId,
        workspaceName: workspaceName || `Workspace ${workspaceId}`,
        isDefault: Boolean(isDefault),
        documents: [],
        chats: [],
      };
      acc.workspaces.set(workspaceId, ws);
    }
    return ws;
  }

  for (const doc of documents) {
    if (!doc.accountOwnerId) continue;
    const acc = ensureAccount(doc.accountOwnerId);
    const ws = ensureWorkspace(acc, doc.workspaceId, doc.workspaceName, doc.isDefault);
    ws.documents.push(doc);
  }

  for (const chat of chats) {
    if (!chat.accountOwnerId) continue;
    const acc = ensureAccount(chat.accountOwnerId);
    const ws = ensureWorkspace(acc, chat.workspaceId, chat.workspaceName, chat.isDefault);
    ws.chats.push({ ...chat, messageCount: Number(chat.messageCount) || 0 });
  }

  let accounts = [...accountsMap.values()].map((acc) => {
    const workspaces = [...acc.workspaces.values()]
      .map((ws) => ({
        ...ws,
        documentCount: ws.documents.length,
        chatCount: ws.chats.length,
      }))
      .sort((a, b) => {
        if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
        return a.workspaceName.localeCompare(b.workspaceName);
      });

    return {
      accountOwnerId: acc.accountOwnerId,
      customerName: acc.customerName,
      customerEmail: acc.customerEmail,
      companyName: acc.companyName,
      workspaceCount: workspaces.length,
      documentCount: workspaces.reduce((n, w) => n + w.documentCount, 0),
      chatCount: workspaces.reduce((n, w) => n + w.chatCount, 0),
      workspaces,
    };
  });

  if (q) {
    accounts = accounts.filter((a) => {
      const hay = [
        a.customerName,
        a.customerEmail,
        a.companyName,
        a.accountOwnerId,
        ...a.workspaces.map((w) => w.workspaceName),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }

  accounts.sort((a, b) => {
    const an = (a.customerName || a.customerEmail || a.accountOwnerId).toLowerCase();
    const bn = (b.customerName || b.customerEmail || b.accountOwnerId).toLowerCase();
    return an.localeCompare(bn);
  });

  res.json({
    accounts,
    totalAccounts: accounts.length,
  });
});

router.get("/admin/business-advisor/documents", requireAdmin, async (req, res): Promise<void> => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const trainingOnly = req.query.trainingOnly === "1" || req.query.trainingOnly === "true";
  const workspaceId = req.query.workspaceId != null ? Number(req.query.workspaceId) : null;
  const accountOwnerId = req.query.accountOwnerId != null
    ? String(req.query.accountOwnerId)
    : null;

  const conditions = [];
  if (trainingOnly) conditions.push(eq(businessDocumentsTable.trainingEligible, true));
  if (workspaceId && !Number.isNaN(workspaceId)) {
    conditions.push(eq(businessDocumentsTable.workspaceId, workspaceId));
  }
  if (accountOwnerId) {
    conditions.push(eq(workspacesTable.accountOwnerId, accountOwnerId));
  }
  const where = conditions.length ? and(...conditions) : undefined;

  const [totalRow] = await db
    .select({ n: count() })
    .from(businessDocumentsTable)
    .innerJoin(workspacesTable, eq(workspacesTable.id, businessDocumentsTable.workspaceId))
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
    .innerJoin(workspacesTable, eq(workspacesTable.id, businessDocumentsTable.workspaceId))
    .where(where)
    .orderBy(desc(businessDocumentsTable.id))
    .limit(limit)
    .offset(offset);

  const labels = await resolveCustomerLabels(
    rows.map((r) => r.accountOwnerId).filter(Boolean) as string[],
  );

  res.json({
    documents: rows.map((r) => ({
      ...r,
      customerName: r.accountOwnerId ? labels.get(r.accountOwnerId)?.customerName ?? null : null,
      customerEmail: r.accountOwnerId ? labels.get(r.accountOwnerId)?.customerEmail ?? null : null,
    })),
    total: totalRow?.n ?? 0,
    limit,
    offset,
  });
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
  const accountOwnerId = req.query.accountOwnerId != null
    ? String(req.query.accountOwnerId)
    : null;

  const conditions = [];
  if (trainingOnly) conditions.push(eq(businessAdvisorChatsTable.trainingEligible, true));
  if (workspaceId && !Number.isNaN(workspaceId)) {
    conditions.push(eq(businessAdvisorChatsTable.workspaceId, workspaceId));
  }
  if (accountOwnerId) {
    conditions.push(eq(workspacesTable.accountOwnerId, accountOwnerId));
  }
  const where = conditions.length ? and(...conditions) : undefined;

  const [totalRow] = await db
    .select({ n: count() })
    .from(businessAdvisorChatsTable)
    .innerJoin(workspacesTable, eq(workspacesTable.id, businessAdvisorChatsTable.workspaceId))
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
    .innerJoin(workspacesTable, eq(workspacesTable.id, businessAdvisorChatsTable.workspaceId))
    .where(where)
    .orderBy(desc(businessAdvisorChatsTable.updatedAt))
    .limit(limit)
    .offset(offset);

  const labels = await resolveCustomerLabels(
    rows.map((r) => r.accountOwnerId).filter(Boolean) as string[],
  );

  res.json({
    chats: rows.map((r) => ({
      ...r,
      messageCount: Number(r.messageCount) || 0,
      customerName: r.accountOwnerId ? labels.get(r.accountOwnerId)?.customerName ?? null : null,
      customerEmail: r.accountOwnerId ? labels.get(r.accountOwnerId)?.customerEmail ?? null : null,
    })),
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
        workspaceName: workspacesTable.name,
        accountOwnerId: workspacesTable.accountOwnerId,
        uploadedBy: businessDocumentsTable.uploadedBy,
        fileName: businessDocumentsTable.fileName,
        fileType: businessDocumentsTable.fileType,
        reportType: businessDocumentsTable.reportType,
        status: businessDocumentsTable.status,
        trainingEligible: businessDocumentsTable.trainingEligible,
        createdAt: businessDocumentsTable.createdAt,
      })
      .from(businessDocumentsTable)
      .leftJoin(workspacesTable, eq(workspacesTable.id, businessDocumentsTable.workspaceId))
      .where(
        trainingFilter == null
          ? undefined
          : eq(businessDocumentsTable.trainingEligible, true),
      )
      .orderBy(desc(businessDocumentsTable.id))
      .limit(5000);

    const labels = await resolveCustomerLabels(
      docs.map((d) => d.accountOwnerId).filter(Boolean) as string[],
    );

    for (const doc of docs) {
      const label = doc.accountOwnerId ? labels.get(doc.accountOwnerId) : null;
      lines.push(JSON.stringify({
        type: "business_document",
        ...doc,
        customerName: label?.customerName ?? null,
        customerEmail: label?.customerEmail ?? null,
        createdAt: doc.createdAt?.toISOString?.() ?? doc.createdAt,
      }));
    }
  }

  if (kind === "messages" || kind === "chats" || kind === "all") {
    const chatConditions = trainingFilter == null
      ? undefined
      : eq(businessAdvisorChatsTable.trainingEligible, true);
    const chats = await db
      .select({
        id: businessAdvisorChatsTable.id,
        workspaceId: businessAdvisorChatsTable.workspaceId,
        workspaceName: workspacesTable.name,
        accountOwnerId: workspacesTable.accountOwnerId,
        userId: businessAdvisorChatsTable.userId,
        title: businessAdvisorChatsTable.title,
        trainingEligible: businessAdvisorChatsTable.trainingEligible,
      })
      .from(businessAdvisorChatsTable)
      .leftJoin(workspacesTable, eq(workspacesTable.id, businessAdvisorChatsTable.workspaceId))
      .where(chatConditions)
      .orderBy(desc(businessAdvisorChatsTable.id))
      .limit(2000);

    const labels = await resolveCustomerLabels(
      chats.map((c) => c.accountOwnerId).filter(Boolean) as string[],
    );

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
        .orderBy(asc(businessAdvisorMessagesTable.createdAt))
        .limit(500);

      const label = chat.accountOwnerId ? labels.get(chat.accountOwnerId) : null;
      lines.push(JSON.stringify({
        type: "business_advisor_chat",
        chatId: chat.id,
        workspaceId: chat.workspaceId,
        workspaceName: chat.workspaceName,
        accountOwnerId: chat.accountOwnerId,
        customerName: label?.customerName ?? null,
        customerEmail: label?.customerEmail ?? null,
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

async function collectFineTuneExamples(): Promise<{
  examples: FineTuneExample[];
  eligibleChats: number;
  skipped: Array<{ chatId: number; title: string; reason: string }>;
}> {
  const chats = await db
    .select({
      id: businessAdvisorChatsTable.id,
      title: businessAdvisorChatsTable.title,
    })
    .from(businessAdvisorChatsTable)
    .where(eq(businessAdvisorChatsTable.trainingEligible, true))
    .orderBy(desc(businessAdvisorChatsTable.id))
    .limit(2000);

  const examples: FineTuneExample[] = [];
  const skipped: Array<{ chatId: number; title: string; reason: string }> = [];

  for (const chat of chats) {
    const messages = await db
      .select({
        role: businessAdvisorMessagesTable.role,
        content: businessAdvisorMessagesTable.content,
      })
      .from(businessAdvisorMessagesTable)
      .where(eq(businessAdvisorMessagesTable.chatId, chat.id))
      .orderBy(asc(businessAdvisorMessagesTable.createdAt))
      .limit(500);

    const example = chatToFineTuneExample(messages);
    if (!example) {
      skipped.push({
        chatId: chat.id,
        title: chat.title,
        reason: "No usable user→assistant turns after cleaning",
      });
      continue;
    }
    const invalid = validateFineTuneExample(example);
    if (invalid) {
      skipped.push({ chatId: chat.id, title: chat.title, reason: invalid });
      continue;
    }
    examples.push(example);
  }

  return { examples, eligibleChats: chats.length, skipped };
}

router.get("/admin/business-advisor/finetune-preview", requireAdmin, async (_req, res): Promise<void> => {
  const built = await collectFineTuneExamples();
  res.json({
    eligibleChats: built.eligibleChats,
    exampleCount: built.examples.length,
    skippedCount: built.skipped.length,
    skipped: built.skipped.slice(0, 50),
    sample: built.examples[0] ?? null,
  });
});

router.get("/admin/business-advisor/finetune-export", requireAdmin, async (_req, res): Promise<void> => {
  const built = await collectFineTuneExamples();
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="business-advisor-finetune-${stamp}.jsonl"`,
  );
  res.setHeader("X-FineTune-Examples", String(built.examples.length));
  res.send(examplesToJsonl(built.examples));
});

export default router;
