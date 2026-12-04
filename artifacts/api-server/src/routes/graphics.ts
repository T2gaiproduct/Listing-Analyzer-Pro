import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { requireAuth } from "../lib/require-auth.js";
import { eq, and, desc, or, inArray } from "drizzle-orm";
import {
  db,
  graphicsProjectsTable,
  adminUsersTable,
  auditsTable,
  normalizeReferenceResearchData,
  type ReferenceResearchData,
} from "@workspace/db";
import { formatReferenceResearchForContentPrompt } from "../lib/reference-research-prompt.js";
import type { GraphicsImageRecord } from "@workspace/db";
import { generateImageBuffer, generateImageWithReferenceProxy, editImagesProxy } from "../lib/openai-image";
import {
  findGraphicsRecordForImageType,
  mergeGraphicsImageRecords,
} from "../lib/graphics-image-records";
import { getCreditCost, deductCreditsTeamAware, hasCreditsTeamAware, insufficientCreditsMessage, type TeamAwareContext } from "../lib/credits";
import { requireImageCreditsForUnits } from "../lib/credit-preflight.js";
import { resolveTeamContext, type TeamAuthedRequest } from "../middlewares/team-auth";
import {
  resolveTeamAndWorkspace,
  getAccountOwnerId,
  getActiveWorkspaceId,
  requireWorkspaceAction,
  requireWorkspaceActionAny,
  loadWorkedProjects,
  memberCreatedByUserId,
  getWorkspaceCtx,
  graphicsWorkspaceScopeFilter,
  loadGraphicsProjectForRequest,
  buildTeamAwareCreditCtx,
  loadAuditForRequest,
} from "../lib/workspace-route-helpers";
import { ensureProductProfileForAudit } from "../lib/product-profile-update.js";
import { requireWorkspacePerm } from "../lib/workspace-context";
import { formatGraphicsProjectError, isGraphicsSchemaError } from "../lib/db-client-errors";
import {
  buildGraphicsPromptForType,
  resolveGraphicsBucketForType,
} from "../lib/image-prompt-template-service.js";
import {
  buildGraphicsReferenceGenerationPrompt,
  buildGraphicsReferenceRetryPrompt,
  shouldCompositeUploadOnlyForGraphicsType,
} from "../lib/graphics-reference-prompt.js";
import { resolveWrappersForTemplateSlug } from "../lib/image-prompt-runtime.js";
import {
  isOpenAiInvalidImageDataError,
  prepareImageForOpenAiEdit,
} from "../lib/reference-image-normalize.js";
import {
  ensureGraphicsProjectSourcesFromAudit,
  graphicsProjectSourceDir,
  persistGraphicsProjectSourceImages,
  resolvePrimaryGraphicsProductReference,
} from "../lib/graphics-source-images.js";
import { syncGraphicsProjectOverviewSources } from "../lib/product-overview-reference.js";
import {
  generatePreservedProductImage,
  type ImageCanvasSize,
} from "../lib/product-preserve-graphics.js";
import * as fs from "fs";
import * as path from "path";
import pLimit from "p-limit";
import {
  GRAPHICS_IMAGES_DIR,
  ensureGraphicsImageDir,
  resolveGraphicsImagePath,
} from "../lib/image-storage.js";
import { resolveAuditImagePath } from "../lib/image-storage.js";
import { resolveGraphicsExampleImagePath } from "../lib/graphics-example-image-storage.js";
import { rateLimit } from "../lib/rate-limit.js";
import {
  WALMART_GUEST_USER_ID,
  guestGraphicsImageCap,
  loadWalmartGuestAudit,
  loadWalmartGuestGraphicsProject,
  readGuestTokenFromRequest,
  verifyWalmartGuestToken,
} from "../lib/walmart-guest.js";

const router: IRouter = Router();

interface AuthedRequest extends Request {
  userId: string;
}


function getCreditCtx(req: Request): TeamAwareContext {
  return buildTeamAwareCreditCtx(req);
}

function getEffectiveUserId(req: Request): string {
  return (req as TeamAuthedRequest).team?.ownerUserId ?? (req as AuthedRequest).userId;
}

async function isAdminUser(userId: string): Promise<boolean> {
  const ADMIN_USER_IDS = (process.env.ADMIN_USER_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (ADMIN_USER_IDS.includes(userId)) return true;
  const [row] = await db.select({ id: adminUsersTable.id })
    .from(adminUsersTable).where(eq(adminUsersTable.userId, userId));
  return !!row;
}

async function graphicsMemberAccessFilter(req: Request) {
  const ctx = getWorkspaceCtx(req);
  if (ctx.isAccountOwner) return undefined;

  const features = ["graphics", "build_brand"] as const;
  for (const feature of features) {
    if (requireWorkspacePerm(ctx, feature, "viewGlobal")) return undefined;
  }

  const userId = (req as AuthedRequest).userId;
  const worked = await loadWorkedProjects(req);
  const clauses = [eq(graphicsProjectsTable.createdByUserId, userId)];

  if (worked?.graphicsIds.length) {
    clauses.push(inArray(graphicsProjectsTable.id, worked.graphicsIds));
  }
  if (worked?.auditIds.length) {
    clauses.push(inArray(graphicsProjectsTable.auditId, worked.auditIds));
  }

  return clauses.length === 1 ? clauses[0] : or(...clauses);
}

async function graphicsScopeWhere(req: Request, extra?: ReturnType<typeof eq>) {
  const ownerId = getAccountOwnerId(req);
  const workspaceId = getActiveWorkspaceId(req);
  const memberFilter = await graphicsMemberAccessFilter(req);
  return and(
    graphicsWorkspaceScopeFilter(req, ownerId, workspaceId, graphicsProjectsTable, graphicsProjectsTable),
    eq(graphicsProjectsTable.isDeleted, 0),
    memberFilter,
    extra,
  );
}

async function loadGraphicsProject(req: Request, id: number) {
  const userId = (req as AuthedRequest).userId;
  const admin = await isAdminUser(userId);
  if (admin) {
    const [project] = await db
      .select()
      .from(graphicsProjectsTable)
      .where(and(eq(graphicsProjectsTable.id, id), eq(graphicsProjectsTable.isDeleted, 0)));
    return project ?? null;
  }
  return loadGraphicsProjectForRequest(req, id);
}

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function versionedFilename(type: string, index: number): string {
  return `${type}_${index}_${Date.now()}.png`;
}

function urlPath(projectId: number, filename: string): string {
  return `/api/images/graphics/${projectId}/${filename}`;
}

const DESIGN_STYLE_PROMPTS: Record<string, string> = {
  modern: "Contemporary bold composition, clean modern aesthetic, vibrant neutral accents, professional commercial photography.",
  luxury: "Dramatic directional lighting, rich moody atmosphere, opulent premium brand aesthetic, dark complementary tones, editorial high-fashion feel.",
  outdoor: "Natural outdoor setting, scenic environment, adventure and exploration atmosphere, product as the hero, dramatic landscape lighting.",
  minimalist: "Minimalist Scandinavian-inspired product photography, generous white space, clean simple composition, barely-there drop shadow, elegant restraint.",
  custom: "",
};

const ASPECT_SIZES: Record<string, "1024x1024" | "1792x1024" | "1024x1792"> = {
  "1:1": "1024x1024",
  "3:2": "1792x1024",
  "2:3": "1024x1792",
};

interface GraphicsSpec {
  id: string;
  type: "lifestyle" | "feature";
  index: number;
  prompt: string;
  imageType?: string;
  aspectRatio?: string;
  quality?: string;
  promptReferenceImageUrls?: string[];
}

type ImageTypeGenerationConfig = {
  customPrompt?: string;
  aspectRatio?: string;
  quality?: "standard" | "hd";
  promptReferenceImageUrls?: string[];
};

function resolveTypeConfig(
  typeConfigs: Record<string, ImageTypeGenerationConfig> | undefined,
  imageType: string,
  legacy?: ImageTypeGenerationConfig,
): ImageTypeGenerationConfig {
  const perType = typeConfigs?.[imageType];
  return {
    customPrompt: perType?.customPrompt?.trim() || legacy?.customPrompt?.trim() || undefined,
    aspectRatio: perType?.aspectRatio ?? legacy?.aspectRatio,
    quality: perType?.quality ?? legacy?.quality,
    promptReferenceImageUrls: perType?.promptReferenceImageUrls ?? legacy?.promptReferenceImageUrls,
  };
}

function buildGraphicsSpecs(
  productName: string,
  category: string | null,
  lifestyleCount: number,
  featureCount: number,
  lifestyleIndexOffset: number = 0,
  featureIndexOffset: number = 0,
  customLifestylePrompt?: string,
  customFeaturePrompt?: string,
  productDescription?: string | null,
): GraphicsSpec[] {
  const productDesc = formatGraphicsProductDesc(productName, category, productDescription);
  const specs: GraphicsSpec[] = [];

  for (let i = 0; i < lifestyleCount; i++) {
    const idx = lifestyleIndexOffset + i;
    const prompt = customLifestylePrompt?.trim()
      ? customLifestylePrompt.trim()
      : `Lifestyle product scene for ${productDesc}. Product placed prominently in a beautifully styled modern environment. No people. Product is the focal point. Professional commercial photography.`;
    specs.push({ id: `lifestyle_${idx}`, type: "lifestyle", index: idx, prompt });
  }

  for (let i = 0; i < featureCount; i++) {
    const idx = featureIndexOffset + i;
    const prompt = customFeaturePrompt?.trim()
      ? customFeaturePrompt.trim()
      : `Feature highlight graphic for ${productDesc}. Product prominently displayed with clean callout arrows pointing to key features. Clean modern e-commerce design on white background.`;
    specs.push({ id: `feature_${idx}`, type: "feature", index: idx, prompt });
  }

  return specs;
}

function formatGraphicsProductDesc(
  productName: string,
  category: string | null,
  productDescription?: string | null,
): string {
  const base = `${productName}${category ? `, a ${category} product` : ""}`;
  const desc = productDescription?.trim();
  if (!desc) return base;
  const short = desc.length > 600 ? `${desc.slice(0, 597)}...` : desc;
  return `${base}. Seller product description: ${short}`;
}

async function countGraphicsTypesByBucket(
  imageTypes: string[],
): Promise<{ lifestyle: number; feature: number }> {
  let lifestyle = 0;
  let feature = 0;
  for (const type of imageTypes) {
    if (type === "custom") {
      lifestyle++;
      continue;
    }
    const bucket = await resolveGraphicsBucketForType(type);
    if (bucket === "feature") feature++;
    else lifestyle++;
  }
  return { lifestyle, feature };
}

async function loadAuditProductDescription(auditId: number | null | undefined): Promise<string | null> {
  if (!auditId) return null;
  const [row] = await db
    .select({
      productDescription: auditsTable.productDescription,
      referenceResearch: auditsTable.referenceResearch,
    })
    .from(auditsTable)
    .where(eq(auditsTable.id, auditId))
    .limit(1);
  const parts: string[] = [];
  const desc = row?.productDescription?.trim();
  if (desc) parts.push(desc);
  const refBlock = formatReferenceResearchForContentPrompt(
    row?.referenceResearch
      ? normalizeReferenceResearchData(row.referenceResearch as ReferenceResearchData)
      : null,
  );
  if (refBlock) parts.push(refBlock);
  return parts.length > 0 ? parts.join("\n\n") : null;
}

async function generateGraphicsImageBuffer(params: {
  productPath: string | null;
  referencePaths: string[];
  imageType?: string;
  prompt: string;
  size: ImageCanvasSize;
  filePath: string;
  productLabel?: string;
  quality?: "standard" | "hd";
}): Promise<Buffer> {
  const { productPath, referencePaths, imageType, prompt, size, filePath, productLabel, quality } = params;
  const imageOpts = quality === "hd" ? { quality: "high" as const } : undefined;

  const wrappers = await resolveWrappersForTemplateSlug("graphics", imageType);

  if (productPath) {
    if (shouldCompositeUploadOnlyForGraphicsType(imageType)) {
      return generatePreservedProductImage({
        imageType,
        sourceFilePath: productPath,
        size,
        prompt,
        productLabel,
        compositeSceneSuffix: wrappers.compositeSceneSuffix,
        compositeFallbackScene: wrappers.compositeFallbackScene,
        generateScene: (scenePrompt, sz) => generateImageBuffer(scenePrompt, sz, imageOpts),
      });
    }
    const refPrompt = buildGraphicsReferenceGenerationPrompt(prompt, wrappers);
    let normalizedRef = productPath;
    try {
      normalizedRef = await prepareImageForOpenAiEdit(productPath);
    } catch (prepErr) {
      console.warn("[generateGraphicsImageBuffer] Could not normalize reference:", prepErr);
    }
    try {
      return await generateImageWithReferenceProxy(refPrompt, normalizedRef, size, imageOpts);
    } catch (err) {
      if (!isOpenAiInvalidImageDataError(err)) throw err;
      console.warn(
        `[generateGraphicsImageBuffer] Reference edit failed for ${imageType}, retrying shorter prompt:`,
        err instanceof Error ? err.message : err,
      );
      try {
        const retryPrompt = buildGraphicsReferenceRetryPrompt(wrappers);
        return await generateImageWithReferenceProxy(retryPrompt, normalizedRef, size, imageOpts);
      } catch (retryErr) {
        if (!isOpenAiInvalidImageDataError(retryErr)) throw retryErr;
        console.warn(
          `[generateGraphicsImageBuffer] Reference retry failed for ${imageType}, using preserve composite`,
        );
        return generatePreservedProductImage({
          imageType,
          sourceFilePath: productPath,
          size,
          prompt,
          productLabel,
          compositeSceneSuffix: wrappers.compositeSceneSuffix,
          compositeFallbackScene: wrappers.compositeFallbackScene,
          generateScene: (scenePrompt, sz) => generateImageBuffer(scenePrompt, sz, imageOpts),
        });
      }
    }
  }

  if (referencePaths.length > 1) {
    const refPrompt = buildGraphicsReferenceGenerationPrompt(prompt, wrappers);
    return editImagesProxy(referencePaths, refPrompt, filePath);
  }
  if (referencePaths.length === 1) {
    const refPrompt = buildGraphicsReferenceGenerationPrompt(prompt, wrappers);
    return generateImageWithReferenceProxy(refPrompt, referencePaths[0]!, size, imageOpts);
  }

  throw new Error(
    "No product reference image found. Upload product photos on this project (or import listing images), then regenerate.",
  );
}

function withDefaultGraphicsPhotoSuffix(prompt: string): string {
  return prompt.trim();
}

async function buildNewImageSpecs(
  productName: string,
  category: string | null,
  imageTypes: string[],
  typeConfigs?: Record<string, ImageTypeGenerationConfig>,
  legacyCustomPrompt?: string,
  existingRecords?: GraphicsImageRecord[],
  productDescription?: string | null,
): Promise<GraphicsSpec[]> {
  const productDesc = formatGraphicsProductDesc(productName, category, productDescription);
  const existing = existingRecords ?? [];
  const existingLifestyle = existing.filter(r => r.type === "lifestyle").length;
  const existingFeature = existing.filter(r => r.type === "feature").length;
  const specs: GraphicsSpec[] = [];
  let lifestyleIndex = existingLifestyle;
  let featureIndex = existingFeature;
  const legacyConfig = legacyCustomPrompt?.trim()
    ? { customPrompt: legacyCustomPrompt.trim() }
    : undefined;

  for (const type of imageTypes) {
    const config = resolveTypeConfig(typeConfigs, type, legacyConfig);
    const userExtra = config.customPrompt?.trim();
    const typePrompt = await buildGraphicsPromptForType(type, productDesc, category);
    if (typePrompt === null && !userExtra) continue;
    const basePrompt = typePrompt?.trim() ? withDefaultGraphicsPhotoSuffix(typePrompt) : "";
    let prompt = basePrompt;
    if (userExtra) {
      prompt = basePrompt
        ? `${basePrompt} Additional creative direction: ${userExtra}`
        : withDefaultGraphicsPhotoSuffix(`${userExtra} Product: ${productDesc}.`);
    }
    if (!prompt.trim()) continue;
    const prior = findGraphicsRecordForImageType(existing, type);
    const isFeature = prior?.type === "feature"
      ? true
      : prior?.type === "lifestyle"
        ? false
        : (await resolveGraphicsBucketForType(type)) === "feature";
    if (isFeature) {
      const idx = prior?.type === "feature" ? prior.index : featureIndex;
      specs.push({
        id: prior?.id ?? `feature_${idx}`,
        type: "feature",
        index: idx,
        prompt,
        imageType: type,
        aspectRatio: config.aspectRatio,
        quality: config.quality,
        promptReferenceImageUrls: config.promptReferenceImageUrls,
      });
      if (!prior) featureIndex++;
    } else {
      const idx = prior?.type === "lifestyle" ? prior.index : lifestyleIndex;
      specs.push({
        id: prior?.id ?? `lifestyle_${idx}`,
        type: "lifestyle",
        index: idx,
        prompt,
        imageType: type,
        aspectRatio: config.aspectRatio,
        quality: config.quality,
        promptReferenceImageUrls: config.promptReferenceImageUrls,
      });
      if (!prior) lifestyleIndex++;
    }
  }

  return specs;
}

const MAX_CONCURRENT_IMAGES = 4;
const IMAGE_GENERATION_MS = 22000;

async function generateGraphicsImages(
  projectId: number,
  productName: string,
  category: string | null,
  lifestyleCount: number,
  featureCount: number,
  sourceImagePaths?: string[] | null,
  aspectRatio?: string,
  existingRecords?: GraphicsImageRecord[],
  startIndex?: number,
  customLifestylePrompt?: string,
  customFeaturePrompt?: string,
  productDescription?: string | null,
  auditId?: number | null,
): Promise<GraphicsImageRecord[]> {
  const dir = ensureGraphicsImageDir(projectId);
  ensureDir(dir);

  const existing = existingRecords ?? [];
  const existingLifestyle = existing.filter(r => r.type === "lifestyle");
  const existingFeature = existing.filter(r => r.type === "feature");
  const lifestyleIndexOffset = existingLifestyle.length;
  const featureIndexOffset = existingFeature.length;

  const specs = buildGraphicsSpecs(
    productName,
    category,
    lifestyleCount,
    featureCount,
    lifestyleIndexOffset,
    featureIndexOffset,
    customLifestylePrompt,
    customFeaturePrompt,
    productDescription,
  );
  const records: GraphicsImageRecord[] = [];
  const errors: Array<{ id: string; error: string }> = [];

  const limit = pLimit(MAX_CONCURRENT_IMAGES);
  const dbLock = pLimit(1);

  let generatedCount = startIndex ?? 0;

  async function generateOne(spec: GraphicsSpec): Promise<void> {
    const filename = versionedFilename(spec.type, spec.index);
    const filePath = path.join(dir, filename);
    const imgUrl = urlPath(projectId, filename);

    try {
      const arKey = aspectRatio ?? "1:1";
      const size = ASPECT_SIZES[arKey as keyof typeof ASPECT_SIZES] ?? ASPECT_SIZES["1:1"];
      let buffer: Buffer;
      const { productPath, urls: liveUrls } = await syncGraphicsProjectOverviewSources(
        projectId,
        auditId ?? null,
        sourceImagePaths,
      );
      if (!productPath) {
        throw new Error(
          "No product reference image from listing overview. Add product images on Overview, then regenerate.",
        );
      }
      console.log(`[generateGraphicsImages] Upload reference for ${spec.id}: ${productPath}`);
      buffer = await generateGraphicsImageBuffer({
        productPath,
        referencePaths: [],
        imageType: spec.imageType,
        prompt: spec.prompt,
        size: size as ImageCanvasSize,
        filePath,
        productLabel: productName,
      });
      if (!buffer || buffer.length === 0) throw new Error("No image data returned");
      fs.writeFileSync(filePath, buffer);

      const version = {
        url: imgUrl,
        style: "custom",
        aspectRatio: arKey,
        isEdit: false,
        generatedAt: new Date().toISOString(),
      };

      records.push({
        id: spec.id,
        type: spec.type,
        index: spec.index,
        ...(spec.imageType ? { imageType: spec.imageType } : {}),
        style: "custom",
        aspectRatio: arKey,
        currentUrl: imgUrl,
        versions: [version],
      });

      generatedCount++;
      await dbLock(() => db.update(graphicsProjectsTable)
        .set({ generatedCount, updatedAt: new Date() })
        .where(eq(graphicsProjectsTable.id, projectId)));
    } catch (err) {
      errors.push({ id: spec.id, error: err instanceof Error ? err.message : String(err) });
    }
  }

  await Promise.all(specs.map((spec) => limit(() => generateOne(spec))));

  if (records.length === 0) {
    const summary = errors.map((e) => `${e.id}: ${e.error}`).join("; ");
    throw new Error(`All image generations failed: ${summary}`);
  }

  return records;
}

async function generateNewImageTypes(
  projectId: number,
  productName: string,
  category: string | null,
  imageTypes: string[],
  sourceImagePaths?: string[] | null,
  existingRecords?: GraphicsImageRecord[],
  startIndex?: number,
  typeConfigs?: Record<string, ImageTypeGenerationConfig>,
  legacy?: ImageTypeGenerationConfig,
  productDescription?: string | null,
  auditId?: number | null,
): Promise<GraphicsImageRecord[]> {
  const dir = ensureGraphicsImageDir(projectId);
  ensureDir(dir);

  const existing = existingRecords ?? [];
  const existingById = new Map(existing.map((r) => [r.id, r]));
  const specs = await buildNewImageSpecs(productName, category, imageTypes, typeConfigs, legacy?.customPrompt, existing, productDescription);
  if (specs.length === 0) {
    const labels = imageTypes.join(", ");
    throw new Error(
      `Could not start generation for: ${labels}. `
      + "Enable the image type in Admin → AI skills, publish its prompt (or add directions in Customize), "
      + "and ensure product images are uploaded.",
    );
  }
  const records: GraphicsImageRecord[] = [];
  const errors: Array<{ id: string; error: string }> = [];

  const limit = pLimit(MAX_CONCURRENT_IMAGES);
  const dbLock = pLimit(1);

  let generatedCount = startIndex ?? 0;

  const defaultReferencePaths = await resolveReferencePaths(
    projectId,
    dir,
    legacy?.promptReferenceImageUrls,
    null,
  );
  const referencePathCache = new Map<string, string[]>();

  async function getReferencePaths(spec: GraphicsSpec): Promise<string[]> {
    const promptRefs = spec.promptReferenceImageUrls ?? legacy?.promptReferenceImageUrls;
    if (!promptRefs?.length) return [];

    const usesDefaultRefs = !spec.promptReferenceImageUrls
      && promptRefs === legacy?.promptReferenceImageUrls;
    if (usesDefaultRefs) return defaultReferencePaths;

    const cacheKey = JSON.stringify(promptRefs ?? []);
    if (referencePathCache.has(cacheKey)) {
      return referencePathCache.get(cacheKey)!;
    }

    const resolved = await resolveReferencePaths(
      projectId,
      dir,
      promptRefs,
      null,
    );
    referencePathCache.set(cacheKey, resolved);
    return resolved;
  }

  async function generateOne(spec: GraphicsSpec): Promise<void> {
    const filename = versionedFilename(spec.type, spec.index);
    const filePath = path.join(dir, filename);
    const imgUrl = urlPath(projectId, filename);

    try {
      const arKey = spec.aspectRatio ?? legacy?.aspectRatio ?? "1:1";
      const size = ASPECT_SIZES[arKey as keyof typeof ASPECT_SIZES] ?? ASPECT_SIZES["1:1"];
      const quality = spec.quality ?? legacy?.quality ?? "standard";
      const prompt = applyQualityToPrompt(spec.prompt, quality);
      const referencePaths = await getReferencePaths(spec);
      let buffer: Buffer;

      const { productPath, urls: liveUrls } = await syncGraphicsProjectOverviewSources(
        projectId,
        auditId ?? null,
        sourceImagePaths,
      );
      if (!productPath) {
        throw new Error(
          "No product reference image from listing overview. Add product images on Overview, then regenerate.",
        );
      }
      console.log(
        `[generateNewImageTypes] Upload reference for ${spec.id} (${spec.imageType}): ${productPath} (${liveUrls.length} overview URLs)`,
      );
      const refPathsForApi = productPath ? [] : referencePaths;
      buffer = await generateGraphicsImageBuffer({
        productPath,
        referencePaths: refPathsForApi,
        imageType: spec.imageType,
        prompt,
        size: size as ImageCanvasSize,
        filePath,
        productLabel: productName,
        quality: (spec.quality === "hd" ? "hd" : "standard") as "standard" | "hd",
      });
      const wroteViaMultiEdit = !productPath && refPathsForApi.length > 1;
      if (!wroteViaMultiEdit) {
        fs.writeFileSync(filePath, buffer);
      }

      if (!buffer || buffer.length === 0) throw new Error("No image data returned");

      const version = {
        url: imgUrl,
        style: "custom",
        aspectRatio: arKey,
        isEdit: false,
        generatedAt: new Date().toISOString(),
      };

      const prior = existingById.get(spec.id);
      const versions = prior?.versions?.length ? [...prior.versions, version] : [version];

      records.push({
        id: spec.id,
        type: spec.type,
        index: spec.index,
        ...(spec.imageType ? { imageType: spec.imageType } : {}),
        style: prior?.style ?? "custom",
        aspectRatio: arKey,
        currentUrl: imgUrl,
        versions,
      });

      generatedCount++;
      await dbLock(() => db.update(graphicsProjectsTable)
        .set({ generatedCount, updatedAt: new Date() })
        .where(eq(graphicsProjectsTable.id, projectId)));
    } catch (err) {
      errors.push({ id: spec.id, error: err instanceof Error ? err.message : String(err) });
    }
  }

  await Promise.all(specs.map((spec) => limit(() => generateOne(spec))));

  if (records.length === 0) {
    const summary = errors.map((e) => `${e.id}: ${e.error}`).join("; ");
    throw new Error(`All image generations failed: ${summary}`);
  }

  return records;
}

async function editGraphicsImage(
  projectId: number,
  existingRecord: GraphicsImageRecord,
  editPrompt: string,
  referenceImageUrls?: string[],
): Promise<GraphicsImageRecord> {
  const dir = ensureGraphicsImageDir(projectId);
  const currentFilename = path.basename(existingRecord.currentUrl);
  const sourceFilePath = path.join(dir, currentFilename);

  if (!fs.existsSync(sourceFilePath)) {
    throw new Error("Source image file not found.");
  }

  const { editImagesProxy } = await import("../lib/openai-image");
  const filename = versionedFilename(existingRecord.type, existingRecord.index);
  const destFilePath = path.join(dir, filename);
  const imgUrl = urlPath(projectId, filename);

  const refPaths = savePromptReferenceImages(projectId, referenceImageUrls);
  const styleSuffix = DESIGN_STYLE_PROMPTS[existingRecord.style] ?? "";
  const fullPrompt = `${editPrompt} ${styleSuffix}`;
  const buffer = await editImagesProxy([sourceFilePath, ...refPaths], fullPrompt);
  if (!buffer || buffer.length === 0) throw new Error("No image data returned from AI edit");
  fs.writeFileSync(destFilePath, buffer);

  const newVersion = {
    url: imgUrl,
    style: existingRecord.style,
    aspectRatio: existingRecord.aspectRatio,
    prompt: editPrompt,
    isEdit: true,
    generatedAt: new Date().toISOString(),
  };

  return {
    ...existingRecord,
    currentUrl: imgUrl,
    versions: [...existingRecord.versions, newVersion],
  };
}

const QUALITY_PROMPT_SUFFIX: Record<string, string> = {
  hd: " Ultra high resolution, maximum sharp detail, professional commercial photography quality.",
  standard: "",
};

function applyQualityToPrompt(prompt: string, quality?: string): string {
  const suffix = QUALITY_PROMPT_SUFFIX[quality ?? "standard"] ?? "";
  return suffix ? `${prompt.trim()}${suffix}` : prompt;
}

function savePromptReferenceImages(projectId: number, urls: string[] | undefined): string[] {
  if (!urls?.length) return [];
  const dir = path.join(ensureGraphicsImageDir(projectId), "prompt_refs");
  ensureDir(dir);
  const saved: string[] = [];
  urls.forEach((img, idx) => {
    const ext = img.startsWith("data:image/png") ? "png" : "jpg";
    const filePath = saveBase64Image(img, dir, `ref_${Date.now()}_${idx}.${ext}`);
    if (filePath) saved.push(filePath);
  });
  return saved;
}

async function resolveReferencePaths(
  projectId: number,
  dir: string,
  promptReferencePaths: string[] | undefined,
  sourceImagePaths: string[] | null | undefined,
): Promise<string[]> {
  const resolved: string[] = [];

  for (const rawPath of promptReferencePaths ?? []) {
    if (rawPath.startsWith("http://") || rawPath.startsWith("https://")) {
      const destPath = path.join(dir, `prompt_ref_remote_${resolved.length}.jpg`);
      const downloaded = await downloadImage(rawPath, destPath);
      if (downloaded) resolved.push(downloaded);
    } else if (rawPath.startsWith("data:image/")) {
      const ext = rawPath.startsWith("data:image/png") ? "png" : "jpg";
      const saved = saveBase64Image(rawPath, dir, `prompt_ref_${resolved.length}.${ext}`);
      if (saved) resolved.push(saved);
    } else if (rawPath.includes("/api/images/graphics-examples/")) {
      const fromExample = resolveGraphicsExampleImagePath(rawPath);
      if (fromExample) resolved.push(fromExample);
    } else if (rawPath.includes("/api/images/graphics/")) {
      const graphicsMatch = rawPath.match(/\/api\/images\/graphics\/(\d+)\/([^/?#]+)/);
      if (graphicsMatch) {
        const refProjectId = parseInt(graphicsMatch[1], 10);
        if (!Number.isNaN(refProjectId)) {
          const fromGraphics = resolveGraphicsImagePath(refProjectId, rawPath);
          if (fromGraphics && fs.existsSync(fromGraphics) && fs.statSync(fromGraphics).size >= MIN_FILE_SIZE) {
            resolved.push(fromGraphics);
          }
        }
      }
    } else if (rawPath.includes("/api/images/")) {
      const match = rawPath.match(/\/api\/images\/(\d+)\//);
      const auditId = match ? parseInt(match[1], 10) : NaN;
      if (!Number.isNaN(auditId)) {
        const fromAudit = resolveAuditImagePath(auditId, rawPath);
        if (fromAudit && fs.existsSync(fromAudit) && fs.statSync(fromAudit).size >= MIN_FILE_SIZE) {
          resolved.push(fromAudit);
        }
      }
    } else if (fs.existsSync(rawPath) && fs.statSync(rawPath).size >= MIN_FILE_SIZE) {
      resolved.push(rawPath);
    }
  }

  for (const rawPath of sourceImagePaths ?? []) {
    if (!rawPath?.trim()) continue;
    if (rawPath.startsWith("http://") || rawPath.startsWith("https://")) {
      const destPath = path.join(dir, `source_remote_${resolved.length}.jpg`);
      const downloaded = await downloadImage(rawPath, destPath);
      if (downloaded) resolved.push(downloaded);
    } else if (fs.existsSync(rawPath) && fs.statSync(rawPath).size >= MIN_FILE_SIZE) {
      resolved.push(rawPath);
    }
    if (resolved.length >= 5) break;
  }

  return resolved;
}

const MIN_FILE_SIZE = 1024; // 1 KB

function saveBase64Image(base64Data: string, dir: string, filename: string): string | null {
  const base64 = base64Data.replace(/^data:image\/\w+;base64,/, "");
  const buffer = Buffer.from(base64, "base64");
  if (buffer.length < MIN_FILE_SIZE) {
    return null; // reject tiny/corrupted files
  }
  const filePath = path.join(dir, filename);
  fs.writeFileSync(filePath, buffer);
  return filePath;
}

async function downloadImage(url: string, destPath: string): Promise<string | null> {
  try {
    const res = await fetch(url, { timeout: 15000 } as any);
    if (!res.ok) {
      console.error(`[downloadImage] Failed to fetch ${url}: ${res.status} ${res.statusText}`);
      return null;
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length < MIN_FILE_SIZE) {
      console.error(`[downloadImage] Image too small from ${url}: ${buffer.length} bytes`);
      return null;
    }
    fs.writeFileSync(destPath, buffer);
    return destPath;
  } catch (err) {
    console.error(`[downloadImage] Error downloading ${url}:`, err instanceof Error ? err.message : String(err));
    return null;
  }
}

async function resolvePrimaryProductReferencePath(
  projectId: number,
  sourceImagePaths: string[] | null | undefined,
  promptReferencePaths: string[],
  auditId?: number | null,
): Promise<string | null> {
  const hydrated = await ensureGraphicsProjectSourcesFromAudit(projectId, auditId, sourceImagePaths);
  const urls = hydrated ?? sourceImagePaths ?? [];
  const fromProject = await resolvePrimaryGraphicsProductReference(projectId, urls, {
    auditId,
    extraPaths: promptReferencePaths,
  });
  if (fromProject) return fromProject;
  for (const p of promptReferencePaths) {
    if (fs.existsSync(p) && fs.statSync(p).size >= MIN_FILE_SIZE) return p;
  }
  return null;
}

async function resolveProjectSourcePath(
  projectId: number,
  sourceImagePaths?: string[] | null,
  auditId?: number | null,
): Promise<string | null> {
  return resolvePrimaryProductReferencePath(projectId, sourceImagePaths ?? [], [], auditId);
}

async function resolveRegenerateReferencePath(
  projectId: number,
  sourceImageUrls: string[] | null | undefined,
  existingRecord: GraphicsImageRecord,
): Promise<string | null> {
  const fromProject = await resolveProjectSourcePath(projectId, sourceImageUrls, undefined);
  if (fromProject) return fromProject;

  const url = existingRecord.currentUrl;
  const prefix = `/api/images/graphics/${projectId}/`;
  if (url.startsWith(prefix)) {
    const resolved = resolveGraphicsImagePath(projectId, url);
    if (resolved) return resolved;
  }

  return null;
}

async function applyGraphicsProjectUploadSync(
  projectId: number,
  input: {
    auditId?: number | null;
    sourceImageUrls?: string[];
    productName?: string;
    category?: string | null;
    name?: string;
  },
): Promise<void> {
  const updates: Record<string, unknown> = { updatedAt: new Date() };
  if (input.productName?.trim()) updates.productName = input.productName.trim();
  if (input.category !== undefined) updates.category = input.category;
  if (input.name?.trim()) updates.name = input.name.trim();

  const sources = input.sourceImageUrls ?? [];
  if (sources.length > 0) {
    const savedPaths = await persistGraphicsProjectSourceImages(projectId, sources, { auditId: input.auditId });
    if (savedPaths.length > 0) updates.sourceImageUrls = savedPaths;
  }

  if (Object.keys(updates).length > 1) {
    await db.update(graphicsProjectsTable)
      .set(updates)
      .where(eq(graphicsProjectsTable.id, projectId));
  }
}

async function buildRegeneratePrompt(
  existingRecord: GraphicsImageRecord,
  productName: string,
  category: string | null,
  regenStyle: string,
): Promise<string> {
  const productDesc = `${productName}${category ? `, a ${category} product` : ""}`;
  const styleSuffix = DESIGN_STYLE_PROMPTS[regenStyle] ?? DESIGN_STYLE_PROMPTS.modern;

  const savedPrompt = [...existingRecord.versions]
    .reverse()
    .find((v) => v.prompt?.trim())?.prompt?.trim();
  if (savedPrompt) {
    return `${savedPrompt} ${styleSuffix}`.trim();
  }

  const fallbackType = existingRecord.type === "feature" ? "callouts" : "lifestyle";
  const imageType = existingRecord.imageType ?? fallbackType;
  const typePrompt = await buildGraphicsPromptForType(imageType, productDesc, category);
  const base = typePrompt ?? (existingRecord.type === "feature"
    ? await buildGraphicsPromptForType("callouts", productDesc, category)
    : await buildGraphicsPromptForType("lifestyle", productDesc, category)) ?? "";

  const core = withDefaultGraphicsPhotoSuffix(base);
  return `${core} ${styleSuffix}`.trim();
}

// ─── Create project ───────────────────────────────────────────────────────────
router.post("/graphics/projects", requireAuth, resolveTeamAndWorkspace, requireWorkspaceActionAny(["graphics", "build_brand"], "create"), async (req, res): Promise<void> => {
  const ownerId = getAccountOwnerId(req);
  const body = req.body as { name: string; productName: string; category?: string; sourceImageUrls?: string[]; lifestyleCount?: number; featureCount?: number; imageTypes?: string[]; customPrompt?: string; auditId?: number };

  // Derive lifestyleCount and featureCount from imageTypes if provided
  let lifestyleCount = body.lifestyleCount ?? 0;
  let featureCount = body.featureCount ?? 0;
  if (body.imageTypes && body.imageTypes.length > 0) {
    const counts = await countGraphicsTypesByBucket(body.imageTypes);
    lifestyleCount = counts.lifestyle;
    featureCount = counts.feature;
  }

  const sourceImages = body.sourceImageUrls ?? [];
  const actorId = (req as AuthedRequest).userId;

  try {
    if (body.auditId) {
      const [owned] = await db
        .select()
        .from(graphicsProjectsTable)
        .where(and(
          eq(graphicsProjectsTable.auditId, body.auditId),
          eq(graphicsProjectsTable.userId, ownerId),
          eq(graphicsProjectsTable.createdByUserId, actorId),
          eq(graphicsProjectsTable.isDeleted, 0),
        ))
        .orderBy(desc(graphicsProjectsTable.updatedAt))
        .limit(1);
      if (owned) {
        await applyGraphicsProjectUploadSync(owned.id, {
          auditId: body.auditId,
          sourceImageUrls: sourceImages,
          productName: body.productName,
          category: body.category ?? null,
          name: body.name,
        });
        const [synced] = await db
          .select()
          .from(graphicsProjectsTable)
          .where(eq(graphicsProjectsTable.id, owned.id))
          .limit(1);
        res.status(200).json(synced ?? owned);
        return;
      }

      const candidates = await db
        .select()
        .from(graphicsProjectsTable)
        .where(and(
          eq(graphicsProjectsTable.auditId, body.auditId),
          eq(graphicsProjectsTable.userId, ownerId),
          eq(graphicsProjectsTable.isDeleted, 0),
        ))
        .orderBy(desc(graphicsProjectsTable.updatedAt))
        .limit(10);
      for (const candidate of candidates) {
        const accessible = await loadGraphicsProject(req, candidate.id);
        if (accessible) {
          await applyGraphicsProjectUploadSync(candidate.id, {
            auditId: body.auditId,
            sourceImageUrls: sourceImages,
            productName: body.productName,
            category: body.category ?? null,
            name: body.name,
          });
          const [synced] = await db
            .select()
            .from(graphicsProjectsTable)
            .where(eq(graphicsProjectsTable.id, candidate.id))
            .limit(1);
          res.status(200).json(synced ?? accessible);
          return;
        }
      }
    }

    const totalNewImages = body.imageTypes && body.imageTypes.length > 0
      ? body.imageTypes.length
      : lifestyleCount + featureCount;
    const creditCtx = getCreditCtx(req);
    if (!(await requireImageCreditsForUnits(res, creditCtx, totalNewImages))) {
      return;
    }

    const [project] = await db.insert(graphicsProjectsTable).values({
      userId: ownerId,
      createdByUserId: memberCreatedByUserId(req),
      workspaceId: getActiveWorkspaceId(req),
      auditId: body.auditId ?? null,
      name: body.name ?? "Untitled Project",
      productName: body.productName,
      category: body.category ?? null,
      sourceImageUrls: null,
      lifestyleCount: lifestyleCount,
      featureCount: featureCount,
      status: "draft",
    }).returning();

    if (sourceImages.length > 0) {
      const savedPaths = await persistGraphicsProjectSourceImages(project.id, sourceImages, { auditId: body.auditId });
      if (savedPaths.length > 0) {
        await db.update(graphicsProjectsTable)
          .set({ sourceImageUrls: savedPaths, updatedAt: new Date() })
          .where(eq(graphicsProjectsTable.id, project.id));
        project.sourceImageUrls = savedPaths;
      }
    }

    res.status(201).json(project);
  } catch (err) {
    req.log?.error?.({ err }, "Create graphics project failed");
    const status = isGraphicsSchemaError(err) ? 503 : 500;
    res.status(status).json({ error: formatGraphicsProjectError(err) });
  }
});

// ─── List projects ────────────────────────────────────────────────────────────
router.get("/graphics/projects", requireAuth, resolveTeamAndWorkspace, async (req, res): Promise<void> => {
  const auditIdQuery = req.query.auditId ? parseInt(String(req.query.auditId)) : null;
  const actorId = (req as AuthedRequest).userId;

  let projects;
  if (auditIdQuery && !isNaN(auditIdQuery)) {
    projects = await db
      .select()
      .from(graphicsProjectsTable)
      .where(await graphicsScopeWhere(req, eq(graphicsProjectsTable.auditId, auditIdQuery)))
      .orderBy(desc(graphicsProjectsTable.updatedAt))
      .limit(100);
    projects.sort((a, b) => {
      const aOwn = a.createdByUserId === actorId ? 1 : 0;
      const bOwn = b.createdByUserId === actorId ? 1 : 0;
      return bOwn - aOwn;
    });
  } else {
    projects = await db
      .select()
      .from(graphicsProjectsTable)
      .where(await graphicsScopeWhere(req))
      .orderBy(desc(graphicsProjectsTable.updatedAt))
      .limit(100);
  }
  res.json({ projects });
});

// ─── Get project ──────────────────────────────────────────────────────────────
router.get("/graphics/projects/:id", requireAuth, resolveTeamAndWorkspace, async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id ?? ""));
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }

  const project = await loadGraphicsProject(req, id);
  if (!project) { res.status(404).json({ error: "Project not found" }); return; }
  res.json(project);
});

// ─── Update project ───────────────────────────────────────────────────────────
router.patch("/graphics/projects/:id", requireAuth, resolveTeamAndWorkspace, requireWorkspaceActionAny(["graphics", "build_brand"], "edit"), async (req, res): Promise<void> => {
  const userId = getEffectiveUserId(req);
  const id = parseInt(String(req.params.id ?? ""));
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }

  const existing = await loadGraphicsProject(req, id);
  if (!existing) { res.status(404).json({ error: "Project not found" }); return; }

  const body = req.body as {
    name?: string;
    productName?: string;
    category?: string;
    sourceImageUrls?: string[];
    lifestyleCount?: number;
    featureCount?: number;
    auditId?: number | null;
  };
  const updates: Record<string, unknown> = { updatedAt: new Date() };
  if (body.name !== undefined) updates.name = body.name;
  if (body.productName !== undefined) updates.productName = body.productName;
  if (body.category !== undefined) updates.category = body.category;
  if (body.lifestyleCount !== undefined) updates.lifestyleCount = body.lifestyleCount;
  if (body.featureCount !== undefined) updates.featureCount = body.featureCount;

  if (body.auditId !== undefined) {
    if (existing.auditId != null && body.auditId !== existing.auditId) {
      res.status(400).json({ error: "This graphics project is already linked to a product." });
      return;
    }
    if (body.auditId === null) {
      updates.auditId = null;
    } else {
      const nextAuditId = Number(body.auditId);
      if (!Number.isFinite(nextAuditId) || nextAuditId <= 0) {
        res.status(400).json({ error: "Invalid audit id" });
        return;
      }
      const audit = await loadAuditForRequest(req, nextAuditId, "write");
      if (!audit) {
        res.status(404).json({ error: "Product not found" });
        return;
      }
      updates.auditId = nextAuditId;
    }
  }

  if (body.sourceImageUrls !== undefined) {
    const savedPaths = await persistGraphicsProjectSourceImages(id, body.sourceImageUrls, { auditId: existing.auditId });
    if (savedPaths.length > 0) updates.sourceImageUrls = savedPaths;
  }

  const [updated] = await db
    .update(graphicsProjectsTable)
    .set(updates)
    .where(eq(graphicsProjectsTable.id, id))
    .returning();

  if (body.auditId != null && body.auditId > 0) {
    const profileName =
      (updated.productName?.trim() || updated.name?.trim() || "Product");
    await ensureProductProfileForAudit(body.auditId, profileName);
  }

  res.json(updated);
});

// ─── Generate images ──────────────────────────────────────────────────────────
router.post("/graphics/projects/:id/generate", requireAuth, resolveTeamAndWorkspace, requireWorkspaceActionAny(["graphics", "build_brand"], "edit"), async (req, res): Promise<void> => {
  const userId = getEffectiveUserId(req);
  const id = parseInt(String(req.params.id ?? ""));
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }

  const project = await loadGraphicsProject(req, id);
  if (!project) { res.status(404).json({ error: "Project not found" }); return; }

  const body = req.body as {
    style?: string;
    aspectRatio?: string;
    quality?: "standard" | "hd";
    imageTypes?: string[];
    sourceImageUrls?: string[];
    customPrompt?: string;
    promptReferenceImageUrls?: string[];
    typeConfigs?: Record<string, ImageTypeGenerationConfig>;
    additionalLifestyleCount?: number;
    additionalFeatureCount?: number;
    customLifestylePrompt?: string;
    customFeaturePrompt?: string;
  };

  // Support both old payload (additionalLifestyleCount/additionalFeatureCount) and new payload (imageTypes)
  const isNewFlow = Array.isArray(body.imageTypes) && body.imageTypes.length > 0;
  const isAdditional = (body.additionalLifestyleCount ?? 0) > 0 || (body.additionalFeatureCount ?? 0) > 0;

  let totalImages: number;
  if (isNewFlow) {
    totalImages = body.imageTypes!.length;
  } else {
    const lifestyleCount = isAdditional ? (body.additionalLifestyleCount ?? 0) : project.lifestyleCount;
    const featureCount = isAdditional ? (body.additionalFeatureCount ?? 0) : project.featureCount;
    totalImages = lifestyleCount + featureCount;
  }

  if (totalImages === 0) { res.status(400).json({ error: "No image types selected" }); return; }

  const cost = await getCreditCost("graphics");
  const creditsNeeded = cost.creditsRequired * totalImages;
  const creditCtx = getCreditCtx(req);
  const creditCheck = await hasCreditsTeamAware(creditCtx, cost.creditType, creditsNeeded);
  if (!creditCheck) {
    res.status(402).json({ error: await insufficientCreditsMessage(creditCtx, cost.creditType, creditsNeeded) });
    return;
  }

  // Mark as generating and update counts so progress polling is correct
  const existingRecords = (project.imageRecords ?? []) as GraphicsImageRecord[];
  const existingLifestyle = existingRecords.filter(r => r.type === "lifestyle");
  const existingFeature = existingRecords.filter(r => r.type === "feature");

  // For new flow, estimate future counts by mapping image types to lifestyle/feature
  let newLifestyleCount = 0;
  let newFeatureCount = 0;
  if (isNewFlow && body.imageTypes) {
    const typesToCreate = body.imageTypes.filter(
      (type) => !findGraphicsRecordForImageType(existingRecords, type),
    );
    const counts = typesToCreate.length > 0
      ? await countGraphicsTypesByBucket(typesToCreate)
      : { lifestyle: 0, feature: 0 };
    newLifestyleCount = counts.lifestyle;
    newFeatureCount = counts.feature;
  } else {
    newLifestyleCount = isAdditional ? (body.additionalLifestyleCount ?? 0) : project.lifestyleCount;
    newFeatureCount = isAdditional ? (body.additionalFeatureCount ?? 0) : project.featureCount;
  }

  const initialExtras = body.sourceImageUrls ?? project.sourceImageUrls;
  const shouldSyncSources =
    (initialExtras?.length ?? 0) > 0 || project.auditId != null;
  let sourceUrlsForGeneration = project.sourceImageUrls;
  if (shouldSyncSources) {
    const synced = await syncGraphicsProjectOverviewSources(id, project.auditId, initialExtras, {
      refreshImportSource: true,
    });
    if (!synced.productPath) {
      res.status(400).json({
        error:
          "Could not resolve a product reference from your listing images. Open Product Overview, confirm product photos are visible, then try again.",
      });
      return;
    }
    sourceUrlsForGeneration = synced.urls;
    project.sourceImageUrls = synced.urls;
  } else {
    const probe = await resolvePrimaryGraphicsProductReference(id, project.sourceImageUrls, {
      auditId: project.auditId,
    });
    if (!probe) {
      res.status(400).json({
        error:
          "Upload product photos on this graphics project (or link a listing with Overview images) before generating.",
      });
      return;
    }
  }

  await db.update(graphicsProjectsTable)
    .set({
      status: "generating",
      lifestyleCount: existingLifestyle.length + newLifestyleCount,
      featureCount: existingFeature.length + newFeatureCount,
      updatedAt: new Date(),
    })
    .where(eq(graphicsProjectsTable.id, id));

  res.status(202).json({ message: "Generation started", status: "generating" });

  // Run generation in background
  (async () => {
    const existingRecordsAtStart = (project.imageRecords ?? []) as GraphicsImageRecord[];
    const existingCountAtStart = existingRecordsAtStart.length;
    try {
      const generateStyle = body.style ?? "custom";
      const legacyConfig: ImageTypeGenerationConfig = {
        customPrompt: body.customPrompt,
        aspectRatio: body.aspectRatio ?? "1:1",
        quality: body.quality ?? "standard",
        promptReferenceImageUrls: body.promptReferenceImageUrls,
      };
      const existingRecords = existingRecordsAtStart;
      const existingCount = existingCountAtStart;
      const productDescription = await loadAuditProductDescription(project.auditId);
      const refreshed = await syncGraphicsProjectOverviewSources(
        id,
        project.auditId,
        sourceUrlsForGeneration,
        { refreshImportSource: true },
      );
      if (refreshed.urls.length > 0) {
        sourceUrlsForGeneration = refreshed.urls;
        project.sourceImageUrls = refreshed.urls;
      }
      let newRecords: GraphicsImageRecord[];
      if (isNewFlow && body.imageTypes) {
        newRecords = await generateNewImageTypes(
          id,
          project.productName,
          project.category,
          body.imageTypes,
          sourceUrlsForGeneration,
          existingRecords,
          existingCount,
          body.typeConfigs,
          legacyConfig,
          productDescription,
          project.auditId,
        );
      } else {
        const lifestyleCount = isAdditional ? (body.additionalLifestyleCount ?? 0) : project.lifestyleCount;
        const featureCount = isAdditional ? (body.additionalFeatureCount ?? 0) : project.featureCount;
        newRecords = await generateGraphicsImages(
          id,
          project.productName,
          project.category,
          lifestyleCount,
          featureCount,
          sourceUrlsForGeneration,
          legacyConfig.aspectRatio ?? "1:1",
          existingRecords,
          existingCount,
          body.customLifestylePrompt,
          body.customFeaturePrompt,
          productDescription,
          project.auditId,
        );
      }

      const mergedRecords = mergeGraphicsImageRecords(existingRecords, newRecords);
      const newLifestyleCount = mergedRecords.filter(r => r.type === "lifestyle").length;
      const newFeatureCount = mergedRecords.filter(r => r.type === "feature").length;
      const generatedCount = mergedRecords.length;

      await db.update(graphicsProjectsTable)
        .set({
          status: "completed",
          imageRecords: mergedRecords,
          lifestyleCount: newLifestyleCount,
          featureCount: newFeatureCount,
          generatedCount,
          updatedAt: new Date(),
        })
        .where(eq(graphicsProjectsTable.id, id));

      await deductCreditsTeamAware(creditCtx, cost.creditType, creditsNeeded, `Graphics for ${project.name}`, "graphics", { projectId: id });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Generation failed";
      const errorText = message.length > 500 ? message.slice(0, 500) + "..." : message;
      const now = new Date();
      const removeFromRecents = existingCountAtStart === 0;
      await db.update(graphicsProjectsTable)
        .set({
          status: "failed",
          errorMessage: errorText,
          updatedAt: now,
          ...(removeFromRecents ? { isDeleted: 1, deletedAt: now } : {}),
        })
        .where(eq(graphicsProjectsTable.id, id));
      console.error(`Graphics generation failed for project ${id}:`, message);
    }
  })();
});

// ─── Edit single image ────────────────────────────────────────────────────────
router.post("/graphics/projects/:id/images/:imageId/edit", requireAuth, resolveTeamAndWorkspace, requireWorkspaceActionAny(["graphics", "build_brand"], "edit"), async (req, res): Promise<void> => {
  const userId = getEffectiveUserId(req);
  const id = parseInt(String(req.params.id ?? ""));
  const imageId = String(req.params.imageId ?? "");
  if (isNaN(id) || !imageId) { res.status(400).json({ error: "Invalid parameters" }); return; }

  const project = await loadGraphicsProject(req, id);
  if (!project) { res.status(404).json({ error: "Project not found" }); return; }

  const records = (project.imageRecords ?? []) as GraphicsImageRecord[];
  const existingRecord = records.find(r => r.id === imageId);
  if (!existingRecord) { res.status(404).json({ error: "Image not found" }); return; }

  const body = req.body as { editPrompt: string; referenceImageUrls?: string[] };
  if (!body.editPrompt?.trim()) { res.status(400).json({ error: "Edit prompt is required" }); return; }

  const cost = await getCreditCost("graphics_edit");
  const creditCtx = getCreditCtx(req);
  const creditCheck = await hasCreditsTeamAware(creditCtx, cost.creditType, cost.creditsRequired);
  if (!creditCheck) {
    res.status(402).json({ error: await insufficientCreditsMessage(creditCtx, cost.creditType, cost.creditsRequired) });
    return;
  }

  try {
    const updatedRecord = await editGraphicsImage(id, existingRecord, body.editPrompt, body.referenceImageUrls);
    await deductCreditsTeamAware(creditCtx, cost.creditType, cost.creditsRequired, `Edit ${imageId}`, "graphics_edit", { projectId: id, imageId });

    const updatedRecords = records.map(r => r.id === imageId ? updatedRecord : r);
    await db.update(graphicsProjectsTable)
      .set({ imageRecords: updatedRecords, updatedAt: new Date() })
      .where(eq(graphicsProjectsTable.id, id));

    res.json(updatedRecord);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Edit failed";
    res.status(500).json({ error: message });
  }
});

// ─── Restore a previous image version (no credits) ────────────────────────────
router.post(
  "/graphics/projects/:id/images/:imageId/restore",
  requireAuth,
  resolveTeamAndWorkspace,
  requireWorkspaceActionAny(["graphics", "build_brand"], "edit"),
  async (req, res): Promise<void> => {
    const id = parseInt(String(req.params.id ?? ""), 10);
    const imageId = String(req.params.imageId ?? "");
    if (isNaN(id) || !imageId) {
      res.status(400).json({ error: "Invalid parameters" });
      return;
    }

    const body = req.body as { versionUrl?: string };
    const versionUrl = typeof body.versionUrl === "string" ? body.versionUrl.trim() : "";
    if (!versionUrl) {
      res.status(400).json({ error: "versionUrl is required" });
      return;
    }

    const project = await loadGraphicsProject(req, id);
    if (!project) {
      res.status(404).json({ error: "Project not found" });
      return;
    }

    const records = (project.imageRecords ?? []) as GraphicsImageRecord[];
    const existingRecord = records.find((r) => r.id === imageId);
    if (!existingRecord) {
      res.status(404).json({ error: "Image not found" });
      return;
    }

    const allowed =
      existingRecord.currentUrl === versionUrl
      || existingRecord.versions.some((v) => v.url === versionUrl);
    if (!allowed) {
      res.status(400).json({ error: "That version is not in this image history" });
      return;
    }

    if (existingRecord.currentUrl === versionUrl) {
      res.json(existingRecord);
      return;
    }

    const updatedRecord: GraphicsImageRecord = {
      ...existingRecord,
      currentUrl: versionUrl,
    };
    const updatedRecords = records.map((r) => (r.id === imageId ? updatedRecord : r));
    await db
      .update(graphicsProjectsTable)
      .set({ imageRecords: updatedRecords, updatedAt: new Date() })
      .where(eq(graphicsProjectsTable.id, id));

    res.json(updatedRecord);
  },
);

// ─── Regenerate single image ──────────────────────────────────────────────────
router.post("/graphics/projects/:id/images/:imageId/regenerate", requireAuth, resolveTeamAndWorkspace, requireWorkspaceActionAny(["graphics", "build_brand"], "edit"), async (req, res): Promise<void> => {
  const userId = getEffectiveUserId(req);
  const id = parseInt(String(req.params.id ?? ""));
  const imageId = String(req.params.imageId ?? "");
  if (isNaN(id) || !imageId) { res.status(400).json({ error: "Invalid parameters" }); return; }

  const project = await loadGraphicsProject(req, id);
  if (!project) { res.status(404).json({ error: "Project not found" }); return; }

  const records = (project.imageRecords ?? []) as GraphicsImageRecord[];
  const existingRecord = records.find(r => r.id === imageId);
  if (!existingRecord) { res.status(404).json({ error: "Image not found" }); return; }

  const body = req.body as { style?: string; aspectRatio?: string };
  const regenStyle = body.style ?? existingRecord.style;
  const regenAspectRatio = body.aspectRatio ?? existingRecord.aspectRatio;

  const cost = await getCreditCost("graphics");
  const regenCredits = cost.creditsRequired;
  const creditCtx = getCreditCtx(req);
  const creditCheck = await hasCreditsTeamAware(creditCtx, cost.creditType, regenCredits);
  if (!creditCheck) {
    res.status(402).json({ error: await insufficientCreditsMessage(creditCtx, cost.creditType, regenCredits) });
    return;
  }

  try {
    const dir = ensureGraphicsImageDir(id);
    const prompt = await buildRegeneratePrompt(existingRecord, project.productName, project.category, regenStyle);
    const size = ASPECT_SIZES[regenAspectRatio as keyof typeof ASPECT_SIZES] ?? ASPECT_SIZES["1:1"];
    const filename = versionedFilename(existingRecord.type, existingRecord.index);
    const filePath = path.join(dir, filename);
    const bodySourceUrls = Array.isArray(req.body?.sourceImageUrls)
      ? (req.body.sourceImageUrls as unknown[]).filter((u): u is string => typeof u === "string" && u.trim().length > 0)
      : undefined;
    const { productPath: sourcePath } = await syncGraphicsProjectOverviewSources(
      id,
      project.auditId,
      bodySourceUrls ?? project.sourceImageUrls,
      { refreshImportSource: true },
    );
    if (!sourcePath) {
      res.status(400).json({
        error:
          "Could not resolve product reference from listing overview. Add Overview images, then regenerate.",
      });
      return;
    }

    const buffer = await generateGraphicsImageBuffer({
      productPath: sourcePath,
      referencePaths: [],
      imageType: existingRecord.imageType,
      prompt,
      size: size as ImageCanvasSize,
      filePath,
      productLabel: project.productName,
    });
    if (!buffer || buffer.length === 0) throw new Error("No image data returned");
    const imgUrl = urlPath(id, filename);
    fs.writeFileSync(filePath, buffer);

    const newVersion = {
      url: imgUrl,
      style: regenStyle,
      aspectRatio: regenAspectRatio,
      isEdit: false,
      generatedAt: new Date().toISOString(),
    };

    const updatedRecord: GraphicsImageRecord = {
      ...existingRecord,
      style: regenStyle,
      aspectRatio: regenAspectRatio,
      currentUrl: imgUrl,
      versions: [...existingRecord.versions, newVersion],
    };

    const updatedRecords = records.map(r => r.id === imageId ? updatedRecord : r);
    await db.update(graphicsProjectsTable)
      .set({ imageRecords: updatedRecords, updatedAt: new Date() })
      .where(eq(graphicsProjectsTable.id, id));

    await deductCreditsTeamAware(creditCtx, cost.creditType, regenCredits, `Regenerate ${imageId}`, "graphics", { projectId: id, imageId });

    res.json(updatedRecord);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Regeneration failed";
    res.status(500).json({ error: message });
  }
});

// ─── Delete project ───────────────────────────────────────────────────────────
router.delete("/graphics/projects/:id", requireAuth, resolveTeamAndWorkspace, requireWorkspaceActionAny(["graphics", "build_brand"], "delete"), async (req, res): Promise<void> => {
  const userId = getEffectiveUserId(req);
  const id = parseInt(String(req.params.id ?? ""));
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }

  const existing = await loadGraphicsProject(req, id);
  if (!existing) {
    res.status(404).json({ error: "Project not found" });
    return;
  }

  await db
    .update(graphicsProjectsTable)
    .set({ isDeleted: 1, deletedAt: new Date() })
    .where(eq(graphicsProjectsTable.id, id));

  res.status(204).send();
});

// ─── Public /walmart guest graphics (no auth / no credits) ───────────────────
router.post(
  "/public/walmart/:auditId/graphics",
  rateLimit({ route: "public-walmart-graphics", windowMs: 60 * 60 * 1000, max: 8 }),
  async (req, res): Promise<void> => {
    const auditId = Number.parseInt(String(req.params.auditId ?? ""), 10);
    if (!Number.isFinite(auditId) || auditId <= 0) {
      res.status(400).json({ error: "Invalid audit id" });
      return;
    }
    const token = readGuestTokenFromRequest(req);
    if (!token || !verifyWalmartGuestToken(token, auditId)) {
      res.status(401).json({ error: "Invalid or expired Walmart guest token" });
      return;
    }
    const audit = await loadWalmartGuestAudit(auditId);
    if (!audit) {
      res.status(404).json({ error: "Audit not found" });
      return;
    }

    const body = (req.body ?? {}) as {
      name?: string;
      productName?: string;
      category?: string;
      sourceImageUrls?: string[];
      imageTypes?: string[];
      typeConfigs?: Record<string, ImageTypeGenerationConfig>;
    };
    const imageTypes = Array.isArray(body.imageTypes)
      ? body.imageTypes.filter((t) => typeof t === "string" && t.trim()).slice(0, guestGraphicsImageCap())
      : [];
    if (imageTypes.length === 0) {
      res.status(400).json({ error: "Select at least one image type" });
      return;
    }

    const sourceImages = (body.sourceImageUrls?.length
      ? body.sourceImageUrls
      : ((audit.imageUrls as string[]) ?? []))
      .filter((u) => typeof u === "string" && u.trim());
    if (sourceImages.length === 0) {
      res.status(400).json({ error: "Upload at least one product image before generating graphics." });
      return;
    }

    const counts = await countGraphicsTypesByBucket(imageTypes);
    const [existing] = await db
      .select()
      .from(graphicsProjectsTable)
      .where(and(
        eq(graphicsProjectsTable.auditId, auditId),
        eq(graphicsProjectsTable.userId, WALMART_GUEST_USER_ID),
        eq(graphicsProjectsTable.isDeleted, 0),
      ))
      .orderBy(desc(graphicsProjectsTable.updatedAt))
      .limit(1);

    let project = existing ?? null;
    if (!project) {
      const [created] = await db.insert(graphicsProjectsTable).values({
        userId: WALMART_GUEST_USER_ID,
        createdByUserId: WALMART_GUEST_USER_ID,
        workspaceId: null,
        auditId,
        name: body.name?.trim() || audit.productName || "Walmart listing",
        productName: body.productName?.trim() || audit.productName,
        category: body.category?.trim() || audit.category || null,
        sourceImageUrls: sourceImages,
        status: "draft",
        lifestyleCount: counts.lifestyle,
        featureCount: counts.feature,
        imageRecords: [],
        generatedCount: 0,
      }).returning();
      project = created;
    } else {
      await db.update(graphicsProjectsTable)
        .set({
          name: body.name?.trim() || project.name,
          productName: body.productName?.trim() || project.productName,
          category: body.category?.trim() || project.category,
          sourceImageUrls: sourceImages,
          updatedAt: new Date(),
        })
        .where(eq(graphicsProjectsTable.id, project.id));
      project = { ...project, sourceImageUrls: sourceImages };
    }

    const projectId = project.id;
    const existingRecords = (project.imageRecords ?? []) as GraphicsImageRecord[];
    const typesToCreate = imageTypes.filter(
      (type) => !findGraphicsRecordForImageType(existingRecords, type),
    );
    if (typesToCreate.length === 0) {
      res.status(200).json({
        id: projectId,
        status: project.status,
        message: "Selected image types already generated",
        imageRecords: existingRecords,
        generatedCount: existingRecords.length,
      });
      return;
    }

    const newCounts = await countGraphicsTypesByBucket(typesToCreate);
    await db.update(graphicsProjectsTable)
      .set({
        status: "generating",
        lifestyleCount: existingRecords.filter((r) => r.type === "lifestyle").length + newCounts.lifestyle,
        featureCount: existingRecords.filter((r) => r.type === "feature").length + newCounts.feature,
        errorMessage: null,
        updatedAt: new Date(),
      })
      .where(eq(graphicsProjectsTable.id, projectId));

    res.status(202).json({
      id: projectId,
      status: "generating",
      message: "Generation started",
      generatedCount: existingRecords.length,
      lifestyleCount: existingRecords.filter((r) => r.type === "lifestyle").length + newCounts.lifestyle,
      featureCount: existingRecords.filter((r) => r.type === "feature").length + newCounts.feature,
    });

    (async () => {
      try {
        const synced = await syncGraphicsProjectOverviewSources(
          projectId,
          auditId,
          sourceImages,
          { refreshImportSource: true },
        );
        const sourceUrls = synced.urls.length > 0 ? synced.urls : sourceImages;
        const productDescription = await loadAuditProductDescription(auditId);
        const legacyConfig: ImageTypeGenerationConfig = {
          aspectRatio: "1:1",
          quality: "standard",
        };
        const newRecords = await generateNewImageTypes(
          projectId,
          project!.productName,
          project!.category,
          typesToCreate,
          sourceUrls,
          existingRecords,
          existingRecords.length,
          body.typeConfigs,
          legacyConfig,
          productDescription,
          auditId,
        );
        const mergedRecords = mergeGraphicsImageRecords(existingRecords, newRecords);
        await db.update(graphicsProjectsTable)
          .set({
            status: "completed",
            imageRecords: mergedRecords,
            lifestyleCount: mergedRecords.filter((r) => r.type === "lifestyle").length,
            featureCount: mergedRecords.filter((r) => r.type === "feature").length,
            generatedCount: mergedRecords.length,
            updatedAt: new Date(),
          })
          .where(eq(graphicsProjectsTable.id, projectId));
      } catch (err) {
        const message = err instanceof Error ? err.message : "Generation failed";
        await db.update(graphicsProjectsTable)
          .set({
            status: "failed",
            errorMessage: message.slice(0, 500),
            updatedAt: new Date(),
          })
          .where(eq(graphicsProjectsTable.id, projectId));
        console.error(`[walmart-guest] graphics failed for project ${projectId}:`, message);
      }
    })();
  },
);

router.get(
  "/public/walmart/graphics/:projectId",
  rateLimit({ route: "public-walmart-graphics-poll", windowMs: 60_000, max: 120 }),
  async (req, res): Promise<void> => {
    const projectId = Number.parseInt(String(req.params.projectId ?? ""), 10);
    if (!Number.isFinite(projectId) || projectId <= 0) {
      res.status(400).json({ error: "Invalid project id" });
      return;
    }
    const project = await loadWalmartGuestGraphicsProject(projectId);
    if (!project) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    const auditId = project.auditId;
    if (auditId == null) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    const token = readGuestTokenFromRequest(req);
    if (!token || !verifyWalmartGuestToken(token, auditId)) {
      res.status(401).json({ error: "Invalid or expired Walmart guest token" });
      return;
    }
    res.json(project);
  },
);

export default router;
