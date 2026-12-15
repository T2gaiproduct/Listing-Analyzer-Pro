import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import {
  BUSINESS_ADVISOR_EMBEDDING_DIMENSIONS,
  businessAdvisorChatsTable,
  businessAdvisorChunksTable,
  businessAdvisorMessagesTable,
  businessGoalsTable,
  db,
  type BusinessAdvisorChat,
  type BusinessAdvisorMessage,
} from "@workspace/db";
import { getOpenAIClient } from "./openai-client.js";

const EMBEDDING_MODEL = "text-embedding-3-small";
const ADVISOR_CHAT_MODEL = "gpt-4o-mini";
const MAX_CHARS_PER_CHUNK = 1800;
const CHUNK_OVERLAP = 200;
const MAX_CHUNKS_PER_SOURCE = 40;
/** Cosine distance threshold (pgvector <=>); lower = stricter. */
const MAX_RETRIEVE_DISTANCE = 0.48;

function normalizeWhitespace(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Split long text into overlapping chunks for better retrieval recall.
 * Prefers paragraph / sentence boundaries over mid-word cuts.
 */
export function splitIntoChunks(
  text: string,
  maxChars = MAX_CHARS_PER_CHUNK,
  overlap = CHUNK_OVERLAP,
): string[] {
  const cleaned = normalizeWhitespace(text);
  if (!cleaned) return [];
  if (cleaned.length <= maxChars) return [cleaned];

  const chunks: string[] = [];
  let start = 0;
  while (start < cleaned.length && chunks.length < MAX_CHUNKS_PER_SOURCE) {
    let end = Math.min(start + maxChars, cleaned.length);
    if (end < cleaned.length) {
      const window = cleaned.slice(start, end);
      const breakAt = Math.max(
        window.lastIndexOf("\n\n"),
        window.lastIndexOf("\n"),
        window.lastIndexOf(". "),
        window.lastIndexOf("; "),
      );
      if (breakAt > maxChars * 0.4) {
        end = start + breakAt + 1;
      }
    }
    const piece = cleaned.slice(start, end).trim();
    if (piece) chunks.push(piece);
    if (end >= cleaned.length) break;
    start = Math.max(0, end - overlap);
  }
  return chunks;
}

export type ChunkSourceType =
  | "message"
  | "document_ocr"
  | "document_metrics"
  | "document_summary";

export async function embedText(text: string): Promise<number[] | null> {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const client = await getOpenAIClient();
    const res = await client.embeddings.create({
      model: EMBEDDING_MODEL,
      input: trimmed.slice(0, 8000),
    });
    const vector = res.data[0]?.embedding;
    if (!vector || vector.length !== BUSINESS_ADVISOR_EMBEDDING_DIMENSIONS) {
      console.warn(
        `[business-advisor] unexpected embedding size ${vector?.length ?? 0}, expected ${BUSINESS_ADVISOR_EMBEDDING_DIMENSIONS}`,
      );
      return null;
    }
    return vector;
  } catch (err) {
    console.warn(
      "[business-advisor] embedding skipped:",
      err instanceof Error ? err.message : err,
    );
    return null;
  }
}

function titleFromContent(content: string): string {
  const cleaned = content.replace(/\s+/g, " ").trim();
  if (!cleaned) return "New chat";
  return cleaned.length > 56 ? `${cleaned.slice(0, 56)}…` : cleaned;
}

/** Move legacy messages (null chat_id) into a workspace default chat. */
export async function ensureLegacyMessagesHaveChat(
  workspaceId: number,
  userId: string,
): Promise<void> {
  const orphan = await db
    .select({ id: businessAdvisorMessagesTable.id })
    .from(businessAdvisorMessagesTable)
    .where(and(
      eq(businessAdvisorMessagesTable.workspaceId, workspaceId),
      isNull(businessAdvisorMessagesTable.chatId),
    ))
    .limit(1);
  if (!orphan.length) return;

  const [chat] = await db
    .insert(businessAdvisorChatsTable)
    .values({
      workspaceId,
      userId,
      title: "Previous chat",
      pinned: false,
    })
    .returning();
  if (!chat) return;

  await db
    .update(businessAdvisorMessagesTable)
    .set({ chatId: chat.id })
    .where(and(
      eq(businessAdvisorMessagesTable.workspaceId, workspaceId),
      isNull(businessAdvisorMessagesTable.chatId),
    ));
}

export async function listBusinessAdvisorChats(
  workspaceId: number,
): Promise<BusinessAdvisorChat[]> {
  return db
    .select()
    .from(businessAdvisorChatsTable)
    .where(eq(businessAdvisorChatsTable.workspaceId, workspaceId))
    .orderBy(desc(businessAdvisorChatsTable.pinned), desc(businessAdvisorChatsTable.updatedAt));
}

export async function createBusinessAdvisorChat(input: {
  workspaceId: number;
  userId: string;
  title?: string;
}): Promise<BusinessAdvisorChat> {
  const [chat] = await db
    .insert(businessAdvisorChatsTable)
    .values({
      workspaceId: input.workspaceId,
      userId: input.userId,
      title: (input.title?.trim() || "New chat").slice(0, 120),
    })
    .returning();
  if (!chat) throw new Error("Failed to create chat");
  return chat;
}

export async function getBusinessAdvisorChatInWorkspace(
  chatId: number,
  workspaceId: number,
): Promise<BusinessAdvisorChat | null> {
  const [chat] = await db
    .select()
    .from(businessAdvisorChatsTable)
    .where(and(
      eq(businessAdvisorChatsTable.id, chatId),
      eq(businessAdvisorChatsTable.workspaceId, workspaceId),
    ))
    .limit(1);
  return chat ?? null;
}

export async function updateBusinessAdvisorChat(input: {
  chatId: number;
  workspaceId: number;
  title?: string;
  pinned?: boolean;
}): Promise<BusinessAdvisorChat | null> {
  const existing = await getBusinessAdvisorChatInWorkspace(input.chatId, input.workspaceId);
  if (!existing) return null;

  const patch: Partial<typeof businessAdvisorChatsTable.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (input.title != null) {
    const title = input.title.trim().slice(0, 120);
    if (title) patch.title = title;
  }
  if (input.pinned != null) patch.pinned = input.pinned;

  const [updated] = await db
    .update(businessAdvisorChatsTable)
    .set(patch)
    .where(and(
      eq(businessAdvisorChatsTable.id, input.chatId),
      eq(businessAdvisorChatsTable.workspaceId, input.workspaceId),
    ))
    .returning();
  return updated ?? null;
}

export async function deleteBusinessAdvisorChat(
  chatId: number,
  workspaceId: number,
): Promise<boolean> {
  const existing = await getBusinessAdvisorChatInWorkspace(chatId, workspaceId);
  if (!existing) return false;

  const messages = await db
    .select({ id: businessAdvisorMessagesTable.id })
    .from(businessAdvisorMessagesTable)
    .where(and(
      eq(businessAdvisorMessagesTable.workspaceId, workspaceId),
      eq(businessAdvisorMessagesTable.chatId, chatId),
    ));
  const messageIds = messages.map((m) => m.id);
  if (messageIds.length) {
    for (const messageId of messageIds) {
      await db
        .delete(businessAdvisorChunksTable)
        .where(and(
          eq(businessAdvisorChunksTable.workspaceId, workspaceId),
          eq(businessAdvisorChunksTable.messageId, messageId),
        ));
    }
    await db
      .delete(businessAdvisorMessagesTable)
      .where(and(
        eq(businessAdvisorMessagesTable.workspaceId, workspaceId),
        eq(businessAdvisorMessagesTable.chatId, chatId),
      ));
  }

  await db
    .delete(businessAdvisorChatsTable)
    .where(and(
      eq(businessAdvisorChatsTable.id, chatId),
      eq(businessAdvisorChatsTable.workspaceId, workspaceId),
    ));
  return true;
}

export async function listBusinessAdvisorMessages(
  workspaceId: number,
  chatId: number,
  limit = 100,
): Promise<BusinessAdvisorMessage[]> {
  return db
    .select()
    .from(businessAdvisorMessagesTable)
    .where(and(
      eq(businessAdvisorMessagesTable.workspaceId, workspaceId),
      eq(businessAdvisorMessagesTable.chatId, chatId),
    ))
    .orderBy(asc(businessAdvisorMessagesTable.createdAt))
    .limit(Math.min(Math.max(limit, 1), 500));
}

export async function saveBusinessAdvisorMessage(input: {
  workspaceId: number;
  chatId: number;
  userId: string;
  role: "user" | "assistant" | "system";
  content: string;
  documentId?: number | null;
  metadata?: Record<string, unknown>;
  embed?: boolean;
  /** When true and chat still has default title, rename from first user message. */
  maybeSetChatTitle?: boolean;
}): Promise<BusinessAdvisorMessage> {
  const chat = await getBusinessAdvisorChatInWorkspace(input.chatId, input.workspaceId);
  if (!chat) throw new Error("Chat not found in this workspace");

  const [message] = await db
    .insert(businessAdvisorMessagesTable)
    .values({
      workspaceId: input.workspaceId,
      chatId: input.chatId,
      userId: input.userId,
      role: input.role,
      content: input.content,
      documentId: input.documentId ?? null,
      metadata: input.metadata ?? {},
    })
    .returning();

  if (!message) throw new Error("Failed to save message");

  await db
    .update(businessAdvisorChatsTable)
    .set({ updatedAt: new Date() })
    .where(and(
      eq(businessAdvisorChatsTable.id, input.chatId),
      eq(businessAdvisorChatsTable.workspaceId, input.workspaceId),
    ));

  if (
    input.maybeSetChatTitle
    && input.role === "user"
    && (chat.title === "New chat" || chat.title === "Previous chat")
  ) {
    await db
      .update(businessAdvisorChatsTable)
      .set({ title: titleFromContent(input.content), updatedAt: new Date() })
      .where(and(
        eq(businessAdvisorChatsTable.id, input.chatId),
        eq(businessAdvisorChatsTable.workspaceId, input.workspaceId),
      ));
  }

  if (input.embed !== false && input.content.trim()) {
    void indexMessageEmbedding(message).catch((err) => {
      console.warn("[business-advisor] index embedding failed", err);
    });
  }

  return message;
}

async function insertChunkRows(params: {
  workspaceId: number;
  messageId: number | null;
  documentId: number | null;
  sourceType: ChunkSourceType;
  texts: string[];
}): Promise<number> {
  const { workspaceId, messageId, documentId, sourceType, texts } = params;
  let inserted = 0;
  for (const text of texts) {
    const embedding = await embedText(text);
    if (!embedding) continue;
    await db.insert(businessAdvisorChunksTable).values({
      workspaceId,
      messageId,
      documentId,
      sourceType,
      chunkText: text,
      embedding,
    });
    inserted += 1;
  }
  return inserted;
}

async function indexMessageEmbedding(message: BusinessAdvisorMessage): Promise<void> {
  const texts = splitIntoChunks(message.content);
  if (texts.length === 0) return;

  await db
    .delete(businessAdvisorChunksTable)
    .where(and(
      eq(businessAdvisorChunksTable.workspaceId, message.workspaceId),
      eq(businessAdvisorChunksTable.messageId, message.id),
    ));

  await insertChunkRows({
    workspaceId: message.workspaceId,
    messageId: message.id,
    documentId: message.documentId ?? null,
    sourceType: "message",
    texts,
  });
}

/**
 * Replace all vector chunks for a document (OCR text, metric summary, narrative).
 */
export async function indexDocumentChunks(params: {
  workspaceId: number;
  documentId: number;
  ocrText?: string | null;
  metricsSummary?: string | null;
  documentSummary?: string | null;
}): Promise<{ ocr: number; metrics: number; summary: number }> {
  const { workspaceId, documentId, ocrText, metricsSummary, documentSummary } = params;
  const counts = { ocr: 0, metrics: 0, summary: 0 };

  await db
    .delete(businessAdvisorChunksTable)
    .where(and(
      eq(businessAdvisorChunksTable.workspaceId, workspaceId),
      eq(businessAdvisorChunksTable.documentId, documentId),
    ));

  if (ocrText?.trim()) {
    counts.ocr = await insertChunkRows({
      workspaceId,
      messageId: null,
      documentId,
      sourceType: "document_ocr",
      texts: splitIntoChunks(ocrText),
    });
  }
  if (metricsSummary?.trim()) {
    counts.metrics = await insertChunkRows({
      workspaceId,
      messageId: null,
      documentId,
      sourceType: "document_metrics",
      texts: splitIntoChunks(metricsSummary, 1200, 100),
    });
  }
  if (documentSummary?.trim()) {
    counts.summary = await insertChunkRows({
      workspaceId,
      messageId: null,
      documentId,
      sourceType: "document_summary",
      texts: splitIntoChunks(documentSummary, 1200, 100),
    });
  }

  return counts;
}

/**
 * Build a compact, retrieval-friendly summary of metric facts for a document.
 */
export function buildMetricsSummaryText(params: {
  filename: string;
  reportType: string;
  periodStart: Date | string | null;
  periodEnd: Date | string | null;
  facts: Array<{
    metricName: string;
    metricValue: number;
    currency?: string | null;
    asin?: string | null;
    sku?: string | null;
    metricDate?: Date | string | null;
  }>;
}): string {
  const { filename, reportType, periodStart, periodEnd, facts } = params;
  if (facts.length === 0) return "";

  const fmt = (d: Date | string | null) => {
    if (!d) return null;
    const iso = d instanceof Date ? d.toISOString() : String(d);
    return iso.slice(0, 10);
  };

  const header = [
    `Document metrics from ${filename}`,
    `report=${reportType}`,
    periodStart || periodEnd ? `range=${fmt(periodStart) || "?"} to ${fmt(periodEnd) || "?"}` : null,
    `${facts.length} facts`,
  ]
    .filter(Boolean)
    .join(" | ");

  const lines = facts.slice(0, 80).map((f) => {
    const money = f.currency ? ` ${f.currency}` : "";
    const product = [f.asin && `ASIN ${f.asin}`, f.sku && `SKU ${f.sku}`]
      .filter(Boolean)
      .join(" ");
    const when = f.metricDate ? ` @ ${fmt(f.metricDate)}` : "";
    return `- ${f.metricName}: ${f.metricValue}${money}${when}${product ? ` (${product})` : ""}`;
  });

  return [header, ...lines].join("\n");
}

export type SimilarChunk = {
  id: number;
  messageId: number | null;
  documentId: number | null;
  sourceType: string;
  chunkText: string;
  distance: number;
};

/** Cosine distance search — ALWAYS scoped to workspaceId. */
export async function retrieveSimilarWorkspaceChunks(
  workspaceId: number,
  query: string,
  limit = 8,
): Promise<SimilarChunk[]> {
  const embedding = await embedText(query);
  if (!embedding) return [];

  const fetchLimit = Math.min(Math.max(limit * 3, 12), 40);
  // Embedding values are floats from the API — safe to inline as a vector literal.
  const vectorSql = sql.raw(`'[${embedding.map((n) => Number(n)).join(",")}]'::vector`);
  const result = await db.execute(sql`
    SELECT
      id,
      message_id,
      document_id,
      source_type,
      chunk_text,
      (embedding <=> ${vectorSql}) AS distance
    FROM business_advisor_chunks
    WHERE workspace_id = ${workspaceId}
      AND embedding IS NOT NULL
    ORDER BY embedding <=> ${vectorSql}
    LIMIT ${fetchLimit}
  `);

  const list = (result as { rows?: Array<Record<string, unknown>> }).rows
    ?? (Array.isArray(result) ? result as Array<Record<string, unknown>> : []);

  const seen = new Set<string>();
  const out: SimilarChunk[] = [];
  for (const r of list) {
    const distance = Number(r.distance);
    if (!Number.isFinite(distance) || distance > MAX_RETRIEVE_DISTANCE) continue;
    const chunkText = String(r.chunk_text ?? "");
    const dedupeKey = normalizeWhitespace(chunkText).slice(0, 240).toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push({
      id: Number(r.id),
      messageId: r.message_id == null ? null : Number(r.message_id),
      documentId: r.document_id == null ? null : Number(r.document_id),
      sourceType: String(r.source_type ?? "message"),
      chunkText,
      distance,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** Format retrieved chunks for prompts / debugging. */
export function formatChunksForPrompt(chunks: SimilarChunk[]): string {
  if (chunks.length === 0) return "";
  return chunks
    .map((c, i) => {
      const origin =
        c.sourceType === "document_metrics"
          ? "metrics"
          : c.sourceType === "document_ocr"
            ? "document OCR"
            : c.sourceType === "document_summary"
              ? "document summary"
              : "chat";
      return `[Memory ${i + 1} · ${origin} · dist ${c.distance.toFixed(3)}]\n${c.chunkText}`;
    })
    .join("\n\n");
}

export async function deleteWorkspaceAdvisorChat(workspaceId: number): Promise<void> {
  await db
    .delete(businessAdvisorChunksTable)
    .where(eq(businessAdvisorChunksTable.workspaceId, workspaceId));
  await db
    .delete(businessAdvisorMessagesTable)
    .where(eq(businessAdvisorMessagesTable.workspaceId, workspaceId));
  await db
    .delete(businessAdvisorChatsTable)
    .where(eq(businessAdvisorChatsTable.workspaceId, workspaceId));
}

/** Fallback ack when LLM advisor reply is unavailable. */
export async function buildAdvisorAckWithMemory(
  workspaceId: number,
  userText: string,
): Promise<{ reply: string; similar: SimilarChunk[] }> {
  const similar = await retrieveSimilarWorkspaceChunks(workspaceId, userText, 6);
  const relevant = similar.filter((s) => Number.isFinite(s.distance) && s.distance < MAX_RETRIEVE_DISTANCE);

  if (relevant.length === 0) {
    return {
      similar,
      reply:
        "Got it. I saved this in your workspace chat memory. Attach any business document (Excel, CSV, PDF, Word, text, JSON, HTML, or images) and I’ll analyze it for this workspace.",
    };
  }

  const snippets = relevant
    .map((s) => {
      const tag =
        s.sourceType === "document_metrics"
          ? "metrics"
          : s.sourceType === "document_ocr"
            ? "OCR"
            : s.sourceType === "document_summary"
              ? "doc"
              : "chat";
      return `• [${tag}] ${s.chunkText.slice(0, 160)}${s.chunkText.length > 160 ? "…" : ""}`;
    })
    .join("\n");

  return {
    similar: relevant,
    reply:
      "Saved to this workspace’s memory. Related notes from earlier in this workspace only:\n"
      + `${snippets}\n\n`
      + "Attach any document anytime — I’ll analyze it and retrieve the right chunks when you ask.",
  };
}

async function loadWorkspaceGoalsSummary(workspaceId: number): Promise<string> {
  const goals = await db
    .select({
      goalType: businessGoalsTable.goalType,
      targetValue: businessGoalsTable.targetValue,
      targetPeriod: businessGoalsTable.targetPeriod,
      status: businessGoalsTable.status,
      notes: businessGoalsTable.notes,
      priority: businessGoalsTable.priority,
    })
    .from(businessGoalsTable)
    .where(eq(businessGoalsTable.workspaceId, workspaceId))
    .orderBy(desc(businessGoalsTable.priority), desc(businessGoalsTable.id))
    .limit(12);

  if (goals.length === 0) return "";
  return goals
    .map((g) => {
      const target = g.targetValue != null ? ` target=${g.targetValue}` : "";
      const period = g.targetPeriod ? ` period=${g.targetPeriod}` : "";
      const notes = g.notes?.trim() ? ` notes=${g.notes.trim().slice(0, 120)}` : "";
      return `- [${g.status}] ${g.goalType}${target}${period}${notes}`;
    })
    .join("\n");
}

async function loadRecentChatTurns(
  workspaceId: number,
  chatId: number | undefined,
  limit = 8,
): Promise<Array<{ role: "user" | "assistant" | "system"; content: string }>> {
  if (!chatId) return [];
  const messages = await listBusinessAdvisorMessages(workspaceId, chatId, limit);
  return messages
    .filter((m) => m.role === "user" || m.role === "assistant" || m.role === "system")
    .map((m) => ({
      role: m.role as "user" | "assistant" | "system",
      content: m.content.slice(0, 2000),
    }));
}

async function loadRecentDocumentMemory(workspaceId: number, limit = 4): Promise<string> {
  const rows = await db
    .select({
      sourceType: businessAdvisorChunksTable.sourceType,
      chunkText: businessAdvisorChunksTable.chunkText,
      documentId: businessAdvisorChunksTable.documentId,
    })
    .from(businessAdvisorChunksTable)
    .where(and(
      eq(businessAdvisorChunksTable.workspaceId, workspaceId),
      sql`${businessAdvisorChunksTable.sourceType} IN ('document_summary', 'document_metrics', 'document_ocr')`,
    ))
    .orderBy(desc(businessAdvisorChunksTable.id))
    .limit(limit);

  if (rows.length === 0) return "";
  return rows
    .map((r, i) => {
      const origin =
        r.sourceType === "document_metrics"
          ? "metrics"
          : r.sourceType === "document_ocr"
            ? "document OCR"
            : "document summary";
      const doc = r.documentId != null ? ` · doc #${r.documentId}` : "";
      return `[Recent ${i + 1} · ${origin}${doc}]\n${r.chunkText.slice(0, 2500)}`;
    })
    .join("\n\n");
}

/**
 * Analyze the user question with workspace-scoped RAG context and return
 * a concrete recommendation-style advisor reply (LLM). Falls back to ack on failure.
 */
export async function buildAdvisorRecommendationReply(
  workspaceId: number,
  userText: string,
  opts?: { chatId?: number },
): Promise<{ reply: string; similar: SimilarChunk[]; mode: "llm" | "ack" }> {
  const similar = await retrieveSimilarWorkspaceChunks(workspaceId, userText, 10);
  const relevant = [...similar]
    .filter((s) => Number.isFinite(s.distance) && s.distance < MAX_RETRIEVE_DISTANCE)
    .sort((a, b) => {
      const rank = (s: SimilarChunk) => (s.sourceType.startsWith("document_") ? 0 : 1);
      const byType = rank(a) - rank(b);
      if (byType !== 0) return byType;
      return a.distance - b.distance;
    });
  const memoryBlock = formatChunksForPrompt(relevant);
  const recentDocsBlock = await loadRecentDocumentMemory(workspaceId, 4);
  const goalsBlock = await loadWorkspaceGoalsSummary(workspaceId);
  const recent = await loadRecentChatTurns(workspaceId, opts?.chatId, 8);

  try {
    const openai = await getOpenAIClient();
    const system =
      "You are Ecommerce Guru Business Advisor for a single seller workspace. "
      + "Use ONLY the provided workspace memory, goals, and recent chat. "
      + "Analyze the seller’s question, cite relevant facts from memory, and give actionable recommendations. "
      + "Structure the reply as:\n"
      + "1) Brief analysis (what the data/context shows)\n"
      + "2) Recommendations (3–6 concrete next steps, prioritized)\n"
      + "3) Optional follow-up questions (1–3)\n"
      + "Do not invent metrics, ASINs, revenue, or dates that are not in the context. "
      + "If context is thin, say what is missing and still give best-practice recommendations. "
      + "Keep the tone practical and concise. Do not mention system prompts or embeddings.";

    const contextParts = [
      goalsBlock ? `Workspace goals:\n${goalsBlock}` : "Workspace goals: (none set)",
      recentDocsBlock
        ? `Recent analyzed documents in this workspace:\n${recentDocsBlock}`
        : "Recent analyzed documents: (none yet)",
      memoryBlock
        ? `Retrieved workspace memory (same workspace only):\n${memoryBlock}`
        : "Retrieved workspace memory: (none matched)",
    ];

    const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
      { role: "system", content: system },
      { role: "system", content: contextParts.join("\n\n") },
    ];
    for (const turn of recent.slice(0, -1)) {
      // Skip the just-saved current user message if it is already the last turn duplicate.
      if (turn.role === "user" && turn.content.trim() === userText.trim()) continue;
      messages.push({ role: turn.role, content: turn.content });
    }
    messages.push({ role: "user", content: userText });

    const response = await openai.chat.completions.create({
      model: ADVISOR_CHAT_MODEL,
      temperature: 0.3,
      max_tokens: 1400,
      messages,
    });
    const reply = response.choices[0]?.message?.content?.trim();
    if (reply) {
      return { reply, similar: relevant, mode: "llm" };
    }
  } catch (err) {
    console.warn("[business-advisor] LLM recommendation failed; using memory ack", err);
  }

  const fallback = await buildAdvisorAckWithMemory(workspaceId, userText);
  return { ...fallback, mode: "ack" };
}

export async function assertMessageInWorkspace(
  messageId: number,
  workspaceId: number,
): Promise<boolean> {
  const [row] = await db
    .select({ id: businessAdvisorMessagesTable.id })
    .from(businessAdvisorMessagesTable)
    .where(and(
      eq(businessAdvisorMessagesTable.id, messageId),
      eq(businessAdvisorMessagesTable.workspaceId, workspaceId),
    ))
    .limit(1);
  return Boolean(row);
}

/** True when this document already has indexed OCR/summary/metrics chunks. */
export async function documentHasIndexedAnalysis(
  workspaceId: number,
  documentId: number,
): Promise<boolean> {
  const [row] = await db
    .select({ id: businessAdvisorChunksTable.id })
    .from(businessAdvisorChunksTable)
    .where(and(
      eq(businessAdvisorChunksTable.workspaceId, workspaceId),
      eq(businessAdvisorChunksTable.documentId, documentId),
      sql`${businessAdvisorChunksTable.sourceType} IN ('document_summary', 'document_ocr', 'document_metrics')`,
    ))
    .limit(1);
  return Boolean(row);
}

async function loadDocumentAnalysisChunks(
  workspaceId: number,
  documentId: number,
  limit = 8,
): Promise<SimilarChunk[]> {
  const rows = await db
    .select({
      id: businessAdvisorChunksTable.id,
      messageId: businessAdvisorChunksTable.messageId,
      documentId: businessAdvisorChunksTable.documentId,
      sourceType: businessAdvisorChunksTable.sourceType,
      chunkText: businessAdvisorChunksTable.chunkText,
    })
    .from(businessAdvisorChunksTable)
    .where(and(
      eq(businessAdvisorChunksTable.workspaceId, workspaceId),
      eq(businessAdvisorChunksTable.documentId, documentId),
      sql`${businessAdvisorChunksTable.sourceType} IN ('document_summary', 'document_ocr', 'document_metrics')`,
    ))
    .orderBy(desc(businessAdvisorChunksTable.id))
    .limit(limit);

  return rows.map((r) => ({
    id: r.id,
    messageId: r.messageId ?? null,
    documentId: r.documentId ?? null,
    sourceType: r.sourceType,
    chunkText: r.chunkText,
    distance: 0,
  }));
}

/**
 * ChatGPT-style insight for an uploaded document/image using indexed analysis chunks.
 */
export async function buildAdvisorDocumentInsightReply(params: {
  workspaceId: number;
  documentId: number;
  fileName: string;
  userPrompt?: string;
  chatId?: number;
}): Promise<{ reply: string; similar: SimilarChunk[]; mode: "llm" | "ack" }> {
  const { workspaceId, documentId, fileName, userPrompt, chatId } = params;
  const docChunks = await loadDocumentAnalysisChunks(workspaceId, documentId, 10);
  const prompt =
    (userPrompt?.trim() || `Analyze this uploaded file: ${fileName}`)
    + `\n\n(Focus on document/image id ${documentId}: ${fileName})`;

  const similarFromQuery = await retrieveSimilarWorkspaceChunks(workspaceId, prompt, 6);
  const mergedMap = new Map<number, SimilarChunk>();
  for (const c of [...docChunks, ...similarFromQuery]) {
    if (!mergedMap.has(c.id)) mergedMap.set(c.id, c);
  }
  const similar = [...mergedMap.values()];
  const memoryBlock = formatChunksForPrompt(
    similar.filter((s) => s.documentId === documentId || s.sourceType.startsWith("document_")),
  ) || formatChunksForPrompt(similar);

  const goalsBlock = await loadWorkspaceGoalsSummary(workspaceId);
  const recent = await loadRecentChatTurns(workspaceId, chatId, 6);

  try {
    const openai = await getOpenAIClient();
    const system =
      "You are Ecommerce Guru Business Advisor with vision-document understanding (ChatGPT-style). "
      + "The user uploaded a file and wants to know what is in it and what to do next. "
      + "Use the provided document analysis / OCR / visual summary. "
      + "Clearly describe what the image or document contains, then give practical recommendations. "
      + "Structure:\n1) What this file shows\n2) Key details / text found\n3) Recommendations (actionable)\n"
      + "Do not invent facts not supported by the context. Do not mention checksums, deduplication, or internal processing.";

    const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
      { role: "system", content: system },
      {
        role: "system",
        content: [
          goalsBlock ? `Workspace goals:\n${goalsBlock}` : "Workspace goals: (none set)",
          memoryBlock
            ? `Document / memory context:\n${memoryBlock}`
            : `Document context: (not indexed yet for ${fileName})`,
        ].join("\n\n"),
      },
    ];
    for (const turn of recent) {
      if (turn.role === "user" && turn.content.trim() === (userPrompt || "").trim()) continue;
      messages.push({ role: turn.role, content: turn.content });
    }
    messages.push({ role: "user", content: prompt });

    const response = await openai.chat.completions.create({
      model: ADVISOR_CHAT_MODEL,
      temperature: 0.3,
      max_tokens: 1400,
      messages,
    });
    const reply = response.choices[0]?.message?.content?.trim();
    if (reply) return { reply, similar, mode: "llm" };
  } catch (err) {
    console.warn("[business-advisor] document insight LLM failed", err);
  }

  if (docChunks.length > 0) {
    return {
      similar: docChunks,
      mode: "ack",
      reply:
        `Here’s what I already extracted from **${fileName}**:\n\n`
        + docChunks.map((c) => c.chunkText.slice(0, 500)).join("\n\n")
        + "\n\nAsk a follow-up if you want recommendations.",
    };
  }

  return {
    similar: [],
    mode: "ack",
    reply:
      `I saved **${fileName}**, but I don’t have a visual/text analysis indexed yet. `
      + "Please re-upload or ask me to analyze it again in a moment.",
  };
}
