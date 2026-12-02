import { eq, desc } from "drizzle-orm";
import { db, subscriptionsTable, plansTable } from "@workspace/db";
import {
  planIncludesWorkspacesFromPlan,
  workspacesPlanGateBody,
  type PlanEnabledFeatures,
} from "@workspace/workspace-permissions";

export type AccountOwnerPlan = {
  planName: string | null;
  enabledFeatures: PlanEnabledFeatures | null;
  maxWorkspaces: number;
};

const ABSOLUTE_MAX_WORKSPACES = 50;

export function clampPlanMaxWorkspaces(raw: number | null | undefined): number {
  const n = typeof raw === "number" && Number.isFinite(raw) ? Math.floor(raw) : 1;
  return Math.min(ABSOLUTE_MAX_WORKSPACES, Math.max(1, n));
}

export async function resolveAccountOwnerPlan(accountOwnerId: string): Promise<AccountOwnerPlan> {
  const subRows = await db
    .select({
      planName: plansTable.name,
      enabledFeatures: plansTable.enabledFeatures,
      maxWorkspaces: plansTable.maxWorkspaces,
      status: subscriptionsTable.status,
    })
    .from(subscriptionsTable)
    .leftJoin(plansTable, eq(subscriptionsTable.planId, plansTable.id))
    .where(eq(subscriptionsTable.userId, accountOwnerId))
    .orderBy(desc(subscriptionsTable.id));

  const subRow =
    subRows.find((s) => s.status === "active" || s.status === "trialing" || s.status === "trial")
    ?? subRows[0];

  return {
    planName: subRow?.planName ?? null,
    enabledFeatures: (subRow?.enabledFeatures as PlanEnabledFeatures | null) ?? null,
    maxWorkspaces: clampPlanMaxWorkspaces(subRow?.maxWorkspaces ?? 1),
  };
}

export async function resolveAccountOwnerPlanName(accountOwnerId: string): Promise<string | null> {
  const plan = await resolveAccountOwnerPlan(accountOwnerId);
  return plan.planName;
}

export function isWorkspacesPlanEntitled(plan: AccountOwnerPlan): boolean {
  return planIncludesWorkspacesFromPlan(plan);
}

/** Whether the account subscription includes the workspaces capability (admin plan toggle). */
export async function accountWorkspacesPlanEntitled(accountOwnerId: string): Promise<boolean> {
  const plan = await resolveAccountOwnerPlan(accountOwnerId);
  return isWorkspacesPlanEntitled(plan);
}

export async function accountWorkspacesEnabled(accountOwnerId: string): Promise<boolean> {
  return accountWorkspacesPlanEntitled(accountOwnerId);
}

export async function listWorkspaceEntitledPlanNames(): Promise<string[]> {
  const rows = await db
    .select({ name: plansTable.name, enabledFeatures: plansTable.enabledFeatures })
    .from(plansTable)
    .where(eq(plansTable.isActive, true));

  return rows
    .filter((row) => planIncludesWorkspacesFromPlan({
      planName: row.name,
      enabledFeatures: (row.enabledFeatures as PlanEnabledFeatures | null) ?? null,
    }))
    .map((row) => row.name);
}

export async function workspacesPlanGateBodyForAccount(accountOwnerId: string) {
  const planNames = await listWorkspaceEntitledPlanNames();
  return workspacesPlanGateBody(planNames);
}

/** Prefer Agencies/Agency as the upgrade target when the plan workspace limit is reached. */
export async function resolveAgenciesUpgradePlanName(): Promise<string> {
  const rows = await db
    .select({ name: plansTable.name })
    .from(plansTable)
    .where(eq(plansTable.isActive, true));
  const agencies = rows.find((r) => /agenc/i.test(r.name));
  return agencies?.name?.trim() || "Agencies";
}

export async function workspaceLimitReachedBody(opts: {
  planName: string | null;
  maxWorkspaces: number;
  currentCount: number;
}) {
  const upgradePlan = await resolveAgenciesUpgradePlanName();
  const current = (opts.planName ?? "current").trim() || "current";
  return {
    error: `Your ${current} plan allows up to ${opts.maxWorkspaces} workspace${opts.maxWorkspaces === 1 ? "" : "s"}. Upgrade to the ${upgradePlan} plan to create more workspaces.`,
    code: "WORKSPACE_LIMIT_REACHED" as const,
    maxWorkspaces: opts.maxWorkspaces,
    currentCount: opts.currentCount,
    upgradePlan,
  };
}

export async function resolveAccountWorkspaceLimit(accountOwnerId: string): Promise<{
  planName: string | null;
  maxWorkspaces: number;
  workspacesEnabled: boolean;
}> {
  const plan = await resolveAccountOwnerPlan(accountOwnerId);
  return {
    planName: plan.planName,
    maxWorkspaces: plan.maxWorkspaces,
    workspacesEnabled: isWorkspacesPlanEntitled(plan),
  };
}

export { workspacesPlanGateBody, ABSOLUTE_MAX_WORKSPACES };
