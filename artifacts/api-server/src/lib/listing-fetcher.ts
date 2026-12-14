import * as cheerio from "cheerio";
import type { Request } from "express";
import {
  extractAsinFromUrl,
  fetchListingByAsin,
  fetchListingByUrl,
  scrapeAmazonProductDescription,
  type FetchedListing,
  type FetchedListingAttribute,
} from "./amazon-fetcher";
import {
  enrichAmazonListingFromCatalog,
  fetchAmazonListingFromCatalog,
  resolveMarketplaceCodeForAmazonListing,
} from "./amazon-catalog-listing.js";
import { resolveAmazonConnectionForWorkspace } from "./resolve-amazon-settings.js";
import {
  isDescriptionDuplicatingBullets,
  isDescriptionDuplicatingTitle,
  isJunkAmazonDescription,
} from "./listing-text-normalize.js";

export type { FetchedListing, FetchedListingAttribute };
import { normalizeShopifyTags } from "./shopify-product-sync.js";
import {
  extractKeywordsFromListing,
  resolveTargetKeywordsForListing,
} from "./listing-keyword-suggester.js";
import {
  ebayEnvironmentFromListingUrl,
  tryFetchEbayListingViaBrowseApi,
} from "./ebay-browse-client.js";
import { parseEbayItemIdFromListingUrl } from "./ebay-import-utils.js";
import { resolveEbayAccessToken } from "./ebay-inventory-client.js";
import { fetchEbayTradingItemDetails } from "./ebay-trading-client.js";
import {
  fetchWalmartItemByItemId,
  parseWalmartItemIdFromListingUrl,
  resolveWalmartAccessToken,
} from "./walmart-items-client.js";


export type ListingPlatform =
  | "amazon"
  | "shopify"
  | "woocommerce"
  | "walmart"
  | "ebay"
  | "etsy"
  | "generic";

const FETCH_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  "Cache-Control": "no-cache",
  "Upgrade-Insecure-Requests": "1",
  "Sec-Fetch-Dest": "document",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Site": "none",
  "Sec-Fetch-User": "?1",
  "sec-ch-ua": '"Chromium";v="124", "Google Chrome";v="124", "Not-A.Brand";v="99"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"Windows"',
};

function normalizeInputUrl(raw: string): string {
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

export function detectListingPlatform(url: string): ListingPlatform {
  let host = "";
  let path = "";
  try {
    const parsed = new URL(url);
    host = parsed.hostname.toLowerCase();
    path = parsed.pathname.toLowerCase();
  } catch {
    return "generic";
  }

  if (host.includes("amazon.")) return "amazon";
  if (host.includes("walmart.")) return "walmart";
  if (host.includes("ebay.")) return "ebay";
  if (host.includes("etsy.com")) return "etsy";
  if (host.includes("myshopify.com") || host.includes("shopify.com")) return "shopify";
  // Shopify product permalinks use /products/; WooCommerce uses /product/ (singular).
  if (path.includes("/products/")) return "shopify";
  if (
    path.includes("/product/")
    || host.includes("woocommerce")
    || path.includes("/?product=")
    || /[?&]post_type=product(?:&|$)/i.test(url)
  ) {
    return "woocommerce";
  }
  if (host.endsWith(".shop")) return "shopify";
  return "generic";
}

function isAmazonAsin(value: string): boolean {
  return /^[A-Z0-9]{10}$/i.test(value.trim());
}

function extractPlatformProductId(platform: ListingPlatform, url: string): string {
  const path = new URL(url).pathname;

  if (platform === "walmart") {
    const match = path.match(/\/ip\/[^/]+\/(\d+)/i) ?? path.match(/\/ip\/(\d+)/i);
    if (match?.[1]) return `walmart:${match[1]}`;
  }
  if (platform === "ebay") {
    const match = path.match(/\/itm\/(?:[^/]+\/)?(\d+)/i) ?? url.match(/[?&]item=(\d+)/i);
    if (match?.[1]) return `ebay:${match[1]}`;
  }
  if (platform === "etsy") {
    const match = path.match(/\/listing\/(\d+)/i);
    if (match?.[1]) return `etsy:${match[1]}`;
  }
  if (platform === "shopify" || path.includes("/products/")) {
    const match = path.match(/\/products\/([^/?#]+)/i);
    if (match?.[1]) return `shopify:${decodeURIComponent(match[1])}`;
  }
  if (platform === "woocommerce" || path.includes("/product/")) {
    const match = path.match(/\/product\/([^/?#]+)/i);
    if (match?.[1]) return `woocommerce:${decodeURIComponent(match[1])}`;
  }

  const slug = path.split("/").filter(Boolean).pop();
  if (slug) return `${platform}:${decodeURIComponent(slug).slice(0, 80)}`;

  return `${platform}:${Buffer.from(url).toString("base64url").slice(0, 24)}`;
}

/** True when HTML looks like an anti-bot interstitial — not merely contains the word "captcha" in scripts. */
export function isBotChallengeHtml(html: string): boolean {
  const title = (html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] || "").toLowerCase().trim();
  const head = html.slice(0, 16000).toLowerCase();

  if (
    /^(robot or human|access denied|pardon our interruption|are you a robot|attention required|just a moment\.{0,3}|security check)\b/.test(
      title,
    )
    || title.includes("robot or human")
    || title.includes("pardon our interruption")
    || title.includes("access denied")
    || title.includes("are you a robot")
  ) {
    return true;
  }

  if (
    head.includes("splashui/challenge")
    || head.includes("/blocked?")
    || head.includes("robot check")
    || head.includes("robot or human")
    || head.includes("pardon our interruption")
  ) {
    return true;
  }

  // Short challenge pages only — full storefront HTML often embeds reCAPTCHA scripts.
  if (html.length < 50000) {
    if (
      (head.includes("captcha") && (head.includes("challenge") || head.includes("verify you are")))
      || (head.includes("access denied") && head.includes("reference"))
      || (head.includes("blocked") && head.includes("automated"))
    ) {
      return true;
    }
  }

  return false;
}

function htmlHasProductSignals(html: string): boolean {
  return (
    /"@type"\s*:\s*"Product"/i.test(html)
    || /property=["']og:type["'][^>]*content=["']product["']/i.test(html)
    || /property=["']og:title["']/i.test(html)
    || /itemtype=["']https?:\/\/schema\.org\/Product["']/i.test(html)
  );
}

async function collectSetCookies(res: Response): Promise<string> {
  const anyHeaders = res.headers as Headers & { getSetCookie?: () => string[] };
  const list = typeof anyHeaders.getSetCookie === "function" ? anyHeaders.getSetCookie() : [];
  if (list.length > 0) {
    return list.map((c) => c.split(";")[0].trim()).filter(Boolean).join("; ");
  }
  const single = res.headers.get("set-cookie");
  if (!single) return "";
  return single
    .split(/,(?=[^ ])/g)
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

async function warmOriginCookies(origin: string): Promise<string> {
  try {
    const res = await fetch(`${origin}/`, {
      headers: FETCH_HEADERS,
      redirect: "follow",
      signal: AbortSignal.timeout(8000),
    });
    return await collectSetCookies(res);
  } catch {
    return "";
  }
}

function stripHtml(html: string): string {
  return cheerio.load(html).text().replace(/\s+/g, " ").trim();
}

function getShopifyProductJsonUrl(pageUrl: string): string | null {
  try {
    const parsed = new URL(pageUrl);
    const match = parsed.pathname.match(/^(.*\/products\/[^/?#]+)/i);
    if (!match) return null;
    return `${parsed.origin}${match[1]}.json`;
  } catch {
    return null;
  }
}

interface ShopifyProductResponse {
  product?: {
    title?: string;
    body_html?: string;
    product_type?: string;
    tags?: string | string[];
    images?: Array<{ src?: string }>;
    variants?: Array<{ price?: string }>;
  };
}

async function fetchShopifyProductJson(url: string): Promise<FetchedListing | null> {
  const jsonUrl = getShopifyProductJsonUrl(url);
  if (!jsonUrl) return null;

  try {
    const res = await fetch(jsonUrl, {
      headers: { ...FETCH_HEADERS, Accept: "application/json" },
      redirect: "follow",
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) return null;

    const data = await res.json() as ShopifyProductResponse;
    const product = data.product;
    if (!product?.title?.trim()) return null;

    const description = product.body_html ? stripHtml(product.body_html) : null;
    const bulletPoints: string[] = [];

    if (description) {
      const sentences = description
        .split(/(?<=[.!?])\s+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 20 && s.length < 300);
      bulletPoints.push(...sentences.slice(0, 5));
    }

    for (const tag of normalizeShopifyTags(product.tags).slice(0, 3)) {
      if (tag.length > 3) bulletPoints.push(tag);
    }

    const imageUrls = (product.images ?? [])
      .map((img) => img.src?.trim())
      .filter((src): src is string => !!src)
      .slice(0, 9);

    const title = product.title.trim();
    const price = product.variants?.[0]?.price ? `$${product.variants[0].price}` : null;

    const attributes: FetchedListingAttribute[] = [];
    if (product.product_type?.trim()) {
      attributes.push({ attribute: "Product type", value: product.product_type.trim() });
    }
    const tags = normalizeShopifyTags(product.tags).slice(0, 12);
    if (tags.length) {
      attributes.push({ attribute: "Tags", value: tags.join(", ") });
    }

    return {
      productName: title.split(/[|\-–—,]/)[0]?.trim() || title.slice(0, 60),
      asin: extractPlatformProductId("shopify", url),
      category: product.product_type?.trim() || null,
      title,
      bulletPoints: bulletPoints.slice(0, 7),
      imageUrls,
      targetKeywords: extractKeywordsFromListing(title, bulletPoints),
      description,
      price,
      rating: null,
      attributes,
    };
  } catch {
    return null;
  }
}

function ebayBrowseCredentialsHint(url: string): string {
  const environment = ebayEnvironmentFromListingUrl(url);
  const label = environment === "sandbox" ? "SANDBOX" : "PRODUCTION";
  return (
    `eBay blocks automated page scraping. Configure EBAY_${label}_CLIENT_ID and `
    + `EBAY_${label}_CLIENT_SECRET on the API server so public listing URLs can be loaded via the eBay Browse API.`
  );
}

function platformBlockedMessage(platform: ListingPlatform, url: string): string {
  if (platform === "ebay") return ebayBrowseCredentialsHint(url);
  if (platform === "walmart") {
    return (
      "Walmart blocked automated page scraping (CAPTCHA). Connect Walmart on Marketplaces "
      + "and import your own listings, or enter product details manually."
    );
  }
  if (platform === "etsy") {
    return (
      "Etsy blocked automated page scraping. Paste listing details manually, or try again later."
    );
  }
  return "This store blocked automated fetching (CAPTCHA). Try again later or enter listing details manually.";
}

async function fetchPageHtml(
  url: string,
  platform: ListingPlatform,
): Promise<{ html: string; finalUrl: string }> {
  const origin = new URL(url).origin;
  const needsWarmup = platform === "walmart" || platform === "etsy" || platform === "ebay";
  const cookies = needsWarmup ? await warmOriginCookies(origin) : "";

  const res = await fetch(url, {
    headers: {
      ...FETCH_HEADERS,
      Referer: `${origin}/`,
      Origin: origin,
      ...(cookies ? { Cookie: cookies } : {}),
      "Sec-Fetch-Site": cookies ? "same-origin" : "none",
    },
    redirect: "follow",
    signal: AbortSignal.timeout(15000),
  });

  if (!res.ok) {
    if (platform === "ebay" && (res.status === 403 || res.status === 503)) {
      throw new Error(ebayBrowseCredentialsHint(url));
    }
    if (platform === "etsy" && (res.status === 403 || res.status === 401)) {
      throw new Error(platformBlockedMessage(platform, url));
    }
    if (platform === "walmart" && (res.status === 403 || res.status === 412)) {
      throw new Error(platformBlockedMessage(platform, url));
    }
    throw new Error(`The store returned HTTP ${res.status}. Check the URL and try again.`);
  }

  const html = await res.text();
  if (isBotChallengeHtml(html) && !htmlHasProductSignals(html)) {
    throw new Error(platformBlockedMessage(platform, url));
  }

  return { html, finalUrl: res.url || url };
}

function assertProductPageNotRedirectedAway(requestedUrl: string, finalUrl: string, platform: ListingPlatform): void {
  if (platform !== "shopify" && platform !== "woocommerce") return;
  try {
    const requested = new URL(requestedUrl);
    const final = new URL(finalUrl);
    const requestedProduct = requested.pathname.match(/\/products?\/([^/?#]+)/i)?.[1]?.toLowerCase();
    if (!requestedProduct) return;
    const finalPath = final.pathname.toLowerCase();
    if (!finalPath.includes(`/product/${requestedProduct}`) && !finalPath.includes(`/products/${requestedProduct}`)) {
      throw new Error(
        "That product link redirected away from the product page. Open the product in a browser and paste the final URL.",
      );
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes("redirected away")) throw err;
  }
}

async function tryFetchEbayListingViaTradingApi(
  pageUrl: string,
  spApi?: FetchListingSpApiContext,
): Promise<FetchedListing | null> {
  if (!spApi?.workspaceId) return null;
  const itemId = parseEbayItemIdFromListingUrl(pageUrl);
  if (!itemId) return null;

  try {
    const { accessToken, environment } = await resolveEbayAccessToken(spApi.workspaceId);
    const details = await fetchEbayTradingItemDetails({
      environment,
      accessToken,
      itemId,
    });
    const title = details.title?.trim();
    if (!title) return null;

    const description = details.descriptionHtml
      ? cheerio.load(details.descriptionHtml).text().replace(/\s+/g, " ").trim().slice(0, 4000)
      : null;
    const bulletPoints: string[] = [];
    if (description) {
      const sentences = description
        .split(/(?<=[.!?])\s+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 20 && s.length < 300);
      bulletPoints.push(...sentences.slice(0, 5));
    }
    const price = details.priceCents != null
      ? `${details.currency === "USD" ? "$" : `${details.currency} `}${(details.priceCents / 100).toFixed(2)}`
      : null;

    return {
      productName: title.split(/[|\-–—,]/)[0]?.trim() || title.slice(0, 60),
      asin: `ebay:${itemId}`,
      category: null,
      title,
      bulletPoints,
      imageUrls: details.imageUrls.slice(0, 9),
      targetKeywords: extractKeywordsFromListing(title, bulletPoints),
      description,
      price,
      rating: null,
      attributes: details.sku
        ? [{ attribute: "SKU", value: details.sku }]
        : [],
    };
  } catch {
    return null;
  }
}

type JsonLdNode = Record<string, unknown>;

function collectJsonLdNodes(data: unknown, out: JsonLdNode[]): void {
  if (!data) return;
  if (Array.isArray(data)) {
    for (const item of data) collectJsonLdNodes(item, out);
    return;
  }
  if (typeof data !== "object") return;

  const node = data as JsonLdNode;
  if (node["@graph"]) {
    collectJsonLdNodes(node["@graph"], out);
    return;
  }

  out.push(node);
  for (const value of Object.values(node)) {
    if (typeof value === "object") collectJsonLdNodes(value, out);
  }
}

function readJsonLdProducts(html: string): JsonLdNode[] {
  const $ = cheerio.load(html);
  const products: JsonLdNode[] = [];

  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).html()?.trim();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as unknown;
      const nodes: JsonLdNode[] = [];
      collectJsonLdNodes(parsed, nodes);
      for (const node of nodes) {
        const type = node["@type"];
        const types = Array.isArray(type) ? type : [type];
        if (types.some((t) => typeof t === "string" && t.toLowerCase().includes("product"))) {
          products.push(node);
        }
      }
    } catch {
      // ignore invalid JSON-LD blocks
    }
  });

  return products;
}

function asString(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number") return String(value);
  return null;
}

function asStringArray(value: unknown): string[] {
  if (!value) return [];
  if (typeof value === "string") return [value.trim()].filter(Boolean);
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === "string" ? item.trim() : ""))
      .filter(Boolean);
  }
  return [];
}

function normalizeImageUrl(raw: string, baseUrl: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("data:")) return null;
  try {
    return new URL(trimmed, baseUrl).href;
  } catch {
    return null;
  }
}

function uniqueUrls(urls: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const url of urls) {
    if (!seen.has(url)) {
      seen.add(url);
      out.push(url);
    }
  }
  return out;
}

const LISTING_NON_PRODUCT_ANCESTOR_SELECTORS = [
  "header",
  "footer",
  "nav",
  "[class*='recommend']",
  "[class*='related']",
  "[class*='similar']",
  "[class*='sponsored']",
  "[class*='cross-sell']",
  "[class*='upsell']",
  "[data-testid*='recommend']",
  "[data-testid*='sponsored']",
  ".products-related",
  ".related-products",
].join(", ");

function isInsideNonProductWidget($: cheerio.CheerioAPI, el: any): boolean {
  return $(el).closest(LISTING_NON_PRODUCT_ANCESTOR_SELECTORS).length > 0;
}

function collectGalleryImagesFromSelectors(
  $: cheerio.CheerioAPI,
  pageUrl: string,
  selectors: string[],
  max = 12,
): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const selector of selectors) {
    $(selector).each((_, el) => {
      if (isInsideNonProductWidget($, el)) return;
      const src = $(el).attr("data-src")
        || $(el).attr("data-zoom-image")
        || $(el).attr("data-image")
        || $(el).attr("data-carousel-image")
        || $(el).attr("data-srcset")?.split(/\s+/)[0]
        || $(el).attr("src")
        || "";
      const normalized = normalizeImageUrl(src, pageUrl);
      if (!normalized || seen.has(normalized)) return;
      if (/sprite|icon|logo|badge|placeholder|1x1|pixel/i.test(normalized)) return;
      seen.add(normalized);
      urls.push(normalized);
    });
    if (urls.length >= max) break;
  }
  return urls.slice(0, max);
}

function jsonLdProductScore(product: JsonLdNode, pageUrl: string): number {
  let score = 0;
  const urlField = asString(product.url) ?? asString(product["@id"]);
  if (urlField) {
    try {
      const parsed = new URL(urlField, pageUrl);
      const page = new URL(pageUrl);
      if (parsed.pathname === page.pathname) score += 4;
      else if (page.pathname.includes(parsed.pathname.replace(/^\//, "")) || parsed.pathname.includes(page.pathname)) {
        score += 2;
      }
    } catch {
      if (pageUrl.includes(urlField)) score += 1;
    }
  }
  const sku = asString(product.sku);
  if (sku && pageUrl.toLowerCase().includes(sku.toLowerCase())) score += 2;
  const images = asStringArray(product.image);
  if (images.length > 0) score += 1;
  const name = asString(product.name);
  if (name && name.length > 3) score += 1;
  return score;
}

function pickPrimaryJsonLdProduct(products: JsonLdNode[], pageUrl: string): JsonLdNode | null {
  if (products.length === 0) return null;
  let best = products[0];
  let bestScore = jsonLdProductScore(best, pageUrl);
  for (const product of products.slice(1)) {
    const s = jsonLdProductScore(product, pageUrl);
    if (s > bestScore) {
      best = product;
      bestScore = s;
    }
  }
  return best;
}

function pickListingImageUrls(partials: Array<Partial<FetchedListing>>): string[] {
  for (const partial of [...partials].reverse()) {
    const urls = partial.imageUrls?.filter(Boolean) ?? [];
    if (urls.length > 0) return uniqueUrls(urls).slice(0, 9);
  }
  return [];
}

function attributesFromJsonLd(product: JsonLdNode): FetchedListingAttribute[] {
  const rows: FetchedListingAttribute[] = [];
  const push = (attribute: string, value: string) => {
    const a = attribute.trim();
    const v = value.trim();
    if (!a || !v) return;
    if (rows.some((r) => r.attribute.toLowerCase() === a.toLowerCase())) return;
    rows.push({ attribute: a, value: v });
  };

  const props = product.additionalProperty;
  const list = Array.isArray(props) ? props : props ? [props] : [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const node = entry as JsonLdNode;
    const name = asString(node.name) ?? asString(node.propertyID);
    const value = asString(node.value) ?? asString(node.description);
    if (name && value) push(name, value);
  }

  const brand = typeof product.brand === "object"
    ? asString((product.brand as JsonLdNode).name)
    : asString(product.brand);
  if (brand) push("Brand", brand);

  const sku = asString(product.sku);
  if (sku) push("SKU", sku);

  return rows.slice(0, 40);
}

function parseFromJsonLd(product: JsonLdNode, pageUrl: string): Partial<FetchedListing> {
  const title = asString(product.name) ?? "";
  const description = asString(product.description);

  const images: string[] = [];
  for (const candidate of asStringArray(product.image)) {
    const normalized = normalizeImageUrl(candidate, pageUrl);
    if (normalized) images.push(normalized);
  }

  const offers = product.offers;
  const offerNode = Array.isArray(offers) ? offers[0] : offers;
  const price = offerNode && typeof offerNode === "object"
    ? asString((offerNode as JsonLdNode).price) ?? asString((offerNode as JsonLdNode).lowPrice)
    : null;

  const ratingNode = product.aggregateRating;
  const rating = ratingNode && typeof ratingNode === "object"
    ? asString((ratingNode as JsonLdNode).ratingValue)
    : null;

  const category = asString(product.category)
    ?? (typeof product.brand === "object" ? asString((product.brand as JsonLdNode).name) : asString(product.brand));

  return {
    title,
    description,
    imageUrls: uniqueUrls(images),
    price: price ? (price.startsWith("$") ? price : `$${price}`) : null,
    rating,
    category,
    attributes: attributesFromJsonLd(product),
  };
}

function parseOpenGraph($: cheerio.CheerioAPI, pageUrl: string): Partial<FetchedListing> {
  const og = (prop: string) => $(`meta[property="og:${prop}"]`).attr("content")?.trim() ?? "";
  const title = og("title");
  const description = og("description") || $('meta[name="description"]').attr("content")?.trim() || "";
  const image = og("image");
  const imageUrls = image ? [normalizeImageUrl(image, pageUrl)].filter((u): u is string => !!u) : [];

  return {
    title,
    description: description || null,
    imageUrls,
  };
}

function parsePlatformSpecific(
  $: cheerio.CheerioAPI,
  html: string,
  pageUrl: string,
  platform: ListingPlatform,
): Partial<FetchedListing> {
  const partial: Partial<FetchedListing> = {};

  if (platform === "walmart") {
    partial.title = $("h1").first().text().trim()
      || $('[itemprop="name"]').first().text().trim()
      || partial.title;
    partial.price = $('[itemprop="price"]').attr("content")
      || $('[data-testid="price-wrap"] [aria-hidden="true"]').first().text().trim()
      || partial.price;
    $("ul.wm-product-features li, [data-testid='product-description-content'] li").each((_, el) => {
      const text = $(el).text().trim();
      if (text.length > 10) partial.bulletPoints = [...(partial.bulletPoints ?? []), text];
    });
    const walmartImages = collectGalleryImagesFromSelectors($, pageUrl, [
      '[data-testid="hero-image"] img',
      '[data-testid="media-thumbnail"] img',
      ".prod-hero-image img",
      "[data-testid='vertical-hero-carousel'] img",
      ".hover-zoom-hero-image img",
    ]);
    if (walmartImages.length > 0) partial.imageUrls = walmartImages;
  }

  if (platform === "ebay") {
    partial.title = $("h1.x-item-title__mainTitle").text().trim()
      || $("h1").first().text().trim()
      || partial.title;
    partial.price = $(".x-price-primary span").first().text().trim() || partial.price;
    const ebayAttrs: FetchedListingAttribute[] = [...(partial.attributes ?? [])];
    $(".ux-labels-values__labels-content, .ux-layout-section-evo__item").each((_, el) => {
      const text = $(el).text().replace(/\s+/g, " ").trim();
      if (text.length > 8 && text.length < 240) {
        partial.bulletPoints = [...(partial.bulletPoints ?? []), text];
      }
    });
    $(".ux-labels-values__labels-content").each((_, labelEl) => {
      const label = $(labelEl).text().replace(/\s+/g, " ").trim();
      const value = $(labelEl).closest(".ux-labels-values").find(".ux-labels-values__values-content").first()
        .text()
        .replace(/\s+/g, " ")
        .trim();
      if (label && value && label.length < 80) {
        ebayAttrs.push({ attribute: label, value });
      }
    });
    partial.attributes = ebayAttrs.slice(0, 40);
    const ebayImages = collectGalleryImagesFromSelectors($, pageUrl, [
      ".ux-image-carousel-item img",
      "[data-testid='ux-image-carousel'] img",
      ".ux-image-filmstrip img",
      ".ux-image-grid img",
      "#PicturePanel img",
    ]);
    if (ebayImages.length > 0) partial.imageUrls = ebayImages;
  }

  if (platform === "etsy") {
    partial.title = $("h1[data-buy-box-listing-title]").text().trim()
      || $("h1").first().text().trim()
      || partial.title;
    partial.price = $('[data-buy-box-region] .currency-value').first().text().trim() || partial.price;
    $("#listing-page-cart ul li, [data-product-details-description-text-content] li").each((_, el) => {
      const text = $(el).text().trim();
      if (text.length > 8) partial.bulletPoints = [...(partial.bulletPoints ?? []), text];
    });
    const etsyImages = collectGalleryImagesFromSelectors($, pageUrl, [
      "[data-carousel-image]",
      "[data-image-index] img",
      ".image-carousel-image img",
      "#listing-page-image-carousel img",
    ]);
    if (etsyImages.length > 0) partial.imageUrls = etsyImages;
  }

  if (platform === "shopify" || platform === "woocommerce" || platform === "generic") {
    partial.title = $(
      "h1.product__title, h1.product-single__title, h1.product_title, h1.product-title, .product_title, h1",
    )
      .first()
      .text()
      .trim() || partial.title;
    $(
      ".product__description li, .product-single__description li, .rte li, .woocommerce-product-details__short-description li, .woocommerce-Tabs-panel--description li",
    ).each((_, el) => {
      const text = $(el).text().trim();
      if (text.length > 8) partial.bulletPoints = [...(partial.bulletPoints ?? []), text];
    });
    if (platform === "woocommerce") {
      partial.price = $(".woocommerce-Price-amount").first().text().trim()
        || $("p.price").first().text().trim()
        || partial.price;
      const sku = $(".sku, .product_meta .sku").first().text().trim();
      if (sku) {
        partial.attributes = [...(partial.attributes ?? []), { attribute: "SKU", value: sku }];
      }
    }
    const storeImages = collectGalleryImagesFromSelectors($, pageUrl, [
      ".product__media img",
      ".product-gallery img",
      ".product-single__photo img",
      ".woocommerce-product-gallery img",
      "[data-product-image] img",
      ".product-images img",
      ".product-main-image img",
    ]);
    if (storeImages.length > 0) partial.imageUrls = storeImages;
  }

  if ((partial.imageUrls?.length ?? 0) === 0) {
    const ogImages = parseOpenGraph($, pageUrl).imageUrls ?? [];
    const galleryImages = collectGalleryImagesFromSelectors($, pageUrl, [
      "[itemprop='image']",
      "main img[src]",
      ".product img[src]",
      ".product-gallery img",
      "#product-images img",
    ], 9);
    partial.imageUrls = uniqueUrls([...ogImages, ...galleryImages]).slice(0, 9);
  }

  if (!partial.description) {
    partial.description = $("#product-description, .product__description, [data-product-details-description-text-content]")
      .first()
      .text()
      .trim()
      .slice(0, 2000) || null;
  }

  if (!partial.title && html.includes("Shopify")) {
    const shopifyProduct = html.match(/"title"\s*:\s*"([^"]+)"/);
    if (shopifyProduct?.[1]) partial.title = shopifyProduct[1].replace(/\\u0026/g, "&");
  }

  return partial;
}

function mergeAttributes(partials: Array<Partial<FetchedListing>>): FetchedListingAttribute[] {
  const rows: FetchedListingAttribute[] = [];
  for (const partial of partials) {
    for (const row of partial.attributes ?? []) {
      if (!row.attribute?.trim() || !row.value?.trim()) continue;
      if (rows.some((r) => r.attribute.toLowerCase() === row.attribute.toLowerCase())) continue;
      rows.push({ attribute: row.attribute.trim(), value: row.value.trim() });
    }
  }
  return rows.slice(0, 40);
}

function mergeListing(
  platform: ListingPlatform,
  pageUrl: string,
  ...partials: Array<Partial<FetchedListing>>
): FetchedListing {
  const merged: Partial<FetchedListing> = {};
  for (const partial of partials) {
    if (partial.title && !merged.title) merged.title = partial.title;
    if (partial.description && !merged.description) merged.description = partial.description;
    if (partial.category && !merged.category) merged.category = partial.category;
    if (partial.price && !merged.price) merged.price = partial.price;
    if (partial.rating && !merged.rating) merged.rating = partial.rating;
    if ((partial.imageUrls?.length ?? 0) > 0) {
      merged.imageUrls = partial.imageUrls;
    }
    merged.bulletPoints = [...(merged.bulletPoints ?? []), ...(partial.bulletPoints ?? [])]
      .filter((item, index, arr) => arr.indexOf(item) === index)
      .slice(0, 7);
  }
  const attributes = mergeAttributes(partials);

  const title = merged.title?.trim() ?? "";
  if (!title) {
    throw new Error(
      "Could not extract product data from that page. The store may block automated access or require JavaScript.",
    );
  }

  let bulletPoints = merged.bulletPoints ?? [];
  if (bulletPoints.length === 0 && merged.description) {
    const sentences = merged.description
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 20 && s.length < 300);
    bulletPoints = sentences.slice(0, 5);
  }

  const productName = title.split(/[|\-–—,]/)[0]?.trim() || title.slice(0, 60);
  const imageUrls = pickListingImageUrls(partials);

  return {
    productName,
    asin: extractPlatformProductId(platform, pageUrl),
    category: merged.category ?? null,
    title,
    bulletPoints,
    imageUrls,
    targetKeywords: extractKeywordsFromListing(title, bulletPoints),
    description: merged.description ?? null,
    price: merged.price ?? null,
    rating: merged.rating ?? null,
    attributes,
  };
}

async function tryFetchWalmartListingViaMarketplaceApi(
  pageUrl: string,
  spApi?: FetchListingSpApiContext,
): Promise<FetchedListing | null> {
  if (!spApi?.workspaceId) return null;
  const itemId = parseWalmartItemIdFromListingUrl(pageUrl);
  if (!itemId) return null;

  try {
    const { connection, accessToken } = await resolveWalmartAccessToken(spApi.workspaceId);
    const item = await fetchWalmartItemByItemId({ connection, accessToken, itemId });
    if (!item?.productName?.trim()) return null;

    const title = item.productName.trim();
    const description = item.descriptionHtml
      ? cheerio.load(item.descriptionHtml).text().replace(/\s+/g, " ").trim().slice(0, 4000)
      : null;
    const bulletPoints: string[] = [];
    if (description) {
      const sentences = description
        .split(/(?<=[.!?])\s+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 20 && s.length < 300);
      bulletPoints.push(...sentences.slice(0, 5));
    }
    const price = item.priceAmount != null
      ? `${item.currency === "USD" || !item.currency ? "$" : `${item.currency} `}${item.priceAmount.toFixed(2)}`
      : null;
    const attributes: FetchedListingAttribute[] = [];
    if (item.sku) attributes.push({ attribute: "SKU", value: item.sku });
    if (item.upc) attributes.push({ attribute: "UPC", value: item.upc });
    if (item.wpid) attributes.push({ attribute: "WPID", value: item.wpid });

    return {
      productName: title.split(/[|\-–—,]/)[0]?.trim() || title.slice(0, 60),
      asin: `walmart:${itemId}`,
      category: null,
      title,
      bulletPoints,
      imageUrls: item.imageUrls.slice(0, 9),
      targetKeywords: extractKeywordsFromListing(title, bulletPoints),
      description,
      price,
      rating: null,
      attributes,
    };
  } catch {
    return null;
  }
}

async function fetchNonAmazonListing(
  url: string,
  platform: ListingPlatform,
  spApi?: FetchListingSpApiContext,
): Promise<FetchedListing> {
  if (platform === "ebay") {
    try {
      const browseListing = await tryFetchEbayListingViaBrowseApi(url);
      if (browseListing) return browseListing;
    } catch {
      // Browse API failed (auth/item/marketplace). Fall through to Trading / HTML.
    }

    const tradingListing = await tryFetchEbayListingViaTradingApi(url, spApi);
    if (tradingListing) return tradingListing;
  }

  if (platform === "walmart") {
    const walmartListing = await tryFetchWalmartListingViaMarketplaceApi(url, spApi);
    if (walmartListing) return walmartListing;
  }

  if (platform === "shopify" || url.includes("/products/")) {
    const shopifyListing = await fetchShopifyProductJson(url);
    if (shopifyListing) return shopifyListing;
  }

  try {
    const { html, finalUrl } = await fetchPageHtml(url, platform);
    assertProductPageNotRedirectedAway(url, finalUrl, platform);
    const $ = cheerio.load(html);

    const jsonLdProducts = readJsonLdProducts(html);
    const primaryProduct = pickPrimaryJsonLdProduct(jsonLdProducts, finalUrl);
    const jsonLdPartial = primaryProduct
      ? parseFromJsonLd(primaryProduct, finalUrl)
      : {};

    const ogPartial = parseOpenGraph($, finalUrl);
    const platformPartial = parsePlatformSpecific($, html, finalUrl, platform);

    return mergeListing(platform, finalUrl, ogPartial, jsonLdPartial, platformPartial);
  } catch (err) {
    if (platform === "walmart") {
      const walmartListing = await tryFetchWalmartListingViaMarketplaceApi(url, spApi);
      if (walmartListing) return walmartListing;
    }
    // Shopify JSON can still succeed after an HTML CAPTCHA / soft-block.
    if (platform === "shopify" || url.includes("/products/")) {
      const shopifyListing = await fetchShopifyProductJson(url);
      if (shopifyListing) return shopifyListing;
    }
    throw err;
  }
}

async function enrichListingTargetKeywords(listing: FetchedListing): Promise<FetchedListing> {
  const targetKeywords = await resolveTargetKeywordsForListing({
    title: listing.title,
    bulletPoints: listing.bulletPoints,
    category: listing.category,
    productName: listing.productName,
  });
  return { ...listing, targetKeywords };
}

export type FetchListingSpApiContext = {
  workspaceId: number;
  userId: string;
  req?: Request;
};

function listingHasUsableAmazonDescription(listing: FetchedListing): boolean {
  const description = listing.description?.trim();
  if (!description || isJunkAmazonDescription(description)) return false;
  if (isDescriptionDuplicatingBullets(description, listing.bulletPoints)) return false;
  if (isDescriptionDuplicatingTitle(description, listing.title)) return false;
  return true;
}

/**
 * SP-API/catalog often returns title/bullets/images without product_description.
 * Backfill real Product description / A+ prose from the Amazon HTML page only
 * (never copy feature bullets into description).
 */
async function backfillAmazonDescriptionFromHtml(
  listing: FetchedListing,
  opts: { asin?: string; url?: string },
): Promise<FetchedListing> {
  if (listingHasUsableAmazonDescription(listing)) return listing;

  const asin = (opts.asin || listing.asin || "").trim().toUpperCase();
  if (!isAmazonAsin(asin)) return listing;

  try {
    const description = await scrapeAmazonProductDescription({
      asin,
      url: opts.url,
    });
    if (!description) return listing;
    if (isDescriptionDuplicatingBullets(description, listing.bulletPoints)) {
      return listing;
    }
    if (isDescriptionDuplicatingTitle(description, listing.title)) {
      return listing;
    }
    return { ...listing, description };
  } catch {
    return listing;
  }
}

async function enrichAmazonListingIfConnected(
  listing: FetchedListing,
  opts: { url?: string; spApi?: FetchListingSpApiContext },
): Promise<FetchedListing> {
  if (!opts.spApi?.workspaceId) return listing;

  const connection = await resolveAmazonConnectionForWorkspace({
    workspaceId: opts.spApi.workspaceId,
    userId: opts.spApi.userId,
    req: opts.spApi.req,
  });
  if (!connection) return listing;

  const marketplaceCode = resolveMarketplaceCodeForAmazonListing({
    url: opts.url,
    connection,
  });

  try {
    return await enrichAmazonListingFromCatalog({
      listing,
      marketplaceCode,
      connection,
    });
  } catch {
    return listing;
  }
}

function isAmazonCaptchaError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /captcha/i.test(message);
}

async function tryFetchAmazonListingViaSpApi(opts: {
  asin: string;
  url?: string;
  spApi?: FetchListingSpApiContext;
}): Promise<FetchedListing | null> {
  if (!opts.spApi?.workspaceId) return null;
  const connection = await resolveAmazonConnectionForWorkspace({
    workspaceId: opts.spApi.workspaceId,
    userId: opts.spApi.userId,
    req: opts.spApi.req,
  });
  if (!connection) return null;

  const marketplaceCode = resolveMarketplaceCodeForAmazonListing({
    url: opts.url,
    connection,
  });
  return fetchAmazonListingFromCatalog({
    asin: opts.asin,
    marketplaceCode,
    connection,
  });
}

async function fetchAmazonListingWithCaptchaFallback(input: {
  asin?: string;
  url?: string;
  spApi?: FetchListingSpApiContext;
}): Promise<FetchedListing> {
  let resolvedUrl = input.url?.trim() || undefined;
  let resolvedAsin = (input.asin?.trim() || "").toUpperCase();

  if (resolvedUrl) {
    // Resolve short/redirect Amazon links so marketplace domain + ASIN stay aligned.
    const { resolveAmazonUrlForAsin } = await import("./amazon-fetcher.js");
    resolvedUrl = await resolveAmazonUrlForAsin(resolvedUrl);
    const asinFromUrl = (extractAsinFromUrl(resolvedUrl) || "").toUpperCase();
    if (!resolvedAsin || !isAmazonAsin(resolvedAsin)) {
      resolvedAsin = asinFromUrl;
    } else if (asinFromUrl && asinFromUrl !== resolvedAsin) {
      // Prefer the ASIN embedded in the pasted marketplace URL when they disagree.
      resolvedAsin = asinFromUrl;
    }
  }

  const marketplaceUrl = resolvedUrl || input.url;

  // Prefer SP-API catalog when connected — avoids CAPTCHA / scraper flakiness.
  if (resolvedAsin && isAmazonAsin(resolvedAsin)) {
    const viaSpApi = await tryFetchAmazonListingViaSpApi({
      asin: resolvedAsin,
      url: marketplaceUrl,
      spApi: input.spApi,
    });
    if (viaSpApi) {
      const enriched = await enrichAmazonListingIfConnected(viaSpApi, {
        url: marketplaceUrl,
        spApi: input.spApi,
      });
      // Catalog often omits product_description even when the PDP has one.
      return backfillAmazonDescriptionFromHtml(enriched, {
        asin: resolvedAsin,
        url: marketplaceUrl,
      });
    }
  }

  try {
    // When a product URL is present, prefer URL fetch so marketplace from the
    // pasted link (e.g. amazon.in) is tried first, then other domains.
    const listing = resolvedUrl
      ? await fetchListingByUrl(resolvedUrl)
      : await fetchListingByAsin(resolvedAsin || input.asin!.trim());
    const enriched = await enrichAmazonListingIfConnected(listing, {
      url: marketplaceUrl,
      spApi: input.spApi,
    });
    return backfillAmazonDescriptionFromHtml(enriched, {
      asin: resolvedAsin || listing.asin,
      url: marketplaceUrl,
    });
  } catch (err) {
    // Scrape failed (CAPTCHA, 404, parse) — fall back to SP-API when connected.
    if (resolvedAsin && isAmazonAsin(resolvedAsin)) {
      const viaSpApi = await tryFetchAmazonListingViaSpApi({
        asin: resolvedAsin,
        url: marketplaceUrl,
        spApi: input.spApi,
      });
      if (viaSpApi) {
        const enriched = await enrichAmazonListingIfConnected(viaSpApi, {
          url: marketplaceUrl,
          spApi: input.spApi,
        });
        return backfillAmazonDescriptionFromHtml(enriched, {
          asin: resolvedAsin,
          url: marketplaceUrl,
        });
      }
    }

    if (isAmazonCaptchaError(err)) {
      throw new Error(
        "Amazon blocked this request (CAPTCHA) after automatic retries. "
          + "Connect Amazon on Marketplaces to fetch via SP-API, "
          + "or use the manual entry option to paste your listing data directly.",
      );
    }

    const message = err instanceof Error ? err.message : String(err);
    if (/404|not found/i.test(message)) {
      throw new Error(
        "Amazon did not return this product on the pasted marketplace after automatic retries "
          + "(temporary 404/block is common). We do not substitute another Amazon region "
          + "(that would show wrong listing data). Connect Amazon on Marketplaces for SP-API, "
          + "or try Fetch again in a moment.",
      );
    }

    throw err;
  }
}

export async function fetchListing(input: {
  asin?: string;
  url?: string;
  spApi?: FetchListingSpApiContext;
}): Promise<FetchedListing> {
  if (input.asin?.trim()) {
    if (isAmazonAsin(input.asin)) {
      const listing = await fetchAmazonListingWithCaptchaFallback({
        asin: input.asin.trim(),
        url: input.url,
        spApi: input.spApi,
      });
      return enrichListingTargetKeywords(listing);
    }
    throw new Error(
      "That value is not a valid Amazon ASIN. Paste a full product URL from Amazon, Shopify, Walmart, eBay, Etsy, or another store.",
    );
  }

  if (!input.url?.trim()) {
    throw new Error("Either a product URL or Amazon ASIN must be provided.");
  }

  const normalizedUrl = normalizeInputUrl(input.url);
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(normalizedUrl);
  } catch {
    throw new Error("Invalid URL. Paste a full product page link starting with https://");
  }

  if (!["http:", "https:"].includes(parsedUrl.protocol)) {
    throw new Error("Only http and https product URLs are supported.");
  }

  const { assertAllowedOutboundUrl } = await import("./ssrf-guard");
  await assertAllowedOutboundUrl(normalizedUrl);

  const platform = detectListingPlatform(normalizedUrl);
  if (platform === "amazon") {
    const listing = await fetchAmazonListingWithCaptchaFallback({
      url: normalizedUrl,
      spApi: input.spApi,
    });
    return enrichListingTargetKeywords(listing);
  }

  return enrichListingTargetKeywords(
    await fetchNonAmazonListing(normalizedUrl, platform, input.spApi),
  );
}
