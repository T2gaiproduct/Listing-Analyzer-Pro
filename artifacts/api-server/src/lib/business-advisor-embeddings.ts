import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import {
  BUSINESS_ADVISOR_EMBEDDING_DIMENSIONS,
  businessAdvisorChatsTable,
  businessAdvisorChunksTable,
  businessAdvisorMessagesTable,
  db,
  type BusinessAdvisorChat,
  type BusinessAdvisorMessage,
} from "@workspace/db";
import { getOpenAIClient } from "./openai-client.js";

const EMBEDDING_MODEL = "text-embedding-3-small";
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

/** Build a short assistant reply using same-workspace retrieved context when available. */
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
