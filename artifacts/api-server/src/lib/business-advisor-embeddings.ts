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
  await db
    .delete(businessAdvisorChatsTable)
    .where(eq(businessAdvisorChatsTable.workspaceId, workspaceId));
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
