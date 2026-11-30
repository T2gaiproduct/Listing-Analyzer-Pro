import { eq, and, inArray, sql, gte } from "drizzle-orm";
import {
  db,
  creditsTable,
  workspaceCreditsTable,
  memberCreditsTable,
  workspacesTable,
  creditTransactionsTable,
  teamMembersTable,
  workspaceMembersTable,
} from "@workspace/db";
import type { CreditType } from "./credits.js";
import { notifyCreditBalanceIfNeeded } from "./credit-balance-notify.js";
import { buildCreditUsageInfo, notifyCreditUsed } from "./credit-usage-notify.js";
import type { CreditUsageInfo } from "./credit-usage-notify.js";

export interface CreditTotals {
  aiCredits: number;
  imageCredits: number;
  auditCredits: number;
}

const ZERO: CreditTotals = { aiCredits: 0, imageCredits: 0, auditCredits: 0 };

export function sumCreditBalance(c: CreditTotals): number {
  return Number(c.aiCredits ?? 0) + Number(c.imageCredits ?? 0) + Number(c.auditCredits ?? 0);
}

/** Pool balance not yet assigned to members (unassigned remainder in workspace_credits). */
export function poolAvailableForMembers(pool: CreditTotals): CreditTotals {
  return normalizeCreditTotals(pool);
}

/** Total funded to workspace pool = unassigned pool + credits assigned to members. */
export function workspacePoolFundedTotals(pool: CreditTotals, memberAllocated: CreditTotals): CreditTotals {
  const p = normalizeCreditTotals(pool);
  const a = normalizeCreditTotals(memberAllocated);
  return {
    aiCredits: p.aiCredits + a.aiCredits,
    imageCredits: p.imageCredits + a.imageCredits,
    auditCredits: p.auditCredits + a.auditCredits,
  };
}

/** Total credits funded to this workspace = remaining pool balance + counted usage. */
export function workspaceFundedCreditTotal(pool: CreditTotals, creditsUsed: number): number {
  return sumCreditBalance(pool) + creditsUsed;
}

/** Credits assigned to members (allocation), stable as members spend: remaining + used by members. */
export function workspaceMembersAllocationTotal(
  memberRemaining: CreditTotals,
  creditsUsedByMembers: number,
): number {
  return sumCreditBalance(memberRemaining) + creditsUsedByMembers;
}

/**
 * Total credits in a workspace pool (funded amount), stable as credits are consumed:
 * unassigned pool + member remaining + counted workspace usage (all-time on owner surfaces).
 */
export function workspaceFundedPoolTotal(
  unassignedPool: CreditTotals,
  memberRemaining: CreditTotals,
  creditsUsed: number,
): number {
  return sumCreditBalance(unassignedPool) + sumCreditBalance(memberRemaining) + creditsUsed;
}

/** Member balances assigned from a workspace pool (net model: valid even when unassigned pool is 0). */
export function memberCreditsInWorkspace(_pool: CreditTotals, memberAllocated: CreditTotals): CreditTotals {
  return normalizeCreditTotals(memberAllocated);
}

/** Sum of member credit balances that count within a funded workspace pool. */
export function memberCreditsTotalInWorkspace(pool: CreditTotals, memberAllocated: CreditTotals): number {
  return sumCreditBalance(memberCreditsInWorkspace(pool, memberAllocated));
}

export interface AccountCreditSummary {
  unallocated: CreditTotals;
  unallocatedTotal: number;
  inWorkspacePools: CreditTotals;
  inPoolsTotal: number;
  accountTotal: number;
  accountTotalBuckets: CreditTotals;
}

function normalizeCreditTotals(c: CreditTotals): CreditTotals {
  return {
    aiCredits: Number(c.aiCredits ?? 0),
    imageCredits: Number(c.imageCredits ?? 0),
    auditCredits: Number(c.auditCredits ?? 0),
  };
}

/**
 * Agency account credits: unallocated (account row) + in workspace pools = total in account.
 * Unallocated per bucket = total bucket − allocated to workspace pools.
 */
export function computeAccountCreditSummary(
  accountRow: CreditTotals,
  inWorkspacePools: CreditTotals,
): AccountCreditSummary {
  const row = normalizeCreditTotals(accountRow);
  const pools = normalizeCreditTotals(inWorkspacePools);
  const inPoolsTotal = sumCreditBalance(pools);

  // Owner `credits` row stores unallocated balance (net of workspace pool funding).
  const unallocated = { ...row };
  const accountTotalBuckets: CreditTotals = {
    aiCredits: row.aiCredits + pools.aiCredits,
    imageCredits: row.imageCredits + pools.imageCredits,
    auditCredits: row.auditCredits + pools.auditCredits,
  };

  const accountTotal = sumCreditBalance(accountTotalBuckets);
  const unallocatedTotal = sumCreditBalance(unallocated);

  return {
    unallocated,
    unallocatedTotal,
    inWorkspacePools: pools,
    inPoolsTotal,
    accountTotal,
    accountTotalBuckets,
  };
}

/**
 * Zero orphaned member_credits rows for legacy gross pools only.
 * Net pools (pool_is_net) store unassigned remainder — pool can be 0 while members hold credits.
 */
export async function reconcileStaleMemberCreditsWithPool(workspaceId: number): Promise<void> {
  await ensureWorkspaceCreditsRow(workspaceId);
  const [poolRow] = await db
    .select()
    .from(workspaceCreditsTable)
    .where(eq(workspaceCreditsTable.workspaceId, workspaceId));
  if (!poolRow || poolRow.poolIsNet) return;

  const pool = {
    aiCredits: poolRow.aiCredits,
    imageCredits: poolRow.imageCredits,
    auditCredits: poolRow.auditCredits,
  };
  if (sumCreditBalance(pool) > 0) return;

  const rows = await db
    .select()
    .from(memberCreditsTable)
    .where(eq(memberCreditsTable.workspaceId, workspaceId));
  const hasStale = rows.some(
    (r) => Number(r.aiCredits) > 0 || Number(r.imageCredits) > 0 || Number(r.auditCredits) > 0,
  );
  if (!hasStale) return;

  const now = new Date();
  await db
    .update(memberCreditsTable)
    .set({ aiCredits: 0, imageCredits: 0, auditCredits: 0, updatedAt: now })
    .where(eq(memberCreditsTable.workspaceId, workspaceId));
}

function keyForType(type: CreditType): "aiCredits" | "imageCredits" | "auditCredits" {
  if (type === "ai") return "aiCredits";
  if (type === "image") return "imageCredits";
  return "auditCredits";
}

export async function ensureWorkspaceCreditsRow(workspaceId: number): Promise<void> {
  const [existing] = await db
    .select({ id: workspaceCreditsTable.id })
    .from(workspaceCreditsTable)
    .where(eq(workspaceCreditsTable.workspaceId, workspaceId));
  if (!existing) {
    await db.insert(workspaceCreditsTable).values({ workspaceId });
  }
}

export async function getWorkspaceCredits(workspaceId: number): Promise<CreditTotals> {
  await ensureWorkspaceCreditsRow(workspaceId);
  const [row] = await db
    .select()
    .from(workspaceCreditsTable)
    .where(eq(workspaceCreditsTable.workspaceId, workspaceId));
  if (!row) return { ...ZERO };
  return {
    aiCredits: row.aiCredits,
    imageCredits: row.imageCredits,
    auditCredits: row.auditCredits,
  };
}

export async function sumWorkspacePoolsForOwner(accountOwnerId: string): Promise<CreditTotals> {
  const workspaces = await db
    .select({ id: workspacesTable.id })
    .from(workspacesTable)
    .where(and(eq(workspacesTable.accountOwnerId, accountOwnerId), eq(workspacesTable.isDeleted, 0)));
  if (workspaces.length === 0) return { ...ZERO };
  const ids = workspaces.map((w) => w.id);
  const rows = await db
    .select()
    .from(workspaceCreditsTable)
    .where(inArray(workspaceCreditsTable.workspaceId, ids));
  return rows.reduce(
    (acc, row) => ({
      aiCredits: acc.aiCredits + row.aiCredits,
      imageCredits: acc.imageCredits + row.imageCredits,
      auditCredits: acc.auditCredits + row.auditCredits,
    }),
    { ...ZERO },
  );
}

/** Unassigned pools plus member allocation balances across active workspaces. */
export async function sumWorkspaceCreditsHeldForOwner(accountOwnerId: string): Promise<CreditTotals> {
  const workspaces = await db
    .select({ id: workspacesTable.id })
    .from(workspacesTable)
    .where(and(eq(workspacesTable.accountOwnerId, accountOwnerId), eq(workspacesTable.isDeleted, 0)));
  if (workspaces.length === 0) return { ...ZERO };
  const ids = workspaces.map((w) => w.id);

  const poolRows = await db
    .select()
    .from(workspaceCreditsTable)
    .where(inArray(workspaceCreditsTable.workspaceId, ids));
  const poolTotals = poolRows.reduce(
    (acc, row) => ({
      aiCredits: acc.aiCredits + row.aiCredits,
      imageCredits: acc.imageCredits + row.imageCredits,
      auditCredits: acc.auditCredits + row.auditCredits,
    }),
    { ...ZERO },
  );

  const memberRows = await db
    .select()
    .from(memberCreditsTable)
    .where(inArray(memberCreditsTable.workspaceId, ids));
  const memberTotals = memberRows.reduce(
    (acc, row) => ({
      aiCredits: acc.aiCredits + row.aiCredits,
      imageCredits: acc.imageCredits + row.imageCredits,
      auditCredits: acc.auditCredits + row.auditCredits,
    }),
    { ...ZERO },
  );

  return {
    aiCredits: poolTotals.aiCredits + memberTotals.aiCredits,
    imageCredits: poolTotals.imageCredits + memberTotals.imageCredits,
    auditCredits: poolTotals.auditCredits + memberTotals.auditCredits,
  };
}

export async function sumAllocatedMemberCreditsForWorkspace(
  workspaceId: number,
  excludeWorkspaceMemberId?: number,
): Promise<CreditTotals> {
  const rows = await db
    .select({
      workspaceMemberId: memberCreditsTable.workspaceMemberId,
      aiCredits: memberCreditsTable.aiCredits,
      imageCredits: memberCreditsTable.imageCredits,
      auditCredits: memberCreditsTable.auditCredits,
    })
    .from(memberCreditsTable)
    .innerJoin(
      workspaceMembersTable,
      eq(memberCreditsTable.workspaceMemberId, workspaceMembersTable.id),
    )
    .where(and(
      eq(memberCreditsTable.workspaceId, workspaceId),
      eq(workspaceMembersTable.workspaceId, workspaceId),
      eq(workspaceMembersTable.isDeleted, 0),
    ));
  return rows
    .filter((r) => r.workspaceMemberId !== excludeWorkspaceMemberId)
    .reduce(
      (acc, row) => ({
        aiCredits: acc.aiCredits + row.aiCredits,
        imageCredits: acc.imageCredits + row.imageCredits,
        auditCredits: acc.auditCredits + row.auditCredits,
      }),
      { ...ZERO },
    );
}

/** One-time align gross pool rows (funded total) to net unassigned balances. */
export async function reconcileGrossWorkspacePool(workspaceId: number): Promise<void> {
  await ensureWorkspaceCreditsRow(workspaceId);
  const [poolRow] = await db
    .select()
    .from(workspaceCreditsTable)
    .where(eq(workspaceCreditsTable.workspaceId, workspaceId));
  if (!poolRow || poolRow.poolIsNet) return;

  const allocated = await sumAllocatedMemberCreditsForWorkspace(workspaceId);
  const hasAllocation = sumCreditBalance(allocated) > 0;
  if (!hasAllocation) {
    await db.update(workspaceCreditsTable)
      .set({ poolIsNet: true, updatedAt: new Date() })
      .where(eq(workspaceCreditsTable.workspaceId, workspaceId));
    return;
  }

  const now = new Date();
  const next = {
    auditCredits: allocated.auditCredits > 0
      ? Math.max(0, poolRow.auditCredits - allocated.auditCredits)
      : poolRow.auditCredits,
    imageCredits: allocated.imageCredits > 0
      ? Math.max(0, poolRow.imageCredits - allocated.imageCredits)
      : poolRow.imageCredits,
    aiCredits: allocated.aiCredits > 0
      ? Math.max(0, poolRow.aiCredits - allocated.aiCredits)
      : poolRow.aiCredits,
  };

  await db.update(workspaceCreditsTable)
    .set({ ...next, poolIsNet: true, updatedAt: now })
    .where(eq(workspaceCreditsTable.workspaceId, workspaceId));
}

/**
 * Move unused workspace pool + member allocation balances back to the account owner
 * (e.g. when a workspace is archived or permanently deleted).
 */
export async function returnWorkspaceCreditsToAccountOnArchive(
  accountOwnerId: string,
  workspaceId: number,
): Promise<{ returned: CreditTotals }> {
  const [ws] = await db
    .select({ id: workspacesTable.id })
    .from(workspacesTable)
    .where(and(
      eq(workspacesTable.id, workspaceId),
      eq(workspacesTable.accountOwnerId, accountOwnerId),
    ))
    .limit(1);
  if (!ws) throw new Error("Workspace not found");

  await ensureWorkspaceCreditsRow(workspaceId);
  await reconcileGrossWorkspacePool(workspaceId);
  const pool = await getWorkspaceCredits(workspaceId);

  const memberRows = await db
    .select()
    .from(memberCreditsTable)
    .where(eq(memberCreditsTable.workspaceId, workspaceId));
  const memberAllocated = memberRows.reduce(
    (acc, row) => ({
      aiCredits: acc.aiCredits + row.aiCredits,
      imageCredits: acc.imageCredits + row.imageCredits,
      auditCredits: acc.auditCredits + row.auditCredits,
    }),
    { ...ZERO },
  );

  const toReturn = workspacePoolFundedTotals(pool, memberAllocated);
  const returnTotal = sumCreditBalance(toReturn);
  const now = new Date();

  await db.transaction(async (tx) => {
    if (returnTotal > 0) {
      const [ownerRow] = await tx
        .select()
        .from(creditsTable)
        .where(eq(creditsTable.userId, accountOwnerId));
      const ownerBal = ownerRow ?? { aiCredits: 0, imageCredits: 0, auditCredits: 0 };
      const newOwner = {
        aiCredits: ownerBal.aiCredits + toReturn.aiCredits,
        imageCredits: ownerBal.imageCredits + toReturn.imageCredits,
        auditCredits: ownerBal.auditCredits + toReturn.auditCredits,
      };
      if (ownerRow) {
        await tx.update(creditsTable)
          .set({ ...newOwner, updatedAt: now })
          .where(eq(creditsTable.userId, accountOwnerId));
      } else {
        await tx.insert(creditsTable).values({ userId: accountOwnerId, ...newOwner });
      }

      await tx.insert(creditTransactionsTable).values({
        userId: accountOwnerId,
        creditType: "audit",
        amount: 0,
        reason: "Workspace archived — unused credits returned to account",
        featureType: "workspace_pool_transfer",
        workspaceId,
        metadata: { direction: "workspace_to_account", returned: toReturn },
        createdAt: now,
      });
    }

    await tx.update(workspaceCreditsTable)
      .set({
        aiCredits: 0,
        imageCredits: 0,
        auditCredits: 0,
        poolIsNet: true,
        updatedAt: now,
      })
      .where(eq(workspaceCreditsTable.workspaceId, workspaceId));

    if (memberRows.length > 0) {
      await tx.update(memberCreditsTable)
        .set({ aiCredits: 0, imageCredits: 0, auditCredits: 0, updatedAt: now })
        .where(eq(memberCreditsTable.workspaceId, workspaceId));
    }
  });

  return { returned: toReturn };
}

/**
 * Zero all workspace pools and member allocations for an account owner
 * (billing-period expiry — unused credits do not roll over).
 */
export async function zeroAllWorkspaceCreditsForOwner(accountOwnerId: string): Promise<void> {
  const workspaces = await db
    .select({ id: workspacesTable.id })
    .from(workspacesTable)
    .where(and(eq(workspacesTable.accountOwnerId, accountOwnerId), eq(workspacesTable.isDeleted, 0)));
  if (workspaces.length === 0) return;

  const now = new Date();
  const ids = workspaces.map((w) => w.id);

  await db.transaction(async (tx) => {
    await tx
      .update(workspaceCreditsTable)
      .set({ aiCredits: 0, imageCredits: 0, auditCredits: 0, poolIsNet: true, updatedAt: now })
      .where(inArray(workspaceCreditsTable.workspaceId, ids));
    await tx
      .update(memberCreditsTable)
      .set({ aiCredits: 0, imageCredits: 0, auditCredits: 0, updatedAt: now })
      .where(inArray(memberCreditsTable.workspaceId, ids));
  });
}

/** Set workspace pool balances; moves credits between account owner balance and workspace pool. */
/**
 * Add credits to the workspace unassigned pool (delta). Positive amounts only.
 * Funded total grows by the sum of the deltas (does not replace leftover unassigned).
 */
export async function addToWorkspaceCreditPool(
  accountOwnerId: string,
  workspaceId: number,
  addAi: number,
  addImg: number,
  addAudit: number,
): Promise<{ workspaceCredits: CreditTotals; accountCredits: CreditTotals }> {
  const deltaAi = Math.max(0, Math.floor(addAi));
  const deltaImg = Math.max(0, Math.floor(addImg));
  const deltaAudit = Math.max(0, Math.floor(addAudit));
  if (deltaAi === 0 && deltaImg === 0 && deltaAudit === 0) {
    const current = await getWorkspaceCredits(workspaceId);
    const [ownerRow] = await db.select().from(creditsTable).where(eq(creditsTable.userId, accountOwnerId));
    return {
      workspaceCredits: current,
      accountCredits: ownerRow
        ? {
            aiCredits: ownerRow.aiCredits,
            imageCredits: ownerRow.imageCredits,
            auditCredits: ownerRow.auditCredits,
          }
        : { ...ZERO },
    };
  }

  await ensureWorkspaceCreditsRow(workspaceId);
  await reconcileGrossWorkspacePool(workspaceId);
  const current = await getWorkspaceCredits(workspaceId);
  return setWorkspaceCreditPool(
    accountOwnerId,
    workspaceId,
    current.aiCredits + deltaAi,
    current.imageCredits + deltaImg,
    current.auditCredits + deltaAudit,
  );
}

export async function setWorkspaceCreditPool(
  accountOwnerId: string,
  workspaceId: number,
  targetAi: number,
  targetImg: number,
  targetAudit: number,
): Promise<{ workspaceCredits: CreditTotals; accountCredits: CreditTotals }> {
  const ai = Math.max(0, Math.floor(targetAi));
  const img = Math.max(0, Math.floor(targetImg));
  const audit = Math.max(0, Math.floor(targetAudit));

  const [ws] = await db
    .select({ id: workspacesTable.id })
    .from(workspacesTable)
    .where(and(
      eq(workspacesTable.id, workspaceId),
      eq(workspacesTable.accountOwnerId, accountOwnerId),
      eq(workspacesTable.isDeleted, 0),
    ));
  if (!ws) throw new Error("Workspace not found");

  await ensureWorkspaceCreditsRow(workspaceId);
  await reconcileGrossWorkspacePool(workspaceId);
  const [poolMeta] = await db
    .select({ poolIsNet: workspaceCreditsTable.poolIsNet })
    .from(workspaceCreditsTable)
    .where(eq(workspaceCreditsTable.workspaceId, workspaceId));
  const isLegacyGrossPool = poolMeta?.poolIsNet === false;
  const current = await getWorkspaceCredits(workspaceId);
  const delta = {
    aiCredits: ai - current.aiCredits,
    imageCredits: img - current.imageCredits,
    auditCredits: audit - current.auditCredits,
  };

  const [ownerRow] = await db.select().from(creditsTable).where(eq(creditsTable.userId, accountOwnerId));
  const ownerBal = ownerRow ?? { aiCredits: 0, imageCredits: 0, auditCredits: 0 };

  if (delta.aiCredits > ownerBal.aiCredits || delta.imageCredits > ownerBal.imageCredits || delta.auditCredits > ownerBal.auditCredits) {
    const shortfalls: string[] = [];
    if (delta.aiCredits > ownerBal.aiCredits) {
      shortfalls.push(`text (need ${delta.aiCredits} more unallocated, have ${ownerBal.aiCredits})`);
    }
    if (delta.imageCredits > ownerBal.imageCredits) {
      shortfalls.push(`image (need ${delta.imageCredits} more unallocated, have ${ownerBal.imageCredits})`);
    }
    if (delta.auditCredits > ownerBal.auditCredits) {
      shortfalls.push(`audit (need ${delta.auditCredits} more unallocated, have ${ownerBal.auditCredits})`);
    }
    const err = new Error(
      shortfalls.length > 0
        ? `Not enough unallocated account credits: ${shortfalls.join("; ")}. Fund each credit type separately from your account balance.`
        : "Insufficient account credits to fund this workspace pool",
    ) as Error & { code?: string };
    err.code = "INSUFFICIENT_ACCOUNT";
    throw err;
  }

  // Net pools store unassigned remainder only — members can hold credits while unassigned is 0.
  if (isLegacyGrossPool) {
    const memberAllocated = await sumAllocatedMemberCreditsForWorkspace(workspaceId);
    if (ai < memberAllocated.aiCredits || img < memberAllocated.imageCredits || audit < memberAllocated.auditCredits) {
      const mins: string[] = [];
      if (ai < memberAllocated.aiCredits) {
        mins.push(`text at least ${memberAllocated.aiCredits}`);
      }
      if (img < memberAllocated.imageCredits) {
        mins.push(`image at least ${memberAllocated.imageCredits}`);
      }
      if (audit < memberAllocated.auditCredits) {
        mins.push(`audit at least ${memberAllocated.auditCredits}`);
      }
      const err = new Error(
        `Workspace pool cannot be below credits already assigned to members (set ${mins.join(", ")}). `
        + "Lower member balances or raise the pool total for this legacy workspace pool.",
      ) as Error & { code?: string };
      err.code = "BELOW_MEMBER_ALLOCATIONS";
      throw err;
    }
  }

  const now = new Date();

  await db.transaction(async (tx) => {
    if (delta.aiCredits > 0 || delta.imageCredits > 0 || delta.auditCredits > 0) {
      const ownerWhere = and(
        eq(creditsTable.userId, accountOwnerId),
        gte(creditsTable.aiCredits, Math.max(0, delta.aiCredits)),
        gte(creditsTable.imageCredits, Math.max(0, delta.imageCredits)),
        gte(creditsTable.auditCredits, Math.max(0, delta.auditCredits)),
      );
      const newOwner = {
        aiCredits: ownerBal.aiCredits - delta.aiCredits,
        imageCredits: ownerBal.imageCredits - delta.imageCredits,
        auditCredits: ownerBal.auditCredits - delta.auditCredits,
        updatedAt: now,
      };
      if (ownerRow) {
        const [updated] = await tx.update(creditsTable)
          .set(newOwner)
          .where(ownerWhere)
          .returning({ id: creditsTable.userId });
        if (!updated) {
          const err = new Error("Insufficient account credits to fund this workspace pool") as Error & { code?: string };
          err.code = "INSUFFICIENT_ACCOUNT";
          throw err;
        }
      } else {
        await tx.insert(creditsTable).values({ userId: accountOwnerId, ...newOwner });
      }
    } else if (ownerRow) {
      await tx.update(creditsTable)
        .set({
          aiCredits: ownerBal.aiCredits - delta.aiCredits,
          imageCredits: ownerBal.imageCredits - delta.imageCredits,
          auditCredits: ownerBal.auditCredits - delta.auditCredits,
          updatedAt: now,
        })
        .where(eq(creditsTable.userId, accountOwnerId));
    } else if (delta.aiCredits < 0 || delta.imageCredits < 0 || delta.auditCredits < 0) {
      await tx.insert(creditsTable).values({
        userId: accountOwnerId,
        aiCredits: ownerBal.aiCredits - delta.aiCredits,
        imageCredits: ownerBal.imageCredits - delta.imageCredits,
        auditCredits: ownerBal.auditCredits - delta.auditCredits,
      });
    }

    await tx.update(workspaceCreditsTable)
      .set({ aiCredits: ai, imageCredits: img, auditCredits: audit, poolIsNet: true, updatedAt: now })
      .where(eq(workspaceCreditsTable.workspaceId, workspaceId));

    if (delta.aiCredits !== 0 || delta.imageCredits !== 0 || delta.auditCredits !== 0) {
      await tx.insert(creditTransactionsTable).values({
        userId: accountOwnerId,
        creditType: "audit",
        amount: 0,
        reason: "Workspace credit pool adjustment",
        featureType: "workspace_pool_transfer",
        workspaceId,
        metadata: { delta, target: { ai, img, audit } },
        createdAt: now,
      });
    }
  });

  const newOwner = {
    aiCredits: ownerBal.aiCredits - delta.aiCredits,
    imageCredits: ownerBal.imageCredits - delta.imageCredits,
    auditCredits: ownerBal.auditCredits - delta.auditCredits,
  };

  return {
    workspaceCredits: { aiCredits: ai, imageCredits: img, auditCredits: audit },
    accountCredits: newOwner,
  };
}

/** Active workspace_members row credits for a user in a specific workspace. */
export async function getWorkspaceMemberCreditsForUser(
  userId: string,
  workspaceId: number,
  email?: string,
): Promise<{ workspaceMemberId: number; credits: CreditTotals } | null> {
  const [membership] = await db
    .select({ id: workspaceMembersTable.id })
    .from(workspaceMembersTable)
    .where(and(
      eq(workspaceMembersTable.workspaceId, workspaceId),
      eq(workspaceMembersTable.userId, userId),
      eq(workspaceMembersTable.status, "active"),
      eq(workspaceMembersTable.isDeleted, 0),
    ))
    .limit(1);

  let workspaceMemberId: number | undefined = membership?.id;

  if (!workspaceMemberId && email?.trim()) {
    const emailLower = email.trim().toLowerCase();
    const members = await db
      .select({ id: workspaceMembersTable.id, invitedEmail: workspaceMembersTable.invitedEmail })
      .from(workspaceMembersTable)
      .where(and(
        eq(workspaceMembersTable.workspaceId, workspaceId),
        eq(workspaceMembersTable.status, "active"),
        eq(workspaceMembersTable.isDeleted, 0),
      ));
    const match = members.find((m) => m.invitedEmail.trim().toLowerCase() === emailLower);
    if (match) workspaceMemberId = match.id;
  }

  if (!workspaceMemberId) return null;

  const credits = await getWorkspaceMemberCredits(workspaceMemberId);
  return {
    workspaceMemberId,
    credits: credits ?? { ...ZERO },
  };
}

/** Resolve member credits using workspace context (preferred for active workspace). */
export async function resolveWorkspaceMemberCreditsForUser(
  userId: string,
  workspaceId: number,
  email?: string,
): Promise<{ workspaceMemberId: number; credits: CreditTotals } | null> {
  const { resolveWorkspaceContext } = await import("./workspace-context.js");
  const ctx = await resolveWorkspaceContext(userId, workspaceId);
  if (ctx && !ctx.isAccountOwner && ctx.workspaceMemberId) {
    const credits = await getWorkspaceMemberCredits(ctx.workspaceMemberId);
    return {
      workspaceMemberId: ctx.workspaceMemberId,
      credits: credits ?? { ...ZERO },
    };
  }
  return getWorkspaceMemberCreditsForUser(userId, workspaceId, email);
}

export async function getWorkspaceMemberCredits(workspaceMemberId: number): Promise<CreditTotals | null> {
  const [row] = await db
    .select()
    .from(memberCreditsTable)
    .where(eq(memberCreditsTable.workspaceMemberId, workspaceMemberId));
  if (!row) return null;
  return {
    aiCredits: row.aiCredits,
    imageCredits: row.imageCredits,
    auditCredits: row.auditCredits,
  };
}

export async function setWorkspaceMemberCredits(
  workspaceId: number,
  workspaceMemberId: number,
  memberId: number | null,
  aiCredits: number,
  imageCredits: number,
  auditCredits: number,
): Promise<CreditTotals> {
  const ai = Math.max(0, Math.floor(aiCredits));
  const img = Math.max(0, Math.floor(imageCredits));
  const audit = Math.max(0, Math.floor(auditCredits));

  await ensureWorkspaceCreditsRow(workspaceId);
  await reconcileGrossWorkspacePool(workspaceId);
  const pool = await getWorkspaceCredits(workspaceId);

  const now = new Date();
  const [existing] = await db
    .select()
    .from(memberCreditsTable)
    .where(eq(memberCreditsTable.workspaceMemberId, workspaceMemberId));

  const oldAi = existing?.aiCredits ?? 0;
  const oldImg = existing?.imageCredits ?? 0;
  const oldAudit = existing?.auditCredits ?? 0;
  const deltaAi = ai - oldAi;
  const deltaImg = img - oldImg;
  const deltaAudit = audit - oldAudit;

  if (deltaAi > pool.aiCredits || deltaImg > pool.imageCredits || deltaAudit > pool.auditCredits) {
    const needs: string[] = [];
    if (deltaAi > pool.aiCredits) {
      needs.push(`text (need ${deltaAi} in pool, ${pool.aiCredits} available)`);
    }
    if (deltaImg > pool.imageCredits) {
      needs.push(`image (need ${deltaImg} in pool, ${pool.imageCredits} available)`);
    }
    if (deltaAudit > pool.auditCredits) {
      needs.push(`audit (need ${deltaAudit} in pool, ${pool.auditCredits} available)`);
    }
    const err = new Error(
      needs.length > 0
        ? `Not enough unassigned credits in this workspace pool: ${needs.join("; ")}. Fund the workspace on Workspaces first.`
        : "This workspace doesn't have enough credits available to assign. Fund the workspace pool on Workspaces, then assign credits to members.",
    ) as Error & { code?: string };
    err.code = "EXCEEDS_WORKSPACE_POOL";
    throw err;
  }

  const newPool = {
    aiCredits: pool.aiCredits - deltaAi,
    imageCredits: pool.imageCredits - deltaImg,
    auditCredits: pool.auditCredits - deltaAudit,
  };

  await db.transaction(async (tx) => {
    const [poolUpdated] = await tx.update(workspaceCreditsTable)
      .set({ ...newPool, poolIsNet: true, updatedAt: now })
      .where(and(
        eq(workspaceCreditsTable.workspaceId, workspaceId),
        gte(workspaceCreditsTable.aiCredits, deltaAi),
        gte(workspaceCreditsTable.imageCredits, deltaImg),
        gte(workspaceCreditsTable.auditCredits, deltaAudit),
      ))
      .returning({ id: workspaceCreditsTable.id });
    if (!poolUpdated) {
      const err = new Error(
        "This workspace doesn't have enough credits available to assign. Add credits to the workspace first (from Workspaces), then assign credits to members.",
      ) as Error & { code?: string };
      err.code = "EXCEEDS_WORKSPACE_POOL";
      throw err;
    }

    if (existing) {
      await tx.update(memberCreditsTable)
        .set({ aiCredits: ai, imageCredits: img, auditCredits: audit, memberId, updatedAt: now })
        .where(eq(memberCreditsTable.workspaceMemberId, workspaceMemberId));
    } else {
      await tx.insert(memberCreditsTable).values({
        workspaceId,
        workspaceMemberId,
        memberId,
        aiCredits: ai,
        imageCredits: img,
        auditCredits: audit,
      });
    }
  });

  return { aiCredits: ai, imageCredits: img, auditCredits: audit };
}

export type MemberCreditUpdateMode = "set" | "add";

export type MemberCreditPatchInput = {
  creditUpdateMode?: MemberCreditUpdateMode;
  aiCredits?: number;
  imageCredits?: number;
  auditCredits?: number;
};

/** Apply partial or add-mode member credit changes without wiping omitted buckets. */
export async function patchWorkspaceMemberCredits(
  workspaceId: number,
  workspaceMemberId: number,
  memberId: number | null,
  patch: MemberCreditPatchInput,
): Promise<{ credits: CreditTotals; previous: CreditTotals }> {
  const mode: MemberCreditUpdateMode = patch.creditUpdateMode === "add" ? "add" : "set";
  const current = normalizeCreditTotals((await getWorkspaceMemberCredits(workspaceMemberId)) ?? { ...ZERO });

  const hasAi = patch.aiCredits !== undefined;
  const hasImg = patch.imageCredits !== undefined;
  const hasAudit = patch.auditCredits !== undefined;

  if (!hasAi && !hasImg && !hasAudit) {
    const err = new Error("Provide at least one of auditCredits, aiCredits, or imageCredits") as Error & { code?: string };
    err.code = "NO_CREDIT_FIELDS";
    throw err;
  }

  const next: CreditTotals = { ...current };

  const applyField = (
    key: keyof CreditTotals,
    raw: number | undefined,
    provided: boolean,
  ) => {
    if (!provided) return;
    const n = Math.max(0, Math.floor(raw ?? 0));
    if (mode === "add") {
      next[key] = Math.max(0, current[key] + n);
    } else {
      next[key] = n;
    }
  };

  applyField("aiCredits", patch.aiCredits, hasAi);
  applyField("imageCredits", patch.imageCredits, hasImg);
  applyField("auditCredits", patch.auditCredits, hasAudit);

  const credits = await setWorkspaceMemberCredits(
    workspaceId,
    workspaceMemberId,
    memberId,
    next.aiCredits,
    next.imageCredits,
    next.auditCredits,
  );

  return { credits, previous: current };
}

/** Return a removed member's remaining allocation to the workspace unassigned pool. */
export async function reclaimWorkspaceMemberCreditsToPool(
  workspaceMemberId: number,
  workspaceId: number,
): Promise<CreditTotals> {
  const [memberRow] = await db
    .select()
    .from(memberCreditsTable)
    .where(eq(memberCreditsTable.workspaceMemberId, workspaceMemberId));
  if (!memberRow) return { ...ZERO };

  const reclaim = {
    aiCredits: memberRow.aiCredits,
    imageCredits: memberRow.imageCredits,
    auditCredits: memberRow.auditCredits,
  };
  if (sumCreditBalance(reclaim) === 0) return { ...ZERO };

  await ensureWorkspaceCreditsRow(workspaceId);
  await reconcileGrossWorkspacePool(workspaceId);
  const pool = await getWorkspaceCredits(workspaceId);
  const now = new Date();

  await db.update(workspaceCreditsTable)
    .set({
      aiCredits: pool.aiCredits + reclaim.aiCredits,
      imageCredits: pool.imageCredits + reclaim.imageCredits,
      auditCredits: pool.auditCredits + reclaim.auditCredits,
      poolIsNet: true,
      updatedAt: now,
    })
    .where(eq(workspaceCreditsTable.workspaceId, workspaceId));

  await db.update(memberCreditsTable)
    .set({ aiCredits: 0, imageCredits: 0, auditCredits: 0, updatedAt: now })
    .where(eq(memberCreditsTable.workspaceMemberId, workspaceMemberId));

  return reclaim;
}

export async function deductWorkspaceMemberCredits(
  workspaceMemberId: number,
  workspaceId: number,
  userId: string,
  type: CreditType,
  amount: number,
  reason: string,
  featureType: string,
  metadata?: Record<string, unknown>,
): Promise<{ success: boolean; remaining: number; usage?: CreditUsageInfo }> {
  const [memberRow] = await db
    .select()
    .from(memberCreditsTable)
    .where(eq(memberCreditsTable.workspaceMemberId, workspaceMemberId));
  const memberBal = memberRow
    ? memberRow[keyForType(type)]
    : 0;
  if (memberBal < amount) {
    return { success: false, remaining: memberBal };
  }

  const key = keyForType(type);
  const column = memberCreditsTable[key];
  const now = new Date();

  const [updated] = await db.update(memberCreditsTable)
    .set({ [key]: sql`${column} - ${amount}`, updatedAt: now })
    .where(and(
      eq(memberCreditsTable.workspaceMemberId, workspaceMemberId),
      gte(column, amount),
    ))
    .returning({ balance: column });

  if (!updated) {
    return { success: false, remaining: memberBal };
  }

  await db.insert(creditTransactionsTable).values({
    userId,
    creditType: type,
    amount: -amount,
    reason,
    featureType,
    workspaceId,
    metadata: { ...(metadata ?? {}), chargedFrom: "workspace_member_pool", workspaceMemberId },
    createdAt: now,
  });

  const remaining = updated.balance;
  await notifyCreditBalanceIfNeeded(userId, type, remaining, memberBal);
  const usage = buildCreditUsageInfo(type, amount, featureType, reason, remaining);
  void notifyCreditUsed(userId, usage);

  return { success: true, remaining, usage };
}

export async function deductWorkspacePoolForOwner(
  workspaceId: number,
  ownerUserId: string,
  type: CreditType,
  amount: number,
  reason: string,
  featureType: string,
  metadata?: Record<string, unknown>,
): Promise<{ success: boolean; remaining: number; usage?: CreditUsageInfo }> {
  const pool = await getWorkspaceCredits(workspaceId);
  const key = keyForType(type);
  const bal = pool[key];
  if (bal < amount) {
    return { success: false, remaining: bal };
  }

  const column = workspaceCreditsTable[key];
  const now = new Date();
  const [updated] = await db.update(workspaceCreditsTable)
    .set({ [key]: sql`${column} - ${amount}`, updatedAt: now })
    .where(and(
      eq(workspaceCreditsTable.workspaceId, workspaceId),
      gte(column, amount),
    ))
    .returning({ balance: column });

  if (!updated) {
    return { success: false, remaining: bal };
  }

  await db.insert(creditTransactionsTable).values({
    userId: ownerUserId,
    creditType: type,
    amount: -amount,
    reason,
    featureType,
    workspaceId,
    metadata: metadata ?? {},
    createdAt: now,
  });

  const remaining = updated.balance;
  await notifyCreditBalanceIfNeeded(ownerUserId, type, remaining, bal);
  const usage = buildCreditUsageInfo(type, amount, featureType, reason, remaining);
  void notifyCreditUsed(ownerUserId, usage);

  return { success: true, remaining, usage };
}

/** Match a team_members row to workspace_members in a given workspace. */
export async function resolveWorkspaceMemberIdForTeamMember(
  teamMemberId: number,
  workspaceId: number,
): Promise<number | null> {
  const [tm] = await db
    .select()
    .from(teamMembersTable)
    .where(eq(teamMembersTable.id, teamMemberId))
    .limit(1);
  if (!tm) return null;

  if (tm.memberUserId) {
    const [wm] = await db
      .select({ id: workspaceMembersTable.id })
      .from(workspaceMembersTable)
      .where(and(
        eq(workspaceMembersTable.workspaceId, workspaceId),
        eq(workspaceMembersTable.userId, tm.memberUserId),
        eq(workspaceMembersTable.isDeleted, 0),
      ))
      .limit(1);
    if (wm) return wm.id;
  }

  const emailLower = tm.invitedEmail.trim().toLowerCase();
  const members = await db
    .select({ id: workspaceMembersTable.id, email: workspaceMembersTable.invitedEmail })
    .from(workspaceMembersTable)
    .where(and(
      eq(workspaceMembersTable.workspaceId, workspaceId),
      eq(workspaceMembersTable.isDeleted, 0),
    ));
  const match = members.find((m) => m.email.trim().toLowerCase() === emailLower);
  return match?.id ?? null;
}
