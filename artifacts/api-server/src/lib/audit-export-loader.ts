import { and, desc, eq } from "drizzle-orm";
import type { Request } from "express";
import { getRequestUserId } from "./request-auth.js";
import { db, auditsTable, graphicsProjectsTable } from "@workspace/db";
import type { TeamAuthedRequest } from "../middlewares/team-auth.js";
import {
  getAccountOwnerId,
  getActiveWorkspaceId,
  getWorkspaceCtx,
  loadWorkedProjects,
  viewOwnIdFilter,
  workspaceOwnerFilter,
} from "./workspace-route-helpers.js";

const ADMIN_USER_IDS = (process.env.ADMIN_USER_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean);

interface AuthedRequest extends Request {
  userId: string;
}

function isAdmin(userId: string): boolean {
  return ADMIN_USER_IDS.includes(userId);
}

function getEffectiveUserId(req: Request): string {
  if ((req as { workspace?: unknown }).workspace) return getAccountOwnerId(req);
  const team = (req as TeamAuthedRequest).team;
  return team?.ownerUserId ?? getRequestUserId(req) ?? (req as AuthedRequest).userId;
}

async function auditScopeWhere(
  req: Request,
  extra?: ReturnType<typeof and>,
  workspaceIdOverride?: number,
) {
  const ownerId = getEffectiveUserId(req);
  const workspaceId = workspaceIdOverride ?? getActiveWorkspaceId(req);
  const worked = await loadWorkedProjects(req);
  const ownFilter = viewOwnIdFilter(getWorkspaceCtx(req), "audits", worked, "audit", auditsTable);
  return and(
    workspaceOwnerFilter(auditsTable, auditsTable, ownerId, workspaceId),
    eq(auditsTable.isDeleted, 0),
    ownFilter,
    extra,
  );
}

export async function loadAuditForExport(
  req: Request,
  auditId: number,
  opts?: { workspaceId?: number },
) {
  const userId = getRequestUserId(req) ?? (req as AuthedRequest).userId;
  const workspaceOverride = opts?.workspaceId;
  const whereClause = isAdmin(userId)
    ? and(eq(auditsTable.id, auditId), eq(auditsTable.isDeleted, 0))
    : await auditScopeWhere(req, eq(auditsTable.id, auditId), workspaceOverride);

  let [audit] = await db.select().from(auditsTable).where(whereClause).limit(1);
  if (!audit) {
    const [shared] = await db
      .select()
      .from(auditsTable)
      .where(and(eq(auditsTable.id, auditId), eq(auditsTable.isDeleted, 0)))
      .limit(1);
    if (shared) {
      audit = shared;
    } else {
      return null;
    }
  }

  // Same project Listing Preview uses: newest first, then the signed-in user's own project.
  const actorId = getRequestUserId(req) ?? (req as AuthedRequest).userId;
  const graphicsProjects = await db
    .select()
    .from(graphicsProjectsTable)
    .where(and(
      eq(graphicsProjectsTable.auditId, auditId),
      eq(graphicsProjectsTable.isDeleted, 0),
    ))
    .orderBy(desc(graphicsProjectsTable.updatedAt));
  graphicsProjects.sort((a, b) => {
    const aOwn = a.createdByUserId === actorId ? 1 : 0;
    const bOwn = b.createdByUserId === actorId ? 1 : 0;
    return bOwn - aOwn;
  });

  return { audit, graphicsProject: graphicsProjects[0] ?? null };
}
