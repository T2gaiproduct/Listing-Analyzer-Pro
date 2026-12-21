import { eq } from "drizzle-orm";
import type { Audit, ImageRecord } from "@workspace/db";
import { db, auditsTable } from "@workspace/db";
import {
  collectAplusImages,
  collectGeneratedProductImages,
  collectListingPreviewAplusImages,
  collectListingPreviewExportImages,
} from "./listing-export-shared.js";
import {
  ensureDropboxExportUrlForSource,
  isDropboxExcelExportEnabled,
} from "./dropbox-export-images.js";
import { buildSignedPublishImageUrl } from "./marketplace-publish-image-token.js";
import { extractEmbeddedDataImageUrl, persistDataUrlAsAuditImage, repairCorruptedImageUrl } from "./image-storage.js";

export { extractEmbeddedDataImageUrl, repairCorruptedImageUrl } from "./image-storage.js";

export function isDataImageUrl(url: string): boolean {
  return extractEmbeddedDataImageUrl(url) !== null;
}

export function isProtectedAppImageUrl(url: string): boolean {
  return /\/api\/images\/(?:\d+|graphics\/\d+)\//i.test(url);
}

export function isPublicRemoteImageUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  if (trimmed.includes("data:image/")) return false;
  if (isProtectedAppImageUrl(trimmed)) return false;
  return true;
}

/** Reject malformed marketplace image URLs (e.g. base URL prefixed onto data:image). */
export function sanitizeMarketplacePublishImageUrl(url: string | null | undefined): string | null {
  const trimmed = url?.trim();
  if (!trimmed) return null;
  if (trimmed.includes("data:image/")) return null;
  if (/;base64,/i.test(trimmed)) return null;
  if (!/^https?:\/\//i.test(trimmed)) return null;
  return trimmed;
}

export function isSafeMarketplacePublishImageUrl(url: string | null | undefined): url is string {
  return sanitizeMarketplacePublishImageUrl(url) != null;
}

export function resolvePublishImageCandidate(opts: {
  auditId: number;
  sourceUrl: string;
  publicBaseUrl?: string;
  graphicsProjectId?: number | null;
  index: number;
  /** Use 90-day signed URLs for Amazon CSV/Excel export columns. */
  exportListing?: boolean;
}): string | null {
  let source = repairCorruptedImageUrl(opts.sourceUrl);
  if (!source) return null;

  const embeddedDataUrl = extractEmbeddedDataImageUrl(source);
  if (embeddedDataUrl) {
    const persisted = persistDataUrlAsAuditImage(opts.auditId, embeddedDataUrl, opts.index);
    if (!persisted) return null;
    source = persisted;
  }

  if (isPublicRemoteImageUrl(source)) {
    return sanitizeMarketplacePublishImageUrl(source);
  }

  if ((isProtectedAppImageUrl(source) || source.startsWith("/api/images/")) && opts.publicBaseUrl?.trim()) {
    const signed = buildSignedPublishImageUrl({
      publicBaseUrl: opts.publicBaseUrl,
      auditId: opts.auditId,
      sourceUrl: source,
      graphicsProjectId: opts.graphicsProjectId,
      exportListing: opts.exportListing,
    });
    return sanitizeMarketplacePublishImageUrl(signed);
  }

  return null;
}

export async function materializeAuditImagesForPublish(audit: Audit): Promise<Audit> {
  const imageUrls = [...((audit.imageUrls as string[] | null) ?? [])];
  const imageRecords = [...((audit.imageRecords as ImageRecord[] | null) ?? [])];
  let changed = false;

  const persistInlineImage = (url: string, index: number): string => {
    const repaired = repairCorruptedImageUrl(url);
    const embedded = extractEmbeddedDataImageUrl(repaired);
    if (!embedded) return repaired;
    const persisted = persistDataUrlAsAuditImage(audit.id, embedded, index);
    if (!persisted) return url;
    changed = true;
    return persisted;
  };

  const nextUrls = imageUrls.map((url, index) => persistInlineImage(url, index));

  const nextRecords = imageRecords.map((record, index) => {
    const currentUrl = record.currentUrl?.trim();
    if (!currentUrl) return record;
    const persisted = persistInlineImage(currentUrl, 100 + index);
    if (persisted === currentUrl) return record;
    return { ...record, currentUrl: persisted };
  });

  if (!changed) return audit;

  await db
    .update(auditsTable)
    .set({
      imageUrls: nextUrls,
      imageRecords: nextRecords,
      updatedAt: new Date(),
    })
    .where(eq(auditsTable.id, audit.id));

  return {
    ...audit,
    imageUrls: nextUrls,
    imageRecords: nextRecords,
  };
}

export function resolvePublishImageUrlsFromAudit(opts: {
  audit: Audit;
  graphicsImageRecords?: ImageRecord[];
  graphicsProjectId?: number | null;
  publicBaseUrl?: string;
  maxImages?: number;
  exportListing?: boolean;
}): string[] {
  const productImages = collectGeneratedProductImages(opts.audit, opts.graphicsImageRecords);
  const max = opts.maxImages ?? 9;
  const resolved: string[] = [];
  const seen = new Set<string>();

  for (const [index, img] of productImages.entries()) {
    if (resolved.length >= max) break;
    const url = resolvePublishImageCandidate({
      auditId: opts.audit.id,
      sourceUrl: img.url,
      publicBaseUrl: opts.publicBaseUrl,
      graphicsProjectId: opts.graphicsProjectId,
      index,
      exportListing: opts.exportListing,
    });
    const safe = sanitizeMarketplacePublishImageUrl(url);
    if (safe && !seen.has(safe)) {
      resolved.push(safe);
      seen.add(safe);
    }
  }

  return resolved;
}

function prepareExportSourceUrl(
  auditId: number,
  sourceUrl: string,
  index: number,
): string {
  let source = repairCorruptedImageUrl(sourceUrl);
  const embeddedDataUrl = extractEmbeddedDataImageUrl(source);
  if (embeddedDataUrl) {
    const persisted = persistDataUrlAsAuditImage(auditId, embeddedDataUrl, index);
    if (persisted) source = persisted;
  }
  return source;
}

/** Excel/CSV export image columns — Dropbox when configured, else signed publish URLs. */
export async function resolveListingExportImageUrlsFromAudit(opts: {
  audit: Audit;
  graphicsImageRecords?: ImageRecord[];
  graphicsProjectId?: number | null;
  publicBaseUrl?: string;
  maxImages?: number;
}): Promise<string[]> {
  if (!isDropboxExcelExportEnabled()) {
    return resolvePublishImageUrlsFromAudit({ ...opts, exportListing: true });
  }

  const productImages = collectGeneratedProductImages(opts.audit, opts.graphicsImageRecords);
  const max = opts.maxImages ?? 9;
  const resolved: string[] = [];
  const seen = new Set<string>();

  for (const [index, img] of productImages.entries()) {
    if (resolved.length >= max) break;
    const source = prepareExportSourceUrl(opts.audit.id, img.url, index);
    const url = await ensureDropboxExportUrlForSource({
      auditId: opts.audit.id,
      sourceUrl: source,
      graphicsProjectId: opts.graphicsProjectId ?? null,
      index,
    });
    if (!url) {
      throw new Error(
        `Could not upload listing image ${index + 1} to Dropbox. Check DROPBOX_REFRESH_TOKEN, DROPBOX_APP_KEY, DROPBOX_APP_SECRET, and scopes files.content.write and sharing.write.`,
      );
    }
    const safe = sanitizeMarketplacePublishImageUrl(url);
    if (safe && !seen.has(safe)) {
      resolved.push(safe);
      seen.add(safe);
    }
  }

  return resolved;
}

/**
 * Generated A+ module images for Excel/CSV export columns (after product images).
 * Uses Dropbox when configured, otherwise signed publish URLs.
 */
export async function resolveAplusExportImageUrlsFromAudit(opts: {
  audit: Audit;
  graphicsProjectId?: number | null;
  publicBaseUrl?: string;
  maxImages?: number;
}): Promise<Array<{ url: string; moduleId: string }>> {
  const aplusImages = collectAplusImages(opts.audit);
  const max = opts.maxImages ?? 9;
  const resolved: Array<{ url: string; moduleId: string }> = [];
  const seen = new Set<string>();

  for (const [index, img] of aplusImages.entries()) {
    if (resolved.length >= max) break;
    const source = prepareExportSourceUrl(opts.audit.id, img.url, 200 + index);
    let url: string | null = null;

    if (isDropboxExcelExportEnabled()) {
      url = await ensureDropboxExportUrlForSource({
        auditId: opts.audit.id,
        sourceUrl: source,
        graphicsProjectId: opts.graphicsProjectId ?? null,
        index: 200 + index,
      });
      if (!url) {
        throw new Error(
          `Could not upload A+ image (${img.moduleId}) to Dropbox. Check DROPBOX_REFRESH_TOKEN, DROPBOX_APP_KEY, DROPBOX_APP_SECRET, and scopes files.content.write and sharing.write.`,
        );
      }
    } else {
      url = resolvePublishImageCandidate({
        auditId: opts.audit.id,
        sourceUrl: source,
        publicBaseUrl: opts.publicBaseUrl,
        graphicsProjectId: opts.graphicsProjectId,
        index: 200 + index,
        exportListing: true,
      });
    }

    const safe = sanitizeMarketplacePublishImageUrl(url);
    if (safe && !seen.has(safe)) {
      resolved.push({ url: safe, moduleId: img.moduleId });
      seen.add(safe);
    }
  }

  return resolved;
}

async function resolveSourceImageExportUrl(opts: {
  auditId: number;
  sourceUrl: string;
  graphicsProjectId?: number | null;
  publicBaseUrl?: string;
  index: number;
  label: string;
}): Promise<string | null> {
  const source = prepareExportSourceUrl(opts.auditId, opts.sourceUrl, opts.index);
  let url: string | null = null;
  if (isDropboxExcelExportEnabled()) {
    url = await ensureDropboxExportUrlForSource({
      auditId: opts.auditId,
      sourceUrl: source,
      graphicsProjectId: opts.graphicsProjectId ?? null,
      index: opts.index,
    });
    if (!url) {
      throw new Error(
        `Could not upload ${opts.label} to Dropbox. Check DROPBOX_REFRESH_TOKEN, DROPBOX_APP_KEY, DROPBOX_APP_SECRET, and scopes files.content.write and sharing.write.`,
      );
    }
  } else {
    url = resolvePublishImageCandidate({
      auditId: opts.auditId,
      sourceUrl: source,
      publicBaseUrl: opts.publicBaseUrl,
      graphicsProjectId: opts.graphicsProjectId,
      index: opts.index,
      exportListing: true,
    });
  }
  return sanitizeMarketplacePublishImageUrl(url);
}

/**
 * Image Order for the multi-marketplace workbook: only images Listing Preview shows
 * (generated gallery, then A+ modules), in preview order.
 */
export async function resolveListingPreviewExportImageUrlsFromAudit(opts: {
  audit: Audit;
  graphicsImageRecords?: ImageRecord[];
  graphicsProjectId?: number | null;
  publicBaseUrl?: string;
  maxImages?: number;
}): Promise<{
  productImages: { url: string; type: string }[];
  aplusImages: { url: string; moduleId: string }[];
  productUrls: string[];
  aplusUrls: Array<{ url: string; moduleId: string }>;
  allUrls: string[];
}> {
  const max = opts.maxImages ?? 6;
  const previewProductImages = collectListingPreviewExportImages(opts.audit, opts.graphicsImageRecords);
  const previewAplusImages = collectListingPreviewAplusImages(opts.audit);
  const productImages: { url: string; type: string }[] = [];
  const aplusImages: { url: string; moduleId: string }[] = [];
  const productUrls: string[] = [];
  const aplusUrls: Array<{ url: string; moduleId: string }> = [];
  const seen = new Set<string>();

  for (const [index, img] of previewProductImages.entries()) {
    if (productUrls.length + aplusUrls.length >= max) break;
    const url = await resolveSourceImageExportUrl({
      auditId: opts.audit.id,
      sourceUrl: img.url,
      graphicsProjectId: opts.graphicsProjectId,
      publicBaseUrl: opts.publicBaseUrl,
      index,
      label: `listing image ${index + 1}`,
    });
    if (url && !seen.has(url)) {
      productUrls.push(url);
      productImages.push(img);
      seen.add(url);
    }
  }

  for (const [index, img] of previewAplusImages.entries()) {
    if (productUrls.length + aplusUrls.length >= max) break;
    const url = await resolveSourceImageExportUrl({
      auditId: opts.audit.id,
      sourceUrl: img.url,
      graphicsProjectId: opts.graphicsProjectId,
      publicBaseUrl: opts.publicBaseUrl,
      index: 200 + index,
      label: `A+ image (${img.moduleId})`,
    });
    if (url && !seen.has(url)) {
      aplusUrls.push({ url, moduleId: img.moduleId });
      aplusImages.push(img);
      seen.add(url);
    }
  }

  return {
    productImages,
    aplusImages,
    productUrls,
    aplusUrls,
    allUrls: [...productUrls, ...aplusUrls.map((a) => a.url)].slice(0, max),
  };
}

/** Product graphics first, then A+ modules — for Image Order / flat-file image URL columns. */
export async function resolveListingAndAplusExportImageUrlsFromAudit(opts: {
  audit: Audit;
  graphicsImageRecords?: ImageRecord[];
  graphicsProjectId?: number | null;
  publicBaseUrl?: string;
  maxImages?: number;
}): Promise<{
  productUrls: string[];
  aplusUrls: Array<{ url: string; moduleId: string }>;
  allUrls: string[];
}> {
  const max = opts.maxImages ?? 9;
  const productUrls = await resolveListingExportImageUrlsFromAudit({
    ...opts,
    maxImages: max,
  });
  const remaining = Math.max(0, max - productUrls.length);
  const aplusUrls = remaining > 0
    ? await resolveAplusExportImageUrlsFromAudit({
      audit: opts.audit,
      graphicsProjectId: opts.graphicsProjectId,
      publicBaseUrl: opts.publicBaseUrl,
      maxImages: remaining,
    })
    : [];

  const seen = new Set(productUrls);
  const uniqueAplus = aplusUrls.filter((a) => {
    if (seen.has(a.url)) return false;
    seen.add(a.url);
    return true;
  });

  return {
    productUrls,
    aplusUrls: uniqueAplus,
    allUrls: [...productUrls, ...uniqueAplus.map((a) => a.url)].slice(0, max),
  };
}
