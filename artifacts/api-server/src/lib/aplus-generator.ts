import * as fs from "fs";
import * as path from "path";
import pLimit from "p-limit";
import type { EbcContent } from "./ebc-generator";
import { generateImageBuffer, generateImageWithReferenceProxy, editImagesProxy } from "./openai-image";
import { generatePreservedProductImage } from "./product-preserve-graphics.js";
import {
  ensureAuditImageDir,
  saveReferenceImageUrls,
  imageUrlPath,
  resolveAuditImagePath,
} from "./image-storage";
import { isHeroShotSlug, HERO_SHOT_WHITE_BACKGROUND_SUFFIX } from "./hero-shot-white.js";
import {
  APLUS_SAFE_MARGIN_PROMPT,
  aplusExportTargetsForSpec,
  aplusNarrowExportPromptForSize,
  ensureAplusRgbPngUnderMaxBytes,
  openAiSizeForAplusDims,
  type AplusExportSize,
} from "./aplus-image-size.js";
import { finalizeAplusModuleBuffer } from "./aplus-frame-extend.js";
import {
  getRuntimeAplusModuleSpec,
  getRuntimeAplusModuleSpecs,
  type RuntimeAplusModuleSpec,
} from "./image-prompt-template-service.js";
import {
  buildReferenceGenerationPrompt,
  resolveWrappersForTemplateSlug,
} from "./image-prompt-runtime.js";
import { prepareImageForOpenAiEdit } from "./reference-image-normalize.js";
import {
  collectAuditOverviewImageUrls,
  findGraphicsProjectIdForAudit,
  resolvePrimaryAuditProductReference,
} from "./product-overview-reference.js";

const MIN_FILE_SIZE = 1024;
const MAX_CONCURRENT_APLUS_IMAGES = 4;

const QUALITY_PROMPT_SUFFIX: Record<string, string> = {
  standard: " Sharp crisp commercial rendering with legible typography and clean product edges.",
  hd: " Ultra high resolution, maximum sharp detail, professional commercial photography quality, razor-sharp text and product edges.",
};

function applyQualityToPrompt(prompt: string, quality?: string): string {
  const suffix = QUALITY_PROMPT_SUFFIX[quality ?? "standard"] ?? "";
  return suffix ? `${prompt}${suffix}` : prompt;
}

export interface AplusModuleVersion {
  url: string;
  isEdit: boolean;
  prompt?: string;
  generatedAt: string;
}

export type AplusAspectRatio = "970:300" | "16:10" | "9:16" | "1:1" | string;

export type AplusModuleId = string;

export interface AplusModule {
  id: AplusModuleId;
  title: string;
  description: string;
  headline: string;
  body: string;
  imageUrl: string;
  aspectRatio?: AplusAspectRatio;
  imageWidth?: number;
  imageHeight?: number;
  versions?: AplusModuleVersion[];
}

export interface AplusGenerationResult {
  content: EbcContent;
  modules: AplusModule[];
}

export interface AplusStoredState {
  status: "generating" | "completed" | "failed";
  progress?: { done: number; total: number };
  content?: EbcContent;
  modules?: AplusModule[];
  errorMessage?: string;
}

export {
  parseAplusModuleIds,
  mergeAplusModules,
  getEnabledAplusModuleSlugs,
} from "./image-prompt-template-service.js";

function specToAspectRatio(spec: RuntimeAplusModuleSpec): AplusAspectRatio {
  return `${spec.imageWidth}:${spec.imageHeight}`;
}

function generationSizeForSpec(spec: RuntimeAplusModuleSpec) {
  return openAiSizeForAplusDims(spec.imageWidth, spec.imageHeight);
}

export async function getModuleSpec(id: AplusModuleId): Promise<RuntimeAplusModuleSpec | undefined> {
  return getRuntimeAplusModuleSpec(id);
}

export function normalizeAplusModule(module: AplusModule): AplusModule {
  return {
    ...module,
    aspectRatio: module.aspectRatio ?? "970:300",
    versions: module.versions ?? [],
  };
}

function resolveImageFilePath(auditId: number, imageUrl: string): string | null {
  return resolveAuditImagePath(auditId, imageUrl);
}

function isValidSourcePath(sourcePath: string | null): boolean {
  return sourcePath !== null
    && fs.existsSync(sourcePath)
    && fs.statSync(sourcePath).size >= MIN_FILE_SIZE;
}

/** A+ banners always request high API quality; UI "HD" still adds extra prompt detail. */
function aplusApiImageQuality(): "high" {
  return "high";
}

async function generateModuleBuffer(
  spec: RuntimeAplusModuleSpec,
  data: {
    auditId: number;
    productName: string;
    category?: string | null;
    content: EbcContent;
    imageUrls: string[];
    sourcePath?: string | null;
    prompt?: string;
    quality?: "standard" | "hd";
  },
): Promise<Buffer> {
  const productDesc = `${data.productName}${data.category ? `, a ${data.category} product` : ""}`;
  const sourcePath = data.sourcePath;
  if (!sourcePath || !isValidSourcePath(sourcePath)) {
    throw new Error(
      "No product reference image found from listing overview. Import or upload product images before generating A+.",
    );
  }
  const basePrompt = data.prompt ?? spec.buildPrompt(productDesc, data.content);
  const heroWhite = isHeroShotSlug(spec.id) ? HERO_SHOT_WHITE_BACKGROUND_SUFFIX : "";
  const { minimum: moduleMinimum, delivery: exportSize } = aplusExportTargetsForSpec(
    spec.imageWidth,
    spec.imageHeight,
  );
  const narrowSuffix = aplusNarrowExportPromptForSize(exportSize);
  const prompt = `${basePrompt}${heroWhite}${narrowSuffix} ${APLUS_SAFE_MARGIN_PROMPT}`;
  const apiQuality = aplusApiImageQuality();
  const imageOpts: { quality: "high" } = { quality: apiQuality };

  const wrappers = await resolveWrappersForTemplateSlug("aplus", spec.id);
  const refPrompt = buildReferenceGenerationPrompt(prompt, wrappers);
  let normalizedRef = sourcePath;
  try {
    normalizedRef = await prepareImageForOpenAiEdit(sourcePath);
  } catch {
    /* use original file */
  }

  const genSize = generationSizeForSpec(spec);

  const compositeFallback = () =>
    generatePreservedProductImage({
      imageType: spec.id,
      sourceFilePath: sourcePath,
      size: genSize,
      prompt,
      productLabel: data.productName,
      compositeSceneSuffix: wrappers.compositeSceneSuffix,
      compositeFallbackScene: wrappers.compositeFallbackScene,
      generateScene: (scenePrompt, sz) => generateImageBuffer(scenePrompt, sz, imageOpts),
    });

  let raw: Buffer;
  try {
    raw = await generateImageWithReferenceProxy(
      refPrompt,
      normalizedRef,
      genSize,
      imageOpts,
    );
  } catch {
    raw = await compositeFallback();
  }
  const finalized = await finalizeAplusModuleBuffer(raw, exportSize, {
    quality: "high",
    moduleMinimum,
  });
  return ensureAplusRgbPngUnderMaxBytes(finalized, {
    minimum: moduleMinimum,
    delivery: exportSize,
  });
}

function buildAplusModuleFromSpec(
  spec: RuntimeAplusModuleSpec,
  auditId: number,
  content: EbcContent,
  imageUrl: string,
  existing?: AplusModule,
  deliverySize?: AplusExportSize,
): AplusModule {
  const { delivery } = deliverySize
    ? { delivery: deliverySize }
    : aplusExportTargetsForSpec(spec.imageWidth, spec.imageHeight);
  return normalizeAplusModule({
    id: spec.id,
    title: spec.title,
    description: spec.description,
    headline: spec.headline(content),
    body: spec.body(content),
    imageUrl,
    aspectRatio: specToAspectRatio(spec),
    imageWidth: delivery.width,
    imageHeight: delivery.height,
    versions: existing?.versions ?? [],
  });
}

export async function regenerateAplusModule(data: {
  auditId: number;
  moduleId: AplusModule["id"];
  productName: string;
  category?: string | null;
  content: EbcContent;
  imageUrls: string[];
  existing: AplusModule;
  quality?: "standard" | "hd";
}): Promise<AplusModule> {
  const spec = await getModuleSpec(data.moduleId);
  if (!spec) throw new Error("Invalid A+ module");

  const dir = ensureAuditImageDir(data.auditId);
  const graphicsProjectId = await findGraphicsProjectIdForAudit(data.auditId);
  const overview = await collectAuditOverviewImageUrls(
    data.auditId,
    data.imageUrls,
    graphicsProjectId,
  );
  const sourcePath = await resolvePrimaryAuditProductReference(
    data.auditId,
    overview,
    { graphicsProjectId },
  );
  if (!sourcePath) {
    throw new Error(
      "No product reference image found from listing overview. Import or upload product images before regenerating A+.",
    );
  }

  const buffer = await generateModuleBuffer(spec, { ...data, sourcePath });
  if (!buffer?.length) throw new Error("No image data returned");

  const filename = `aplus_${spec.id}_${Date.now()}.png`;
  const filePath = path.join(dir, filename);
  fs.writeFileSync(filePath, buffer);
  const imageUrl = urlPath(data.auditId, filename);

  const normalized = normalizeAplusModule(data.existing);
  const newVersion: AplusModuleVersion = {
    url: imageUrl,
    isEdit: false,
    generatedAt: new Date().toISOString(),
  };

  const { delivery } = aplusExportTargetsForSpec(spec.imageWidth, spec.imageHeight);
  return {
    ...buildAplusModuleFromSpec(spec, data.auditId, data.content, imageUrl, normalized, delivery),
    versions: [...(normalized.versions ?? []), newVersion],
  };
}

export async function editAplusModule(data: {
  auditId: number;
  moduleId: AplusModule["id"];
  content: EbcContent;
  existing: AplusModule;
  editPrompt: string;
  referenceImageUrls?: string[];
}): Promise<AplusModule> {
  const spec = await getModuleSpec(data.moduleId);
  if (!spec) throw new Error("Invalid A+ module");

  const normalized = normalizeAplusModule(data.existing);
  const sourceFilePath = resolveImageFilePath(data.auditId, normalized.imageUrl);
  if (!sourceFilePath) {
    throw new Error("Source image file not found. Please regenerate the image first.");
  }

  const dir = ensureAuditImageDir(data.auditId);

  const refPaths = saveReferenceImageUrls(dir, data.referenceImageUrls);
  const filename = `aplus_${spec.id}_edit_${Date.now()}.png`;
  const filePath = path.join(dir, filename);
  const heroWhite = isHeroShotSlug(spec.id) ? HERO_SHOT_WHITE_BACKGROUND_SUFFIX : "";
  const editPromptFull = `${data.editPrompt.trim()}${heroWhite}`;
  const edited = await editImagesProxy([sourceFilePath, ...refPaths], editPromptFull, filePath);
  if (!edited?.length) throw new Error("No image data returned from AI edit");
  const { minimum: moduleMinimum, delivery: exportSize } = aplusExportTargetsForSpec(
    spec.imageWidth,
    spec.imageHeight,
  );
  const finalized = await finalizeAplusModuleBuffer(edited, exportSize, {
    quality: "high",
    moduleMinimum,
  });
  const buffer = await ensureAplusRgbPngUnderMaxBytes(finalized, {
    minimum: moduleMinimum,
    delivery: exportSize,
  });
  fs.writeFileSync(filePath, buffer);

  const imageUrl = urlPath(data.auditId, filename);
  const newVersion: AplusModuleVersion = {
    url: imageUrl,
    isEdit: true,
    prompt: data.editPrompt.trim(),
    generatedAt: new Date().toISOString(),
  };

  return {
    ...buildAplusModuleFromSpec(spec, data.auditId, data.content, imageUrl, normalized, exportSize),
    versions: [...(normalized.versions ?? []), newVersion],
  };
}

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function urlPath(auditId: number, filename: string): string {
  return imageUrlPath(auditId, filename);
}

export function buildDefaultAplusPrompt(data: {
  productName: string;
  brandName?: string | null;
  category?: string | null;
  productDescription?: string | null;
  bulletPoints: string[];
  targetKeywords: string[];
  summary?: string;
  uploadReferenceContext?: string;
}): string {
  const brand = data.brandName?.trim();
  const category = data.category?.trim();
  const bullets = data.bulletPoints.slice(0, 5).join("; ");
  const keywords = data.targetKeywords.slice(0, 8).join(", ");
  return [
    `Create compelling Amazon A+ Enhanced Brand Content for ${data.productName}.`,
    brand ? `Brand: ${brand}.` : "",
    category ? `Category: ${category}.` : "",
    data.productDescription?.trim() ? `Product description: ${data.productDescription.trim()}` : "",
    data.uploadReferenceContext?.trim()
      ? `Upload-step attributes & reference research: ${data.uploadReferenceContext.trim()}`
      : "",
    bullets ? `Key benefits: ${bullets}.` : "",
    keywords ? `Keywords: ${keywords}.` : "",
    data.summary ? `Summary: ${data.summary}` : "",
    "Tone: professional, benefit-driven, conversion-focused. Target Amazon Brand Registry A+ modules.",
  ].filter(Boolean).join(" ");
}

export async function generateAplusModuleImages(data: {
  auditId: number;
  productName: string;
  brandName?: string | null;
  category?: string | null;
  content: EbcContent;
  imageUrls: string[];
  moduleIds: AplusModule["id"][];
  imageCustomPrompt?: string;
  promptReferenceImageUrls?: string[];
  quality?: "standard" | "hd";
  moduleConfigs?: Record<string, {
    imageCustomPrompt?: string;
    promptReferenceImageUrls?: string[];
    quality?: "standard" | "hd";
  }>;
  onModuleComplete?: (module: AplusModule, done: number, total: number) => void | Promise<void>;
}): Promise<AplusModule[]> {
  const dir = ensureAuditImageDir(data.auditId);
  const productDesc = `${data.productName}${data.category ? `, a ${data.category} product` : ""}`;
  const specs = await getRuntimeAplusModuleSpecs(data.moduleIds, data.category, data.brandName);
  const total = specs.length;
  const globalImageDirection = data.imageCustomPrompt?.trim();
  const graphicsProjectId = await findGraphicsProjectIdForAudit(data.auditId);
  const overviewUrls = await collectAuditOverviewImageUrls(
    data.auditId,
    [
      ...data.imageUrls,
      ...(data.promptReferenceImageUrls ?? []),
    ],
    graphicsProjectId,
  );
  const initialSourcePath = await resolvePrimaryAuditProductReference(
    data.auditId,
    overviewUrls,
    { graphicsProjectId },
  );
  if (!initialSourcePath) {
    throw new Error(
      "No product reference image found from listing overview. Import or upload product images before generating A+.",
    );
  }

  const limit = pLimit(MAX_CONCURRENT_APLUS_IMAGES);
  const progressLock = pLimit(1);
  let doneCount = 0;
  const errors: string[] = [];

  async function resolveModuleSourcePath(moduleConfig?: {
    promptReferenceImageUrls?: string[];
  }): Promise<string | null> {
    const liveOverview = await collectAuditOverviewImageUrls(
      data.auditId,
      [
        ...data.imageUrls,
        ...(moduleConfig?.promptReferenceImageUrls ?? []),
        ...(data.promptReferenceImageUrls ?? []),
      ],
      graphicsProjectId,
    );
    const resolved = await resolvePrimaryAuditProductReference(data.auditId, liveOverview, {
      graphicsProjectId,
    });
    if (!resolved) {
      throw new Error(
        "No product reference image from listing overview. Add Overview images, then regenerate A+.",
      );
    }
    return resolved;
  }

  const modules = await Promise.all(
    specs.map((spec) => limit(async (): Promise<AplusModule | null> => {
      const moduleConfig = data.moduleConfigs?.[spec.id];
      const sourcePath = await resolveModuleSourcePath(moduleConfig);

      const filename = `aplus_${spec.id}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.png`;
      const filePath = path.join(dir, filename);
      const imageUrl = urlPath(data.auditId, filename);
      const basePrompt = spec.buildPrompt(productDesc, data.content);
      const imageDirection = moduleConfig?.imageCustomPrompt?.trim() || globalImageDirection;
      const prompt = applyQualityToPrompt(
        imageDirection ? `${basePrompt} Additional creative direction: ${imageDirection}` : basePrompt,
        moduleConfig?.quality ?? data.quality,
      );
      const moduleQuality = moduleConfig?.quality ?? data.quality;

      try {
        const buffer = await generateModuleBuffer(spec, {
          auditId: data.auditId,
          productName: data.productName,
          category: data.category,
          content: data.content,
          imageUrls: data.imageUrls,
          sourcePath,
          prompt,
          quality: moduleQuality,
        });
        if (!buffer?.length) throw new Error("No image data returned");
        fs.writeFileSync(filePath, buffer);

        const { delivery } = aplusExportTargetsForSpec(spec.imageWidth, spec.imageHeight);
        const module = buildAplusModuleFromSpec(spec, data.auditId, data.content, imageUrl, undefined, delivery);
        await progressLock(async () => {
          doneCount += 1;
          await data.onModuleComplete?.(module, doneCount, total);
        });
        return module;
      } catch (err) {
        errors.push(`${spec.id}: ${err instanceof Error ? err.message : String(err)}`);
        return null;
      }
    })),
  );

  const successful = modules.filter((module): module is AplusModule => module !== null);
  if (successful.length === 0) {
    throw new Error(errors[0] ?? "A+ image generation failed");
  }

  return specs
    .map((spec) => successful.find((module) => module.id === spec.id))
    .filter((module): module is AplusModule => !!module);
}
