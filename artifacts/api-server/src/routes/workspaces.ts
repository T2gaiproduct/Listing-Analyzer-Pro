import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { requireAuth } from "../lib/require-auth.js";
import { eq, and, desc, count, inArray, sql } from "drizzle-orm";
import { getRequestSessionEmail } from "../lib/request-auth.js";
import { randomBytes } from "crypto";
import {
  db,
  workspacesTable,
  workspaceRolesTable,
  workspaceMembersTable,
  plansTable,
  subscriptionsTable,
  userProfilesTable,
  creditsTable,
  teamMembersTable,
  memberCreditsTable,
  creditRulesTable,
} from "@workspace/db";
import {
  WORKSPACE_FEATURES,
  WORKSPACE_FEATURE_META,
  WORKSPACE_PRODUCT_FEATURES,
  WORKSPACE_FEATURE_GROUP_ORDER,
  hasAccountAdminView,
} from "@workspace/workspace-permissions";
import {
  accountWorkspacesEnabled,
  resolveAccountOwnerPlan,
  resolveAccountWorkspaceLimit,
  workspaceLimitReachedBody,
  workspacesPlanGateBodyForAccount,
  ABSOLUTE_MAX_WORKSPACES,
} from "../lib/plan-workspaces.js";
import {
  listAccessibleWorkspaces,
  resolveWorkspaceContext,
  resolveAccountOwnerId,
  resolveAccountPermissionsForOwner,
  hasWorkspacePermission,
  canWorkspacesFeatureOnAccount,
  WORKSPACE_HEADER,
  requireWorkspacePerm as checkPerm,
} from "../lib/workspace-context";
import { revokeTeamSeatIfNoActiveWorkspaces } from "../lib/team-workspace-sync.js";
import { notifyMemberCreatedWorkspace } from "../lib/workspace-created-notify-owner.js";
import { fetchClerkUserEmailAndName } from "../lib/clerk-user.js";
import { ensureWorkspacesMigrated } from "../lib/ensure-workspaces";
import { ensureAccountRolesMigrated, listAccountRoles, getAccountRole } from "../lib/ensure-account-roles";
import { ensureWorkspaceCreditsMigrated } from "../lib/ensure-workspace-credits.js";
import { displayWorkspaceRoleLabel } from "../lib/role-display.js";
import {
  getWorkspaceCredits,
  setWorkspaceCreditPool,
  addToWorkspaceCreditPool,
  patchWorkspaceMemberCredits,
  sumAllocatedMemberCreditsForWorkspace,
  getWorkspaceMemberCredits,
  sumWorkspacePoolsForOwner,
  sumWorkspaceCreditsHeldForOwner,
  reclaimWorkspaceMemberCreditsToPool,
  poolAvailableForMembers,
  workspacePoolFundedTotals,
  reconcileGrossWorkspacePool,
  returnWorkspaceCreditsToAccountOnArchive,
  workspaceFundedCreditTotal,
  memberCreditsInWorkspace,
  memberCreditsTotalInWorkspace,
  workspaceMembersAllocationTotal,
  workspaceFundedPoolTotal,
  reconcileStaleMemberCreditsWithPool,
  computeAccountCreditSummary,
  sumCreditBalance,
} from "../lib/workspace-credits.js";
import { notifyWorkspaceMemberCreditsAssigned } from "../lib/workspace-member-credit-notify.js";
import { deliverWorkspaceMemberInvite } from "../lib/workspace-invite.js";
import { getWorkspaceMemberSummaryForOwner } from "../lib/workspace-member-summary.js";
import { listWorkspaceMemberInviteSuggestions } from "../lib/workspace-member-suggestions.js";
import { createNotification } from "../lib/notifications.js";
import { parseEmailForApi } from "@workspace/email-validation";
import { upsertUserProfile } from "../lib/user-profile.js";
import { resolvePlanCreditPools, computePlanCreditsFromAllocations } from "../lib/plan-credits.js";
import { ensureSubscriptionCredits } from "../lib/subscription-credits.js";
import {
  sumCreditsUsedInPeriod,
  sumCreditsUsedForAccountOwner,
  sumCreditsUsedForWorkspace,
  sumCreditsUsedInWorkspaceForUser,
  sumCreditTotals,
} from "../lib/team-stats.js";
import type { WorkspaceAuthedRequest } from "../middlewares/workspace-auth";
import { resolveSessionEmail } from "../lib/admin-auth.js";

const router: IRouter = Router();
const MAX_WORKSPACES_PER_ACCOUNT = ABSOLUTE_MAX_WORKSPACES;

interface AuthedRequest extends Request {
  userId: string;
}


async function requireWorkspaceAccess(req: Request, res: Response, next: NextFunction): Promise<void> {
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

// ─── List workspaces accessible to current user ─────────────────────────────

router.get("/workspaces", requireAuth, async (req, res): Promise<void> => {
  try {
    const userId = (req as AuthedRequest).userId;
    const list = await listAccessibleWorkspaces(userId);
    res.json({ workspaces: list });
  } catch (err) {
    console.error("[workspaces] list failed", err);
    res.status(500).json({ error: "Failed to load workspaces" });
  }
});

router.get("/workspaces/features", requireAuth, async (_req, res): Promise<void> => {
  res.json({
    features: WORKSPACE_FEATURES,
    productFeatures: WORKSPACE_PRODUCT_FEATURES,
    meta: WORKSPACE_FEATURE_META,
    groupOrder: WORKSPACE_FEATURE_GROUP_ORDER,
    actions: ["viewGlobal", "viewOwn", "create", "edit", "delete"],
  });
});

router.get("/workspaces/overview", requireAuth, async (req, res): Promise<void> => {
  const userId = (req as AuthedRequest).userId;
  await ensureWorkspacesMigrated();
  await ensureAccountRolesMigrated();
  await ensureWorkspaceCreditsMigrated();
  const accountOwnerId = await resolveAccountOwnerId(userId);
  const isBillingOwner = accountOwnerId === userId;
  if (!isBillingOwner) {
    const permissions = await resolveAccountPermissionsForOwner(userId, accountOwnerId);
    if (!hasAccountAdminView(permissions)) {
      res.status(403).json({ error: "Only the account owner or an Account Admin can view workspace overview" });
      return;
    }
  }

  const workspacesEnabled = await accountWorkspacesEnabled(accountOwnerId);

  await ensureSubscriptionCredits(accountOwnerId);
  const [ownerCreditsRow] = await db.select().from(creditsTable).where(eq(creditsTable.userId, accountOwnerId));
  const ownerCreditsRaw = ownerCreditsRow ?? { aiCredits: 0, imageCredits: 0, auditCredits: 0 };
  const inWorkspacePools = await sumWorkspaceCreditsHeldForOwner(accountOwnerId);
  const accountCreditSummary = computeAccountCreditSummary(ownerCreditsRaw, inWorkspacePools);
  const ownerCredits = accountCreditSummary.unallocated;
  // Account balance already excludes credits moved into workspace pools.
  const availableToFundWorkspaces = {
    aiCredits: Number(ownerCredits.aiCredits ?? 0),
    imageCredits: Number(ownerCredits.imageCredits ?? 0),
    auditCredits: Number(ownerCredits.auditCredits ?? 0),
  };

  const subRows = await db
    .select({
      status: subscriptionsTable.status,
      currentPeriodStart: subscriptionsTable.currentPeriodStart,
      currentPeriodEnd: subscriptionsTable.currentPeriodEnd,
      planName: plansTable.name,
      planAiCredits: plansTable.aiCredits,
      planImageCredits: plansTable.imageCredits,
      planAuditCredits: plansTable.auditCredits,
      creditAllocations: plansTable.creditAllocations,
    })
    .from(subscriptionsTable)
    .leftJoin(plansTable, eq(subscriptionsTable.planId, plansTable.id))
    .where(eq(subscriptionsTable.userId, accountOwnerId))
    .orderBy(desc(subscriptionsTable.id));

  const subRow = subRows.find((s) => s.status === "active" || s.status === "trialing") ?? subRows[0];

  const creditRules = await db
    .select({
      featureType: creditRulesTable.featureType,
      creditsRequired: creditRulesTable.creditsRequired,
      isActive: creditRulesTable.isActive,
    })
    .from(creditRulesTable);

  const periodStart = subRow?.currentPeriodStart
    ? new Date(subRow.currentPeriodStart)
    : new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  const periodEnd = subRow?.currentPeriodEnd
    ? new Date(subRow.currentPeriodEnd)
    : new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0, 23, 59, 59, 999);

  const planFromAllocations = subRow
    ? computePlanCreditsFromAllocations(
        (subRow.creditAllocations ?? {}) as Record<string, number>,
        creditRules,
      )
    : null;

  const planPools = await resolvePlanCreditPools({
    aiCredits: subRow?.planAiCredits ?? 0,
    imageCredits: subRow?.planImageCredits ?? 0,
    auditCredits: subRow?.planAuditCredits ?? 0,
    creditAllocations: (subRow?.creditAllocations ?? {}) as Record<string, number>,
  });

  const planColumnTotal =
    (subRow?.planAuditCredits ?? 0) + (subRow?.planAiCredits ?? 0) + (subRow?.planImageCredits ?? 0);
  const planPoolsTotal = planPools.auditCredits + planPools.aiCredits + planPools.imageCredits;
  const planCreditsTotal = Math.max(
    planFromAllocations?.totalCredits ?? 0,
    planPoolsTotal,
    planColumnTotal,
  );
  const planCredits =
    planFromAllocations && planFromAllocations.totalCredits > 0
      ? {
          auditCredits: planFromAllocations.auditCredits,
          aiCredits: planFromAllocations.aiCredits,
          imageCredits: planFromAllocations.imageCredits,
        }
      : {
          auditCredits: planPools.auditCredits,
          aiCredits: planPools.aiCredits,
          imageCredits: planPools.imageCredits,
        };

  const accountUsedInPeriod = await sumCreditsUsedForAccountOwner(accountOwnerId, periodStart, periodEnd);
  const accountUnallocatedTotal = accountCreditSummary.unallocatedTotal;
  const inPoolsTotal = accountCreditSummary.inPoolsTotal;
  const accountCreditsTotal = accountCreditSummary.accountTotal;
  const accountBalancePlusUsed = accountCreditsTotal + accountUsedInPeriod;

  const owned = await db
    .select()
    .from(workspacesTable)
    .where(and(eq(workspacesTable.accountOwnerId, accountOwnerId), eq(workspacesTable.isDeleted, 0)))
    .orderBy(desc(workspacesTable.isDefault), workspacesTable.name);

  const roles = await listAccountRoles(accountOwnerId);
  const summary = await getWorkspaceMemberSummaryForOwner(accountOwnerId, { includeMembers: true });
  const ownedById = new Map(owned.map((w) => [w.id, w]));

  const allMemberIds = summary.workspaces.flatMap((w) => w.members.map((m) => m.id));
  const memberCreditRows = allMemberIds.length > 0
    ? await db.select().from(memberCreditsTable).where(inArray(memberCreditsTable.workspaceMemberId, allMemberIds))
    : [];
  const creditsByMemberId = new Map(memberCreditRows.map((c) => [c.workspaceMemberId, c]));

  const workspacesWithPools = await Promise.all(summary.workspaces.map(async (w) => {
    const meta = ownedById.get(w.id);
    await reconcileStaleMemberCreditsWithPool(w.id);
    await reconcileGrossWorkspacePool(w.id);
    const pool = await getWorkspaceCredits(w.id);
    const memberRemaining = await sumAllocatedMemberCreditsForWorkspace(w.id);
    const creditsUsedInPeriod = await sumCreditsUsedForWorkspace(w.id, periodStart, periodEnd);
    const creditsUsedTotal = await sumCreditsUsedForWorkspace(w.id);
    const memberRemainingInPool = memberCreditsInWorkspace(pool, memberRemaining);
    const fundedPool = workspacePoolFundedTotals(pool, memberRemainingInPool);
    const poolAvailable = poolAvailableForMembers(pool);
    const poolUnassigned = sumCreditBalance(poolAvailable);
    const poolHasCredits = workspaceFundedPoolTotal(pool, memberRemaining, creditsUsedTotal) > 0
      || sumCreditBalance(fundedPool) > 0;

    const membersWithCredits = await Promise.all(w.members.map(async (m) => {
      const row = creditsByMemberId.get(m.id);
      const remainingCredits = !poolHasCredits
        ? { aiCredits: 0, imageCredits: 0, auditCredits: 0 }
        : row
          ? { aiCredits: row.aiCredits, imageCredits: row.imageCredits, auditCredits: row.auditCredits }
          : { aiCredits: 0, imageCredits: 0, auditCredits: 0 };
      const remainingTotal = sumCreditTotals(remainingCredits);
      const creditsUsedTotalMember = m.userId
        ? await sumCreditsUsedInWorkspaceForUser(m.userId, w.id)
        : 0;
      const creditsUsedInPeriodMember = m.userId
        ? await sumCreditsUsedInWorkspaceForUser(m.userId, w.id, periodStart, periodEnd)
        : 0;
      return {
        ...m,
        remainingCredits,
        remainingTotal,
        allocatedCreditsTotal: remainingTotal + creditsUsedTotalMember,
        creditsUsedInPeriod: creditsUsedInPeriodMember,
        creditsUsedTotal: creditsUsedTotalMember,
      };
    }));

    const creditsUsedByMembersTotal = membersWithCredits.reduce(
      (sum, m) => sum + (m.creditsUsedTotal ?? 0),
      0,
    );
    const toMembersTotal = workspaceMembersAllocationTotal(memberRemaining, creditsUsedByMembersTotal);
    const fundedTotal = workspaceFundedPoolTotal(pool, memberRemaining, creditsUsedTotal);

    return {
      id: w.id,
      name: w.name,
      description: meta?.description ?? null,
      clientLabel: meta?.clientLabel ?? null,
      isDefault: w.isDefault,
      memberCount: w.memberCount,
      activeMemberCount: w.activeMemberCount,
      pendingMemberCount: w.pendingMemberCount,
      members: membersWithCredits,
      poolCredits: fundedPool,
      unassignedPoolCredits: pool,
      poolCreditsTotal: fundedTotal,
      memberAllocatedCredits: memberRemainingInPool,
      toMembersTotal,
      creditsUsedInPeriod,
      creditsUsedTotal,
      fundedTotal,
      poolRemaining: poolUnassigned,
      poolAvailableForMembers: poolAvailable,
    };
  }));

  const workspaceLimit = await resolveAccountWorkspaceLimit(accountOwnerId);

  res.json({
    totalWorkspaces: owned.length,
    totalMembers: summary.totalMemberships,
    uniquePeople: summary.uniquePeople,
    activeMembers: summary.activeMembers,
    pendingInvites: summary.pendingInvites,
    totalRoles: roles.length,
    planName: subRow?.planName ?? workspaceLimit.planName ?? null,
    maxWorkspaces: workspaceLimit.maxWorkspaces,
    workspacesRemaining: Math.max(0, workspaceLimit.maxWorkspaces - owned.length),
    planCreditsTotal,
    planCredits: {
      auditCredits: planCredits.auditCredits,
      aiCredits: planCredits.aiCredits,
      imageCredits: planCredits.imageCredits,
    },
    billingPeriod: {
      start: periodStart.toISOString(),
      end: periodEnd.toISOString(),
    },
    accountUsedInPeriod,
    accountCreditsTotal,
    accountUnallocatedTotal,
    accountBalancePlusUsed,
    inWorkspacePoolsTotal: inPoolsTotal,
    ownerCredits: {
      aiCredits: ownerCredits.aiCredits,
      imageCredits: ownerCredits.imageCredits,
      auditCredits: ownerCredits.auditCredits,
    },
    inWorkspacePools,
    // Pool funding stays billing-owner-only; supervisors can view pools but not fund.
    availableToFundWorkspaces: isBillingOwner
      ? availableToFundWorkspaces
      : { aiCredits: 0, imageCredits: 0, auditCredits: 0 },
    canFundPools: isBillingOwner,
    isBillingOwner,
    workspaces: workspacesWithPools,
    workspacesEnabled,
  });
});

// ─── Create workspace (owner or team member with workspaces.create) ───────────

router.post("/workspaces", requireAuth, async (req, res): Promise<void> => {
  const userId = (req as AuthedRequest).userId;
  await ensureWorkspacesMigrated();
  const accountOwnerId = await resolveAccountOwnerId(userId);
  const isOwner = accountOwnerId === userId;

  if (!isOwner) {
    const permissions = await resolveAccountPermissionsForOwner(userId, accountOwnerId);
    if (!permissions || !hasWorkspacePermission(permissions, "workspaces", "create")) {
      res.status(403).json({ error: "You do not have permission to create workspaces" });
      return;
    }
  }

  if (!await accountWorkspacesEnabled(accountOwnerId)) {
    res.status(403).json(await workspacesPlanGateBodyForAccount(accountOwnerId));
    return;
  }

  const { name, description, clientLabel, preserveLegacyPermissions } = req.body as {
    name?: string;
    description?: string;
    clientLabel?: string;
    preserveLegacyPermissions?: boolean;
  };

  if (!name?.trim()) {
    res.status(400).json({ error: "Workspace name is required" });
    return;
  }

  const [{ total }] = await db
    .select({ total: count() })
    .from(workspacesTable)
    .where(and(eq(workspacesTable.accountOwnerId, accountOwnerId), eq(workspacesTable.isDeleted, 0)));

  const plan = await resolveAccountOwnerPlan(accountOwnerId);
  const planLimit = plan.maxWorkspaces;
  if (Number(total) >= planLimit) {
    res.status(403).json(await workspaceLimitReachedBody({
      planName: plan.planName,
      maxWorkspaces: planLimit,
      currentCount: Number(total),
    }));
    return;
  }

  if (Number(total) >= MAX_WORKSPACES_PER_ACCOUNT) {
    res.status(400).json({ error: `Maximum of ${MAX_WORKSPACES_PER_ACCOUNT} workspaces per account` });
    return;
  }

  const isFirstWorkspace = Number(total) === 0;

  const [ws] = await db.insert(workspacesTable).values({
    accountOwnerId,
    name: name.trim(),
    description: description?.trim() || null,
    clientLabel: clientLabel?.trim() || null,
    isDefault: isFirstWorkspace,
    preserveLegacyPermissions: preserveLegacyPermissions ?? true,
  }).returning();

  const { ensureWorkspaceDefaultAgents } = await import("../lib/workspace-agents.js");
  await ensureWorkspaceDefaultAgents(ws!.id);

  if (!isOwner) {
    void notifyMemberCreatedWorkspace({
      accountOwnerId,
      createdByUserId: userId,
      workspaceId: ws!.id,
      workspaceName: ws!.name,
    });
  }

  res.status(201).json(ws);
});

// ─── Get / update / delete workspace ─────────────────────────────────────────

// ─── Workspace credit pool (account owner → workspace) — register before /workspaces/:id ─

router.patch("/workspaces/:id/credits", requireAuth, requireWorkspaceAccess, async (req, res): Promise<void> => {
  await ensureWorkspaceCreditsMigrated();
  const ctx = (req as WorkspaceAuthedRequest).workspace;
  const userId = (req as AuthedRequest).userId;
  if (!ctx.isAccountOwner || userId !== ctx.accountOwnerId) {
    res.status(403).json({ error: "Only the account owner can fund workspace credit pools" });
    return;
  }

  if (!await accountWorkspacesEnabled(ctx.accountOwnerId)) {
    res.status(403).json(await workspacesPlanGateBodyForAccount(ctx.accountOwnerId));
    return;
  }

  const { aiCredits, imageCredits, auditCredits, mode } = req.body as {
    aiCredits?: number;
    imageCredits?: number;
    auditCredits?: number;
    /** "add" adds to the current unassigned pool; "set" (default) replaces absolute unassigned totals. */
    mode?: "add" | "set";
  };
  const poolMode = mode === "add" ? "add" : "set";

  try {
    const result = poolMode === "add"
      ? await addToWorkspaceCreditPool(
          ctx.accountOwnerId,
          ctx.workspaceId,
          aiCredits ?? 0,
          imageCredits ?? 0,
          auditCredits ?? 0,
        )
      : await setWorkspaceCreditPool(
          ctx.accountOwnerId,
          ctx.workspaceId,
          aiCredits ?? 0,
          imageCredits ?? 0,
          auditCredits ?? 0,
        );
    const inPools = await sumWorkspaceCreditsHeldForOwner(ctx.accountOwnerId);
    res.json({
      workspaceCredits: result.workspaceCredits,
      accountCredits: result.accountCredits,
      inWorkspacePools: inPools,
      availableToFundWorkspaces: {
        aiCredits: Math.max(0, result.accountCredits.aiCredits),
        imageCredits: Math.max(0, result.accountCredits.imageCredits),
        auditCredits: Math.max(0, result.accountCredits.auditCredits),
      },
    });
  } catch (err) {
    const e = err as Error & { code?: string };
    if (e.code === "INSUFFICIENT_ACCOUNT" || e.code === "BELOW_MEMBER_ALLOCATIONS") {
      res.status(400).json({ error: e.message, code: e.code });
      return;
    }
    console.error("[workspaces] pool update failed", err);
    res.status(500).json({ error: "Failed to update workspace credit pool" });
  }
});

router.get("/workspaces/:id", requireAuth, requireWorkspaceAccess, async (req, res): Promise<void> => {
  const ctx = (req as WorkspaceAuthedRequest).workspace;
  const [ws] = await db.select().from(workspacesTable).where(eq(workspacesTable.id, ctx.workspaceId)).limit(1);
  res.json({ ...ws, roleName: displayWorkspaceRoleLabel({ isAccountOwner: ctx.isAccountOwner, roleId: ctx.roleId, roleName: ctx.roleName }) });
});

router.get("/workspaces/:id/summary", requireAuth, requireWorkspaceAccess, async (req, res): Promise<void> => {
  const ctx = (req as WorkspaceAuthedRequest).workspace;
  const [ws] = await db.select().from(workspacesTable).where(eq(workspacesTable.id, ctx.workspaceId)).limit(1);
  if (!ws) {
    res.status(404).json({ error: "Workspace not found" });
    return;
  }

  const [memberStats] = await db
    .select({
      total: count(),
      active: sql<number>`count(*) filter (where ${workspaceMembersTable.status} = 'active')`,
      pending: sql<number>`count(*) filter (where ${workspaceMembersTable.status} = 'pending')`,
    })
    .from(workspaceMembersTable)
    .where(and(
      eq(workspaceMembersTable.workspaceId, ctx.workspaceId),
      eq(workspaceMembersTable.isDeleted, 0),
    ));

  const accountRoles = await listAccountRoles(ctx.accountOwnerId);

  res.json({
    id: ws.id,
    name: ws.name,
    description: ws.description,
    clientLabel: ws.clientLabel,
    isDefault: ws.isDefault,
    createdAt: ws.createdAt,
    roleName: displayWorkspaceRoleLabel({ isAccountOwner: ctx.isAccountOwner, roleId: ctx.roleId, roleName: ctx.roleName }),
    isAccountOwner: ctx.isAccountOwner,
    memberCount: Number(memberStats?.total ?? 0),
    activeMemberCount: Number(memberStats?.active ?? 0),
    pendingMemberCount: Number(memberStats?.pending ?? 0),
    roleCount: accountRoles.length,
  });
});

router.patch("/workspaces/:id", requireAuth, requireWorkspaceAccess, async (req, res): Promise<void> => {
  const ctx = (req as WorkspaceAuthedRequest).workspace;
  const userId = (req as AuthedRequest).userId;
  if (!await canWorkspacesFeatureOnAccount(userId, ctx, "edit")) {
    res.status(403).json({ error: "You do not have permission to update this workspace" });
    return;
  }

  const { name, description, clientLabel, preserveLegacyPermissions } = req.body as {
    name?: string;
    description?: string;
    clientLabel?: string;
    preserveLegacyPermissions?: boolean;
  };

  const [updated] = await db.update(workspacesTable)
    .set({
      ...(name !== undefined && { name: name.trim() }),
      ...(description !== undefined && { description: description?.trim() || null }),
      ...(clientLabel !== undefined && { clientLabel: clientLabel?.trim() || null }),
      ...(preserveLegacyPermissions !== undefined && { preserveLegacyPermissions }),
      updatedAt: new Date(),
    })
    .where(eq(workspacesTable.id, ctx.workspaceId))
    .returning();

  res.json(updated);
});

router.delete("/workspaces/:id", requireAuth, requireWorkspaceAccess, async (req, res): Promise<void> => {
  const ctx = (req as WorkspaceAuthedRequest).workspace;
  const userId = (req as AuthedRequest).userId;
  if (!await canWorkspacesFeatureOnAccount(userId, ctx, "delete")) {
    res.status(403).json({ error: "You do not have permission to delete this workspace" });
    return;
  }

  const [ws] = await db.select().from(workspacesTable).where(eq(workspacesTable.id, ctx.workspaceId)).limit(1);
  if (!ws) {
    res.status(404).json({ error: "Workspace not found" });
    return;
  }

  const wasDefault = ws.isDefault;

  let creditsReturned = { aiCredits: 0, imageCredits: 0, auditCredits: 0 };
  try {
    const { returned } = await returnWorkspaceCreditsToAccountOnArchive(
      ctx.accountOwnerId,
      ctx.workspaceId,
    );
    creditsReturned = returned;
  } catch (err) {
    console.error("[workspaces] return credits on delete failed", err);
    res.status(500).json({ error: "Failed to return workspace credits to your account" });
    return;
  }

  await db.update(workspacesTable)
    .set({ isDeleted: 1, deletedAt: new Date(), updatedAt: new Date() })
    .where(eq(workspacesTable.id, ctx.workspaceId));

  if (wasDefault) {
    const [nextDefault] = await db
      .select()
      .from(workspacesTable)
      .where(and(
        eq(workspacesTable.accountOwnerId, ctx.accountOwnerId),
        eq(workspacesTable.isDeleted, 0),
      ))
      .orderBy(workspacesTable.name)
      .limit(1);

    if (nextDefault) {
      await db.update(workspacesTable)
        .set({ isDefault: true, updatedAt: new Date() })
        .where(eq(workspacesTable.id, nextDefault.id));
    }
  }

  res.json({
    creditsReturned,
    creditsReturnedTotal: sumCreditBalance(creditsReturned),
  });
});

// ─── Roles (account-global, shared across workspaces) ───────────────────────

router.get("/workspaces/:workspaceId/roles", requireAuth, requireWorkspaceAccess, async (req, res): Promise<void> => {
  const ctx = (req as WorkspaceAuthedRequest).workspace;
  const roles = await listAccountRoles(ctx.accountOwnerId);
  res.json({ roles });
});

// ─── Members (per workspace) ─────────────────────────────────────────────────

router.get("/workspaces/:workspaceId/members", requireAuth, requireWorkspaceAccess, async (req, res): Promise<void> => {
  await ensureWorkspaceCreditsMigrated();
  const ctx = (req as WorkspaceAuthedRequest).workspace;
  const members = await db
    .select({
      member: workspaceMembersTable,
      roleName: workspaceRolesTable.name,
    })
    .from(workspaceMembersTable)
    .leftJoin(workspaceRolesTable, eq(workspaceMembersTable.roleId, workspaceRolesTable.id))
    .where(and(
      eq(workspaceMembersTable.workspaceId, ctx.workspaceId),
      eq(workspaceMembersTable.isDeleted, 0),
    ))
    .orderBy(desc(workspaceMembersTable.invitedAt));

  const canViewCredits = ctx.isAccountOwner || checkPerm(ctx, "credits", "viewGlobal");
  await reconcileStaleMemberCreditsWithPool(ctx.workspaceId);
  await reconcileGrossWorkspacePool(ctx.workspaceId);
  const pool = canViewCredits ? await getWorkspaceCredits(ctx.workspaceId) : null;
  const memberAllocatedRaw = canViewCredits
    ? await sumAllocatedMemberCreditsForWorkspace(ctx.workspaceId)
    : null;
  const memberAllocated = pool && memberAllocatedRaw
    ? memberCreditsInWorkspace(pool, memberAllocatedRaw)
    : null;
  const fundedPool = pool && memberAllocated
    ? workspacePoolFundedTotals(pool, memberAllocated)
    : null;
  const poolHasCredits = pool ? sumCreditBalance(fundedPool ?? pool) > 0 : false;

  const memberIds = members.map((m) => m.member.id);
  const creditRows = memberIds.length > 0
    ? await db.select().from(memberCreditsTable).where(inArray(memberCreditsTable.workspaceMemberId, memberIds))
    : [];
  const creditsByMember = new Map(creditRows.map((c) => [c.workspaceMemberId, c]));

  res.json({
    poolCredits: fundedPool ?? pool,
    unassignedPoolCredits: pool,
    memberAllocatedCredits: memberAllocated,
    poolAvailableForMembers: pool ? poolAvailableForMembers(pool) : null,
    toMembersTotal: pool && memberAllocatedRaw
      ? memberCreditsTotalInWorkspace(pool, memberAllocatedRaw)
      : 0,
    members: members.map((m) => {
      const allocated = creditsByMember.get(m.member.id);
      return {
        ...m.member,
        roleName: m.roleName ?? null,
        allocatedCredits: canViewCredits && poolHasCredits && allocated
          ? { aiCredits: allocated.aiCredits, imageCredits: allocated.imageCredits, auditCredits: allocated.auditCredits }
          : canViewCredits
            ? { aiCredits: 0, imageCredits: 0, auditCredits: 0 }
            : undefined,
      };
    }),
  });
});

router.get("/workspaces/:workspaceId/member-suggestions", requireAuth, requireWorkspaceAccess, async (req, res): Promise<void> => {
  const ctx = (req as WorkspaceAuthedRequest).workspace;
  if (!checkPerm(ctx, "team", "create") && !ctx.isAccountOwner) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const q = typeof req.query.q === "string" ? req.query.q : "";
  const suggestions = await listWorkspaceMemberInviteSuggestions(
    ctx.accountOwnerId,
    ctx.workspaceId,
    q,
  );
  res.json({ suggestions });
});

router.patch("/workspaces/:workspaceId/members/:memberId/credits", requireAuth, requireWorkspaceAccess, async (req, res): Promise<void> => {
  await ensureWorkspaceCreditsMigrated();
  const ctx = (req as WorkspaceAuthedRequest).workspace;
  const memberId = Number(req.params.memberId);
  if (!memberId || Number.isNaN(memberId)) {
    res.status(400).json({ error: "Invalid member id" });
    return;
  }

  const canAllocate = checkPerm(ctx, "credits", "edit");
  if (!canAllocate) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const [wm] = await db
    .select()
    .from(workspaceMembersTable)
    .where(and(
      eq(workspaceMembersTable.id, memberId),
      eq(workspaceMembersTable.workspaceId, ctx.workspaceId),
      eq(workspaceMembersTable.isDeleted, 0),
    ));
  if (!wm) {
    res.status(404).json({ error: "Member not found" });
    return;
  }

  const body = req.body as {
    aiCredits?: number;
    imageCredits?: number;
    auditCredits?: number;
    creditUpdateMode?: "set" | "add";
  };

  let teamMemberId: number | null = null;
  if (wm.userId) {
    const [tm] = await db
      .select({ id: teamMembersTable.id })
      .from(teamMembersTable)
      .where(and(
        eq(teamMembersTable.ownerUserId, ctx.accountOwnerId),
        eq(teamMembersTable.memberUserId, wm.userId),
        eq(teamMembersTable.status, "active"),
      ))
      .limit(1);
    teamMemberId = tm?.id ?? null;
  }

  try {
    const { credits, previous } = await patchWorkspaceMemberCredits(
      ctx.workspaceId,
      memberId,
      teamMemberId,
      {
        creditUpdateMode: body.creditUpdateMode,
        aiCredits: body.aiCredits,
        imageCredits: body.imageCredits,
        auditCredits: body.auditCredits,
      },
    );
    void notifyWorkspaceMemberCreditsAssigned({
      workspaceId: ctx.workspaceId,
      workspaceMemberId: memberId,
      previousCredits: previous,
      assignedCredits: credits,
    });
    const pool = await getWorkspaceCredits(ctx.workspaceId);
    const memberAllocatedRaw = await sumAllocatedMemberCreditsForWorkspace(ctx.workspaceId);
    const memberAllocated = memberCreditsInWorkspace(pool, memberAllocatedRaw);
    res.json({
      workspaceMemberId: memberId,
      credits,
      previousCredits: previous,
      creditUpdateMode: body.creditUpdateMode ?? "set",
      poolCredits: workspacePoolFundedTotals(pool, memberAllocated),
      unassignedPoolCredits: pool,
      memberAllocatedCredits: memberAllocated,
      toMembersTotal: memberCreditsTotalInWorkspace(pool, memberAllocatedRaw),
      poolAvailableForMembers: poolAvailableForMembers(pool),
    });
  } catch (err) {
    const e = err as Error & { code?: string };
    if (e.code === "EXCEEDS_WORKSPACE_POOL" || e.code === "NO_CREDIT_FIELDS") {
      res.status(400).json({ error: e.message, code: e.code });
      return;
    }
    console.error("[workspaces] member credits failed", err);
    res.status(500).json({ error: "Failed to update member credits" });
  }
});

router.post("/workspaces/:workspaceId/members", requireAuth, requireWorkspaceAccess, async (req, res): Promise<void> => {
  const ctx = (req as WorkspaceAuthedRequest).workspace;
  const inviterUserId = (req as AuthedRequest).userId;
  if (!checkPerm(ctx, "team", "create") && !ctx.isAccountOwner) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const { invitedEmail, invitedName, roleId } = req.body as {
    invitedEmail?: string;
    invitedName?: string;
    roleId?: number;
  };

  const emailParsed = parseEmailForApi(invitedEmail);
  if ("error" in emailParsed) {
    res.status(400).json({ error: emailParsed.error });
    return;
  }

  if (roleId == null || Number.isNaN(Number(roleId))) {
    res.status(400).json({ error: "Role is required. Select a role from Roles settings." });
    return;
  }

  const accountRole = await getAccountRole(ctx.accountOwnerId, Number(roleId));
  if (!accountRole) {
    res.status(400).json({ error: "Invalid role" });
    return;
  }
  const resolvedLegacyRole = accountRole.legacyRoleKey ?? "editor";

  const normalizedEmail = emailParsed.email;
  const displayName = invitedName?.trim() || normalizedEmail.split("@")[0] || "Member";

  const existingMembers = await db.select()
    .from(workspaceMembersTable)
    .where(and(
      eq(workspaceMembersTable.workspaceId, ctx.workspaceId),
      eq(workspaceMembersTable.invitedEmail, normalizedEmail),
    ));

  const activeMember = existingMembers.find((m) => m.isDeleted === 0 && m.status !== "revoked");
  if (activeMember) {
    res.status(409).json({ error: "This email has already been invited to this workspace." });
    return;
  }

  const token = randomBytes(24).toString("hex");
  const revokedMember = existingMembers.find((m) => m.status === "revoked" || m.isDeleted === 1);

  let member;
  if (revokedMember) {
    const [updated] = await db.update(workspaceMembersTable)
      .set({
        invitedName: displayName,
        roleId: accountRole.id,
        legacyRole: resolvedLegacyRole,
        status: "pending",
        inviteToken: token,
        invitedAt: new Date(),
        userId: null,
        acceptedAt: null,
        isDeleted: 0,
        deletedAt: null,
      })
      .where(eq(workspaceMembersTable.id, revokedMember.id))
      .returning();
    member = updated;
  } else {
    const [inserted] = await db.insert(workspaceMembersTable).values({
      workspaceId: ctx.workspaceId,
      invitedEmail: normalizedEmail,
      invitedName: displayName,
      roleId: accountRole.id,
      legacyRole: resolvedLegacyRole,
      status: "pending",
      inviteToken: token,
    }).returning();
    member = inserted;
  }

  const [workspace] = await db.select({ name: workspacesTable.name })
    .from(workspacesTable)
    .where(eq(workspacesTable.id, ctx.workspaceId))
    .limit(1);

  const roleName = accountRole.name;

  const [inviterProfile] = await db.select({
    fullName: userProfilesTable.fullName,
    companyName: userProfilesTable.companyName,
  })
    .from(userProfilesTable)
    .where(eq(userProfilesTable.userId, inviterUserId))
    .limit(1);

  const inviterName = inviterProfile?.fullName?.trim()
    || inviterProfile?.companyName?.trim()
    || "A workspace admin";
  const workspaceName = workspace?.name ?? "Workspace";

  const delivery = await deliverWorkspaceMemberInvite({
    invitedEmail: normalizedEmail,
    invitedName: displayName,
    workspaceName,
    roleName,
    inviterName,
    inviteToken: member.inviteToken,
    req,
  });

  res.status(201).json({ ...member, ...delivery });
});

router.patch("/workspaces/:workspaceId/members/:memberId", requireAuth, requireWorkspaceAccess, async (req, res): Promise<void> => {
  const ctx = (req as WorkspaceAuthedRequest).workspace;
  if (!checkPerm(ctx, "team", "edit") && !ctx.isAccountOwner) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const memberId = Number(req.params.memberId);
  if (!memberId || Number.isNaN(memberId)) {
    res.status(400).json({ error: "Invalid member id" });
    return;
  }

  const { roleId, status, invitedName } = req.body as {
    roleId?: number;
    status?: string;
    invitedName?: string;
  };

  const updates: Partial<typeof workspaceMembersTable.$inferInsert> = {};
  if (status !== undefined) updates.status = status;
  if (invitedName !== undefined) {
    const trimmed = invitedName.trim();
    if (!trimmed) {
      res.status(400).json({ error: "Name is required" });
      return;
    }
    updates.invitedName = trimmed;
  }
  if (roleId !== undefined) {
    if (roleId == null || Number.isNaN(Number(roleId))) {
      res.status(400).json({ error: "Invalid role" });
      return;
    }
    const accountRole = await getAccountRole(ctx.accountOwnerId, Number(roleId));
    if (!accountRole) {
      res.status(400).json({ error: "Invalid role" });
      return;
    }
    updates.roleId = accountRole.id;
    updates.legacyRole = accountRole.legacyRoleKey ?? "editor";
  }

  if (Object.keys(updates).length === 0) {
    res.status(400).json({ error: "No updates provided" });
    return;
  }

  const [existing] = await db
    .select()
    .from(workspaceMembersTable)
    .where(and(
      eq(workspaceMembersTable.id, memberId),
      eq(workspaceMembersTable.workspaceId, ctx.workspaceId),
      eq(workspaceMembersTable.isDeleted, 0),
    ))
    .limit(1);

  if (!existing) {
    res.status(404).json({ error: "Member not found" });
    return;
  }

  const [updated] = await db.update(workspaceMembersTable)
    .set(updates)
    .where(eq(workspaceMembersTable.id, memberId))
    .returning();

  if (!updated) {
    res.status(404).json({ error: "Member not found" });
    return;
  }

  if (updates.invitedName) {
    const emailLower = updated.invitedEmail.toLowerCase();
    if (updated.userId) {
      await db.update(teamMembersTable)
        .set({ invitedName: updates.invitedName })
        .where(and(
          eq(teamMembersTable.ownerUserId, ctx.accountOwnerId),
          eq(teamMembersTable.memberUserId, updated.userId),
        ));
    } else {
      await db.update(teamMembersTable)
        .set({ invitedName: updates.invitedName })
        .where(and(
          eq(teamMembersTable.ownerUserId, ctx.accountOwnerId),
          sql`lower(${teamMembersTable.invitedEmail}) = ${emailLower}`,
        ));
    }
  }

  const roleName = updated.roleId
    ? (await getAccountRole(ctx.accountOwnerId, updated.roleId))?.name ?? null
    : null;

  res.json({ ...updated, roleName });
});

router.post("/workspaces/:workspaceId/members/:memberId/resend", requireAuth, requireWorkspaceAccess, async (req, res): Promise<void> => {
  const ctx = (req as WorkspaceAuthedRequest).workspace;
  const inviterUserId = (req as AuthedRequest).userId;
  if (!checkPerm(ctx, "team", "create") && !ctx.isAccountOwner) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const memberId = Number(req.params.memberId);
  const [row] = await db.select({
    member: workspaceMembersTable,
    workspaceName: workspacesTable.name,
    roleName: workspaceRolesTable.name,
  })
    .from(workspaceMembersTable)
    .innerJoin(workspacesTable, eq(workspaceMembersTable.workspaceId, workspacesTable.id))
    .leftJoin(workspaceRolesTable, eq(workspaceMembersTable.roleId, workspaceRolesTable.id))
    .where(and(
      eq(workspaceMembersTable.id, memberId),
      eq(workspaceMembersTable.workspaceId, ctx.workspaceId),
      eq(workspaceMembersTable.isDeleted, 0),
    ))
    .limit(1);

  if (!row) {
    res.status(404).json({ error: "Member not found" });
    return;
  }
  if (row.member.status !== "pending") {
    res.status(400).json({ error: "Only pending invites can be resent" });
    return;
  }

  const [inviterProfile] = await db.select({
    fullName: userProfilesTable.fullName,
    companyName: userProfilesTable.companyName,
  })
    .from(userProfilesTable)
    .where(eq(userProfilesTable.userId, inviterUserId))
    .limit(1);

  const inviterName = inviterProfile?.fullName?.trim()
    || inviterProfile?.companyName?.trim()
    || "A workspace admin";
  const roleName = row.roleName ?? "Unassigned";

  const delivery = await deliverWorkspaceMemberInvite({
    invitedEmail: row.member.invitedEmail,
    invitedName: row.member.invitedName,
    workspaceName: row.workspaceName,
    roleName,
    inviterName,
    inviteToken: row.member.inviteToken,
    req,
  });

  res.json({ ...row.member, ...delivery });
});

router.delete("/workspaces/:workspaceId/members/:memberId", requireAuth, requireWorkspaceAccess, async (req, res): Promise<void> => {
  const ctx = (req as WorkspaceAuthedRequest).workspace;
  if (!checkPerm(ctx, "team", "delete") && !ctx.isAccountOwner) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const memberId = Number(req.params.memberId);
  if (!memberId || Number.isNaN(memberId)) {
    res.status(400).json({ error: "Invalid member id" });
    return;
  }

  const [workspace] = await db
    .select({ accountOwnerId: workspacesTable.accountOwnerId })
    .from(workspacesTable)
    .where(eq(workspacesTable.id, ctx.workspaceId))
    .limit(1);
  if (!workspace) {
    res.status(404).json({ error: "Workspace not found" });
    return;
  }

  const [existing] = await db
    .select()
    .from(workspaceMembersTable)
    .where(and(
      eq(workspaceMembersTable.id, memberId),
      eq(workspaceMembersTable.workspaceId, ctx.workspaceId),
      eq(workspaceMembersTable.isDeleted, 0),
    ))
    .limit(1);
  if (!existing) {
    res.status(404).json({ error: "Member not found" });
    return;
  }
  if (existing.userId && existing.userId === workspace.accountOwnerId) {
    res.status(400).json({ error: "Cannot remove the workspace owner" });
    return;
  }

  try {
    await reclaimWorkspaceMemberCreditsToPool(memberId, ctx.workspaceId);
  } catch (err) {
    console.error("[workspaces] reclaim member credits failed", err);
    res.status(500).json({ error: "Failed to reclaim member credits" });
    return;
  }

  await db.update(workspaceMembersTable)
    .set({ isDeleted: 1, deletedAt: new Date(), status: "revoked" })
    .where(eq(workspaceMembersTable.id, memberId));

  try {
    await revokeTeamSeatIfNoActiveWorkspaces(
      workspace.accountOwnerId,
      existing.userId,
      existing.invitedEmail,
    );
  } catch (err) {
    console.error("[workspaces] revoke team seat after member remove failed", err);
  }

  res.sendStatus(204);
});

// ─── Workspace invite accept (public + auth) ─────────────────────────────────

router.get("/workspace-invite/:token", async (req, res): Promise<void> => {
  const token = String(req.params.token ?? "");
  const [row] = await db.select({
    member: workspaceMembersTable,
    workspaceName: workspacesTable.name,
    roleName: workspaceRolesTable.name,
  })
    .from(workspaceMembersTable)
    .innerJoin(workspacesTable, eq(workspaceMembersTable.workspaceId, workspacesTable.id))
    .leftJoin(workspaceRolesTable, eq(workspaceMembersTable.roleId, workspaceRolesTable.id))
    .where(and(
      eq(workspaceMembersTable.inviteToken, token),
      eq(workspaceMembersTable.isDeleted, 0),
    ))
    .limit(1);

  if (!row) {
    res.status(404).json({ error: "Invite not found or expired" });
    return;
  }
  if (row.member.status === "revoked") {
    res.status(410).json({ error: "This invite has been revoked" });
    return;
  }
  res.json({
    id: row.member.id,
    invitedEmail: row.member.invitedEmail,
    invitedName: row.member.invitedName,
    status: row.member.status,
    invitedAt: row.member.invitedAt,
    workspaceId: row.member.workspaceId,
    workspaceName: row.workspaceName,
    roleName: displayWorkspaceRoleLabel({ roleId: row.member.roleId, roleName: row.roleName }),
    alreadyActive: row.member.status === "active" && row.member.isDeleted === 0,
  });
});

router.post("/workspace-invite/:token/accept", requireAuth, async (req, res): Promise<void> => {
  try {
    const userId = (req as AuthedRequest).userId;
    const token = String(req.params.token ?? "");
    const sessionEmail =
      getRequestSessionEmail(req) ?? (await resolveSessionEmail(userId, null));

    const [row] = await db.select({
      member: workspaceMembersTable,
      workspaceName: workspacesTable.name,
      accountOwnerId: workspacesTable.accountOwnerId,
      roleName: workspaceRolesTable.name,
    })
      .from(workspaceMembersTable)
      .innerJoin(workspacesTable, eq(workspaceMembersTable.workspaceId, workspacesTable.id))
      .leftJoin(workspaceRolesTable, eq(workspaceMembersTable.roleId, workspaceRolesTable.id))
      .where(eq(workspaceMembersTable.inviteToken, token))
      .limit(1);

    if (!row) {
      res.status(404).json({ error: "Invite not found" });
      return;
    }

    const invite = row.member;
    if (invite.status === "revoked" || invite.isDeleted === 1) {
      res.status(410).json({ error: "This invite has been revoked" });
      return;
    }
    if (invite.status === "active" && invite.isDeleted === 0) {
      res.json({
        ok: true,
        alreadyMember: true,
        workspaceId: invite.workspaceId,
        workspaceName: row.workspaceName,
        roleName: row.roleName ?? "Unassigned",
      });
      return;
    }

    const invitedEmailLower = invite.invitedEmail.trim().toLowerCase();
    if (!sessionEmail) {
      res.status(403).json({
        error: "Sign in with the email address that received this invite to accept.",
      });
      return;
    }
    if (sessionEmail !== invitedEmailLower) {
      res.status(403).json({
        error: `This invite was sent to ${invite.invitedEmail}. Sign in with that email to accept.`,
      });
      return;
    }

    const [existingByUser] = await db.select()
      .from(workspaceMembersTable)
      .where(and(
        eq(workspaceMembersTable.workspaceId, invite.workspaceId),
        eq(workspaceMembersTable.userId, userId),
      ))
      .limit(1);

    if (existingByUser?.status === "active" && existingByUser.isDeleted === 0) {
      res.status(409).json({ error: "You are already a member of this workspace" });
      return;
    }

    const now = new Date();
    const reactivateMember = existingByUser && (existingByUser.status !== "active" || existingByUser.isDeleted === 1);

    if (reactivateMember) {
      await db.update(workspaceMembersTable)
        .set({
          status: "active",
          roleId: invite.roleId,
          legacyRole: invite.legacyRole,
          invitedEmail: invite.invitedEmail,
          invitedName: invite.invitedName,
          isDeleted: 0,
          deletedAt: null,
          acceptedAt: now,
        })
        .where(eq(workspaceMembersTable.id, existingByUser.id));

      if (existingByUser.id !== invite.id) {
        await db.update(workspaceMembersTable)
          .set({ status: "revoked", isDeleted: 1, deletedAt: now })
          .where(eq(workspaceMembersTable.inviteToken, token));
      }
    } else {
      await db.update(workspaceMembersTable)
        .set({
          status: "active",
          userId,
          acceptedAt: now,
          isDeleted: 0,
          deletedAt: null,
        })
        .where(eq(workspaceMembersTable.inviteToken, token));
    }

    await upsertUserProfile(userId, { onboardingCompleted: true });

    const roleName = row.roleName ?? "Unassigned";
    void createNotification({
      userId: row.accountOwnerId,
      type: "team_invite_accepted",
      title: "Workspace member joined",
      message: `${invite.invitedName?.trim() || invite.invitedEmail} joined ${row.workspaceName} (${roleName}).`,
      link: `/workspaces/${invite.workspaceId}/members`,
    });

    res.json({
      ok: true,
      workspaceId: invite.workspaceId,
      workspaceName: row.workspaceName,
      roleName,
    });
  } catch (err) {
    console.error("[workspaces] accept workspace invite failed", err);
    res.status(500).json({ error: "Failed to accept workspace invite. Try again or ask the workspace admin to resend the invite." });
  }
});

router.post("/workspace-invite/:token/decline", requireAuth, async (req, res): Promise<void> => {
  try {
    const userId = (req as AuthedRequest).userId;
    const token = String(req.params.token ?? "");
    const sessionEmail =
      getRequestSessionEmail(req) ?? (await resolveSessionEmail(userId, null));

    const [row] = await db.select({
      member: workspaceMembersTable,
      workspaceName: workspacesTable.name,
    })
      .from(workspaceMembersTable)
      .innerJoin(workspacesTable, eq(workspaceMembersTable.workspaceId, workspacesTable.id))
      .where(and(
        eq(workspaceMembersTable.inviteToken, token),
        eq(workspaceMembersTable.isDeleted, 0),
      ))
      .limit(1);

    if (!row) {
      res.status(404).json({ error: "Invite not found" });
      return;
    }

    const invite = row.member;
    if (invite.status === "revoked") {
      res.json({ ok: true, declined: true, workspaceId: invite.workspaceId, workspaceName: row.workspaceName });
      return;
    }
    if (invite.status === "active") {
      res.status(400).json({ error: "You are already a member of this workspace. Use the dashboard to switch workspaces." });
      return;
    }

    const invitedEmailLower = invite.invitedEmail.trim().toLowerCase();
    if (!sessionEmail) {
      res.status(403).json({
        error: "Sign in with the email address that received this invite to decline.",
      });
      return;
    }
    if (sessionEmail !== invitedEmailLower) {
      res.status(403).json({
        error: `This invite was sent to ${invite.invitedEmail}. Sign in with that email to decline.`,
      });
      return;
    }

    const now = new Date();
    await db.update(workspaceMembersTable)
      .set({ status: "revoked", isDeleted: 1, deletedAt: now })
      .where(eq(workspaceMembersTable.id, invite.id));

    res.json({
      ok: true,
      declined: true,
      workspaceId: invite.workspaceId,
      workspaceName: row.workspaceName,
    });
  } catch (err) {
    console.error("[workspaces] decline workspace invite failed", err);
    res.status(500).json({ error: "Failed to decline workspace invite." });
  }
});

router.get("/workspaces/:workspaceId/members/me/credits", requireAuth, requireWorkspaceAccess, async (req, res): Promise<void> => {
  await ensureWorkspaceCreditsMigrated();
  const ctx = (req as WorkspaceAuthedRequest).workspace;
  if (ctx.isAccountOwner) {
    res.status(400).json({ error: "Workspace owners use account or pool credits, not member allocation" });
    return;
  }
  if (!ctx.workspaceMemberId) {
    res.status(404).json({ error: "Workspace member record not found" });
    return;
  }
  const credits = await getWorkspaceMemberCredits(ctx.workspaceMemberId);
  res.json({
    workspaceMemberId: ctx.workspaceMemberId,
    workspaceId: ctx.workspaceId,
    credits: credits ?? { aiCredits: 0, imageCredits: 0, auditCredits: 0 },
  });
});

// ─── Current user permissions in workspace ───────────────────────────────────

router.get("/workspaces/:workspaceId/permissions/me", requireAuth, requireWorkspaceAccess, async (req, res): Promise<void> => {
  const ctx = (req as WorkspaceAuthedRequest).workspace;
  res.json({
    workspaceId: ctx.workspaceId,
    permissions: ctx.permissions,
    roleName: displayWorkspaceRoleLabel({ isAccountOwner: ctx.isAccountOwner, roleId: ctx.roleId, roleName: ctx.roleName }),
    isAccountOwner: ctx.isAccountOwner,
    preserveLegacyPermissions: ctx.preserveLegacyPermissions,
    header: WORKSPACE_HEADER,
  });
});

export default router;
