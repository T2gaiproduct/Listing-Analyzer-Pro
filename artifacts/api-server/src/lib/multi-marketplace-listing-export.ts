import ExcelJS from "exceljs";
import type {
  Audit,
  AuditContentVariantGenerated,
  GeneratedContent,
  ImageRecord,
  ReferenceIntelligenceRow,
  SellerProductDetail,
} from "@workspace/db";
import { buildSourceListingSnapshot } from "./source-listing-content.js";
import {
  defaultFieldSourcesAi,
  mergeListingContentByFieldSources,
  resolveAiSnapshot,
} from "./listing-content-field-merge.js";
import {
  htmlForListingExport,
  slugify,
  stripHtml,
} from "./listing-export-shared.js";
import { resolveListingPreviewExportImageUrlsFromAudit } from "./materialize-audit-images-for-publish.js";
import {
  isSyntheticScratchGeneratedContent,
  isSyntheticScratchListingBullet,
  scratchListingIdentityFromAudit,
} from "./scratch-listing-synthetic.js";

const MARKETPLACE_SHEET_NAMES: Record<string, string> = {
  amazon: "amazon_3p",
  walmart: "wallmart",
};

const MARKETPLACE_CONTENT_BASE_HEADERS = [
  "Title",
  "Bullet 1",
  "Bullet 2",
  "Bullet 3",
  "Bullet 4",
  "Bullet 5",
  "Keywords",
  "Description",
] as const;

export type ContentMarketplaceMeta = {
  id: number;
  slug: string;
  name: string;
  sortOrder: number;
};

function excelSheetName(slug: string): string {
  const key = slug.trim().toLowerCase();
  const base = MARKETPLACE_SHEET_NAMES[key] ?? key.replace(/[^a-z0-9_]/gi, "_");
  return base.slice(0, 31);
}

function folderSlug(audit: Audit, sku: string): string {
  const raw = audit.productName?.trim() || audit.title?.trim() || sku;
  return slugify(raw).replace(/-/g, "_") || `product_${audit.id}`;
}

function variantToExportContent(
  variant: AuditContentVariantGenerated,
  sourceListing: GeneratedContent,
): GeneratedContent {
  const ai = resolveAiSnapshot(variant);
  const fieldSources = variant.fieldSources ?? defaultFieldSourcesAi();
  return mergeListingContentByFieldSources(sourceListing, ai, fieldSources);
}

/** Same copy Listing Preview shows: drop empty and scratch-placeholder bullets/keywords. */
function listingPreviewExportContent(
  content: GeneratedContent,
  audit: Audit,
): GeneratedContent | null {
  const identity = scratchListingIdentityFromAudit(audit);
  if (isSyntheticScratchGeneratedContent(content, identity)) return null;
  const bulletPoints = (content.bulletPoints ?? [])
    .map((bullet) => bullet?.trim() ?? "")
    .filter((bullet) => bullet && !isSyntheticScratchListingBullet(bullet));
  const keywords = (content.keywords ?? []).map((keyword) => keyword?.trim() ?? "").filter(Boolean);
  const title = content.title?.trim() ?? "";
  const htmlDescription = content.htmlDescription?.trim() ?? "";
  if (!title && bulletPoints.length === 0 && !htmlDescription) return null;
  return {
    title,
    bulletPoints,
    keywords,
    htmlDescription,
    attributes: content.attributes,
  };
}

function hasListingCopy(content: GeneratedContent): boolean {
  return Boolean(
    content.title?.trim()
    || content.bulletPoints?.some((b) => b?.trim())
    || content.keywords?.some((k) => k?.trim())
    || content.htmlDescription?.trim()
    || (content.attributes?.length ?? 0) > 0,
  );
}

/** Strip research phrasing the same way Listing Preview does. */
function sanitizeReferenceNotesForListingPreview(notes: string): string {
  let text = notes.trim();
  if (!text) return text;

  const leadIns = [
    /^(the\s+)?references?\s+suggest(s)?\s+(that\s+)?/i,
    /^(the\s+)?references?\s+indicate(s)?\s+(that\s+)?/i,
    /^(the\s+)?references?\s+point(s)?\s+to\s+(the\s+fact\s+that\s+)?/i,
    /^(the\s+)?reference\s+suggest(s)?\s+(that\s+)?/i,
    /^(the\s+)?reference\s+indicates?\s+(that\s+)?/i,
    /^(the\s+)?reference\s+points?\s+to\s+/i,
    /^references?\s+(commonly|often|typically)\s+/i,
  ];

  for (const pattern of leadIns) {
    if (pattern.test(text)) {
      text = text.replace(pattern, "");
      break;
    }
  }

  const cleaned = text.trim();
  if (cleaned.length > 0) {
    return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  }
  return notes.trim();
}

/** Keep first occurrence of each attribute name (case-insensitive). */
export function dedupeAttributeRows(
  rows: Array<{ attribute: string; value: string }>,
): Array<{ attribute: string; value: string }> {
  const seen = new Set<string>();
  const out: Array<{ attribute: string; value: string }> = [];
  for (const row of rows) {
    const name = row.attribute?.trim() ?? "";
    const dedupeKey = name ? name.toLowerCase() : "__unnamed_attribute__";
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push({
      attribute: name,
      value: row.value?.trim() ?? "",
    });
  }
  return out;
}

/**
 * Specs & Features for Excel: unique attribute names only.
 * Same merge as listing preview — generated attrs first (win on conflict), then
 * remaining upload productDetails / research rows so nothing unique is dropped.
 */
export function collectUniqueSpecificationAttributes(opts: {
  generatedAttributes?: Array<{ attribute: string; value: string }> | null;
  productDetails?: SellerProductDetail[] | null;
  intelligence?: ReferenceIntelligenceRow[] | null;
}): Array<{ attribute: string; value: string }> {
  const fromGenerated = (opts.generatedAttributes ?? [])
    .map((row) => ({
      attribute: row.attribute?.trim() ?? "",
      value: row.value?.trim() ?? "",
    }))
    .filter((row) => row.attribute && row.value);

  const sellerByKey = new Map<string, { attribute: string; value: string }>();
  for (const row of opts.productDetails ?? []) {
    const attribute = row.attribute?.trim() ?? "";
    const value = row.value?.trim() ?? "";
    if (!attribute || !value) continue;
    sellerByKey.set(attribute.toLowerCase(), { attribute, value });
  }

  const fromResearch: Array<{ attribute: string; value: string }> = [];
  const researchSeen = new Set<string>();
  for (const row of opts.intelligence ?? []) {
    const attribute = row.attribute?.trim() ?? "";
    if (!attribute) continue;
    const key = attribute.toLowerCase();
    researchSeen.add(key);
    const seller = sellerByKey.get(key);
    const raw = (seller?.value ?? row.referencePatternNotes?.trim() ?? "").trim();
    const value = seller ? raw : sanitizeReferenceNotesForListingPreview(raw);
    if (!value) continue;
    fromResearch.push({ attribute: seller?.attribute ?? attribute, value });
  }
  for (const { attribute, value } of sellerByKey.values()) {
    const key = attribute.toLowerCase();
    if (researchSeen.has(key)) continue;
    researchSeen.add(key);
    fromResearch.push({ attribute, value });
  }

  if (fromGenerated.length === 0) {
    return dedupeAttributeRows(fromResearch);
  }

  const byKey = new Map<string, { attribute: string; value: string }>();
  for (const row of fromResearch) {
    byKey.set(row.attribute.toLowerCase(), row);
  }
  for (const row of fromGenerated) {
    byKey.set(row.attribute.toLowerCase(), row);
  }
  const generatedKeys = fromGenerated.map((r) => r.attribute.toLowerCase());
  const extraKeys = fromResearch
    .map((r) => r.attribute.toLowerCase())
    .filter((k) => !generatedKeys.includes(k));

  return dedupeAttributeRows([
    ...generatedKeys.map((k) => byKey.get(k)!),
    ...extraKeys.map((k) => byKey.get(k)!),
  ]);
}

export type MarketplaceSheetAttributeSources = {
  productDetails?: SellerProductDetail[] | null;
  intelligence?: ReferenceIntelligenceRow[] | null;
};

/** One Excel column per unique Specs attribute (header = attribute name, cell = value). */
export function buildMarketplaceSheetRow(
  content: GeneratedContent,
  attributeSources?: MarketplaceSheetAttributeSources,
): {
  headers: string[];
  values: string[];
} {
  const bullets = [...(content.bulletPoints ?? [])];
  while (bullets.length < 5) bullets.push("");
  const keywords = (content.keywords ?? []).filter(Boolean).join(", ");
  const description = stripHtml(
    htmlForListingExport(content.htmlDescription?.trim() ?? "", 8000),
  );
  const attrRows = collectUniqueSpecificationAttributes({
    generatedAttributes: content.attributes,
    productDetails: attributeSources?.productDetails,
    intelligence: attributeSources?.intelligence,
  });
  const attributeHeaders = attrRows.map((row, index) => {
    const name = row.attribute?.trim();
    return name || `Attribute ${index + 1}`;
  });
  const attributeValues = attrRows.map((row) => row.value?.trim() ?? "");

  const headers = [...MARKETPLACE_CONTENT_BASE_HEADERS, ...attributeHeaders];
  const values = [
    content.title?.trim() ?? "",
    ...bullets.slice(0, 5).map((b) => b?.trim() ?? ""),
    keywords,
    description,
    ...attributeValues,
  ];

  return { headers, values };
}

function marketplaceColumnWidth(header: string): number {
  if (header === "Description") return 56;
  return Math.min(44, Math.max(12, header.length + 6));
}

function applyUrlHyperlink(cell: ExcelJS.Cell, url: string): void {
  if (!url.startsWith("http://") && !url.startsWith("https://")) return;
  cell.value = { text: url, hyperlink: url };
  cell.font = { color: { argb: "FF0563C1" }, underline: true };
}

function boldHeaderRow(sheet: ExcelJS.Worksheet): void {
  sheet.getRow(1).font = { bold: true };
}

export function buildMultiMarketplaceExportFilename(audit: Audit): string {
  const base = slugify(audit.productName?.trim() || audit.title?.trim() || `audit-${audit.id}`);
  return `multi-marketplace-${base || audit.id}.xlsx`;
}

export async function buildMultiMarketplaceExcelBuffer(opts: {
  audit: Audit;
  variants: Array<{ contentMarketplaceId: number; generatedContent: AuditContentVariantGenerated }>;
  marketplaces: ContentMarketplaceMeta[];
  graphicsImageRecords?: ImageRecord[];
  graphicsProjectId?: number | null;
  publicBaseUrl?: string;
}): Promise<Buffer> {
  const { audit, variants, marketplaces } = opts;
  const sourceListing = (audit.sourceListingContent as GeneratedContent | null)
    ?? buildSourceListingSnapshot(audit);
  const attributeSources: MarketplaceSheetAttributeSources = {
    productDetails: audit.referenceResearch?.productDetails ?? null,
    intelligence: audit.referenceResearch?.intelligence ?? null,
  };

  const marketplaceById = new Map(marketplaces.map((m) => [m.id, m]));

  const sheets: Array<{ slug: string; name: string; content: GeneratedContent }> = [];

  for (const row of variants) {
    const meta = marketplaceById.get(row.contentMarketplaceId);
    if (!meta) continue;
    const merged = variantToExportContent(row.generatedContent, sourceListing);
    const content = listingPreviewExportContent(merged, audit);
    if (!content || !hasListingCopy(content)) continue;
    sheets.push({ slug: meta.slug, name: meta.name, content });
  }

  if (sheets.length === 0 && audit.generatedContent && audit.contentMarketplaceId != null) {
    const meta = marketplaceById.get(audit.contentMarketplaceId);
    const legacy = listingPreviewExportContent(audit.generatedContent as GeneratedContent, audit);
    if (meta && legacy && hasListingCopy(legacy)) {
      sheets.push({ slug: meta.slug, name: meta.name, content: legacy });
    }
  }

  if (sheets.length === 0) {
    throw new Error("No marketplace content to export. Generate and save optimized copy for at least one marketplace tab first.");
  }

  const sortOrderBySlug = new Map(marketplaces.map((m) => [m.slug.toLowerCase(), m.sortOrder]));
  sheets.sort(
    (a, b) => (sortOrderBySlug.get(a.slug.toLowerCase()) ?? 999)
      - (sortOrderBySlug.get(b.slug.toLowerCase()) ?? 999),
  );

  const sku = `SL-${audit.id}`;
  const folder = folderSlug(audit, sku);
  const {
    productImages: generatedProductImages,
    aplusImages: aplusModules,
    allUrls: publishUrls,
  } = await resolveListingPreviewExportImageUrlsFromAudit({
    audit,
    graphicsImageRecords: opts.graphicsImageRecords,
    graphicsProjectId: opts.graphicsProjectId ?? null,
    publicBaseUrl: opts.publicBaseUrl,
    maxImages: 6,
  });

  const imageNotes: string[] = [
    ...generatedProductImages.map((img, index) => `${index + 1}. (${img.type})`),
    ...aplusModules.map((img, index) => `${generatedProductImages.length + index + 1}. (aplus:${img.moduleId})`),
  ].slice(0, 6);

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Ecommerce Guru";

  const productsSheet = workbook.addWorksheet("Products");
  productsSheet.addRow(["Folder", "SKU", "Product name", "Brand", "Category", "ASIN"]);
  productsSheet.addRow([
    folder,
    sku,
    audit.productName?.trim() || audit.title?.trim() || "",
    audit.brandName?.trim() ?? "",
    audit.category?.trim() ?? "",
    audit.asin?.trim() ?? "",
  ]);
  boldHeaderRow(productsSheet);
  productsSheet.columns = [
    { width: 22 },
    { width: 14 },
    { width: 36 },
    { width: 18 },
    { width: 22 },
    { width: 16 },
  ];

  const imageSheet = workbook.addWorksheet("Image Order");
  imageSheet.addRow([
    "Folder",
    "Image 1",
    "Image 2",
    "Image 3",
    "Image 4",
    "Image 5",
    "Image 6",
    "Image notes",
  ]);
  const imageRow = imageSheet.addRow([
    folder,
    "",
    "",
    "",
    "",
    "",
    "",
    imageNotes.join("\n"),
  ]);
  for (let i = 0; i < 6; i++) {
    const url = publishUrls[i];
    if (!url) continue;
    applyUrlHyperlink(imageRow.getCell(i + 2), url);
  }
  imageRow.getCell(8).alignment = { wrapText: true, vertical: "top" };
  boldHeaderRow(imageSheet);
  imageSheet.getColumn(8).width = 42;
  for (let c = 2; c <= 7; c++) imageSheet.getColumn(c).width = 28;
  imageSheet.getColumn(1).width = 22;

  for (const sheet of sheets) {
    const ws = workbook.addWorksheet(excelSheetName(sheet.slug));
    const { headers, values } = buildMarketplaceSheetRow(sheet.content, attributeSources);
    ws.addRow(headers);
    ws.addRow(values);
    boldHeaderRow(ws);
    ws.columns = headers.map((header) => ({ width: marketplaceColumnWidth(header) }));
    const descCol = headers.indexOf("Description") + 1;
    if (descCol > 0) {
      ws.getRow(2).getCell(descCol).alignment = { wrapText: true, vertical: "top" };
    }
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}
