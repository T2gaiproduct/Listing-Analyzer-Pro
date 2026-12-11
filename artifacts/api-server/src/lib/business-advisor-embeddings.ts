import { and, eq, sql } from "drizzle-orm";
import {
  BUSINESS_ADVISOR_EMBEDDING_DIMENSIONS,
  businessAdvisorChunksTable,
  businessAdvisorMessagesTable,
  db,
  type BusinessAdvisorMessage,
} from "@workspace/db";
import { getOpenAIClient } from "./openai-client.js";

const EMBEDDING_MODEL = "text-embedding-3-small";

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

export async function listBusinessAdvisorMessages(
  workspaceId: number,
  limit = 100,
): Promise<BusinessAdvisorMessage[]> {
  return db
    .select()
    .from(businessAdvisorMessagesTable)
    .where(eq(businessAdvisorMessagesTable.workspaceId, workspaceId))
    .orderBy(businessAdvisorMessagesTable.createdAt)
    .limit(Math.min(Math.max(limit, 1), 500));
}

export async function saveBusinessAdvisorMessage(input: {
  workspaceId: number;
  userId: string;
  role: "user" | "assistant" | "system";
  content: string;
  documentId?: number | null;
  metadata?: Record<string, unknown>;
  embed?: boolean;
}): Promise<BusinessAdvisorMessage> {
  const [message] = await db
    .insert(businessAdvisorMessagesTable)
    .values({
      workspaceId: input.workspaceId,
      userId: input.userId,
      role: input.role,
      content: input.content,
      documentId: input.documentId ?? null,
      metadata: input.metadata ?? {},
    })
    .returning();

  if (!message) throw new Error("Failed to save message");

  if (input.embed !== false && input.content.trim()) {
    void indexMessageEmbedding(message).catch((err) => {
      console.warn("[business-advisor] index embedding failed", err);
    });
  }

  return message;
}

async function indexMessageEmbedding(message: BusinessAdvisorMessage): Promise<void> {
  const embedding = await embedText(message.content);
  if (!embedding) return;

  await db.insert(businessAdvisorChunksTable).values({
    workspaceId: message.workspaceId,
    messageId: message.id,
    chunkText: message.content.slice(0, 4000),
    embedding,
  });
}

export type SimilarChunk = {
  id: number;
  messageId: number;
  chunkText: string;
  distance: number;
};

/** Cosine distance search — ALWAYS scoped to workspaceId. */
export async function retrieveSimilarWorkspaceChunks(
  workspaceId: number,
  query: string,
  limit = 5,
): Promise<SimilarChunk[]> {
  const embedding = await embedText(query);
  if (!embedding) return [];

  // Embedding values are floats from the API — safe to inline as a vector literal.
  const vectorSql = sql.raw(`'[${embedding.map((n) => Number(n)).join(",")}]'::vector`);
  const result = await db.execute(sql`
    SELECT
      id,
      message_id,
      chunk_text,
      (embedding <=> ${vectorSql}) AS distance
    FROM business_advisor_chunks
    WHERE workspace_id = ${workspaceId}
      AND embedding IS NOT NULL
    ORDER BY embedding <=> ${vectorSql}
    LIMIT ${limit}
  `);

  const list = (result as { rows?: Array<Record<string, unknown>> }).rows
    ?? (Array.isArray(result) ? result as Array<Record<string, unknown>> : []);

  return list.map((r) => ({
    id: Number(r.id),
    messageId: Number(r.message_id),
    chunkText: String(r.chunk_text ?? ""),
    distance: Number(r.distance),
  }));
}

export async function deleteWorkspaceAdvisorChat(workspaceId: number): Promise<void> {
  await db
    .delete(businessAdvisorChunksTable)
    .where(eq(businessAdvisorChunksTable.workspaceId, workspaceId));
  await db
    .delete(businessAdvisorMessagesTable)
    .where(eq(businessAdvisorMessagesTable.workspaceId, workspaceId));
}

/** Build a short assistant reply using same-workspace retrieved context when available. */
export async function buildAdvisorAckWithMemory(
  workspaceId: number,
  userText: string,
): Promise<{ reply: string; similar: SimilarChunk[] }> {
  const similar = await retrieveSimilarWorkspaceChunks(workspaceId, userText, 3);
  const relevant = similar.filter((s) => Number.isFinite(s.distance) && s.distance < 0.45);

  if (relevant.length === 0) {
    return {
      similar,
      reply:
        "Got it. I saved this in your workspace chat memory. Attach an Excel/CSV Amazon ads or sales report when you want KPI facts extracted.",
    };
  }

  const snippets = relevant
    .map((s) => `• ${s.chunkText.slice(0, 160)}${s.chunkText.length > 160 ? "…" : ""}`)
    .join("\n");

  return {
    similar: relevant,
    reply:
      "Saved to this workspace’s memory. Related notes from earlier in this workspace only:\n"
      + `${snippets}\n\n`
      + "Attach Excel/CSV reports anytime to extract metrics.",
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
