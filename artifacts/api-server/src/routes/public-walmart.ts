import { Router, type IRouter, type Request, type Response } from "express";
import { eq } from "drizzle-orm";
import {
  db,
  auditsTable,
  normalizeReferenceResearchData,
  referenceResearchDataSchema,
  type ImageRecord,
} from "@workspace/db";
import { CreateAuditDraftBody } from "@workspace/api-zod";
import { rateLimit } from "../lib/rate-limit.js";
import {
  WALMART_GUEST_USER_ID,
  loadWalmartGuestAudit,
  loadWalmartGuestAuditBundle,
  readGuestTokenFromRequest,
  signWalmartGuestToken,
  verifyWalmartGuestToken,
} from "../lib/walmart-guest.js";
import { PROJECT_ORIGIN_BUILD_BRAND_SCRATCH } from "../lib/audit-project-origin.js";
import { generateListingContent } from "../lib/content-generator.js";
import { generateMarketplaceContentInParallel } from "../lib/content-marketplace-batch.js";
import { formatReferenceResearchForContentPrompt } from "../lib/reference-research-prompt.js";
import {
  ContentMarketplaceError,
  resolveContentMarketplaceForGeneration,
} from "../lib/content-marketplace-service.js";
import { buildSourceListingSnapshot } from "../lib/source-listing-content.js";
import {
  listAuditContentVariants,
  upsertAuditContentVariant,
} from "../lib/audit-content-variant-service.js";
import { mapAiProviderError } from "../lib/ai-error-utils.js";
import { materializeAuditImagesForPublish } from "../lib/materialize-audit-images-for-publish.js";
import { resolveAmazonExportImageBaseUrl } from "../lib/resolve-public-base-url.js";
import {
  buildAmazonCsvBuffer,
  buildAuditExportBundleForExcel,
  buildExcelBuffer,
} from "../lib/amazon-listing-export.js";
import { buildAuditExportPreview } from "../lib/build-brand-export-preview.js";

const router: IRouter = Router();

function requireGuestAudit(req: Request, res: Response): { auditId: number; token: string } | null {
  const auditId = Number.parseInt(String(req.params.id ?? ""), 10);
  if (!Number.isFinite(auditId) || auditId <= 0) {
    res.status(400).json({ error: "Invalid audit id" });
    return null;
  }
  const token = readGuestTokenFromRequest(req);
  if (!token || !verifyWalmartGuestToken(token, auditId)) {
    res.status(401).json({ error: "Invalid or expired Walmart guest token" });
    return null;
  }
  return { auditId, token };
}

/** Create a guest scratch audit for public /walmart (no sign-in). */
router.post(
  "/public/walmart/draft",
  rateLimit({ route: "public-walmart-draft", windowMs: 60 * 60 * 1000, max: 40 }),
  async (req, res): Promise<void> => {
    const parsed = CreateAuditDraftBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const {
      projectName,
      productName,
      productDescription,
      brandName,
      category,
      title,
      bulletPoints,
      imageUrls,
      targetKeywords,
    } = parsed.data;

    try {
      const [audit] = await db
        .insert(auditsTable)
        .values({
          userId: WALMART_GUEST_USER_ID,
          createdByUserId: WALMART_GUEST_USER_ID,
          workspaceId: null,
          projectName: projectName ?? productName,
          productName,
          productDescription: productDescription?.trim() || null,
          asin: null,
          brandName: brandName ?? null,
          category: category ?? null,
          title: title || productName,
          bulletPoints: bulletPoints ?? [],
          imageUrls: imageUrls ?? [],
          targetKeywords: targetKeywords ?? [],
          overallScore: 0,
          status: "draft",
          currentStep: 1,
          projectOrigin: PROJECT_ORIGIN_BUILD_BRAND_SCRATCH,
          importMarketplace: "walmart",
        })
        .returning();

      const guestToken = signWalmartGuestToken(audit.id);
      res.status(201).json({ ...audit, guestToken });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not create guest draft";
      res.status(500).json({ error: message });
    }
  },
);

/** Read guest audit (listing preview / resume). */
router.get(
  "/public/walmart/:id",
  rateLimit({ route: "public-walmart-get", windowMs: 60_000, max: 60 }),
  async (req, res): Promise<void> => {
    const gate = requireGuestAudit(req, res);
    if (!gate) return;
    const bundle = await loadWalmartGuestAuditBundle(gate.auditId);
    if (!bundle) {
      res.status(404).json({ error: "Audit not found" });
      return;
    }
    res.json({
      ...bundle.audit,
      contentVariants: await listAuditContentVariants(gate.auditId),
      graphicsProjectId: bundle.graphicsProject?.id ?? null,
    });
  },
);

/** Persist product details / reference research for guest draft. */
router.patch(
  "/public/walmart/:id/reference-research",
  rateLimit({ route: "public-walmart-research", windowMs: 60_000, max: 60 }),
  async (req, res): Promise<void> => {
    const gate = requireGuestAudit(req, res);
    if (!gate) return;
    const audit = await loadWalmartGuestAudit(gate.auditId);
    if (!audit) {
      res.status(404).json({ error: "Audit not found" });
      return;
    }
    const parsed = referenceResearchDataSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const referenceResearch = normalizeReferenceResearchData(parsed.data);
    const [updated] = await db
      .update(auditsTable)
      .set({ referenceResearch, updatedAt: new Date() })
      .where(eq(auditsTable.id, gate.auditId))
      .returning();
    res.json(updated?.referenceResearch ?? referenceResearch);
  },
);

/** Generate Walmart listing content without credits or sign-in. */
router.post(
  "/public/walmart/:id/generate-content",
  rateLimit({ route: "public-walmart-content", windowMs: 60 * 60 * 1000, max: 12 }),
  async (req, res): Promise<void> => {
    const gate = requireGuestAudit(req, res);
    if (!gate) return;
    const audit = await loadWalmartGuestAudit(gate.auditId);
    if (!audit) {
      res.status(404).json({ error: "Audit not found" });
      return;
    }

    const body = (req.body ?? {}) as {
      contentMarketplaceId?: number;
      contentMarketplaceSlug?: string;
      contentMarketplaceIds?: number[];
      customPrompt?: string;
    };

    try {
      const marketplace = await resolveContentMarketplaceForGeneration({
        contentMarketplaceId: body.contentMarketplaceId,
        contentMarketplaceSlug: body.contentMarketplaceSlug ?? "walmart",
      });

      const idsRaw = Array.isArray(body.contentMarketplaceIds)
        ? body.contentMarketplaceIds.filter((n) => Number.isFinite(n) && n > 0)
        : [];
      const marketplaceIds = idsRaw.length > 0
        ? [...new Set(idsRaw.map((n) => Math.trunc(n)))]
        : [marketplace.id];

      const uploadReferenceContext = formatReferenceResearchForContentPrompt(
        audit.referenceResearch
          ? normalizeReferenceResearchData(audit.referenceResearch as import("@workspace/db").ReferenceResearchData)
          : null,
      );
      const auditImageUrls = (audit.imageUrls as string[]) ?? [];
      const sourceListingContent = audit.sourceListingContent ?? buildSourceListingSnapshot(audit);

      let lastGenerated: Awaited<ReturnType<typeof generateListingContent>> | null = null;
      let lastMarketplaceId: number | null = null;
      const batchResults: Array<{ contentMarketplaceId: number; ok: boolean; error?: string }> = [];

      const generatedBatch = await generateMarketplaceContentInParallel(marketplaceIds, async (mpId) => {
        const mp = await resolveContentMarketplaceForGeneration({ contentMarketplaceId: mpId });
        const generatedContent = await generateListingContent({
          productName: audit.productName,
          brandName: audit.brandName,
          category: audit.category,
          productDescription: audit.productDescription,
          imageUrls: auditImageUrls.length > 0 ? auditImageUrls : undefined,
          currentTitle: audit.title,
          currentBullets: audit.bulletPoints as string[],
          currentKeywords: audit.targetKeywords as string[],
          customPrompt: body.customPrompt,
          uploadReferenceContext,
          contentMarketplaceId: mp.id,
        });
        return { mp, generatedContent };
      });

      for (const outcome of generatedBatch) {
        if (!outcome.ok) {
          batchResults.push({
            contentMarketplaceId: outcome.contentMarketplaceId,
            ok: false,
            error: outcome.error,
          });
          continue;
        }
        const { mp, generatedContent } = outcome.value;
        await upsertAuditContentVariant(gate.auditId, mp.id, {
          ...generatedContent,
          aiSnapshot: generatedContent,
          fieldSources: {
            title: "ai",
            bulletPoints: "ai",
            keywords: "ai",
            htmlDescription: "ai",
            attributes: "ai",
          },
        });
        lastGenerated = generatedContent;
        lastMarketplaceId = mp.id;
        batchResults.push({ contentMarketplaceId: mp.id, ok: true });
      }

      if (!lastGenerated || lastMarketplaceId == null) {
        const firstErr = batchResults.find((r) => !r.ok)?.error ?? "Content generation failed";
        res.status(500).json({ error: firstErr, batchResults });
        return;
      }

      await db.update(auditsTable)
        .set({
          generatedContent: lastGenerated,
          sourceListingContent,
          contentMarketplaceId: lastMarketplaceId,
          updatedAt: new Date(),
        })
        .where(eq(auditsTable.id, gate.auditId));

      const contentVariants = await listAuditContentVariants(gate.auditId);
      res.json({
        ...lastGenerated,
        contentMarketplaceId: lastMarketplaceId,
        contentVariants,
        batchResults,
      });
    } catch (err) {
      if (err instanceof ContentMarketplaceError) {
        res.status(err.code === "disabled" ? 400 : 404).json({ error: err.message });
        return;
      }
      const { httpStatus, message } = mapAiProviderError(err);
      res.status(httpStatus).json({ error: message });
    }
  },
);

async function prepareGuestExport(req: Request, auditId: number) {
  const bundle = await loadWalmartGuestAuditBundle(auditId);
  if (!bundle) return null;
  const audit = await materializeAuditImagesForPublish(bundle.audit);
  return {
    audit,
    graphicsImageRecords: (bundle.graphicsProject?.imageRecords as ImageRecord[] | null) ?? undefined,
    graphicsProjectId: bundle.graphicsProject?.id ?? null,
    publicBaseUrl: resolveAmazonExportImageBaseUrl(req),
  };
}

router.get(
  "/public/walmart/:id/export/preview",
  rateLimit({ route: "public-walmart-export", windowMs: 60_000, max: 40 }),
  async (req, res): Promise<void> => {
    const gate = requireGuestAudit(req, res);
    if (!gate) return;
    const prepared = await prepareGuestExport(req, gate.auditId);
    if (!prepared) {
      res.status(404).json({ error: "Audit not found" });
      return;
    }
    const marketplace = typeof req.query.marketplace === "string" ? req.query.marketplace : "US";
    res.json(buildAuditExportPreview({
      audit: prepared.audit,
      marketplaceId: marketplace,
      graphicsImageRecords: prepared.graphicsImageRecords,
      graphicsProjectId: prepared.graphicsProjectId,
      publicBaseUrl: prepared.publicBaseUrl,
    }));
  },
);

router.get(
  "/public/walmart/:id/export/csv",
  rateLimit({ route: "public-walmart-export", windowMs: 60_000, max: 40 }),
  async (req, res): Promise<void> => {
    const gate = requireGuestAudit(req, res);
    if (!gate) return;
    const prepared = await prepareGuestExport(req, gate.auditId);
    if (!prepared) {
      res.status(404).json({ error: "Audit not found" });
      return;
    }
    const marketplace = typeof req.query.marketplace === "string" ? req.query.marketplace : "US";
    try {
      const exportBundle = await buildAuditExportBundleForExcel({
        audit: prepared.audit,
        marketplaceId: marketplace,
        graphicsImageRecords: prepared.graphicsImageRecords,
        graphicsProjectId: prepared.graphicsProjectId,
        publicBaseUrl: prepared.publicBaseUrl,
      });
      const buffer = buildAmazonCsvBuffer(exportBundle);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${exportBundle.filenameBase}.csv"`);
      res.send(buffer);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Export failed" });
    }
  },
);

router.get(
  "/public/walmart/:id/export/excel",
  rateLimit({ route: "public-walmart-export", windowMs: 60_000, max: 40 }),
  async (req, res): Promise<void> => {
    const gate = requireGuestAudit(req, res);
    if (!gate) return;
    const prepared = await prepareGuestExport(req, gate.auditId);
    if (!prepared) {
      res.status(404).json({ error: "Audit not found" });
      return;
    }
    const marketplace = typeof req.query.marketplace === "string" ? req.query.marketplace : "US";
    try {
      const exportBundle = await buildAuditExportBundleForExcel({
        audit: prepared.audit,
        marketplaceId: marketplace,
        graphicsImageRecords: prepared.graphicsImageRecords,
        graphicsProjectId: prepared.graphicsProjectId,
        publicBaseUrl: prepared.publicBaseUrl,
      });
      const buffer = await buildExcelBuffer(exportBundle);
      res.setHeader(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      );
      res.setHeader("Content-Disposition", `attachment; filename="${exportBundle.filenameBase}.xlsx"`);
      res.send(buffer);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Export failed" });
    }
  },
);

export default router;
