import { eq } from "drizzle-orm";
import type { Response } from "express";
import { db, auditsTable } from "@workspace/db";
import { analyzeListingWithAI } from "./analyzer.js";
import {
  deductCreditsTeamAware,
  getCreditCost,
  hasCreditsTeamAware,
  type TeamAwareContext,
} from "./credits.js";
import { createNotification } from "./notifications.js";

export function auditNeedsAnalysis(audit: {
  result?: unknown | null;
  overallScore?: number | null;
}): boolean {
  if (audit.result) return false;
  return (audit.overallScore ?? 0) <= 0;
}

export type RunListingAuditResult =
  | { status: "completed"; overallScore: number }
  | { status: "skipped"; reason: string }
  | { status: "failed"; error: string };

export async function runListingAuditForAuditId(
  auditId: number,
  creditCtx?: TeamAwareContext,
): Promise<RunListingAuditResult> {
  const [audit] = await db
    .select()
    .from(auditsTable)
    .where(eq(auditsTable.id, auditId))
    .limit(1);

  if (!audit) return { status: "skipped", reason: "Audit not found" };
  if (!auditNeedsAnalysis(audit)) return { status: "skipped", reason: "Already analyzed" };

  const title = audit.title?.trim() || audit.productName?.trim();
  if (!title) return { status: "skipped", reason: "Missing listing title" };

  let auditCost: Awaited<ReturnType<typeof getCreditCost>> | null = null;
  if (creditCtx) {
    auditCost = await getCreditCost("audit");
    const hasCredits = await hasCreditsTeamAware(creditCtx, auditCost.creditType, auditCost.creditsRequired);
    if (!hasCredits) {
      return { status: "skipped", reason: "Insufficient audit credits" };
    }
  }

  try {
    await db
      .update(auditsTable)
      .set({ status: "pending", updatedAt: new Date() })
      .where(eq(auditsTable.id, auditId));

    const { materializeAndPersistAuditListingImages } = await import("./audit-listing-images.js");
    const materializedImages = await materializeAndPersistAuditListingImages(
      auditId,
      audit.imageUrls ?? [],
    );
    const imageUrls = materializedImages.length > 0 ? materializedImages : (audit.imageUrls ?? []);

    const variations = audit.variations;
    let variationsSummary: string | undefined;
    if (variations?.enabled && (variations.rows?.length ?? 0) > 0) {
      const types = variations.types?.join(", ") ?? "";
      variationsSummary = `${variations.rows.length} variation row(s); types: ${types || "n/a"}`;
    }

    const result = await analyzeListingWithAI({
      title,
      bulletPoints: audit.bulletPoints ?? [],
      imageUrls,
      targetKeywords: audit.targetKeywords ?? [],
      category: audit.category ?? undefined,
      productDescription: audit.productDescription ?? undefined,
      storeDescriptionHtml: audit.storeDescriptionHtml ?? undefined,
      asin: audit.asin ?? undefined,
      brandName: audit.brandName ?? undefined,
      variationsSummary,
    });

    await db
      .update(auditsTable)
      .set({
        result,
        overallScore: result.overallScore,
        status: "complete",
        updatedAt: new Date(),
      })
      .where(eq(auditsTable.id, auditId));

    if (creditCtx && auditCost) {
      await deductCreditsTeamAware(
        creditCtx,
        auditCost.creditType,
        auditCost.creditsRequired,
        auditCost.activityName,
        "audit",
        { auditId },
      );
    }

    const productLabel = audit.productName?.trim() || audit.title?.trim() || `Audit #${auditId}`;
    void createNotification({
      userId: audit.userId,
      type: "audit_completed",
      title: "Audit completed",
      message: `"${productLabel}" scored ${result.overallScore}/100.`,
      link: `/audits/${auditId}`,
    });

    return { status: "completed", overallScore: result.overallScore };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    await db
      .update(auditsTable)
      .set({ status: "failed", updatedAt: new Date() })
      .where(eq(auditsTable.id, auditId));
    return { status: "failed", error: errMsg };
  }
}

export async function runListingAuditsInBackground(
  auditIds: number[],
  creditCtx?: TeamAwareContext,
): Promise<{ completed: number; failed: number; skipped: number }> {
  const summary = { completed: 0, failed: 0, skipped: 0 };

  for (const auditId of auditIds) {
    const outcome = await runListingAuditForAuditId(auditId, creditCtx);
    if (outcome.status === "completed") {
      summary.completed += 1;
    } else if (outcome.status === "failed") {
      summary.failed += 1;
    } else {
      summary.skipped += 1;
      if (outcome.reason === "Insufficient audit credits") break;
    }

    await new Promise((resolve) => setTimeout(resolve, 150));
  }

  return summary;
}

export async function sendRunListingAuditResult(
  res: Response,
  auditId: number,
  outcome: RunListingAuditResult,
): Promise<void> {
  if (outcome.status === "completed") {
    const [updated] = await db
      .select()
      .from(auditsTable)
      .where(eq(auditsTable.id, auditId))
      .limit(1);
    res.json({
      ...updated,
      overallScore: outcome.overallScore,
    });
    return;
  }

  if (outcome.status === "failed") {
    res.status(500).json({ error: outcome.error });
    return;
  }

  if (outcome.reason === "Audit not found") {
    res.status(404).json({ error: outcome.reason });
    return;
  }

  res.status(402).json({ error: outcome.reason });
}
