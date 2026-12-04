import crypto from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, auditsTable, graphicsProjectsTable, type Audit } from "@workspace/db";

/** Fixed owner for public /walmart Create Listing drafts (no Clerk/native session). */
export const WALMART_GUEST_USER_ID = "walmart_public_guest";

const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_GUEST_GRAPHICS_IMAGES = 4;

function guestSecret(): string {
  return (
    process.env.WALMART_GUEST_SECRET?.trim()
    || process.env.AUTH_SESSION_SECRET?.trim()
    || "dev-walmart-guest-secret"
  );
}

function signPayload(payload: string): string {
  return crypto.createHmac("sha256", guestSecret()).update(payload).digest("base64url");
}

/** Opaque token bound to an audit id (HMAC). */
export function signWalmartGuestToken(auditId: number): string {
  const exp = Date.now() + TOKEN_TTL_MS;
  const payload = `${auditId}.${exp}`;
  return `${payload}.${signPayload(payload)}`;
}

export function verifyWalmartGuestToken(token: string, auditId: number): boolean {
  const parts = String(token ?? "").trim().split(".");
  if (parts.length !== 3) return false;
  const [idRaw, expRaw, sig] = parts;
  const id = Number.parseInt(String(idRaw), 10);
  const exp = Number.parseInt(String(expRaw), 10);
  if (!Number.isFinite(id) || id !== auditId) return false;
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  const payload = `${id}.${exp}`;
  const expected = signPayload(payload);
  try {
    return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  } catch {
    return false;
  }
}

export function readGuestTokenFromRequest(req: {
  headers: Record<string, unknown>;
  query?: Record<string, unknown>;
  body?: unknown;
}): string {
  const header = req.headers["x-walmart-guest-token"];
  if (typeof header === "string" && header.trim()) return header.trim();
  const q = req.query?.guestToken;
  if (typeof q === "string" && q.trim()) return q.trim();
  const body = req.body as { guestToken?: unknown } | undefined;
  if (typeof body?.guestToken === "string" && body.guestToken.trim()) return body.guestToken.trim();
  return "";
}

export function guestGraphicsImageCap(): number {
  return MAX_GUEST_GRAPHICS_IMAGES;
}

export async function loadWalmartGuestAudit(auditId: number): Promise<Audit | null> {
  if (!Number.isFinite(auditId) || auditId <= 0) return null;
  const [audit] = await db
    .select()
    .from(auditsTable)
    .where(and(
      eq(auditsTable.id, auditId),
      eq(auditsTable.userId, WALMART_GUEST_USER_ID),
      eq(auditsTable.isDeleted, 0),
    ))
    .limit(1);
  return audit ?? null;
}

export async function loadWalmartGuestAuditBundle(auditId: number) {
  const audit = await loadWalmartGuestAudit(auditId);
  if (!audit) return null;
  const [graphicsProject] = await db
    .select()
    .from(graphicsProjectsTable)
    .where(and(
      eq(graphicsProjectsTable.auditId, auditId),
      eq(graphicsProjectsTable.userId, WALMART_GUEST_USER_ID),
      eq(graphicsProjectsTable.isDeleted, 0),
    ))
    .limit(1);
  return { audit, graphicsProject: graphicsProject ?? null };
}

export async function loadWalmartGuestGraphicsProject(projectId: number) {
  if (!Number.isFinite(projectId) || projectId <= 0) return null;
  const [project] = await db
    .select()
    .from(graphicsProjectsTable)
    .where(and(
      eq(graphicsProjectsTable.id, projectId),
      eq(graphicsProjectsTable.userId, WALMART_GUEST_USER_ID),
      eq(graphicsProjectsTable.isDeleted, 0),
    ))
    .limit(1);
  return project ?? null;
}
