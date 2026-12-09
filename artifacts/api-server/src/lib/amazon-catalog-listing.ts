import type { FetchedListing, FetchedListingAttribute } from "./amazon-fetcher.js";
import {
  cleanAmazonListingLine,
  isDescriptionDuplicatingBullets,
  isDescriptionDuplicatingTitle,
  normalizeAmazonAttributes,
  normalizeAmazonBulletPoints,
  normalizeAmazonDescription,
} from "./listing-text-normalize.js";
import { getCatalogItemByAsin } from "./amazon-sp-api.js";
import type { ResolvedAmazonConnection } from "./resolve-amazon-settings.js";
import { resolveAmazonMarketplaceCodeFromProductUrl } from "./amazon-marketplaces.js";
import { resolveMarketplaceCodeFromSpId } from "./amazon-sp-settings.js";

type CatalogAttributeEntry = Record<string, unknown>;

function humanizeCatalogAttributeKey(key: string): string {
  const stripped = key.replace(/^\d+$/, "").trim();
  const base = stripped
    .replace(/_/g, " ")
    .replace(/\b(bullet point)(\d+)\b/i, "Bullet point $2")
    .trim();
  if (!base) return key;
  return base.replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatDimensionObject(obj: Record<string, unknown>): string | null {
  const parts: string[] = [];
  for (const [dimKey, dimVal] of Object.entries(obj)) {
    if (dimVal && typeof dimVal === "object" && "value" in (dimVal as object)) {
      const unit = (dimVal as { unit?: string }).unit ?? "";
      const value = (dimVal as { value?: number | string }).value;
      if (value != null && String(value).trim()) {
        parts.push(`${dimKey.replace(/_/g, " ")}: ${value}${unit ? ` ${unit}` : ""}`);
      }
    }
  }
  return parts.length ? parts.join(", ") : null;
}

function extractCatalogEntryText(entry: unknown): string | null {
  if (entry == null) return null;
  if (typeof entry === "string" || typeof entry === "number" || typeof entry === "boolean") {
    const text = cleanAmazonListingLine(String(entry), 500);
    return text || null;
  }
  if (typeof entry !== "object") return null;

  const obj = entry as CatalogAttributeEntry;
  if (typeof obj.value === "string" || typeof obj.value === "number") {
    const text = cleanAmazonListingLine(String(obj.value), 500);
    return text || null;
  }
  if (Array.isArray(obj.value)) {
    const joined = obj.value
      .map((v) => extractCatalogEntryText(v))
      .filter(Boolean)
      .join(", ");
    return joined ? cleanAmazonListingLine(joined, 500) : null;
  }

  const dimensionText = formatDimensionObject(obj);
  if (dimensionText) return cleanAmazonListingLine(dimensionText, 500);

  if (typeof obj.media_location === "string") {
    return cleanAmazonListingLine(obj.media_location, 500);
  }

  return null;
}

export function catalogAttributesToRows(
  attributes: Record<string, unknown> | undefined | null,
): FetchedListingAttribute[] {
  if (!attributes || typeof attributes !== "object") return [];

  const rows: FetchedListingAttribute[] = [];
  const push = (attribute: string, value: string) => {
    const a = cleanAmazonListingLine(attribute, 120);
    const v = cleanAmazonListingLine(value, 500);
    if (!a || !v) return;
    rows.push({ attribute: a, value: v });
  };

  for (const [key, rawEntries] of Object.entries(attributes)) {
    if (!Array.isArray(rawEntries)) continue;
    const values: string[] = [];
    for (const entry of rawEntries) {
      const text = extractCatalogEntryText(entry);
      if (text) values.push(text);
    }
    if (!values.length) continue;

    const label = humanizeCatalogAttributeKey(key);
    if (/^bullet point/i.test(label)) continue;
    push(label, [...new Set(values)].join("; "));
  }

  return normalizeAmazonAttributes(rows);
}

function extractBulletsFromCatalogAttributes(
  attributes: Record<string, unknown> | undefined | null,
): string[] {
  if (!attributes) return [];
  const bullets: string[] = [];
  for (const [key, rawEntries] of Object.entries(attributes)) {
    if (!/^bullet_point/i.test(key)) continue;
    if (!Array.isArray(rawEntries)) continue;
    for (const entry of rawEntries) {
      const text = extractCatalogEntryText(entry);
      if (text) bullets.push(text);
    }
  }
  return normalizeAmazonBulletPoints(bullets);
}

function extractImagesFromCatalogPayload(payload: {
  images?: Array<{
    images?: Array<{
      link?: string;
      variant?: string;
      height?: number;
      width?: number;
    }>;
  }>;
}): string[] {
  type CatalogImg = {
    link: string;
    variant: string;
    height: number;
    width: number;
  };
  const collected: CatalogImg[] = [];
  const seen = new Set<string>();
  for (const group of payload.images ?? []) {
    for (const img of group.images ?? []) {
      const link = img.link?.trim();
      if (!link || !link.startsWith("http") || seen.has(link)) continue;
      const variant = (img.variant || "").toUpperCase();
      // Product stills only — skip video / swatch chrome from catalog.
      if (/VIDEO|SWATCH/i.test(variant)) continue;
      if (/\.(mp4|m3u8|webm|mov)(?:\?|$)/i.test(link)) continue;
      seen.add(link);
      collected.push({
        link,
        variant,
        height: typeof img.height === "number" ? img.height : 0,
        width: typeof img.width === "number" ? img.width : 0,
      });
    }
  }
  collected.sort((a, b) => {
    const variantScore = (v: string) => (v === "MAIN" ? 3 : v.startsWith("PT") ? 2 : 1);
    const byVariant = variantScore(b.variant) - variantScore(a.variant);
    if (byVariant !== 0) return byVariant;
    return (b.height * b.width) - (a.height * a.width);
  });
  return collected.map((img) => img.link).slice(0, 15);
}

function pickSummaryForMarketplace(
  summaries: Array<Record<string, unknown>> | undefined,
  marketplaceCode: string,
): Record<string, unknown> | null {
  if (!summaries?.length) return null;
  const code = marketplaceCode.toUpperCase();
  const match = summaries.find((s) => {
    const spId = typeof s.marketplaceId === "string" ? s.marketplaceId : "";
    return resolveMarketplaceCodeFromSpId(spId) === code;
  });
  return match ?? summaries[0] ?? null;
}

function mergeAttributeRows(
  primary: FetchedListingAttribute[],
  secondary: FetchedListingAttribute[],
): FetchedListingAttribute[] {
  if (!primary.length) return secondary;
  if (!secondary.length) return primary;
  const seen = new Set(primary.map((r) => r.attribute.toLowerCase()));
  const merged = [...primary];
  for (const row of secondary) {
    const key = row.attribute.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(row);
  }
  return normalizeAmazonAttributes(merged);
}

function descriptionFromCatalogAttributes(
  attributes: Record<string, unknown> | undefined | null,
): string | null {
  const descFromAttrs = attributes?.product_description;
  if (!Array.isArray(descFromAttrs)) return null;
  const parts = descFromAttrs
    .map((e) => extractCatalogEntryText(e))
    .filter(Boolean) as string[];
  return normalizeAmazonDescription(parts.join("\n\n"));
}

function categoryFromCatalogSummary(summary: Record<string, unknown> | null): string | null {
  const browse = summary?.browseClassification;
  if (browse && typeof browse === "object") {
    const display = (browse as { displayName?: unknown }).displayName;
    if (typeof display === "string" && display.trim()) {
      return cleanAmazonListingLine(display, 120);
    }
  }
  const brand = summary?.brandName;
  if (typeof brand === "string" && brand.trim()) {
    return cleanAmazonListingLine(brand, 120);
  }
  return null;
}

/**
 * Build a full listing from SP-API Catalog Items only (no HTML scrape).
 * Used when Amazon CAPTCHA blocks cloud scrapes but the workspace is connected.
 */
export async function fetchAmazonListingFromCatalog(opts: {
  asin: string;
  marketplaceCode: string;
  connection: ResolvedAmazonConnection;
}): Promise<FetchedListing | null> {
  const asin = opts.asin.trim().toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(asin)) return null;

  let catalogPayload: Awaited<ReturnType<typeof getCatalogItemByAsin>>;
  try {
    catalogPayload = await getCatalogItemByAsin({
      settings: opts.connection.settings,
      refreshToken: opts.connection.refreshToken,
      asin,
      marketplaceCode: opts.marketplaceCode,
    });
  } catch {
    return null;
  }

  const summary = pickSummaryForMarketplace(
    catalogPayload.summaries as Array<Record<string, unknown>> | undefined,
    opts.marketplaceCode,
  );
  const title = typeof summary?.itemName === "string"
    ? cleanAmazonListingLine(summary.itemName, 500)
    : "";
  if (!title) return null;

  const bulletPoints = extractBulletsFromCatalogAttributes(catalogPayload.attributes);
  const imageUrls = extractImagesFromCatalogPayload(catalogPayload);
  const attributes = catalogAttributesToRows(catalogPayload.attributes);
  // Keep catalog description independent of bullet_point attributes (avoid Content duplication).
  let description = descriptionFromCatalogAttributes(catalogPayload.attributes);
  if (
    isDescriptionDuplicatingBullets(description, bulletPoints)
    || isDescriptionDuplicatingTitle(description, title)
  ) {
    description = null;
  }
  const productName = title.split(",")[0]?.trim() || title.slice(0, 60);

  return {
    productName: cleanAmazonListingLine(productName, 120) || productName,
    asin,
    category: categoryFromCatalogSummary(summary),
    title,
    bulletPoints,
    imageUrls,
    targetKeywords: [],
    description,
    price: null,
    rating: null,
    attributes,
  };
}

export async function enrichAmazonListingFromCatalog(opts: {
  listing: FetchedListing;
  marketplaceCode: string;
  connection: ResolvedAmazonConnection;
}): Promise<FetchedListing & { attributesSource?: "sp_api_catalog" | "scrape" | "mixed" }> {
  const asin = opts.listing.asin?.trim().toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(asin)) return opts.listing;

  let catalogPayload: Awaited<ReturnType<typeof getCatalogItemByAsin>>;
  try {
    catalogPayload = await getCatalogItemByAsin({
      settings: opts.connection.settings,
      refreshToken: opts.connection.refreshToken,
      asin,
      marketplaceCode: opts.marketplaceCode,
    });
  } catch {
    return opts.listing;
  }

  const catalogAttrs = catalogAttributesToRows(catalogPayload.attributes);
  const scrapeAttrs = opts.listing.attributes ?? [];
  const mergedAttrs = mergeAttributeRows(catalogAttrs, scrapeAttrs);

  const summary = pickSummaryForMarketplace(
    catalogPayload.summaries as Array<Record<string, unknown>> | undefined,
    opts.marketplaceCode,
  );

  let title = opts.listing.title;
  if (typeof summary?.itemName === "string") {
    const catalogTitle = cleanAmazonListingLine(summary.itemName, 1000);
    if (catalogTitle && (!title?.trim() || catalogTitle.length > title.length + 10)) {
      title = catalogTitle;
    }
  }

  let bulletPoints = opts.listing.bulletPoints ?? [];
  const catalogBullets = extractBulletsFromCatalogAttributes(catalogPayload.attributes);
  if (catalogBullets.length > bulletPoints.length) {
    bulletPoints = normalizeAmazonBulletPoints([...bulletPoints, ...catalogBullets]);
  }

  let imageUrls = opts.listing.imageUrls ?? [];
  const catalogImages = extractImagesFromCatalogPayload(catalogPayload);
  // Prefer catalog gallery when scrape returned none or a thin gallery.
  if (catalogImages.length > imageUrls.length) {
    imageUrls = catalogImages;
  }

  let description = opts.listing.description;
  const catalogDescription = descriptionFromCatalogAttributes(catalogPayload.attributes);
  if (
    catalogDescription
    && (
      !description
      || description.length + 40 < catalogDescription.length
      || /^Amazon\./i.test(description)
    )
  ) {
    description = catalogDescription;
  }

  const attributesSource: "sp_api_catalog" | "scrape" | "mixed" =
    catalogAttrs.length === 0
      ? "scrape"
      : scrapeAttrs.length === 0
        ? "sp_api_catalog"
        : "mixed";

  const mergedTitle = title || opts.listing.title;
  const mergedDescription = description ?? opts.listing.description;
  return {
    ...opts.listing,
    title: mergedTitle,
    bulletPoints,
    imageUrls,
    description: (
      isDescriptionDuplicatingBullets(mergedDescription, bulletPoints)
      || isDescriptionDuplicatingTitle(mergedDescription, mergedTitle)
    )
      ? null
      : mergedDescription,
    attributes: mergedAttrs,
    attributesSource: catalogAttrs.length > 0 ? attributesSource : undefined,
  };
}

export function resolveMarketplaceCodeForAmazonListing(input: {
  url?: string;
  connection?: ResolvedAmazonConnection | null;
}): string {
  if (input.url?.trim()) {
    return resolveAmazonMarketplaceCodeFromProductUrl(input.url);
  }
  const sellerDefault = input.connection?.marketplaceIds?.[0];
  if (sellerDefault) {
    return resolveMarketplaceCodeFromSpId(sellerDefault);
  }
  const settingsDefault = input.connection?.settings.defaultMarketplace?.trim().toUpperCase();
  if (settingsDefault) return settingsDefault;
  return "US";
}
