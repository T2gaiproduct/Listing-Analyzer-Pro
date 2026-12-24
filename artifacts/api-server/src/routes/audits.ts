import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { requireAuth } from "../lib/require-auth.js";
import { eq, avg, count, sql, and } from "drizzle-orm";
import {
  db,
  auditsTable,
  competitorsTable,
  graphicsProjectsTable,
  productProfilesTable,
  normalizeReferenceResearchData,
  referenceResearchDataSchema,
  validateMandatoryUploadProductDetails,
} from "@workspace/db";
import {
  CreateAuditBody,
  CreateAuditDraftBody,
  GetAuditParams,
  DeleteAuditParams,
  GenerateContentDirectBody,
} from "@workspace/api-zod";
import { GRAPHICS_APLUS_AUDIT_SHELL_DESCRIPTION } from "@workspace/graphics-aplus-audit";
import { generateChatCompletion } from "../lib/ai-provider";
import type { ImageStyle, AspectRatio, ImageRecord } from "@workspace/db";
import { analyzeListingWithAI } from "../lib/analyzer";
import { materializeListingVariationImages, parseListingVariations } from "../lib/listing-variations.js";
import { runListingAuditForAuditId, sendRunListingAuditResult } from "../lib/listing-audit-runner.js";
import {
  PROJECT_ORIGIN_AUDIT_LISTING,
  PROJECT_ORIGIN_BUILD_BRAND_SCRATCH,
  PROJECT_ORIGIN_GRAPHICS_SCRATCH,
  projectOriginInsertFields,
} from "../lib/audit-project-origin.js";
import {
  applyListingFieldsToAudit,
  findReusableListingAudit,
  originFieldsPatchOnReuse,
} from "../lib/audit-listing-dedupe.js";
import {
  auditHasReusableScore,
  listingAuditContentUnchanged,
} from "../lib/listing-audit-content.js";
import { mapAiProviderError } from "../lib/ai-error-utils";
import {
  generateListingContent,
  regenerateListingContentSection,
  type ContentRegenerateSection,
} from "../lib/content-generator";
import { generateMarketplaceContentInParallel } from "../lib/content-marketplace-batch.js";
import { formatReferenceResearchForContentPrompt } from "../lib/reference-research-prompt.js";
import { verifyContentAgainstOriginalImages } from "../lib/content-image-verify.js";
import {
  ContentMarketplaceError,
  resolveContentMarketplaceForGeneration,
} from "../lib/content-marketplace-service.js";
import {
  analyzeReferenceIntelligence,
  fetchReferenceListingSummaries,
} from "../lib/analyze-reference-intelligence.js";
import { buildSourceListingSnapshot } from "../lib/source-listing-content.js";
import {
  persistAmazonImportExtras,
  readImportAttributesFromBody,
} from "../lib/amazon-import-extras.js";
import {
  getAuditContentVariant,
  listAuditContentVariants,
  upsertAuditContentVariant,
} from "../lib/audit-content-variant-service.js";
import {
  mergeListingContentByFieldSources,
  resolveAiSnapshot,
} from "../lib/listing-content-field-merge.js";
import { generatedContentSchema, listingContentFieldSourcesSchema, type GeneratedContent } from "@workspace/db";
import { maybeRefreshStoreProductImages } from "../lib/store-product-image-refresh.js";
import { maybeRefreshStoreProductListing, reloadAuditRow } from "../lib/store-product-listing-refresh.js";
import { listProductMarketplacesSafe } from "../lib/product-marketplaces.js";
import { generateEbcContent, type EbcContent } from "../lib/ebc-generator";
import { ensureImagePromptTemplatesReady } from "../lib/ensure-image-prompt-templates.js";
import {
  collectAuditOverviewImageUrls,
  prepareAuditProductReferences,
} from "../lib/product-overview-reference.js";
import { materializeAndPersistAuditListingImages } from "../lib/audit-listing-images.js";
import { isEnabledAplusModuleSlug } from "../lib/image-prompt-template-service.js";
import {
  buildDefaultAplusPrompt,
  generateAplusModuleImages,
  parseAplusModuleIds,
  mergeAplusModules,
  regenerateAplusModule,
  editAplusModule,
  normalizeAplusModule,
  type AplusGenerationResult,
  type AplusStoredState,
  type AplusModule,
} from "../lib/aplus-generator";
import {
  generateProductImages,
  regenerateSingleImage,
  editSingleImage,
} from "../lib/image-generator";
import { deductCredits, hasCredits, getCreditCost, deductCreditsTeamAware, hasCreditsTeamAware, insufficientCreditsMessage, type TeamAwareContext } from "../lib/credits";
import { requireImageCreditsForUnits } from "../lib/credit-preflight.js";
import { withCreditUsage } from "../lib/credit-api.js";
import { createNotification } from "../lib/notifications.js";
import { resolveTeamContext, type TeamAuthedRequest } from "../middlewares/team-auth";
import {
  resolveTeamAndWorkspace,
  getAccountOwnerId,
  getActiveWorkspaceId,
  isBillingOwnerAccountOverview,
  getWorkspaceCtx,
  requireWorkspaceAction,
  requireWorkspaceActionAny,
  loadWorkedProjects,
  viewOwnIdFilterAny,
  assertProjectViewAccess,
  workspaceOwnerFilter,
  buildTeamAwareCreditCtx,
  loadAuditForRequest,
  type AuditAccessMode,
} from "../lib/workspace-route-helpers";
import {
  applyProductProfileUpdates,
  ensureProductProfileForAudit,
} from "../lib/product-profile-update.js";
import { applyProductListingUpdates } from "../lib/product-listing-update.js";
import { syncListingToConnectedMarketplaces } from "../lib/product-listing-sync.js";
import { AMAZON_MARKETPLACES } from "../lib/amazon-marketplaces.js";
import {
  buildAmazonCsvBuffer,
  buildAuditExportBundle,
  buildAuditExportBundleForExcel,
  buildExcelBuffer,
  buildZipBuffer,
  exportFilename,
} from "../lib/amazon-listing-export.js";
import { buildAuditExportPreview } from "../lib/build-brand-export-preview.js";
import { createListingPreviewShareToken } from "../lib/listing-preview-share-token.js";
import {
  buildShopifyExportBundle,
  buildShopifyCsvBuffer,
  buildShopifyZipBuffer,
  shopifyExportFilename,
} from "../lib/shopify-listing-export.js";
import { loadAuditForExport } from "../lib/audit-export-loader.js";
import {
  buildMultiMarketplaceExcelBuffer,
  buildMultiMarketplaceExportFilename,
} from "../lib/multi-marketplace-listing-export.js";
import { listEnabledContentMarketplaces } from "../lib/content-marketplace-service.js";
import { materializeAuditImagesForPublish } from "../lib/materialize-audit-images-for-publish.js";
import {
  resolveAmazonExportImageBaseUrl,
  resolveListingPreviewShareBaseUrl,
} from "../lib/resolve-public-base-url.js";

export type ExportPlatform = "amazon" | "shopify";

function resolveExportPlatform(input: unknown): ExportPlatform {
  const value = typeof input === "string" ? input.trim().toLowerCase() : "amazon";
  return value === "shopify" ? "shopify" : "amazon";
}

const router: IRouter = Router();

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
  return team?.ownerUserId ?? (req as AuthedRequest).userId;
}

async function auditScopeWhere(req: Request, extra?: ReturnType<typeof and>) {
  const ownerId = getEffectiveUserId(req);
  const workspaceId = getActiveWorkspaceId(req);
  const worked = await loadWorkedProjects(req);
  const ownFilter = viewOwnIdFilterAny(getWorkspaceCtx(req), ["audits", "build_brand"], worked, "audit", auditsTable);
  const base = and(
    workspaceOwnerFilter(auditsTable, auditsTable, ownerId, workspaceId),
    eq(auditsTable.isDeleted, 0),
    ownFilter,
    extra,
  );
  return base;
}

function getCreditCtx(req: Request): TeamAwareContext {
  return buildTeamAwareCreditCtx(req);
}

function auditCreatedByUserId(req: Request): string | null {
  const ctx = getWorkspaceCtx(req);
  if (ctx.isAccountOwner) return null;
  return (req as AuthedRequest).userId;
}

async function loadScopedAudit(
  req: Request,
  auditId: number,
  mode: AuditAccessMode = "read",
): Promise<typeof auditsTable.$inferSelect | null> {
  const userId = (req as AuthedRequest).userId;
  if (isAdmin(userId)) {
    const [audit] = await db
      .select()
      .from(auditsTable)
      .where(and(eq(auditsTable.id, auditId), eq(auditsTable.isDeleted, 0)))
      .limit(1);
    return audit ?? null;
  }
  return loadAuditForRequest(req, auditId, mode);
}

function readLegacyGeneratedImages(audit: typeof auditsTable.$inferSelect) {
  return (audit.generatedImages ?? { main: [], infographic: [], lifestyle: [] }) as {
    main?: string[];
    infographic?: string[];
    lifestyle?: string[];
    aplus?: AplusStoredState;
  };
}

async function saveAplusState(
  auditId: number,
  audit: typeof auditsTable.$inferSelect,
  aplus: AplusStoredState,
): Promise<void> {
  const legacy = readLegacyGeneratedImages(audit);
  await db.update(auditsTable)
    .set({
      generatedImages: {
        main: legacy.main ?? [],
        infographic: legacy.infographic ?? [],
        lifestyle: legacy.lifestyle ?? [],
        aplus,
      } as unknown as typeof audit.generatedImages,
      updatedAt: new Date(),
    })
    .where(eq(auditsTable.id, auditId));
}

async function replaceAplusModule(
  auditId: number,
  moduleId: AplusModule["id"],
  updated: AplusModule,
): Promise<AplusModule | null> {
  const [audit] = await db.select().from(auditsTable).where(eq(auditsTable.id, auditId));
  if (!audit) return null;

  const aplus = readLegacyGeneratedImages(audit).aplus;
  if (!aplus?.modules?.some((m) => m.id === moduleId)) return null;

  const modules = aplus.modules.map((m) => (m.id === moduleId ? updated : m));
  await saveAplusState(auditId, audit, {
    ...aplus,
    status: aplus.status === "generating" ? "completed" : aplus.status,
    modules,
  });
  return updated;
}

router.get("/audits", requireAuth, resolveTeamAndWorkspace, async (req, res): Promise<void> => {
  const where = await auditScopeWhere(req);
  const audits = await db
    .select({
      id: auditsTable.id,
      productName: auditsTable.productName,
      asin: auditsTable.asin,
      category: auditsTable.category,
      overallScore: auditsTable.overallScore,
      status: auditsTable.status,
      projectOrigin: auditsTable.projectOrigin,
      importMarketplace: auditsTable.importMarketplace,
      createdAt: auditsTable.createdAt,
      updatedAt: auditsTable.updatedAt,
    })
    .from(auditsTable)
    .where(where)
    .orderBy(sql`${auditsTable.createdAt} DESC`);
  res.json(audits);
});

router.post("/audits", requireAuth, resolveTeamAndWorkspace, requireWorkspaceAction("audits", "create"), async (req, res): Promise<void> => {
  const userId = (req as AuthedRequest).userId;
  const ownerId = getEffectiveUserId(req);
  const parsed = CreateAuditBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { projectName, productName, productDescription, asin, brandName, category, title, bulletPoints, imageUrls, targetKeywords } = parsed.data;
  const importAttributes = readImportAttributesFromBody(req.body);
  const sourceListingUrl = typeof (req.body as { sourceListingUrl?: unknown }).sourceListingUrl === "string"
    ? (req.body as { sourceListingUrl: string }).sourceListingUrl.trim()
    : "";

  const cost = await getCreditCost("audit");
  const creditCtx = getCreditCtx(req);
  const creditCheck = await hasCreditsTeamAware(creditCtx, cost.creditType, cost.creditsRequired);
  if (!creditCheck) {
    res.status(402).json({ error: await insufficientCreditsMessage(creditCtx, cost.creditType, cost.creditsRequired) });
    return;
  }

  const originFields = projectOriginInsertFields(req.body, PROJECT_ORIGIN_AUDIT_LISTING);
  const scopeWhere = await auditScopeWhere(req);
  const listingFields = {
    projectName: projectName ?? productName,
    productName,
    productDescription: productDescription?.trim() || null,
    asin: asin ?? null,
    brandName: brandName ?? null,
    category: category ?? null,
    title,
    bulletPoints,
    imageUrls,
    targetKeywords,
  };

  const existingAudit = await findReusableListingAudit(scopeWhere, {
    projectOrigin: originFields.projectOrigin,
    asin,
    sourceListingUrl,
  });

  // Same listing text + images: reuse last score and skip a new AI run / credit charge.
  if (
    existingAudit
    && auditHasReusableScore(existingAudit)
    && listingAuditContentUnchanged(existingAudit, listingFields)
  ) {
    if (existingAudit.asin?.trim() || importAttributes.length > 0 || sourceListingUrl) {
      await persistAmazonImportExtras(existingAudit.id, {
        importAttributes,
        sourceUrl: sourceListingUrl || null,
        marketplaceNotes: "amazon",
      });
    }
    const competitors = await db
      .select()
      .from(competitorsTable)
      .where(eq(competitorsTable.auditId, existingAudit.id));
    res.status(200).json({ ...existingAudit, competitors, reusedPriorAudit: true });
    return;
  }

  // Already scoring this listing — don't reset / spawn a second background job.
  if (
    existingAudit
    && existingAudit.status === "pending"
    && listingAuditContentUnchanged(existingAudit, listingFields)
  ) {
    if (existingAudit.asin?.trim() || importAttributes.length > 0 || sourceListingUrl) {
      await persistAmazonImportExtras(existingAudit.id, {
        importAttributes,
        sourceUrl: sourceListingUrl || null,
        marketplaceNotes: "amazon",
      });
    }
    const competitors = await db
      .select()
      .from(competitorsTable)
      .where(eq(competitorsTable.auditId, existingAudit.id));
    res.status(200).json({ ...existingAudit, competitors, auditingInBackground: true });
    return;
  }

  let audit: typeof auditsTable.$inferSelect;
  if (existingAudit) {
    const updated = await applyListingFieldsToAudit(
      existingAudit.id,
      listingFields,
      originFieldsPatchOnReuse(existingAudit, originFields),
      { skipMaterialize: true },
    );
    if (!updated) {
      res.status(500).json({ error: "Could not update existing listing audit" });
      return;
    }
    audit = updated;
    await db
      .update(auditsTable)
      .set({
        status: "pending",
        overallScore: 0,
        result: null,
        updatedAt: new Date(),
      })
      .where(eq(auditsTable.id, audit.id));
    audit = { ...audit, status: "pending", overallScore: 0, result: null };
  } else {
    [audit] = await db
      .insert(auditsTable)
      .values({
        userId: ownerId,
        createdByUserId: auditCreatedByUserId(req),
        workspaceId: getActiveWorkspaceId(req),
        ...listingFields,
        overallScore: 0,
        status: "pending",
        projectOrigin: originFields.projectOrigin,
        importMarketplace: originFields.importMarketplace,
      })
      .returning();
  }

  if (audit.asin?.trim() || importAttributes.length > 0 || sourceListingUrl) {
    await persistAmazonImportExtras(audit.id, {
      importAttributes,
      sourceUrl: sourceListingUrl || null,
      marketplaceNotes: "amazon",
    });
  }

  const competitors = await db
    .select()
    .from(competitorsTable)
    .where(eq(competitorsTable.auditId, audit.id));

  // Navigate-first: respond immediately; materialize images + AI score in the background.
  const notifyUserId = (req as AuthedRequest).userId;
  const auditId = audit.id;
  void (async () => {
    try {
      const materializedImages = await materializeAndPersistAuditListingImages(auditId, imageUrls);
      const urlsForAnalysis = materializedImages.length > 0 ? materializedImages : imageUrls;
      const result = await analyzeListingWithAI({
        title,
        bulletPoints,
        imageUrls: urlsForAnalysis,
        targetKeywords,
        category: category ?? undefined,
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

      await deductCreditsTeamAware(
        creditCtx,
        cost.creditType,
        cost.creditsRequired,
        cost.activityName,
        "audit",
        { auditId },
      );

      const productLabel = audit.productName?.trim() || audit.title?.trim() || `Audit #${auditId}`;
      void createNotification({
        userId: notifyUserId,
        type: "audit_completed",
        title: "Audit completed",
        message: `"${productLabel}" scored ${result.overallScore}/100.`,
        link: `/audits/${auditId}`,
      });
    } catch (err) {
      req.log.error({ err, auditId }, "Background AI analysis failed");
      await db
        .update(auditsTable)
        .set({ status: "failed", updatedAt: new Date() })
        .where(eq(auditsTable.id, auditId));
    }
  })();

  res.status(201).json({ ...audit, competitors, auditingInBackground: true });
});

router.post("/audits/draft", requireAuth, resolveTeamAndWorkspace, requireWorkspaceActionAny(["build_brand", "audits"], "create"), async (req, res): Promise<void> => {
  try {
    const ownerId = getEffectiveUserId(req);
    const parsed = CreateAuditDraftBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }

    const {
      projectName,
      productName,
      productDescription,
      asin,
      brandName,
      category,
      title,
      bulletPoints,
      imageUrls,
      targetKeywords,
      forGraphicsAplus,
      aplusModuleCount,
      graphicsImageCount,
    } = parsed.data;

    const creditCtx = getCreditCtx(req);
    let preflightImageUnits = 0;
    if (graphicsImageCount && graphicsImageCount > 0) {
      preflightImageUnits += graphicsImageCount;
    }
    if (forGraphicsAplus && aplusModuleCount && aplusModuleCount > 0) {
      preflightImageUnits += aplusModuleCount;
    }
    if (!(await requireImageCreditsForUnits(res, creditCtx, preflightImageUnits))) {
      return;
    }

    const resolvedDescription = forGraphicsAplus
      ? GRAPHICS_APLUS_AUDIT_SHELL_DESCRIPTION
      : productDescription?.trim() || null;

    const importAttributes = readImportAttributesFromBody(req.body);
    const sourceListingUrl = typeof (req.body as { sourceListingUrl?: unknown }).sourceListingUrl === "string"
      ? (req.body as { sourceListingUrl: string }).sourceListingUrl.trim()
      : "";

    const originFields = forGraphicsAplus
      ? { projectOrigin: null, importMarketplace: null }
      : projectOriginInsertFields(req.body, PROJECT_ORIGIN_BUILD_BRAND_SCRATCH);

    const listingFields = {
      projectName: projectName ?? productName,
      productName,
      productDescription: resolvedDescription,
      asin: asin ?? null,
      brandName: brandName ?? null,
      category: category ?? null,
      title,
      bulletPoints,
      imageUrls,
      targetKeywords,
    };

    let audit: typeof auditsTable.$inferSelect;
    if (!forGraphicsAplus && originFields.projectOrigin) {
      const scopeWhere = await auditScopeWhere(req);
      const existingAudit = await findReusableListingAudit(scopeWhere, {
        projectOrigin: originFields.projectOrigin,
        asin,
        sourceListingUrl,
      });
      if (existingAudit) {
        const updated = await applyListingFieldsToAudit(
          existingAudit.id,
          listingFields,
          originFieldsPatchOnReuse(existingAudit, originFields),
        );
        if (!updated) {
          res.status(500).json({ error: "Could not update existing project" });
          return;
        }
        audit = updated;
      } else {
        [audit] = await db
          .insert(auditsTable)
          .values({
            userId: ownerId,
            createdByUserId: auditCreatedByUserId(req),
            workspaceId: getActiveWorkspaceId(req),
            ...listingFields,
            overallScore: 0,
            status: "draft",
            currentStep: 1,
            projectOrigin: originFields.projectOrigin,
            importMarketplace: originFields.importMarketplace,
          })
          .returning();
      }
    } else {
      [audit] = await db
        .insert(auditsTable)
        .values({
          userId: ownerId,
          createdByUserId: auditCreatedByUserId(req),
          workspaceId: getActiveWorkspaceId(req),
          ...listingFields,
          overallScore: 0,
          status: "draft",
          currentStep: 1,
          projectOrigin: originFields.projectOrigin,
          importMarketplace: originFields.importMarketplace,
        })
        .returning();
    }

    if (!forGraphicsAplus && (importAttributes.length > 0 || sourceListingUrl || asin?.trim())) {
      const marketplaceNotes = originFields.importMarketplace ?? "amazon";
      await persistAmazonImportExtras(audit.id, {
        importAttributes,
        sourceUrl: sourceListingUrl || null,
        marketplaceNotes,
      });
    }

    if ((imageUrls?.length ?? 0) > 0) {
      await materializeAndPersistAuditListingImages(audit.id, imageUrls);
    }

    if (originFields.projectOrigin === PROJECT_ORIGIN_GRAPHICS_SCRATCH) {
      const profileName = productName?.trim() || projectName?.trim() || "Product";
      await ensureProductProfileForAudit(audit.id, profileName);
    }

    res.status(201).json(audit);
  } catch (err) {
    req.log?.error?.({ err }, "Create audit draft failed");
    const message = err instanceof Error ? err.message : "Failed to create project";
    if (message.includes("created_by_user_id") || message.includes("workspace_id")) {
      res.status(503).json({
        error: "Database schema is out of date. Run `pnpm db:migrate` on the server (see docs/DATABASE-MIGRATIONS.md), then restart the API.",
      });
      return;
    }
    res.status(500).json({ error: message });
  }
});

router.get("/audits/stats", requireAuth, resolveTeamAndWorkspace, async (req, res): Promise<void> => {
  const scopeWhere = await auditScopeWhere(req);
  const [stats] = await db
    .select({
      totalAudits: count(),
      averageScore: avg(auditsTable.overallScore),
    })
    .from(auditsTable)
    .where(scopeWhere);

  const highScoreResult = await db
    .select({ c: count() })
    .from(auditsTable)
    .where(await auditScopeWhere(req, sql`${auditsTable.overallScore} >= 70`));

  const lowScoreResult = await db
    .select({ c: count() })
    .from(auditsTable)
    .where(await auditScopeWhere(req, sql`${auditsTable.overallScore} < 50`));

  const recentAudits = await db
    .select({
      id: auditsTable.id,
      productName: auditsTable.productName,
      asin: auditsTable.asin,
      category: auditsTable.category,
      overallScore: auditsTable.overallScore,
      status: auditsTable.status,
      createdAt: auditsTable.createdAt,
      updatedAt: auditsTable.updatedAt,
    })
    .from(auditsTable)
    .where(scopeWhere)
    .orderBy(sql`${auditsTable.createdAt} DESC`)
    .limit(5);

  res.json({
    totalAudits: Number(stats?.totalAudits ?? 0),
    averageScore: Math.round(Number(stats?.averageScore ?? 0)),
    highScoreCount: Number(highScoreResult[0]?.c ?? 0),
    lowScoreCount: Number(lowScoreResult[0]?.c ?? 0),
    recentAudits,
  });
});

function resolvePublicBaseUrl(req: Request): string {
  const forwardedProto = req.headers["x-forwarded-proto"];
  const proto = typeof forwardedProto === "string" ? forwardedProto.split(",")[0]!.trim() : req.protocol;
  const host = req.get("host") ?? "localhost";
  return `${proto}://${host}`;
}

async function prepareAuditForAmazonExport(
  req: Request,
  loaded: NonNullable<Awaited<ReturnType<typeof loadAuditForExport>>>,
) {
  const audit = await materializeAuditImagesForPublish(loaded.audit);
  const graphicsImageRecords = (loaded.graphicsProject?.imageRecords as ImageRecord[] | null) ?? undefined;
  const graphicsProjectId = loaded.graphicsProject?.id ?? null;
  const publicBaseUrl = resolveAmazonExportImageBaseUrl(req);
  return { audit, graphicsImageRecords, graphicsProjectId, publicBaseUrl };
}

router.get("/audits/export/marketplaces", requireAuth, (_req, res): void => {
  res.json({ marketplaces: AMAZON_MARKETPLACES });
});

router.get("/audits/:id/export/preview", requireAuth, resolveTeamAndWorkspace, async (req, res): Promise<void> => {
  const auditId = Number.parseInt(String(req.params.id), 10);
  if (!Number.isFinite(auditId)) {
    res.status(400).json({ error: "Invalid audit id" });
    return;
  }

  const loaded = await loadAuditForExport(req, auditId);
  if (!loaded) {
    res.status(404).json({ error: "Audit not found" });
    return;
  }

  const platform = resolveExportPlatform(req.query.platform);
  if (platform === "shopify") {
    res.status(400).json({ error: "Preview is only available for Amazon exports." });
    return;
  }

  const marketplace = typeof req.query.marketplace === "string" ? req.query.marketplace : "US";
  const prepared = await prepareAuditForAmazonExport(req, loaded);

  const preview = buildAuditExportPreview({
    audit: prepared.audit,
    marketplaceId: marketplace,
    graphicsImageRecords: prepared.graphicsImageRecords,
    graphicsProjectId: prepared.graphicsProjectId,
    publicBaseUrl: prepared.publicBaseUrl,
  });

  res.json(preview);
});

router.get("/audits/:id/export/csv", requireAuth, resolveTeamAndWorkspace, async (req, res): Promise<void> => {
  const auditId = Number.parseInt(String(req.params.id), 10);
  if (!Number.isFinite(auditId)) {
    res.status(400).json({ error: "Invalid audit id" });
    return;
  }

  const loaded = await loadAuditForExport(req, auditId);
  if (!loaded) {
    res.status(404).json({ error: "Audit not found" });
    return;
  }

  const platform = resolveExportPlatform(req.query.platform);
  if (platform === "shopify") {
    res.status(400).json({ error: "Use the excel endpoint for Shopify CSV exports." });
    return;
  }

  const marketplace = typeof req.query.marketplace === "string" ? req.query.marketplace : "US";

  try {
    const prepared = await prepareAuditForAmazonExport(req, loaded);
    const bundle = await buildAuditExportBundleForExcel({
      audit: prepared.audit,
      marketplaceId: marketplace,
      graphicsImageRecords: prepared.graphicsImageRecords,
      graphicsProjectId: prepared.graphicsProjectId,
      publicBaseUrl: prepared.publicBaseUrl,
    });
    const buffer = buildAmazonCsvBuffer(bundle);
    const filename = `${bundle.filenameBase}.csv`;
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Export failed";
    res.status(400).json({ error: message });
  }
});

router.get("/audits/:id/export/excel", requireAuth, resolveTeamAndWorkspace, async (req, res): Promise<void> => {
  const auditId = Number.parseInt(String(req.params.id), 10);
  if (!Number.isFinite(auditId)) {
    res.status(400).json({ error: "Invalid audit id" });
    return;
  }

  const loaded = await loadAuditForExport(req, auditId);
  if (!loaded) {
    res.status(404).json({ error: "Audit not found" });
    return;
  }

  const platform = resolveExportPlatform(req.query.platform);
  const publicBaseUrl = resolvePublicBaseUrl(req);
  const graphicsImageRecords = (loaded.graphicsProject?.imageRecords as ImageRecord[] | null) ?? undefined;

  try {
    if (platform === "shopify") {
      const bundle = buildShopifyExportBundle({
        audit: loaded.audit,
        graphicsImageRecords,
        publicBaseUrl,
      });
      const buffer = buildShopifyCsvBuffer(bundle);
      const filename = shopifyExportFilename(bundle.filenameBase, "csv");
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      res.send(buffer);
      return;
    }

    const marketplace = typeof req.query.marketplace === "string" ? req.query.marketplace : "US";
    const prepared = await prepareAuditForAmazonExport(req, loaded);
    const bundle = await buildAuditExportBundleForExcel({
      audit: prepared.audit,
      marketplaceId: marketplace,
      graphicsImageRecords: prepared.graphicsImageRecords,
      graphicsProjectId: prepared.graphicsProjectId,
      publicBaseUrl: prepared.publicBaseUrl,
    });
    const buffer = await buildExcelBuffer(bundle);
    const filename = exportFilename(bundle.filenameBase, "xlsx");
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Export failed";
    res.status(400).json({ error: message });
  }
});

router.get(
  "/audits/:id/export/multi-marketplace-excel",
  requireAuth,
  resolveTeamAndWorkspace,
  async (req, res): Promise<void> => {
    const auditId = Number.parseInt(String(req.params.id), 10);
    if (!Number.isFinite(auditId)) {
      res.status(400).json({ error: "Invalid audit id" });
      return;
    }

    const loaded = await loadAuditForExport(req, auditId);
    if (!loaded) {
      res.status(404).json({ error: "Audit not found" });
      return;
    }

    try {
      const prepared = await prepareAuditForAmazonExport(req, loaded);
      const variants = await listAuditContentVariants(auditId);
      const marketplaces = await listEnabledContentMarketplaces();
      const buffer = await buildMultiMarketplaceExcelBuffer({
        audit: prepared.audit,
        variants: variants.map((row) => ({
          contentMarketplaceId: row.contentMarketplaceId,
          generatedContent: row.generatedContent,
        })),
        marketplaces: marketplaces.map((m) => ({
          id: m.id,
          slug: m.slug,
          name: m.name,
          sortOrder: m.sortOrder,
        })),
        graphicsImageRecords: prepared.graphicsImageRecords,
        graphicsProjectId: prepared.graphicsProjectId,
        publicBaseUrl: prepared.publicBaseUrl,
      });
      const filename = buildMultiMarketplaceExportFilename(prepared.audit);
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      res.send(buffer);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Export failed";
      res.status(400).json({ error: message });
    }
  },
);

router.get("/audits/:id/export/zip", requireAuth, resolveTeamAndWorkspace, async (req, res): Promise<void> => {
  const auditId = Number.parseInt(String(req.params.id), 10);
  if (!Number.isFinite(auditId)) {
    res.status(400).json({ error: "Invalid audit id" });
    return;
  }

  const loaded = await loadAuditForExport(req, auditId);
  if (!loaded) {
    res.status(404).json({ error: "Audit not found" });
    return;
  }

  const platform = resolveExportPlatform(req.query.platform);
  const publicBaseUrl = resolvePublicBaseUrl(req);
  const graphicsImageRecords = (loaded.graphicsProject?.imageRecords as ImageRecord[] | null) ?? undefined;
  const graphicsProjectId = loaded.graphicsProject?.id ?? null;

  try {
    if (platform === "shopify") {
      const bundle = buildShopifyExportBundle({
        audit: loaded.audit,
        graphicsImageRecords,
        publicBaseUrl,
      });
      const csvBuffer = buildShopifyCsvBuffer(bundle);
      const zipBuffer = await buildShopifyZipBuffer({
        bundle,
        csvBuffer,
        auditId,
        graphicsProjectId,
      });
      const filename = shopifyExportFilename(bundle.filenameBase, "zip");
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      res.send(zipBuffer);
      return;
    }

    const marketplace = typeof req.query.marketplace === "string" ? req.query.marketplace : "US";
    const prepared = await prepareAuditForAmazonExport(req, loaded);
    const bundle = await buildAuditExportBundleForExcel({
      audit: prepared.audit,
      marketplaceId: marketplace,
      graphicsImageRecords: prepared.graphicsImageRecords,
      graphicsProjectId: prepared.graphicsProjectId,
      publicBaseUrl: prepared.publicBaseUrl,
    });
    const excelBuffer = await buildExcelBuffer(bundle);
    const zipBuffer = await buildZipBuffer({
      bundle,
      excelBuffer,
      auditId,
      graphicsProjectId,
    });
    const filename = exportFilename(bundle.filenameBase, "zip");
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.send(zipBuffer);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Export failed";
    res.status(400).json({ error: message });
  }
});

router.post("/audits/:id/analyze", requireAuth, resolveTeamAndWorkspace, requireWorkspaceActionAny(["build_brand", "audits"], "edit"), async (req, res): Promise<void> => {
  const params = GetAuditParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const audit = await loadScopedAudit(req, params.data.id, "write");
  if (!audit) {
    res.status(404).json({ error: "Audit not found" });
    return;
  }

  const creditCtx = buildTeamAwareCreditCtx(req);
  const outcome = await runListingAuditForAuditId(audit.id, creditCtx);
  await sendRunListingAuditResult(res, audit.id, outcome);
});

router.get("/audits/:id/listing-preview-share", requireAuth, resolveTeamAndWorkspace, async (req, res): Promise<void> => {
  const params = GetAuditParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const audit = await loadScopedAudit(req, params.data.id, "read");
  if (!audit) {
    res.status(404).json({ error: "Audit not found" });
    return;
  }

  const token = createListingPreviewShareToken(audit.id);
  const origin = resolveListingPreviewShareBaseUrl(req).replace(/\/$/, "");
  const url = `${origin}/listing-preview/${audit.id}?token=${encodeURIComponent(token)}`;
  res.json({ url });
});

router.get("/audits/:id", requireAuth, resolveTeamAndWorkspace, async (req, res): Promise<void> => {
  const userId = (req as AuthedRequest).userId;
  const params = GetAuditParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const audit = await loadScopedAudit(req, params.data.id, "read");

  if (!audit) {
    res.status(404).json({ error: "Audit not found" });
    return;
  }

  const activeWorkspaceId = getActiveWorkspaceId(req);
  const workspaceId = isBillingOwnerAccountOverview(req)
    ? (audit.workspaceId ?? null)
    : (activeWorkspaceId > 0 ? activeWorkspaceId : (audit.workspaceId ?? null));

  const [profile] = await db
    .select({ referenceLinks: productProfilesTable.referenceLinks })
    .from(productProfilesTable)
    .where(eq(productProfilesTable.auditId, audit.id))
    .limit(1);

  const marketplaceStats = await listProductMarketplacesSafe(audit.id);
  const wooListing = marketplaceStats.listings.find((listing) => listing.marketplace === "WooCommerce");
  const shopifyListing = marketplaceStats.listings.find((listing) => listing.marketplace === "Shopify");
  const listingUrl = profile?.referenceLinks?.trim()
    || wooListing?.listingUrl?.trim()
    || shopifyListing?.listingUrl?.trim()
    || null;

  const refreshedUrls = await maybeRefreshStoreProductImages({
    auditId: audit.id,
    workspaceId,
    asin: audit.asin,
    imageUrls: audit.imageUrls as string[] | null,
    listingUrl,
  });
  if (refreshedUrls) {
    audit.imageUrls = refreshedUrls;
  }

  const listingRefreshed = await maybeRefreshStoreProductListing({
    auditId: audit.id,
    workspaceId,
    asin: audit.asin,
  });
  if (listingRefreshed) {
    const refreshedAudit = await reloadAuditRow(audit.id);
    if (refreshedAudit) {
      Object.assign(audit, refreshedAudit);
    }
  }

  const competitors = await db
    .select()
    .from(competitorsTable)
    .where(and(eq(competitorsTable.auditId, audit.id), eq(competitorsTable.isDeleted, 0)));

  const contentVariants = await listAuditContentVariants(audit.id);

  res.json({
    ...audit,
    referenceLinks: profile?.referenceLinks ?? null,
    result: audit.result ?? null,
    competitors,
    contentVariants,
  });
});

router.delete("/audits/:id", requireAuth, resolveTeamAndWorkspace, requireWorkspaceAction("audits", "delete"), async (req, res): Promise<void> => {
  const params = DeleteAuditParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const existing = await loadScopedAudit(req, params.data.id, "write");
  if (!existing) {
    res.status(404).json({ error: "Audit not found" });
    return;
  }

  const [audit] = await db
    .update(auditsTable)
    .set({ isDeleted: 1, deletedAt: new Date() })
    .where(eq(auditsTable.id, params.data.id))
    .returning();

  if (!audit) {
    res.status(404).json({ error: "Audit not found" });
    return;
  }

  res.sendStatus(204);
});

router.patch("/audits/:id", requireAuth, resolveTeamAndWorkspace, requireWorkspaceActionAny(["build_brand", "audits"], "edit"), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id ?? ""));
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }

  const existing = await loadScopedAudit(req, id, "write");

  if (!existing) { res.status(404).json({ error: "Audit not found" }); return; }

  const body = req.body as Partial<{
    projectName: string;
    brandName: string;
    productName: string;
    productDescription: string;
    category: string;
    imageUrls: string[];
    generatedContent: object;
    generatedImages: object;
    imageRecords: object;
    currentStep: number;
    sku: string;
    priority: string;
    assignedManager: string;
    listingTitle: string;
    bulletPoints: string[];
    targetKeywords: string[];
    descriptionHtml: string;
    price: number | string | null;
    currency: string | null;
    runAnalysis: boolean;
    variations: unknown;
  }>;

  if (body.runAnalysis === true) {
    const creditCtx = buildTeamAwareCreditCtx(req);
    const outcome = await runListingAuditForAuditId(id, creditCtx);
    await sendRunListingAuditResult(res, id, outcome);
    return;
  }

  const updates: Record<string, unknown> = { updatedAt: new Date() };
  if (body.projectName !== undefined) updates.projectName = body.projectName;
  if (body.brandName !== undefined) updates.brandName = body.brandName;
  if (body.productName !== undefined) {
    const trimmed = body.productName.trim();
    if (!trimmed) {
      res.status(400).json({ error: "Product name is required" });
      return;
    }
    updates.productName = trimmed;
    updates.projectName = trimmed;
    if (body.listingTitle === undefined) {
      updates.title = trimmed;
    }
  }
  if (body.category !== undefined) updates.category = body.category;
  if (body.productDescription !== undefined) {
    const trimmed =
      typeof body.productDescription === "string" ? body.productDescription.trim() : "";
    updates.productDescription = trimmed || null;
  }
  if (body.imageUrls !== undefined) {
    const materialized = await materializeAndPersistAuditListingImages(id, body.imageUrls);
    updates.imageUrls = materialized.length > 0 ? materialized : body.imageUrls;
  }
  if (body.generatedContent !== undefined) {
    updates.generatedContent = body.generatedContent;
    if (!existing.sourceListingContent) {
      updates.sourceListingContent = buildSourceListingSnapshot(existing);
    }
  }
  if (body.generatedImages !== undefined) updates.generatedImages = body.generatedImages;
  if (body.imageRecords !== undefined) updates.imageRecords = body.imageRecords;
  if (body.currentStep !== undefined) updates.currentStep = body.currentStep;
  if (body.variations !== undefined) {
    try {
      const parsed = parseListingVariations(body.variations);
      updates.variations = parsed ? await materializeListingVariationImages(id, parsed) : null;
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Invalid variations" });
      return;
    }
  }

  const [updated] = await db
    .update(auditsTable)
    .set(updates)
    .where(eq(auditsTable.id, id))
    .returning();

  try {
    await applyProductListingUpdates(id, {
      listingTitle: body.listingTitle,
      bulletPoints: body.bulletPoints,
      targetKeywords: body.targetKeywords,
      descriptionHtml: body.descriptionHtml,
      price: body.price,
      sku: body.sku,
      currency: body.currency,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not update listing fields";
    res.status(400).json({ error: message });
    return;
  }

  try {
    await applyProductProfileUpdates(
      id,
      {
        sku: body.sku,
        priority: body.priority,
        assignedManager: body.assignedManager,
      },
      updated.projectName?.trim() || updated.productName?.trim() || "Untitled Product",
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not update product profile";
    res.status(400).json({ error: message });
    return;
  }

  const marketplaceSync = await syncListingToConnectedMarketplaces({
    req,
    auditId: id,
    body: body as Record<string, unknown>,
    force: (body as { syncMarketplaces?: boolean }).syncMarketplaces === true,
  });

  res.json({ ...updated, marketplaceSync });
});

router.post("/audits/:id/sync-marketplaces", requireAuth, resolveTeamAndWorkspace, requireWorkspaceActionAny(["build_brand", "audits"], "edit"), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id ?? ""));
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }

  const existing = await loadScopedAudit(req, id, "write");
  if (!existing) { res.status(404).json({ error: "Audit not found" }); return; }

  try {
    const marketplaceSync = await syncListingToConnectedMarketplaces({
      req,
      auditId: id,
      force: true,
    });
    res.json({ success: true, marketplaceSync });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Marketplace sync failed";
    res.status(400).json({ error: message });
  }
});

router.post("/audits/:id/generate-ebc", requireAuth, resolveTeamAndWorkspace, requireWorkspaceActionAny(["audits", "build_brand"], "edit"), async (req, res): Promise<void> => {
  const userId = (req as AuthedRequest).userId;
  const ownerId = getEffectiveUserId(req);
  const id = parseInt(String(req.params.id ?? ""));
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }

  const { prompt } = req.body as { prompt?: string };
  if (!prompt?.trim()) { res.status(400).json({ error: "prompt is required" }); return; }

  const cost = await getCreditCost("ebc");
  const creditCtx = getCreditCtx(req);
  const creditCheck = await hasCreditsTeamAware(creditCtx, cost.creditType, cost.creditsRequired);
  if (!creditCheck) {
    res.status(402).json({ error: await insufficientCreditsMessage(creditCtx, cost.creditType, cost.creditsRequired) });
    return;
  }

  const audit = await loadScopedAudit(req, id, "write");
  if (!audit) { res.status(404).json({ error: "Audit not found" }); return; }

  try {
    const uploadReferenceContext = formatReferenceResearchForContentPrompt(
      audit.referenceResearch
        ? normalizeReferenceResearchData(audit.referenceResearch as import("@workspace/db").ReferenceResearchData)
        : null,
    );
    const content = await generateEbcContent({
      prompt: prompt.trim(),
      productName: audit.productName,
      bulletPoints: audit.bulletPoints as string[],
      targetKeywords: audit.targetKeywords as string[],
      summary: (audit.result as { summary?: string } | null)?.summary ?? "",
      uploadReferenceContext,
    });
    const ebcDeduct = await deductCreditsTeamAware(creditCtx, cost.creditType, cost.creditsRequired, cost.activityName, "ebc", { auditId: id });
    res.json(withCreditUsage(content as unknown as Record<string, unknown>, ebcDeduct));
  } catch (err) {
    const message = err instanceof Error ? err.message : "EBC generation failed";
    res.status(500).json({ error: message });
  }
});

router.post(
  "/audits/:id/prepare-product-references",
  requireAuth,
  resolveTeamAndWorkspace,
  requireWorkspaceActionAny(["audits", "build_brand", "graphics"], "edit"),
  async (req, res): Promise<void> => {
    const id = parseInt(String(req.params.id ?? ""), 10);
    if (isNaN(id)) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }

    const audit = await loadScopedAudit(req, id, "write");
    if (!audit) {
      res.status(404).json({ error: "Audit not found" });
      return;
    }

    const body = req.body as { graphicsProjectId?: number };
    const graphicsProjectId =
      typeof body.graphicsProjectId === "number" && body.graphicsProjectId > 0
        ? body.graphicsProjectId
        : undefined;

    try {
      const result = await prepareAuditProductReferences(id, graphicsProjectId);
      if (!result.productPath) {
        res.status(400).json({
          error:
            "Could not prepare product reference images. Confirm Overview shows listing photos, then try again.",
          imageUrls: result.imageUrls,
        });
        return;
      }
      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to prepare product references";
      res.status(500).json({ error: message });
    }
  },
);

router.post("/audits/:id/generate-aplus", requireAuth, resolveTeamAndWorkspace, requireWorkspaceActionAny(["audits", "build_brand", "graphics"], "edit"), async (req, res): Promise<void> => {
  const ownerId = getEffectiveUserId(req);
  const id = parseInt(String(req.params.id ?? ""));
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }

  const {
    prompt: rawPrompt,
    moduleIds: rawModuleIds,
    imageCustomPrompt,
    promptReferenceImageUrls,
    quality,
    moduleConfigs,
    imageUrls: bodyOverviewImageUrls,
  } = req.body as {
    prompt?: string;
    moduleIds?: string[];
    imageCustomPrompt?: string;
    promptReferenceImageUrls?: string[];
    imageUrls?: string[];
    quality?: "standard" | "hd";
    moduleConfigs?: Record<string, {
      imageCustomPrompt?: string;
      promptReferenceImageUrls?: string[];
      quality?: "standard" | "hd";
    }>;
  };

  let moduleIds: AplusModule["id"][];
  try {
    await ensureImagePromptTemplatesReady();
    moduleIds = await parseAplusModuleIds(rawModuleIds);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Invalid module selection" });
    return;
  }

  const audit = await loadScopedAudit(req, id, "write");
  if (!audit) { res.status(404).json({ error: "Audit not found" }); return; }

  const existingAplus = readLegacyGeneratedImages(audit).aplus;
  if (existingAplus?.status === "generating") {
    res.status(409).json({ error: "A+ generation is already in progress" });
    return;
  }

  const preservedModules = (existingAplus?.modules ?? []).filter((m) => !moduleIds.includes(m.id));
  const existingContent = existingAplus?.content;
  const needsCopy = !existingContent;

  const imageCost = await getCreditCost("graphics");
  const imageCreditsNeeded = imageCost.creditsRequired * moduleIds.length;
  const creditCtx = getCreditCtx(req);

  const hasImages = await hasCreditsTeamAware(creditCtx, imageCost.creditType, imageCreditsNeeded);
  if (!hasImages) {
    res.status(402).json({ error: await insufficientCreditsMessage(creditCtx, imageCost.creditType, imageCreditsNeeded) });
    return;
  }

  const uploadReferenceContext = formatReferenceResearchForContentPrompt(
    audit.referenceResearch
      ? normalizeReferenceResearchData(audit.referenceResearch as import("@workspace/db").ReferenceResearchData)
      : null,
  );
  const prompt = rawPrompt?.trim() || buildDefaultAplusPrompt({
    productName: audit.productName,
    brandName: audit.brandName,
    category: audit.category,
    productDescription: audit.productDescription,
    bulletPoints: audit.bulletPoints as string[],
    targetKeywords: audit.targetKeywords as string[],
    summary: (audit.result as { summary?: string } | null)?.summary ?? "",
    uploadReferenceContext,
  });

  await saveAplusState(id, audit, {
    status: "generating",
    progress: { done: 0, total: moduleIds.length },
    content: existingContent,
    modules: preservedModules,
  });

  res.status(202).json({ message: "A+ generation started", status: "generating", moduleIds });

  (async () => {
    try {
      let content = existingContent;
      if (needsCopy) {
        content = await generateEbcContent({
          prompt,
          productName: audit.productName,
          bulletPoints: audit.bulletPoints as string[],
          targetKeywords: audit.targetKeywords as string[],
          summary: (audit.result as { summary?: string } | null)?.summary ?? "",
          uploadReferenceContext,
        });

        const [auditAfterCopy] = await db.select().from(auditsTable).where(eq(auditsTable.id, id));
        if (!auditAfterCopy) return;

        await saveAplusState(id, auditAfterCopy, {
          status: "generating",
          progress: { done: 0, total: moduleIds.length },
          content,
          modules: preservedModules,
        });
      }

      if (!content) {
        throw new Error("A+ copy is required before generating module images");
      }

      const newlyGenerated: AplusGenerationResult["modules"] = [];
      const overviewImageUrls = await collectAuditOverviewImageUrls(
        id,
        bodyOverviewImageUrls,
      );
      await generateAplusModuleImages({
        auditId: id,
        productName: audit.productName,
        brandName: audit.brandName,
        category: audit.category,
        content,
        imageUrls: overviewImageUrls,
        moduleIds,
        imageCustomPrompt: imageCustomPrompt?.trim() || undefined,
        promptReferenceImageUrls,
        quality,
        moduleConfigs,
        onModuleComplete: async (module, done, total) => {
          newlyGenerated.push(module);
          const merged = await mergeAplusModules(preservedModules, newlyGenerated);
          const [current] = await db.select().from(auditsTable).where(eq(auditsTable.id, id));
          if (!current) return;
          await saveAplusState(id, current, {
            status: "generating",
            progress: { done, total },
            content,
            modules: merged,
          });
        },
      });

      const finalModules = await mergeAplusModules(preservedModules, newlyGenerated);
      const [auditFinal] = await db.select().from(auditsTable).where(eq(auditsTable.id, id));
      if (!auditFinal) return;

      await saveAplusState(id, auditFinal, {
        status: "completed",
        progress: { done: newlyGenerated.length, total: moduleIds.length },
        content,
        modules: finalModules,
      });

      await deductCreditsTeamAware(
        creditCtx,
        imageCost.creditType,
        imageCreditsNeeded,
        `A+ modules (${moduleIds.length})`,
        "graphics",
        { auditId: id, feature: "aplus", moduleIds },
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : "A+ generation failed";
      const [auditFailed] = await db.select().from(auditsTable).where(eq(auditsTable.id, id));
      if (!auditFailed) return;
      const prev = readLegacyGeneratedImages(auditFailed).aplus;
      await saveAplusState(id, auditFailed, {
        status: "failed",
        progress: prev?.progress,
        content: prev?.content,
        modules: prev?.modules ?? preservedModules,
        errorMessage: message,
      });
    }
  })();
});

router.post("/generate-content", requireAuth, resolveTeamAndWorkspace, requireWorkspaceActionAny(["audits", "build_brand"], "edit"), async (req, res): Promise<void> => {
  const userId = (req as AuthedRequest).userId;
  const ownerId = getEffectiveUserId(req);

  const parsed = GenerateContentDirectBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const cost = await getCreditCost("content");
  const creditCtx = getCreditCtx(req);
  const creditCheck = await hasCreditsTeamAware(creditCtx, cost.creditType, cost.creditsRequired);
  if (!creditCheck) {
    res.status(402).json({ error: await insufficientCreditsMessage(creditCtx, cost.creditType, cost.creditsRequired) });
    return;
  }

  try {
    const bodyExtra = req.body as { referenceResearch?: unknown };
    const refParsed = bodyExtra.referenceResearch
      ? referenceResearchDataSchema.safeParse(bodyExtra.referenceResearch)
      : null;
    const uploadReferenceContext = refParsed?.success
      ? formatReferenceResearchForContentPrompt(normalizeReferenceResearchData(refParsed.data))
      : undefined;
    const imageUrls = parsed.data.imageUrls;
    const generatedContent = await generateListingContent({
      productName: parsed.data.productName,
      brandName: parsed.data.brandName,
      category: parsed.data.category,
      productDescription: parsed.data.productDescription,
      imageUrls: imageUrls?.length ? imageUrls : undefined,
      currentTitle: parsed.data.title,
      currentBullets: parsed.data.bulletPoints,
      currentKeywords: parsed.data.targetKeywords,
      customPrompt: parsed.data.customPrompt,
      uploadReferenceContext,
      contentMarketplaceId: parsed.data.contentMarketplaceId,
      contentMarketplaceSlug: parsed.data.contentMarketplaceSlug,
    });
    await deductCreditsTeamAware(creditCtx, cost.creditType, cost.creditsRequired, cost.activityName, "content", { userId: ownerId });
    res.json(generatedContent);
  } catch (err) {
    if (err instanceof ContentMarketplaceError) {
      res.status(err.code === "disabled" ? 400 : 404).json({ error: err.message });
      return;
    }
    const { httpStatus, message } = mapAiProviderError(err);
    res.status(httpStatus).json({ error: message });
  }
});

router.post("/audits/:id/generate-content", requireAuth, resolveTeamAndWorkspace, requireWorkspaceActionAny(["build_brand", "audits"], "edit"), async (req, res): Promise<void> => {
  const userId = (req as AuthedRequest).userId;
  const ownerId = getEffectiveUserId(req);
  const id = parseInt(String(req.params.id ?? ""));
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }

  const cost = await getCreditCost("content");
  const creditCtx2 = getCreditCtx(req);

  const audit = await loadScopedAudit(req, id, "write");
  if (!audit) { res.status(404).json({ error: "Audit not found" }); return; }

  const body = (req.body ?? {}) as {
    customPrompt?: string;
    promptReferenceImageUrls?: string[];
    contentMarketplaceId?: number;
    contentMarketplaceSlug?: string;
    contentMarketplaceIds?: number[];
  };

  const marketplaceIdsRaw = Array.isArray(body.contentMarketplaceIds)
    ? body.contentMarketplaceIds.filter((n) => Number.isFinite(n) && n > 0)
    : [];
  let marketplaceIds = marketplaceIdsRaw.length > 0
    ? [...new Set(marketplaceIdsRaw.map((n) => Math.trunc(n)))]
    : [body.contentMarketplaceId ?? audit.contentMarketplaceId].filter(
        (n): n is number => n != null && Number.isFinite(n) && n > 0,
      );

  if (marketplaceIds.length === 0) {
    const fallback = await resolveContentMarketplaceForGeneration({
      contentMarketplaceId: body.contentMarketplaceId ?? audit.contentMarketplaceId ?? undefined,
      contentMarketplaceSlug: body.contentMarketplaceSlug,
    });
    marketplaceIds = [fallback.id];
  }

  const totalCredits = cost.creditsRequired * marketplaceIds.length;
  const creditCheckBatch = await hasCreditsTeamAware(creditCtx2, cost.creditType, totalCredits);
  if (!creditCheckBatch) {
    res.status(402).json({
      error: await insufficientCreditsMessage(creditCtx2, cost.creditType, totalCredits),
    });
    return;
  }

  try {
    const uploadReferenceContext = formatReferenceResearchForContentPrompt(
      audit.referenceResearch
        ? normalizeReferenceResearchData(audit.referenceResearch as import("@workspace/db").ReferenceResearchData)
        : null,
    );
    const auditImageUrls = (audit.imageUrls as string[]) ?? [];
    const sourceListingContent = audit.sourceListingContent ?? buildSourceListingSnapshot(audit);

    let lastGenerated: Awaited<ReturnType<typeof generateListingContent>> | null = null;
    let lastMarketplaceId: number | null = null;
    let lastDeduct: Awaited<ReturnType<typeof deductCreditsTeamAware>> | null = null;
    const batchResults: Array<{ contentMarketplaceId: number; ok: boolean; error?: string }> = [];

    const generatedBatch = await generateMarketplaceContentInParallel(marketplaceIds, async (mpId) => {
      const marketplace = await resolveContentMarketplaceForGeneration({
        contentMarketplaceId: mpId,
        contentMarketplaceSlug: body.contentMarketplaceSlug,
      });
      const generatedContent = await generateListingContent({
        productName: audit.productName,
        asin: audit.asin,
        brandName: audit.brandName,
        category: audit.category,
        productDescription: audit.productDescription,
        imageUrls: auditImageUrls.length > 0 ? auditImageUrls : undefined,
        currentTitle: audit.title,
        currentBullets: audit.bulletPoints as string[],
        currentKeywords: audit.targetKeywords as string[],
        auditSummary: audit.result?.summary,
        customPrompt: body.customPrompt,
        uploadReferenceContext,
        contentMarketplaceId: marketplace.id,
      });
      return { marketplace, generatedContent };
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
      const { marketplace, generatedContent } = outcome.value;
      lastDeduct = await deductCreditsTeamAware(
        creditCtx2,
        cost.creditType,
        cost.creditsRequired,
        cost.activityName,
        "content",
        { auditId: id },
      );
      await upsertAuditContentVariant(id, marketplace.id, {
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
      lastMarketplaceId = marketplace.id;
      batchResults.push({ contentMarketplaceId: marketplace.id, ok: true });
    }

    const anyOk = batchResults.some((r) => r.ok);
    if (!anyOk || !lastGenerated || lastMarketplaceId == null) {
      const firstErr = batchResults.find((r) => !r.ok)?.error ?? "Content generation failed";
      if (batchResults[0] && !batchResults[0].ok) {
        const err0 = batchResults[0].error ?? "";
        if (/disabled|not found/i.test(err0)) {
          res.status(404).json({ error: firstErr, batchResults });
          return;
        }
      }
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
      .where(eq(auditsTable.id, id));

    const contentVariants = await listAuditContentVariants(id);
    const payload = {
      ...lastGenerated,
      contentMarketplaceId: lastMarketplaceId,
      contentVariants,
      batchResults,
    };
    if (lastDeduct) {
      res.json(withCreditUsage(payload as Record<string, unknown>, lastDeduct));
    } else {
      res.json(payload);
    }
  } catch (err) {
    if (err instanceof ContentMarketplaceError) {
      res.status(err.code === "disabled" ? 400 : 404).json({ error: err.message });
      return;
    }
    const { httpStatus, message } = mapAiProviderError(err);
    res.status(httpStatus).json({ error: message });
  }
});

router.post(
  "/audits/:id/regenerate-content-section",
  requireAuth,
  resolveTeamAndWorkspace,
  requireWorkspaceActionAny(["build_brand", "audits"], "edit"),
  async (req, res): Promise<void> => {
    const id = parseInt(String(req.params.id ?? ""), 10);
    if (isNaN(id)) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }

    const body = (req.body ?? {}) as {
      contentMarketplaceId?: number;
      section?: string;
      keepBulletIndexes?: number[];
      keepKeywordIndexes?: number[];
      bulletIndex?: number;
      aiSnapshot?: unknown;
    };
    const section = body.section as ContentRegenerateSection | undefined;
    if (!section || !["title", "bulletPoints", "keywords", "htmlDescription"].includes(section)) {
      res.status(400).json({ error: "Invalid section" });
      return;
    }
    const marketplaceId = Number(body.contentMarketplaceId);
    if (!Number.isFinite(marketplaceId) || marketplaceId <= 0) {
      res.status(400).json({ error: "contentMarketplaceId is required" });
      return;
    }

    const audit = await loadScopedAudit(req, id, "write");
    if (!audit) {
      res.status(404).json({ error: "Audit not found" });
      return;
    }
    let variant = await getAuditContentVariant(id, marketplaceId);
    if (!variant?.title?.trim()) {
      const legacy = audit.generatedContent as
        | (GeneratedContent & { aiSnapshot?: GeneratedContent })
        | null
        | undefined;
      const legacyMarketplaceId = audit.contentMarketplaceId;
      if (
        legacy?.title?.trim()
        && (legacyMarketplaceId == null || legacyMarketplaceId === marketplaceId)
      ) {
        variant = { ...legacy, aiSnapshot: legacy.aiSnapshot ?? legacy };
      }
    }
    if (!variant?.title?.trim()) {
      res.status(404).json({ error: "No optimized content for this marketplace yet. Generate first." });
      return;
    }

    const cost = await getCreditCost("content");
    const creditCtx = getCreditCtx(req);
    const creditCheck = await hasCreditsTeamAware(creditCtx, cost.creditType, cost.creditsRequired);
    if (!creditCheck) {
      res.status(402).json({ error: await insufficientCreditsMessage(creditCtx, cost.creditType, cost.creditsRequired) });
      return;
    }

    try {
      let existing = resolveAiSnapshot(variant);
      if (body.aiSnapshot != null) {
        const parsedAi = generatedContentSchema.partial().safeParse(body.aiSnapshot);
        if (parsedAi.success) existing = { ...existing, ...parsedAi.data };
      }
      if (body.bulletIndex != null) {
        if (section !== "bulletPoints" || !Number.isInteger(body.bulletIndex)) {
          res.status(400).json({ error: "bulletIndex is only valid when regenerating bullet points" });
          return;
        }
        const bulletCount = existing.bulletPoints?.length ?? 0;
        if (body.bulletIndex < 0 || body.bulletIndex >= bulletCount) {
          res.status(400).json({ error: "Invalid bulletIndex" });
          return;
        }
      }
      const uploadReferenceContext = formatReferenceResearchForContentPrompt(
        audit.referenceResearch
          ? normalizeReferenceResearchData(audit.referenceResearch as import("@workspace/db").ReferenceResearchData)
          : null,
      );
      const patch = await regenerateListingContentSection(
        {
          productName: audit.productName,
          asin: audit.asin,
          brandName: audit.brandName,
          category: audit.category,
          productDescription: audit.productDescription,
          imageUrls: ((audit.imageUrls as string[]) ?? []).length ? (audit.imageUrls as string[]) : undefined,
          currentTitle: audit.title,
          currentBullets: audit.bulletPoints as string[],
          currentKeywords: audit.targetKeywords as string[],
          auditSummary: audit.result?.summary,
          uploadReferenceContext,
          contentMarketplaceId: marketplaceId,
        },
        section,
        existing,
        {
          bulletIndexes: Array.isArray(body.keepBulletIndexes) ? body.keepBulletIndexes : undefined,
          keywordIndexes: Array.isArray(body.keepKeywordIndexes) ? body.keepKeywordIndexes : undefined,
          regenerateBulletIndex:
            section === "bulletPoints" && Number.isInteger(body.bulletIndex)
              ? body.bulletIndex
              : undefined,
        },
      );

      const nextAi = { ...existing, ...patch };
      const fieldSources = {
        ...(variant.fieldSources ?? {}),
        [section === "htmlDescription" ? "htmlDescription" : section]: "ai" as const,
      };
      const sourceListing = (audit.sourceListingContent ?? buildSourceListingSnapshot(audit)) as {
        title: string;
        bulletPoints: string[];
        keywords: string[];
        htmlDescription: string;
        attributes?: { attribute: string; value: string }[];
      };
      const merged = mergeListingContentByFieldSources(sourceListing, nextAi, fieldSources);
      await upsertAuditContentVariant(id, marketplaceId, {
        ...merged,
        aiSnapshot: nextAi,
        fieldSources,
      });
      if (audit.contentMarketplaceId === marketplaceId) {
        await db
          .update(auditsTable)
          .set({ generatedContent: merged, updatedAt: new Date() })
          .where(eq(auditsTable.id, id));
      }
      const deduct = await deductCreditsTeamAware(
        creditCtx,
        cost.creditType,
        cost.creditsRequired,
        cost.activityName,
        "content",
        { auditId: id },
      );
      const contentVariants = await listAuditContentVariants(id);
      res.json(withCreditUsage({
        contentMarketplaceId: marketplaceId,
        generatedContent: merged,
        aiSnapshot: nextAi,
        fieldSources,
        contentVariants,
      }, deduct));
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

router.patch(
  "/audits/:id/content-variants/:marketplaceId",
  requireAuth,
  resolveTeamAndWorkspace,
  requireWorkspaceActionAny(["build_brand", "audits"], "edit"),
  async (req, res): Promise<void> => {
    const id = parseInt(String(req.params.id ?? ""), 10);
    const marketplaceId = parseInt(String(req.params.marketplaceId ?? ""), 10);
    if (isNaN(id) || isNaN(marketplaceId)) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }

    const audit = await loadScopedAudit(req, id, "write");
    if (!audit) {
      res.status(404).json({ error: "Audit not found" });
      return;
    }

    const body = req.body as { fieldSources?: unknown; aiSnapshot?: unknown };
    const parsedSources = listingContentFieldSourcesSchema.safeParse(body.fieldSources);
    if (!parsedSources.success) {
      res.status(400).json({ error: "Invalid fieldSources" });
      return;
    }

    const variant = await getAuditContentVariant(id, marketplaceId);
    if (!variant) {
      res.status(404).json({ error: "No optimized content for this marketplace yet. Generate first." });
      return;
    }

    let ai = resolveAiSnapshot(variant);
    if (body.aiSnapshot != null) {
      const parsedAi = generatedContentSchema.partial().safeParse(body.aiSnapshot);
      if (!parsedAi.success) {
        res.status(400).json({ error: "Invalid aiSnapshot" });
        return;
      }
      ai = { ...ai, ...parsedAi.data };
    }
    const sourceListing = (audit.sourceListingContent ?? buildSourceListingSnapshot(audit)) as {
      title: string;
      bulletPoints: string[];
      keywords: string[];
      htmlDescription: string;
      attributes?: { attribute: string; value: string }[];
    };

    const fieldSources = {
      ...(variant.fieldSources ?? {}),
      ...parsedSources.data,
    };
    const merged = mergeListingContentByFieldSources(sourceListing, ai, fieldSources);

    const aiSnapshot =
      body.aiSnapshot != null
        ? ai
        : (variant.aiSnapshot ?? ai);

    await upsertAuditContentVariant(id, marketplaceId, {
      ...merged,
      aiSnapshot,
      fieldSources,
    });

    if (audit.contentMarketplaceId === marketplaceId) {
      await db
        .update(auditsTable)
        .set({ generatedContent: merged, updatedAt: new Date() })
        .where(eq(auditsTable.id, id));
    }

    const contentVariants = await listAuditContentVariants(id);
    res.json({ contentMarketplaceId: marketplaceId, generatedContent: merged, fieldSources, contentVariants });
  },
);

router.post(
  "/audits/:id/verify-content-images",
  requireAuth,
  resolveTeamAndWorkspace,
  requireWorkspaceActionAny(["build_brand", "audits"], "edit"),
  async (req, res): Promise<void> => {
    const id = parseInt(String(req.params.id ?? ""), 10);
    if (isNaN(id)) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }
    const audit = await loadScopedAudit(req, id, "read");
    if (!audit) {
      res.status(404).json({ error: "Audit not found" });
      return;
    }
    const parsed = generatedContentSchema.safeParse(req.body?.content ?? req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Optimized content is required" });
      return;
    }
    try {
      const report = await verifyContentAgainstOriginalImages({
        audit,
        content: parsed.data,
      });
      res.json(report);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not verify content";
      res.status(400).json({ error: message });
    }
  },
);

router.patch("/audits/:id/reference-research", requireAuth, resolveTeamAndWorkspace, requireWorkspaceActionAny(["build_brand", "audits"], "edit"), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id ?? ""));
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }

  const audit = await loadScopedAudit(req, id, "write");
  if (!audit) { res.status(404).json({ error: "Audit not found" }); return; }

  const rawBody = (req.body ?? {}) as Record<string, unknown>;
  const enforceMandatoryAttributes = rawBody.enforceMandatoryAttributes === true;
  const { enforceMandatoryAttributes: _enforceFlag, ...researchBody } = rawBody;

  const parsed = referenceResearchDataSchema.safeParse(researchBody);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const referenceResearch = normalizeReferenceResearchData(parsed.data);

  if (enforceMandatoryAttributes) {
    const validation = validateMandatoryUploadProductDetails(referenceResearch.productDetails);
    if (!validation.ok) {
      res.status(400).json({
        error: validation.errors[0]?.message
          ?? "Required product attributes are missing or invalid",
        missing: validation.missing,
        errors: validation.errors,
      });
      return;
    }
  }

  const [updated] = await db
    .update(auditsTable)
    .set({ referenceResearch, updatedAt: new Date() })
    .where(eq(auditsTable.id, id))
    .returning();

  res.json(updated?.referenceResearch ?? referenceResearch);
});

router.post("/audits/:id/reference-research/analyze", requireAuth, resolveTeamAndWorkspace, requireWorkspaceActionAny(["build_brand", "audits"], "edit"), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id ?? ""));
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }

  const cost = await getCreditCost("reference_research");
  const creditCtxRef = getCreditCtx(req);
  const creditCheck = await hasCreditsTeamAware(creditCtxRef, cost.creditType, cost.creditsRequired);
  if (!creditCheck) {
    res.status(402).json({
      error: await insufficientCreditsMessage(creditCtxRef, cost.creditType, cost.creditsRequired),
    });
    return;
  }

  const audit = await loadScopedAudit(req, id, "write");
  if (!audit) { res.status(404).json({ error: "Audit not found" }); return; }

  const body = (req.body ?? {}) as { slots?: unknown };
  const slotsParsed = referenceResearchDataSchema.safeParse({ slots: body.slots ?? audit.referenceResearch?.slots });
  if (!slotsParsed.success) {
    res.status(400).json({ error: slotsParsed.error.message });
    return;
  }

  const slots = normalizeReferenceResearchData(slotsParsed.data).slots;
  const hasAnyInput = slots.some((slot) => slot.url.trim() || slot.notes.trim())
    || Boolean(audit.category?.trim());

  if (!hasAnyInput) {
    res.status(400).json({ error: "Add at least one Amazon URL or research note before analyzing." });
    return;
  }

  try {
    const fetchResults = await fetchReferenceListingSummaries(slots);
    const intelligence = await analyzeReferenceIntelligence({ audit, slots, fetchResults });
    const fetchErrors = fetchResults
      .filter((r) => !r.ok && r.error)
      .map((r) => ({ index: r.index, message: r.error! }));

    const referenceResearch = normalizeReferenceResearchData({
      slots,
      intelligence,
      productDetails: audit.referenceResearch?.productDetails,
      brandLogoUrl: audit.referenceResearch?.brandLogoUrl,
      analyzedAt: new Date().toISOString(),
      fetchErrors: fetchErrors.length > 0 ? fetchErrors : undefined,
    });

    const refDeduct = await deductCreditsTeamAware(
      creditCtxRef,
      cost.creditType,
      cost.creditsRequired,
      cost.activityName,
      "reference_research",
      { auditId: id },
    );

    await db
      .update(auditsTable)
      .set({ referenceResearch, updatedAt: new Date() })
      .where(eq(auditsTable.id, id));

    res.json(withCreditUsage(referenceResearch as Record<string, unknown>, refDeduct));
  } catch (err) {
    const { httpStatus, message } = mapAiProviderError(err);
    res.status(httpStatus).json({ error: message });
  }
});

router.post("/audits/:id/generate-images", requireAuth, resolveTeamAndWorkspace, requireWorkspaceActionAny(["audits", "build_brand"], "edit"), async (req, res): Promise<void> => {
  const userId = (req as AuthedRequest).userId;
  const ownerId = getEffectiveUserId(req);
  const id = parseInt(String(req.params.id ?? ""));
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }

  const cost = await getCreditCost("images");
  const creditCtx3 = getCreditCtx(req);
  const creditCheck = await hasCreditsTeamAware(creditCtx3, cost.creditType, cost.creditsRequired);
  if (!creditCheck) {
    res.status(402).json({ error: await insufficientCreditsMessage(creditCtx3, cost.creditType, cost.creditsRequired) });
    return;
  }

  const audit = await loadScopedAudit(req, id, "write");
  if (!audit) { res.status(404).json({ error: "Audit not found" }); return; }

  const body = req.body as { style?: ImageStyle; aspectRatio?: AspectRatio } | undefined;

  try {
    const imageRecords = await generateProductImages({
      auditId: id,
      productName: audit.productName,
      category: audit.category,
      title: audit.title,
      bulletPoints: audit.bulletPoints as string[],
      style: body?.style,
      aspectRatio: body?.aspectRatio,
    });

    const legacyImages = {
      main: imageRecords.filter(r => r.type === "main").map(r => r.currentUrl),
      infographic: imageRecords.filter(r => r.type === "infographic").map(r => r.currentUrl),
      lifestyle: imageRecords.filter(r => r.type === "lifestyle").map(r => r.currentUrl),
    };

    await db.update(auditsTable)
      .set({ generatedImages: legacyImages, imageRecords, updatedAt: new Date() })
      .where(eq(auditsTable.id, id));

    await deductCreditsTeamAware(creditCtx3, cost.creditType, cost.creditsRequired, cost.activityName, "images", { auditId: id });

    res.json(imageRecords);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Image generation failed";
    res.status(500).json({ error: message });
  }
});

function buildAllRecordsFromAudit(audit: typeof auditsTable.$inferSelect): ImageRecord[] {
  if (audit.imageRecords && (audit.imageRecords as ImageRecord[]).length > 0) {
    return audit.imageRecords as ImageRecord[];
  }
  const legacy = audit.generatedImages as { main?: string[]; infographic?: string[]; lifestyle?: string[] } | null;
  if (!legacy) return [];
  const records: ImageRecord[] = [];
  (["main", "infographic", "lifestyle"] as const).forEach((t) => {
    (legacy[t] ?? []).forEach((url, i) => {
      records.push({
        id: `${t}_${i}`,
        type: t,
        index: i,
        style: "premium",
        aspectRatio: "1:1",
        currentUrl: url,
        versions: [],
      });
    });
  });
  return records;
}

router.post("/audits/:id/images/:type/:index/regenerate", requireAuth, resolveTeamAndWorkspace, requireWorkspaceActionAny(["audits", "build_brand"], "edit"), async (req, res): Promise<void> => {
  const userId = (req as AuthedRequest).userId;
  const ownerId = getEffectiveUserId(req);
  const id = parseInt(String(req.params.id ?? ""));
  const index = parseInt(String(req.params.index ?? ""));
  const type = String(req.params.type) as "main" | "infographic" | "lifestyle";

  if (isNaN(id) || isNaN(index) || !["main", "infographic", "lifestyle"].includes(type)) {
    res.status(400).json({ error: "Invalid parameters" });
    return;
  }

  const cost = await getCreditCost("image_regenerate");
  const creditCtx4 = getCreditCtx(req);
  const creditCheck = await hasCreditsTeamAware(creditCtx4, cost.creditType, cost.creditsRequired);
  if (!creditCheck) {
    res.status(402).json({ error: await insufficientCreditsMessage(creditCtx4, cost.creditType, cost.creditsRequired) });
    return;
  }

  const audit = await loadScopedAudit(req, id, "write");
  if (!audit) { res.status(404).json({ error: "Audit not found" }); return; }

  const records = buildAllRecordsFromAudit(audit);
  const recordId = `${type}_${index}`;
  const existingRecord = records.find(r => r.id === recordId);

  if (!existingRecord) {
    res.status(404).json({ error: `Image ${recordId} not found. Generate all images first.` });
    return;
  }

  const body = req.body as { style?: ImageStyle; aspectRatio?: AspectRatio } | undefined;

  try {
    const updatedRecord = await regenerateSingleImage({
      auditId: id,
      productName: audit.productName,
      category: audit.category,
      existingRecord,
      style: body?.style,
      aspectRatio: body?.aspectRatio,
    });

    const newRecords = records.map(r => r.id === recordId ? updatedRecord : r);
    await db.update(auditsTable)
      .set({ imageRecords: newRecords, updatedAt: new Date() })
      .where(eq(auditsTable.id, id));

    await deductCreditsTeamAware(creditCtx4, cost.creditType, cost.creditsRequired, cost.activityName, "image_regenerate", { auditId: id, imageType: type, index });

    res.json(updatedRecord);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Image regeneration failed";
    res.status(500).json({ error: message });
  }
});

router.post("/audits/:id/images/:type/:index/edit", requireAuth, resolveTeamAndWorkspace, requireWorkspaceActionAny(["audits", "build_brand"], "edit"), async (req, res): Promise<void> => {
  const userId = (req as AuthedRequest).userId;
  const ownerId = getEffectiveUserId(req);
  const id = parseInt(String(req.params.id ?? ""));
  const index = parseInt(String(req.params.index ?? ""));
  const type = String(req.params.type) as "main" | "infographic" | "lifestyle";

  if (isNaN(id) || isNaN(index) || !["main", "infographic", "lifestyle"].includes(type)) {
    res.status(400).json({ error: "Invalid parameters" });
    return;
  }

  const cost = await getCreditCost("image_edit");
  const creditCtx5 = getCreditCtx(req);
  const creditCheck = await hasCreditsTeamAware(creditCtx5, cost.creditType, cost.creditsRequired);
  if (!creditCheck) {
    res.status(402).json({ error: await insufficientCreditsMessage(creditCtx5, cost.creditType, cost.creditsRequired) });
    return;
  }

  const audit = await loadScopedAudit(req, id, "write");
  if (!audit) { res.status(404).json({ error: "Audit not found" }); return; }

  const records = buildAllRecordsFromAudit(audit);
  const recordId = `${type}_${index}`;
  const existingRecord = records.find(r => r.id === recordId);

  if (!existingRecord) {
    res.status(404).json({ error: `Image ${recordId} not found. Generate all images first.` });
    return;
  }

  const body = req.body as { prompt: string; referenceImageUrls?: string[]; style?: ImageStyle; aspectRatio?: AspectRatio };
  if (!body?.prompt?.trim()) {
    res.status(400).json({ error: "prompt is required" });
    return;
  }

  try {
    const updatedRecord = await editSingleImage({
      auditId: id,
      productName: audit.productName,
      category: audit.category,
      existingRecord,
      editPrompt: body.prompt,
      referenceImageUrls: body.referenceImageUrls,
      style: body.style,
      aspectRatio: body.aspectRatio,
    });

    const newRecords = records.map(r => r.id === recordId ? updatedRecord : r);
    await db.update(auditsTable)
      .set({ imageRecords: newRecords, updatedAt: new Date() })
      .where(eq(auditsTable.id, id));

    await deductCreditsTeamAware(creditCtx5, cost.creditType, cost.creditsRequired, cost.activityName, "image_edit", { auditId: id, imageType: type, index });

    res.json(updatedRecord);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Image edit failed";
    res.status(500).json({ error: message });
  }
});

router.post("/audits/:id/aplus/:moduleId/regenerate", requireAuth, resolveTeamAndWorkspace, requireWorkspaceActionAny(["audits", "build_brand", "graphics"], "edit"), async (req, res): Promise<void> => {
  const ownerId = getEffectiveUserId(req);
  const id = parseInt(String(req.params.id ?? ""));
  const moduleId = String(req.params.moduleId ?? "") as AplusModule["id"];

  if (isNaN(id) || !(await isEnabledAplusModuleSlug(moduleId))) {
    res.status(400).json({ error: "Invalid parameters" });
    return;
  }

  const cost = await getCreditCost("graphics");
  const creditCtx = getCreditCtx(req);
  const creditCheck = await hasCreditsTeamAware(creditCtx, cost.creditType, cost.creditsRequired);
  if (!creditCheck) {
    res.status(402).json({ error: await insufficientCreditsMessage(creditCtx, cost.creditType, cost.creditsRequired) });
    return;
  }

  const audit = await loadScopedAudit(req, id, "write");
  if (!audit) { res.status(404).json({ error: "Audit not found" }); return; }

  const aplus = readLegacyGeneratedImages(audit).aplus;
  const existing = aplus?.modules?.find((m) => m.id === moduleId);
  const content = aplus?.content;
  if (!existing || !content) {
    res.status(404).json({ error: "A+ module not found. Generate A+ content first." });
    return;
  }

  if (aplus?.status === "generating") {
    res.status(409).json({ error: "A+ generation is already in progress" });
    return;
  }

  const bodyImageUrls = Array.isArray(req.body?.imageUrls)
    ? (req.body.imageUrls as unknown[]).filter((u): u is string => typeof u === "string" && u.trim().length > 0)
    : undefined;

  try {
    const overviewImageUrls = await collectAuditOverviewImageUrls(
      id,
      bodyImageUrls,
    );
    const updated = await regenerateAplusModule({
      auditId: id,
      moduleId,
      productName: audit.productName,
      category: audit.category,
      content,
      imageUrls: overviewImageUrls,
      existing,
    });

    const saved = await replaceAplusModule(id, moduleId, updated);
    if (!saved) {
      res.status(404).json({ error: "Failed to save regenerated module" });
      return;
    }

    await deductCreditsTeamAware(
      creditCtx,
      cost.creditType,
      cost.creditsRequired,
      `Regenerate A+ ${moduleId}`,
      "graphics",
      { auditId: id, feature: "aplus", moduleId },
    );

    res.json(normalizeAplusModule(saved));
  } catch (err) {
    const message = err instanceof Error ? err.message : "A+ regeneration failed";
    res.status(500).json({ error: message });
  }
});

router.post("/audits/:id/aplus/:moduleId/edit", requireAuth, resolveTeamAndWorkspace, requireWorkspaceActionAny(["audits", "build_brand", "graphics"], "edit"), async (req, res): Promise<void> => {
  const ownerId = getEffectiveUserId(req);
  const id = parseInt(String(req.params.id ?? ""));
  const moduleId = String(req.params.moduleId ?? "") as AplusModule["id"];
  const body = req.body as { prompt?: string; referenceImageUrls?: string[] };

  if (isNaN(id) || !(await isEnabledAplusModuleSlug(moduleId))) {
    res.status(400).json({ error: "Invalid parameters" });
    return;
  }
  if (!body?.prompt?.trim()) {
    res.status(400).json({ error: "prompt is required" });
    return;
  }

  const cost = await getCreditCost("graphics_edit");
  const creditCtx = getCreditCtx(req);
  const creditCheck = await hasCreditsTeamAware(creditCtx, cost.creditType, cost.creditsRequired);
  if (!creditCheck) {
    res.status(402).json({ error: await insufficientCreditsMessage(creditCtx, cost.creditType, cost.creditsRequired) });
    return;
  }

  const audit = await loadScopedAudit(req, id, "write");
  if (!audit) { res.status(404).json({ error: "Audit not found" }); return; }

  const aplus = readLegacyGeneratedImages(audit).aplus;
  const existing = aplus?.modules?.find((m) => m.id === moduleId);
  const content = aplus?.content;
  if (!existing || !content) {
    res.status(404).json({ error: "A+ module not found. Generate A+ content first." });
    return;
  }

  if (aplus?.status === "generating") {
    res.status(409).json({ error: "A+ generation is already in progress" });
    return;
  }

  try {
    const updated = await editAplusModule({
      auditId: id,
      moduleId,
      content,
      existing,
      editPrompt: body.prompt.trim(),
      referenceImageUrls: body.referenceImageUrls,
    });

    const saved = await replaceAplusModule(id, moduleId, updated);
    if (!saved) {
      res.status(404).json({ error: "Failed to save edited module" });
      return;
    }

    await deductCreditsTeamAware(
      creditCtx,
      cost.creditType,
      cost.creditsRequired,
      `Edit A+ ${moduleId}`,
      "graphics_edit",
      { auditId: id, feature: "aplus", moduleId },
    );

    res.json(normalizeAplusModule(saved));
  } catch (err) {
    const message = err instanceof Error ? err.message : "A+ edit failed";
    res.status(500).json({ error: message });
  }
});

router.post(
  "/audits/:id/aplus/:moduleId/restore",
  requireAuth,
  resolveTeamAndWorkspace,
  requireWorkspaceActionAny(["audits", "build_brand", "graphics"], "edit"),
  async (req, res): Promise<void> => {
    const id = parseInt(String(req.params.id ?? ""));
    const moduleId = String(req.params.moduleId ?? "") as AplusModule["id"];
    const body = req.body as { versionUrl?: string };
    const versionUrl = typeof body.versionUrl === "string" ? body.versionUrl.trim() : "";

    if (isNaN(id) || !(await isEnabledAplusModuleSlug(moduleId)) || !versionUrl) {
      res.status(400).json({ error: "Invalid parameters" });
      return;
    }

    const audit = await loadScopedAudit(req, id, "write");
    if (!audit) {
      res.status(404).json({ error: "Audit not found" });
      return;
    }

    const aplus = readLegacyGeneratedImages(audit).aplus;
    const existing = aplus?.modules?.find((m) => m.id === moduleId);
    if (!existing) {
      res.status(404).json({ error: "A+ module not found" });
      return;
    }

    const normalized = normalizeAplusModule(existing);
    const allowed =
      normalized.imageUrl === versionUrl
      || (normalized.versions ?? []).some((v) => v.url === versionUrl);
    if (!allowed) {
      res.status(400).json({ error: "That version is not in this module history" });
      return;
    }

    if (normalized.imageUrl === versionUrl) {
      res.json(normalized);
      return;
    }

    const updated = normalizeAplusModule({ ...normalized, imageUrl: versionUrl });
    const saved = await replaceAplusModule(id, moduleId, updated);
    if (!saved) {
      res.status(404).json({ error: "Failed to restore module version" });
      return;
    }

    res.json(normalizeAplusModule(saved));
  },
);

export default router;
