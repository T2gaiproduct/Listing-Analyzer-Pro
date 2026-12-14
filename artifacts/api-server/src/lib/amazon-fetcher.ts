import * as cheerio from "cheerio";
import { extractKeywordsFromListing } from "./listing-keyword-suggester.js";
import {
  cleanAmazonListingLine,
  normalizeAmazonAttributes,
  normalizeAmazonBulletPoints,
  normalizeAmazonDescription,
  isJunkAmazonBullet,
  isDescriptionDuplicatingBullets,
  isDescriptionDuplicatingTitle,
  isJunkAmazonDescription,
} from "./listing-text-normalize.js";

export type FetchedListingAttribute = {
  attribute: string;
  value: string;
};

export interface FetchedListing {
  productName: string;
  asin: string;
  category: string | null;
  title: string;
  bulletPoints: string[];
  imageUrls: string[];
  targetKeywords: string[];
  description: string | null;
  price: string | null;
  rating: string | null;
  attributes: FetchedListingAttribute[];
}

export function extractAsinFromUrl(url: string): string | null {
  const patterns = [
    /\/dp\/([A-Z0-9]{10})(?:\/|\?|$)/i,
    /\/gp\/product\/([A-Z0-9]{10})(?:\/|\?|$)/i,
    /\/gp\/aw\/d\/([A-Z0-9]{10})(?:\/|\?|$)/i,
    /\/gp\/offer-listing\/([A-Z0-9]{10})(?:\/|\?|$)/i,
    /\/product\/([A-Z0-9]{10})(?:\/|\?|$)/i,
    /[?&]asin=([A-Z0-9]{10})(?:&|$)/i,
    /\/([A-Z0-9]{10})(?:\/|\?|$)/i,
  ];
  for (const pattern of patterns) {
    const match = url.match(pattern);
    if (match?.[1]) return match[1].toUpperCase();
  }
  return null;
}

/** Follow Amazon short links / redirects so ASIN can be read from the final product URL. */
export async function resolveAmazonUrlForAsin(url: string): Promise<string> {
  const trimmed = url.trim();
  if (!trimmed) return trimmed;
  if (extractAsinFromUrl(trimmed)) return trimmed;

  try {
    const res = await fetch(trimmed, {
      method: "GET",
      redirect: "follow",
      headers: {
        ...BASE_HEADERS,
        // Avoid downloading full HTML when we only need the final location.
        Accept: "text/html",
      },
      signal: AbortSignal.timeout(10000),
    });
    const finalUrl = res.url?.trim();
    if (finalUrl && extractAsinFromUrl(finalUrl)) return finalUrl;
  } catch {
    /* keep original */
  }
  return trimmed;
}

function isValidAsin(str: string): boolean {
  return /^[A-Z0-9]{10}$/.test(str.trim().toUpperCase());
}

const BASE_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7",
  "Accept-Language": "en-US,en;q=0.9",
  "Accept-Encoding": "gzip, deflate, br",
  "Cache-Control": "max-age=0",
  Connection: "keep-alive",
  "Upgrade-Insecure-Requests": "1",
  "Sec-Fetch-Dest": "document",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Site": "none",
  "Sec-Fetch-User": "?1",
  "sec-ch-ua": '"Chromium";v="124", "Google Chrome";v="124", "Not-A.Brand";v="99"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"Windows"',
};

function extractMarketplaceDomain(url: string): string {
  try {
    const host = new URL(url).hostname; // e.g. www.amazon.in
    const match = host.match(/amazon\.[a-z.]+$/i);
    return match ? match[0] : "amazon.com";
  } catch {
    return "amazon.com";
  }
}

async function getSessionCookies(domain: string): Promise<string> {
  try {
    const res = await fetch(`https://www.${domain}/`, {
      headers: BASE_HEADERS,
      signal: AbortSignal.timeout(8000),
      redirect: "follow",
    });
    // Node/undici exposes multiple Set-Cookie values via getSetCookie();
    // headers.get("set-cookie") often collapses or drops them.
    const headerBag = res.headers as Headers & { getSetCookie?: () => string[] };
    const setCookies = typeof headerBag.getSetCookie === "function"
      ? headerBag.getSetCookie()
      : [];
    const raw = setCookies.length > 0
      ? setCookies
      : (res.headers.get("set-cookie") || "")
        .split(/,(?=[^;,]+=)/g)
        .map((c) => c.trim())
        .filter(Boolean);
    if (!raw.length) return "";
    return raw
      .map((c) => c.split(";")[0].trim())
      .filter(Boolean)
      .join("; ");
  } catch {
    return "";
  }
}

type AmazonPathStyle = "desktop" | "product" | "mobile";

async function fetchAmazonPage(
  asin: string,
  cookies: string,
  domain = "amazon.com",
  pathStyle: AmazonPathStyle = "desktop",
): Promise<string> {
  const path = pathStyle === "mobile"
    ? `/gp/aw/d/${asin}`
    : pathStyle === "product"
      ? `/gp/product/${asin}?th=1&psc=1`
      : `/dp/${asin}?th=1&psc=1`;
  const url = `https://www.${domain}${path}`;
  const headers: Record<string, string> = {
    ...BASE_HEADERS,
    "Accept-Language": domain.endsWith(".in") ? "en-IN,en;q=0.9" : "en-US,en;q=0.9",
    "Sec-Fetch-Site": "same-origin",
    Referer: `https://www.${domain}/`,
  };
  if (pathStyle === "mobile") {
    headers["User-Agent"] =
      "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36";
    headers["sec-ch-ua-mobile"] = "?1";
  }
  if (cookies) headers["Cookie"] = cookies;

  const res = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(15000),
    redirect: "follow",
  });

  const html = await res.text();

  // Cloudfront 503 "automated access" pages are soft-blocks — retry + SP-API fallback.
  if (
    res.status === 503
    || /automated access to Amazon data/i.test(html)
    || /Service Unavailable Error/i.test(html)
  ) {
    throw new Error("CAPTCHA");
  }

  if (!res.ok) {
    throw new Error(`Amazon returned HTTP ${res.status}`);
  }

  if (isCaptchaPage(html)) {
    throw new Error("CAPTCHA");
  }

  // Soft 404 / dog pages often return 200 with "page not found" chrome.
  if (
    /Sorry!\s*We couldn't find that page/i.test(html)
    || /dogs of Amazon/i.test(html)
    || (/Page Not Found/i.test(html) && !html.includes("productTitle"))
  ) {
    throw new Error("Amazon returned HTTP 404");
  }

  return html;
}

function extractAmazonDescription($: cheerio.CheerioAPI): string | null {
  const parts: string[] = [];
  const seen = new Set<string>();

  const pushPart = (raw: string) => {
    const text = cleanAmazonListingLine(raw, 2000);
    if (text.length < 15 || isJunkAmazonDescription(text)) return;
    const key = text.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    parts.push(text);
  };

  const proseSelectors = [
    "#productDescription p",
    "#productDescription li",
    "#productDescription_feature_div p",
    "#productDescription_feature_div li",
    "#productDescription .a-expander-content p",
    "#productDescription .a-expander-content li",
  ];
  for (const selector of proseSelectors) {
    $(selector).each((_, el) => pushPart($(el).text()));
  }

  if (parts.length === 0) {
    const block = $("#productDescription, #productDescription_feature_div").first().clone();
    block.find("#aplus, #aplus_feature_div, style, script, noscript, iframe").remove();
    pushPart(block.text());
  }

  if (parts.length === 0) {
    const aplusSelectors = [
      "#aplus .aplus-module p",
      "#aplus .aplus-module li",
      "#aplus .premium-aplus-module p",
      "#aplus .premium-aplus-module li",
      "#aplus_feature_div .aplus-module p",
      "#aplus_feature_div .premium-aplus-module p",
      "#aplus_feature_div .a-spacing-base",
    ];
    for (const selector of aplusSelectors) {
      $(selector).each((_, el) => pushPart($(el).text()));
    }
  }

  // Do NOT fall back to feature bullets or meta[name=description] here.
  // Meta description on Amazon is usually the product title (+ marketplace chrome),
  // which made Import Content show the same text under Title and Description.

  const joined = parts.join("\n\n").slice(0, 12000);
  return normalizeAmazonDescription(joined);
}

function isCaptchaPage(html: string): boolean {
  return (
    html.includes("validateCaptcha") ||
    html.includes("opfcaptcha") ||
    html.includes("Enter the characters you see below") ||
    html.includes("Sorry, we just need to make sure you") ||
    (html.includes("robot") && html.includes("automated"))
  );
}

/** Soft-block / chrome headings that must never become the product title. */
function isJunkAmazonTitle(title: string): boolean {
  const t = title.replace(/\s+/g, " ").trim().toLowerCase();
  if (!t || t.length < 8) return true;
  const exactJunk = new Set([
    "product gallery",
    "product description",
    "customer reviews",
    "from the manufacturer",
    "looking for specific info?",
    "looking for specific info",
    "videos",
    "compare with similar items",
    "frequently bought together",
    "buy now",
    "add to cart",
  ]);
  if (exactJunk.has(t)) return true;
  if (/^(product gallery|customer reviews|videos)\b/.test(t) && t.length < 40) return true;
  return false;
}

function cleanAmazonDocumentTitle(raw: string): string {
  let t = raw.replace(/\s+/g, " ").trim();
  t = t.replace(/^Amazon\.[a-z.]+:\s*Buy\s+/i, "");
  t = t.replace(/\s*:\s*Amazon\.[a-z.]+.*$/i, "");
  t = t.replace(/\s*\|\s*Amazon\.[a-z.]+.*$/i, "");
  return t.trim();
}

function extractAmazonTitle($: cheerio.CheerioAPI): string {
  const candidates: Array<string | undefined> = [
    $("#productTitle").text(),
    $("#title #productTitle").text(),
    $("#title span.a-size-large").first().text(),
    $('meta[property="og:title"]').attr("content"),
    $('meta[name="title"]').attr("content"),
    cleanAmazonDocumentTitle($("title").first().text() || ""),
    $("h1#title").text(),
    $("h1.a-size-large").text(),
  ];

  for (const raw of candidates) {
    const title = cleanAmazonListingLine(raw || "", 1000);
    if (title && !isJunkAmazonTitle(title)) return title;
  }

  let fallback = "";
  $("h1").each((_, el) => {
    if (fallback) return;
    const title = cleanAmazonListingLine($(el).text(), 1000);
    if (title && !isJunkAmazonTitle(title)) fallback = title;
  });
  return fallback;
}

/** Normalize Amazon CDN URLs and upgrade mid/large thumbs to a usable gallery size. */
function normalizeAmazonImageUrl(raw: string): string {
  let src = raw.trim()
    .replace(/\\u002F/g, "/")
    .replace(/\\\//g, "/")
    .replace(/^&\s*/, "");
  if (src.startsWith("//")) src = `https:${src}`;
  if (!/^https?:\/\//i.test(src)) return "";
  // Do not upgrade tiny video-tile / UI thumbs (<200px) into fake gallery URLs.
  const upgradeSize = (prefix: string, size: string, replacement: string) => {
    const n = Number(size);
    if (!Number.isFinite(n) || n < 200) return `${prefix}${size}_`;
    return replacement;
  };
  src = src
    .replace(/_SY(\d+)_/gi, (_, n) => upgradeSize("_SY", n, "_SL1500_"))
    .replace(/_SX(\d+)_/gi, (_, n) => upgradeSize("_SX", n, "_SL1500_"))
    .replace(/_SS(\d+)_/gi, (_, n) => upgradeSize("_SS", n, "_SL1500_"))
    .replace(/_US(\d+)_/gi, (_, n) => upgradeSize("_US", n, "_SL1500_"))
    .replace(/_AC_US(\d+)_/gi, (_, n) => upgradeSize("_AC_US", n, "_AC_SL1500_"))
    .replace(/_AC_SY(\d+)_/gi, (_, n) => upgradeSize("_AC_SY", n, "_AC_SL1500_"))
    .replace(/_AC_SX(\d+)_/gi, (_, n) => upgradeSize("_AC_SX", n, "_AC_SL1500_"));
  return src;
}

/** True for Amazon video files / video CDN / play-button chrome — never import these. */
function isAmazonVideoAssetUrl(src: string): boolean {
  const u = src.toLowerCase();
  if (/\.(mp4|m3u8|webm|mov|mkv)(?:\?|$)/i.test(u)) return true;
  if (/\/videos?\//i.test(u) || /\/vse[-_/]/i.test(u)) return true;
  if (/video\.cloudfront|amazonvideo|aiv-cdn|media-amazon\.com\/images\/S\/vse-v/i.test(u)) return true;
  if (/play[-_]?icon|video[-_]?thumb|video[-_]?poster|video[-_]?overlay/i.test(u)) return true;
  return false;
}

function pushAmazonImageUrl(urls: string[], seen: Set<string>, raw: string | undefined | null) {
  const src = normalizeAmazonImageUrl(raw || "");
  if (!src) return;
  // Product images only — never videos or video chrome.
  if (isAmazonVideoAssetUrl(src)) return;
  // Skip tracking pixels / tiny sprites that are not product shots
  if (/\/sprites\/|transparent-pixel|grey-pixel|loading-|\/images\/G\//i.test(src)) return;
  // Skip tiny video-tile / UI thumbs (e.g. _AC_SR38,50_ or _SL75_) — keep real gallery shots.
  if (/_SR\d{1,3},\d{1,3}_/i.test(src)) return;
  if (/_SL(?:[1-9]|[1-9]\d|1\d{2})_(?:\.(?:jpe?g|png|webp)|$)/i.test(src)) return;
  if (/_SS(?:[1-9]|[1-9]\d|1\d{2})_/i.test(src)) return;
  // Still images only (jpg/png/webp); reject extension-less video endpoints.
  if (!/\.(jpe?g|png|webp|gif)(?:\?|$)/i.test(src) && !/\/images\/I\//i.test(src)) return;
  if (!/m\.media-amazon\.com|images-na\.ssl-images-amazon\.com|images-eu\.ssl-images-amazon\.com/i.test(src)) {
    // Still allow rare non-CDN product hosts, but skip obvious chrome.
    if (/amazon\.(com|in|co\.uk|de|ca|com\.au)\//i.test(src) && !/\/images\//i.test(src)) return;
  }
  if (seen.has(src)) return;
  seen.add(src);
  urls.push(src);
}

/** Amazon PDP widgets that show other products' images — never treat these as this listing's gallery. */
const AMAZON_NON_GALLERY_ANCESTOR_SELECTORS = [
  "#sims-consolidated",
  "#purchase-sims-feature",
  "#similarities",
  "#sp_detail",
  "#sp_phoneapp",
  "#HLCXComparisonWidget",
  "#va-related-videos",
  "#sponsoredProducts2",
  "#sponsoredProducts",
  "[data-cel-widget*='sponsored']",
  "[data-cel-widget*='desktop-sims']",
  "[data-cel-widget*='detail-sims']",
  ".sp_offerVertical",
  "#comparison_table",
  "#cm_cr_dp_d_rating_histogram",
].join(", ");

const AMAZON_GALLERY_CONTAINER_SELECTORS = [
  "#imageBlock",
  "#imageBlock_feature_div",
  "#imageBlockNew",
  "#altImages",
  "#main-image-container",
  "#ivImagesTab",
  "#imgTagWrapperId",
  "#main-image",
].join(", ");

const AMAZON_GALLERY_JSON_MARKERS = [
  '"colorImages"',
  "'colorImages'",
  '"imageGalleryData"',
  '"ImageBlockATF"',
  '"landingImageColor"',
  '"mobileImageBlock"',
] as const;

function htmlSnippetsAroundAmazonGalleryJson(html: string, maxSlice = 100_000): string {
  const parts: string[] = [];
  for (const marker of AMAZON_GALLERY_JSON_MARKERS) {
    let start = 0;
    while (start < html.length) {
      const pos = html.indexOf(marker, start);
      if (pos === -1) break;
      parts.push(html.slice(Math.max(0, pos - 400), pos + maxSlice));
      start = pos + marker.length;
    }
  }
  return parts.join("\n");
}

function serializedAmazonGalleryDom($: cheerio.CheerioAPI): string {
  const chunks: string[] = [];
  $(AMAZON_GALLERY_CONTAINER_SELECTORS).each((_, el) => {
    const piece = $.html(el);
    if (piece) chunks.push(piece);
  });
  return chunks.join("\n");
}

function amazonRecommendationsRegionStart(html: string): number {
  const match = html.search(
    /sims-consolidated|purchase-sims-feature|sp_detail|"sp_phone_detail"|similarities_feature_div|sponsoredProducts2/i,
  );
  return match < 0 ? html.length : match;
}

function amazonUrlAppearsBeforeRecommendations(html: string, url: string): boolean {
  const recStart = amazonRecommendationsRegionStart(html);
  const needle = url.replace(/^https?:/i, "");
  const pos = html.indexOf(needle);
  if (pos < 0) {
    const enc = needle.replace(/\//g, "\\/");
    const escPos = html.indexOf(enc);
    if (escPos < 0) return false;
    return escPos < recStart;
  }
  return pos < recStart;
}

function isAmazonNonGalleryImage($: cheerio.CheerioAPI, el: any): boolean {
  const node = $(el);
  if (node.closest(AMAZON_GALLERY_CONTAINER_SELECTORS).length > 0) return false;
  return node.closest(AMAZON_NON_GALLERY_ANCESTOR_SELECTORS).length > 0;
}

function isAmazonVideoThumbnailElement($: cheerio.CheerioAPI, el: any): boolean {
  const node = $(el);
  const selfClass = `${node.attr("class") || ""} ${node.attr("id") || ""}`;
  if (/video/i.test(selfClass)) return true;
  if (node.attr("data-video-url") || node.attr("data-video-id")) return true;
  if (node.is("video, source")) return true;
  const parent = node.closest(
    [
      "li.videoThumbnail",
      "li.videoBlock",
      ".videoThumbnail",
      ".a-video",
      ".vse-video-container",
      "[data-video-url]",
      "[data-dtype='VIDEO']",
      "[data-dtype='video']",
      ".imageThumbnail.videoThumbnail",
      "#vse-related-videos",
      ".vse-player-container",
    ].join(", "),
  );
  return parent.length > 0;
}

/**
 * Amazon.in / bot HTML often sets "hiRes":null and only provides "large" / "mainUrl"
 * or data-a-dynamic-image. Prefer higher-res URLs when ranking.
 * Product still images only — never video files or video thumbnails.
 */
function collectAmazonUrlsFromScriptBlob(
  blob: string,
  imageUrls: string[],
  seenUrls: Set<string>,
  maxUrls = 20,
): void {
  const collectQuotedUrl = (key: string) => {
    const re = new RegExp(
      `"${key}"\\s*:\\s*"(https?:\\\\?/\\\\?/[^"]+|\\\\?/\\\\?/m\\.media-amazon\\.com[^"]+)"`,
      "gi",
    );
    let match: RegExpExecArray | null;
    while ((match = re.exec(blob)) !== null) {
      pushAmazonImageUrl(imageUrls, seenUrls, match[1]);
      if (imageUrls.length >= maxUrls) break;
    }
  };

  for (const key of ["hiRes", "large", "mainUrl", "thumb", "lowRes"]) {
    collectQuotedUrl(key);
    if (imageUrls.length >= maxUrls) return;
  }

  const escapedHttps = blob.match(
    /https?:\\\/\\\/(?:m\.media-amazon\.com|images-na\.ssl-images-amazon\.com|images-eu\.ssl-images-amazon\.com)\\\/images\\\/I\\\/[^"\\]+/g,
  ) || [];
  for (const raw of escapedHttps.slice(0, maxUrls)) {
    pushAmazonImageUrl(imageUrls, seenUrls, raw.replace(/\\\//g, "/"));
  }

  const plainMedia = blob.match(
    /https?:\/\/m\.media-amazon\.com\/images\/I\/[A-Za-z0-9._%-]+\.(?:jpg|jpeg|png|webp)/gi,
  ) || [];
  for (const raw of plainMedia.slice(0, maxUrls)) {
    pushAmazonImageUrl(imageUrls, seenUrls, raw);
  }
}

function extractAmazonImageUrls(html: string, $: cheerio.CheerioAPI): string[] {
  const imageUrls: string[] = [];
  const seenUrls = new Set<string>();

  // Only read gallery JSON / scripts from the main image block — not sponsored carousels.
  const galleryScriptBlob = [
    htmlSnippetsAroundAmazonGalleryJson(html),
    serializedAmazonGalleryDom($),
  ].join("\n");
  collectAmazonUrlsFromScriptBlob(galleryScriptBlob, imageUrls, seenUrls, 20);

  const galleryImgSelector = [
    "#landingImage",
    "#imgBlkFront",
    "#main-image",
    "#altImages img",
    "#imageBlock img",
    "#imageBlockNew img",
    "#ivLargeImage img",
    "#imgTagWrapperId img",
    "#ivImagesTab img",
    `${AMAZON_GALLERY_CONTAINER_SELECTORS} img[data-old-hires]`,
    `${AMAZON_GALLERY_CONTAINER_SELECTORS} img[data-a-dynamic-image]`,
    `${AMAZON_GALLERY_CONTAINER_SELECTORS} img[data-a-hires]`,
  ].join(", ");

  $(galleryImgSelector).each((_, el) => {
    if (isAmazonVideoThumbnailElement($, el)) return;
    if (isAmazonNonGalleryImage($, el)) return;
    pushAmazonImageUrl(imageUrls, seenUrls, $(el).attr("data-old-hires"));
    pushAmazonImageUrl(imageUrls, seenUrls, $(el).attr("data-a-hires"));
    const dynamic = $(el).attr("data-a-dynamic-image");
    if (dynamic) {
      try {
        const parsed = JSON.parse(dynamic) as Record<string, unknown>;
        for (const key of Object.keys(parsed)) {
          pushAmazonImageUrl(imageUrls, seenUrls, key);
        }
      } catch {
        /* ignore malformed */
      }
    }
    pushAmazonImageUrl(imageUrls, seenUrls, $(el).attr("data-src"));
    pushAmazonImageUrl(imageUrls, seenUrls, $(el).attr("src"));
  });

  // og:image is a reliable main-shot fallback when the gallery JSON is stripped.
  pushAmazonImageUrl(imageUrls, seenUrls, $('meta[property="og:image"]').attr("content"));
  pushAmazonImageUrl(imageUrls, seenUrls, $('meta[name="twitter:image"]').attr("content"));

  // Last resort: page-wide URLs only if they appear before Amazon "similar items" widgets.
  if (imageUrls.length < 2) {
    const fallbackUrls: string[] = [];
    const fallbackSeen = new Set<string>();
    collectAmazonUrlsFromScriptBlob(html, fallbackUrls, fallbackSeen, 40);
    for (const url of fallbackUrls) {
      if (!amazonUrlAppearsBeforeRecommendations(html, url)) continue;
      pushAmazonImageUrl(imageUrls, seenUrls, url);
      if (imageUrls.length >= 15) break;
    }
  }

  // Prefer fuller-size media URLs (_SL1500_ etc.) over tiny thumbs (_SY300_).
  // Bare _AC_.jpg tiles often sit next to video — keep them only as last-resort.
  const score = (url: string): number => {
    if (/_SL1[05]00_/i.test(url) || /_AC_SL1[05]00_/i.test(url)) return 4;
    if (/_SL\d{3,4}_/i.test(url)) return 3;
    if (/_AC_SL\d+/i.test(url) || /_AC_SX\d+/i.test(url)) return 2;
    if (/_AC_\.(jpe?g|png|webp)/i.test(url)) return 0;
    if (/_SY\d+_SX\d+/i.test(url) || /_SS\d+/i.test(url)) return 0;
    return 1;
  };

  // Dedupe by Amazon media id (I/XXXX) so size variants don't crowd out gallery shots.
  const byMediaId = new Map<string, string>();
  const ordered: string[] = [];
  for (const url of [...imageUrls].sort((a, b) => score(b) - score(a))) {
    if (isAmazonVideoAssetUrl(url)) continue;
    const idMatch = url.match(/\/images\/I\/([A-Za-z0-9+_-]+)/i);
    const key = idMatch?.[1]?.replace(/\._.+$/, "") || url;
    if (byMediaId.has(key)) continue;
    byMediaId.set(key, url);
    ordered.push(url);
  }

  const gallery = ordered.filter((url) => score(url) >= 2);
  // Prefer real gallery sizes; only fall back to weaker thumbs if nothing better exists.
  return (gallery.length > 0 ? gallery : ordered).slice(0, 15);
}

/** Unit tests: extract gallery image URLs from Amazon PDP HTML without network fetch. */
export function extractAmazonProductImageUrlsFromHtml(html: string): string[] {
  return extractAmazonImageUrls(html, cheerio.load(html));
}

function parseAmazonHtml(html: string, asin: string): FetchedListing {
  const $ = cheerio.load(html);

  const title = extractAmazonTitle($);

  // Only scrape real "About this item" product bullets — never page-wide list items
  // (those pull warranty / protection-plan / returns chrome on amazon.ae and similar).
  const bulletPoints: string[] = [];
  const bulletSelectors = [
    "#feature-bullets ul li span.a-list-item",
    "#feature-bullets .a-list-item",
    "#featurebullets_feature_div ul li span.a-list-item",
    "#featurebullets_feature_div .a-list-item",
    "#productFactsDesktopExpander ul li span.a-list-item",
    "#productFactsDesktop_feature_div ul li span.a-list-item",
  ];
  for (const selector of bulletSelectors) {
    if (bulletPoints.length > 0) break;
    $(selector).each((_, el) => {
      // Skip nested chrome / expander controls inside the bullet block.
      const $el = $(el);
      if ($el.closest("#warranty, #warrantyProtection, #abb-widget, .twisterSwatchWrapper").length) {
        return;
      }
      const text = cleanAmazonListingLine($el.text(), 600);
      if (text && !isJunkAmazonBullet(text)) bulletPoints.push(text);
    });
  }

  const imageUrls = extractAmazonImageUrls(html, $);

  const price =
    $(".a-price .a-offscreen").first().text().trim() ||
    $("#priceblock_ourprice").text().trim() ||
    null;

  const rating =
    $("span[data-hook='rating-out-of-text']").text().trim() ||
    $(".a-icon-star .a-icon-alt").first().text().trim() ||
    null;

  const category =
    $("#wayfinding-breadcrumbs_feature_div .a-link-normal").last().text().trim() ||
    null;

  const attributes: FetchedListingAttribute[] = [];
  const pushAttr = (attribute: string, value: string) => {
    const a = attribute.replace(/[\u200e\u200f\u202a-\u202e]/g, "").replace(/\s+/g, " ").trim()
      .replace(/:$/, "");
    const v = value.replace(/[\u200e\u200f\u202a-\u202e]/g, "").replace(/\s+/g, " ").trim();
    if (!a || !v || a.length > 160 || v.length > 800) return;
    if (/^(customer reviews|best sellers rank|\/dp\/)/i.test(a)) return;
    if (attributes.some((row) => row.attribute.toLowerCase() === a.toLowerCase())) return;
    attributes.push({ attribute: a, value: v });
  };

  const attributeRowSelectors = [
    "#productDetails_techSpec_section_1 tr",
    "#productDetails_techSpec_section_2 tr",
    "#productDetails_detailBullets_sections1 tr",
    "#productDetails_db_sections tr",
    "#productDetails_db_detailBullets_sections1 tr",
    "#productDetails_expanderTables_depthLeftSections tr",
    "#productDetails_expanderTables_depthRightSections tr",
    "#technicalSpecifications_section_1 tr",
    "#technicalSpecifications_feature_div tr",
    "#prodDetails table tr",
    "#productOverview_feature_div tr",
    "#poExpander table tr",
    "table.prodDetTable tr",
    "table.a-keyvalue.prodDetTable tr",
    "table.a-keyvalue tr",
  ].join(", ");

  $(attributeRowSelectors).each((_, row) => {
    const $row = $(row);
    const th = $row.find("th, td.a-span3, td.prodDetSectionEntry.a-text-bold, .prodDetSectionEntry.a-text-bold").first();
    const td = $row.find("td.a-span9, td:not(.a-span3)").last();
    if (th.length && td.length && th[0] !== td[0]) {
      pushAttr(th.text(), td.text());
      return;
    }
    const cells = $row.find("th, td");
    if (cells.length >= 2) {
      pushAttr($(cells[0]).text(), $(cells[1]).text());
    }
  });

  $("#detailBullets_feature_div li, #detailBulletsWrapper_feature_div li").each((_, el) => {
    const bold = $(el).find(".a-text-bold").first().text().replace(/\s+/g, " ").trim();
    if (bold) {
      const full = $(el).text().replace(/\s+/g, " ").trim();
      const value = full.slice(bold.length).replace(/^[:\s]+/, "").trim();
      pushAttr(bold.replace(/:$/, ""), value);
      return;
    }
    const text = $(el).text().replace(/\s+/g, " ").trim();
    const colon = text.indexOf(":");
    if (colon > 0 && colon < 80) {
      pushAttr(text.slice(0, colon), text.slice(colon + 1));
    }
  });

  const keywords = extractKeywordsFromListing(title, bulletPoints);
  const productName = title.split(",")[0]?.trim() || title.slice(0, 80) || "Product";

  const normalizedBullets = normalizeAmazonBulletPoints(bulletPoints);
  const normalizedAttributes = normalizeAmazonAttributes(attributes);
  const cleanTitle = cleanAmazonListingLine(title, 1000);
  const cleanProductName = cleanAmazonListingLine(productName, 160) || cleanTitle.slice(0, 80) || "Product";

  // Keep description independent of bullets/title so Content doesn't duplicate fields.
  let description = extractAmazonDescription($);
  if (
    isDescriptionDuplicatingBullets(description, normalizedBullets)
    || isDescriptionDuplicatingTitle(description, cleanTitle)
  ) {
    description = null;
  }

  return {
    productName: cleanProductName,
    asin,
    category: category ? cleanAmazonListingLine(category, 160) : null,
    title: cleanTitle,
    bulletPoints: normalizedBullets,
    imageUrls: imageUrls.slice(0, 15),
    targetKeywords: keywords,
    description,
    price,
    rating,
    attributes: normalizedAttributes,
  };
}

function listingRichnessScore(listing: FetchedListing): number {
  const descLen = listing.description?.trim().length ?? 0;
  const weakDesc = !listing.description || isJunkAmazonDescription(listing.description);
  return (
    (listing.imageUrls?.length ?? 0) * 4
    + (listing.bulletPoints?.length ?? 0) * 3
    + (listing.attributes?.length ?? 0) * 5
    + (weakDesc ? 0 : Math.min(descLen, 2000) / 40)
    + Math.min(listing.title?.length ?? 0, 300) / 50
  );
}

function isRichAmazonListing(listing: FetchedListing): boolean {
  const images = listing.imageUrls?.length ?? 0;
  const bullets = listing.bulletPoints?.length ?? 0;
  const attrs = listing.attributes?.length ?? 0;
  const descOk = Boolean(listing.description?.trim()) && !isJunkAmazonDescription(listing.description || "");
  return images >= 5 && bullets >= 5 && attrs >= 8 && descOk;
}

/** Merge desktop overview + mobile tech-spec pages into one fuller listing. */
function mergeFetchedListings(primary: FetchedListing, secondary: FetchedListing): FetchedListing {
  const title = (secondary.title?.length || 0) > (primary.title?.length || 0)
    ? secondary.title
    : primary.title;
  const productName = (secondary.productName?.length || 0) > (primary.productName?.length || 0)
    ? secondary.productName
    : primary.productName;

  const bulletPoints = normalizeAmazonBulletPoints([
    ...(primary.bulletPoints ?? []),
    ...(secondary.bulletPoints ?? []),
  ]);
  const attributes = normalizeAmazonAttributes([
    ...(primary.attributes ?? []),
    ...(secondary.attributes ?? []),
  ]);

  const imageUrls: string[] = [];
  const seenImg = new Set<string>();
  for (const url of [...(primary.imageUrls ?? []), ...(secondary.imageUrls ?? [])]) {
    const idMatch = url.match(/\/images\/I\/([A-Za-z0-9+_-]+)/i);
    const key = idMatch?.[1]?.replace(/\._.+$/, "") || url;
    if (seenImg.has(key)) continue;
    seenImg.add(key);
    imageUrls.push(url);
  }

  const pickDesc = (...candidates: Array<string | null | undefined>) => {
    let best: string | null = null;
    for (const c of candidates) {
      const n = normalizeAmazonDescription(c);
      if (!n) continue;
      if (!best || n.length > best.length) best = n;
    }
    return best;
  };

  const cleanMergedTitle = cleanAmazonListingLine(title, 1000) || title;
  let description = pickDesc(primary.description, secondary.description);
  if (
    isDescriptionDuplicatingBullets(description, bulletPoints)
    || isDescriptionDuplicatingTitle(description, cleanMergedTitle)
  ) {
    description = null;
  }

  return {
    productName: cleanAmazonListingLine(productName, 160) || productName,
    asin: primary.asin || secondary.asin,
    category: primary.category || secondary.category,
    title: cleanMergedTitle,
    bulletPoints,
    imageUrls: imageUrls.slice(0, 15),
    targetKeywords: extractKeywordsFromListing(title, bulletPoints),
    description,
    price: primary.price || secondary.price,
    rating: primary.rating || secondary.rating,
    attributes,
  };
}

const ASIN_ONLY_MARKETPLACE_FALLBACKS = [
  "amazon.com",
  "amazon.in",
  "amazon.co.uk",
  "amazon.de",
  "amazon.ca",
  "amazon.com.au",
] as const;

/** Per-domain rounds with fresh cookies (Amazon 404/soft-block is intermittent). */
const DOMAIN_FETCH_ROUNDS = 4;
/** Extra full passes on the same preferred domain before giving up (URL imports). */
const PREFERRED_DOMAIN_PASSES = 3;
/** Marketplace walks for ASIN-only imports (no URL marketplace to honor). */
const ASIN_ONLY_MARKETPLACE_PASSES = 2;
/** Longer backoff reduces first-click soft-block failures from cloud IPs. */
const RETRY_BACKOFF_MS = [700, 1200, 2000, 2800] as const;
/** Soft cap across all page GETs for one import (avoids multi-minute hangs). */
const MAX_TOTAL_PAGE_ATTEMPTS = 48;
/** Cap when locked to one marketplace (URL imports) — spend budget on correct data. */
const MAX_PREFERRED_DOMAIN_PAGE_ATTEMPTS = 40;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryBackoffMs(index: number): number {
  const base = RETRY_BACKOFF_MS[Math.min(Math.max(index, 0), RETRY_BACKOFF_MS.length - 1)];
  // Small jitter so repeated first-clicks do not stampede the same soft-block path.
  return base + Math.floor(Math.random() * 250);
}

function isRetryableAmazonScrapeError(message: string): boolean {
  return /captcha|404|HTTP 404|HTTP 5\d\d|not found|no product page|could not extract|incomplete product page|missing images|loaded incorrectly|timed out|timeout|ECONNRESET|fetch failed|network/i.test(
    message,
  );
}

function assertUsableAmazonListing(listing: FetchedListing): void {
  if (!listing.title?.trim() || isJunkAmazonTitle(listing.title)) {
    throw new Error(
      "Could not extract product data from Amazon. The page may have loaded incorrectly. "
        + "Please try again or use the manual entry option.",
    );
  }

  // Soft-block / partial HTML often returns a title without the product gallery.
  // Treat missing images as failure so retries keep going instead of importing junk.
  if (!listing.imageUrls?.length) {
    throw new Error(
      "Amazon returned an incomplete product page (missing images). "
        + "Please try again or connect Amazon on Marketplaces for SP-API.",
    );
  }

  const noBullets = !listing.bulletPoints?.length;
  const weakDescription =
    !listing.description?.trim()
    || isJunkAmazonDescription(listing.description)
    || /^Amazon\./i.test(listing.description.trim())
    || /^Buy\s+/i.test(listing.description.trim());
  if (noBullets && weakDescription) {
    throw new Error(
      "Amazon returned an incomplete product page (missing details). "
        + "Please try again or connect Amazon on Marketplaces for SP-API.",
    );
  }
}

function marketplaceOrder(preferredDomain: string): string[] {
  const preferred = preferredDomain || "amazon.com";
  return [
    preferred,
    ...ASIN_ONLY_MARKETPLACE_FALLBACKS.filter((d) => d !== preferred),
  ];
}

async function fetchListingByAsinOnDomain(
  normalizedAsin: string,
  domain: string,
  attemptBudget: { remaining: number },
): Promise<FetchedListing> {
  let sawCaptcha = false;
  let lastError: Error | null = null;
  let best: FetchedListing | null = null;

  for (let round = 0; round < DOMAIN_FETCH_ROUNDS; round++) {
    if (attemptBudget.remaining <= 0) break;

    if (round > 0) {
      await sleep(retryBackoffMs(round - 1));
    }

    // Fresh session cookies each round — second user clicks often worked because of this.
    const cookies = await getSessionCookies(domain);
    // Prefer desktop + mobile in the same round so overview attrs merge with tech specs.
    const attempts: Array<{ cookies: string; pathStyle: AmazonPathStyle }> = [
      { cookies, pathStyle: "desktop" },
      { cookies, pathStyle: "mobile" },
      { cookies: "", pathStyle: "desktop" },
      { cookies: "", pathStyle: "mobile" },
      { cookies, pathStyle: "product" },
      { cookies: "", pathStyle: "product" },
    ];

    for (let i = 0; i < attempts.length; i++) {
      const attempt = attempts[i]!;
      if (attemptBudget.remaining <= 0) break;
      if (i > 0) {
        await sleep(180 + Math.floor(Math.random() * 120));
      }
      attemptBudget.remaining -= 1;

      try {
        const html = await fetchAmazonPage(
          normalizedAsin,
          attempt.cookies,
          domain,
          attempt.pathStyle,
        );
        const listing = parseAmazonHtml(html, normalizedAsin);
        assertUsableAmazonListing(listing);
        best = best ? mergeFetchedListings(best, listing) : listing;
        if (isRichAmazonListing(best)) {
          return best;
        }
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        if (lastError.message === "CAPTCHA") {
          sawCaptcha = true;
        }
        // 404 / CAPTCHA / empty parse: keep trying styles and later rounds.
        if (!isRetryableAmazonScrapeError(lastError.message) && lastError.message !== "CAPTCHA") {
          // Still try remaining styles in this round; only hard-fail after the domain budget.
          continue;
        }
      }
    }

    // After a full round with usable data, keep going one more round only if still thin.
    if (best && round >= 1 && listingRichnessScore(best) >= 40) {
      return best;
    }
  }

  if (best) return best;

  if (sawCaptcha && (!lastError || /404|not found/i.test(lastError.message))) {
    throw new Error(
      "Amazon blocked this request (CAPTCHA). This happens when fetching from cloud servers. " +
        "Connect Amazon on Marketplaces to fetch via SP-API, or use the manual entry option.",
    );
  }

  throw lastError ?? new Error(`Amazon returned no product page for ${normalizedAsin}.`);
}

/**
 * Retry hard on a single marketplace only.
 * Used for pasted product URLs so we never return another region's listing
 * (same ASIN on amazon.com vs amazon.in can differ).
 */
async function fetchListingOnPreferredDomainOnly(
  normalizedAsin: string,
  preferredDomain: string,
): Promise<FetchedListing> {
  const domain = preferredDomain || "amazon.com";
  const attemptBudget = { remaining: MAX_PREFERRED_DOMAIN_PAGE_ATTEMPTS };
  let lastError: Error | undefined;

  for (let pass = 0; pass < PREFERRED_DOMAIN_PASSES; pass++) {
    if (attemptBudget.remaining <= 0) break;
    if (pass > 0) {
      await sleep(retryBackoffMs(pass));
    }
    try {
      return await fetchListingByAsinOnDomain(normalizedAsin, domain, attemptBudget);
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (isRetryableAmazonScrapeError(lastError.message) || lastError.message.includes("CAPTCHA")) {
        continue;
      }
      break;
    }
  }

  if (lastError && /captcha/i.test(lastError.message)) {
    throw lastError;
  }

  throw lastError ?? new Error(
    `Could not fetch listing for ASIN ${normalizedAsin} on ${domain} after automatic retries. `
      + "Connect Amazon on Marketplaces for SP-API, or try again in a moment.",
  );
}

/**
 * ASIN-only path (no marketplace URL): may walk common marketplaces.
 * Do not use this for URL imports — that would return wrong regional data.
 */
async function fetchListingAcrossMarketplacesForAsinOnly(
  normalizedAsin: string,
  preferredDomain = "amazon.com",
): Promise<FetchedListing> {
  const domainsToTry = marketplaceOrder(preferredDomain);
  const attemptBudget = { remaining: MAX_TOTAL_PAGE_ATTEMPTS };
  let lastError: Error | undefined;

  for (let pass = 0; pass < ASIN_ONLY_MARKETPLACE_PASSES; pass++) {
    if (attemptBudget.remaining <= 0) break;
    if (pass > 0) {
      await sleep(retryBackoffMs(pass));
    }

    for (const marketplace of domainsToTry) {
      if (attemptBudget.remaining <= 0) break;
      try {
        return await fetchListingByAsinOnDomain(normalizedAsin, marketplace, attemptBudget);
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        if (isRetryableAmazonScrapeError(lastError.message) || lastError.message.includes("CAPTCHA")) {
          continue;
        }
        continue;
      }
    }
  }

  if (lastError && /captcha/i.test(lastError.message)) {
    throw lastError;
  }

  throw lastError ?? new Error(
    `Could not fetch listing for ASIN ${normalizedAsin} after automatic retries. `
      + "Paste the full product URL from your marketplace, or connect Amazon for SP-API.",
  );
}

/**
 * Short TTL cache so a second Fetch of the same product does not re-hit Amazon soft-blocks.
 * Fresh hits skip Amazon entirely; stale hits are only used when a re-scrape fails.
 */
const AMAZON_SCRAPE_CACHE_FRESH_MS = 15 * 60 * 1000;
const AMAZON_SCRAPE_CACHE_STALE_MS = 2 * 60 * 60 * 1000;
const amazonScrapeCache = new Map<string, { listing: FetchedListing; cachedAt: number }>();

function amazonScrapeCacheKey(asin: string, domain: string): string {
  return `${domain.toLowerCase()}::${asin.trim().toUpperCase()}`;
}

function cloneCachedListing(listing: FetchedListing): FetchedListing {
  return {
    ...listing,
    bulletPoints: [...(listing.bulletPoints ?? [])],
    imageUrls: [...(listing.imageUrls ?? [])],
    targetKeywords: [...(listing.targetKeywords ?? [])],
    attributes: (listing.attributes ?? []).map((row) => ({ ...row })),
  };
}

function readAmazonScrapeCache(
  asin: string,
  domain: string,
  opts: { allowStale?: boolean } = {},
): FetchedListing | null {
  const key = amazonScrapeCacheKey(asin, domain);
  const hit = amazonScrapeCache.get(key);
  if (!hit) return null;
  const age = Date.now() - hit.cachedAt;
  if (age <= AMAZON_SCRAPE_CACHE_FRESH_MS) {
    return cloneCachedListing(hit.listing);
  }
  if (opts.allowStale && age <= AMAZON_SCRAPE_CACHE_STALE_MS) {
    return cloneCachedListing(hit.listing);
  }
  if (age > AMAZON_SCRAPE_CACHE_STALE_MS) {
    amazonScrapeCache.delete(key);
  }
  return null;
}

function writeAmazonScrapeCache(asin: string, domain: string, listing: FetchedListing): void {
  try {
    assertUsableAmazonListing(listing);
  } catch {
    return;
  }
  amazonScrapeCache.set(amazonScrapeCacheKey(asin, domain), {
    listing: cloneCachedListing(listing),
    cachedAt: Date.now(),
  });
  // Bound memory: drop oldest entries if the map grows large.
  if (amazonScrapeCache.size > 200) {
    const oldest = amazonScrapeCache.keys().next().value;
    if (oldest) amazonScrapeCache.delete(oldest);
  }
}

export async function fetchListingByAsin(asin: string, domain = "amazon.com"): Promise<FetchedListing> {
  const normalizedAsin = asin.trim().toUpperCase();
  if (!isValidAsin(normalizedAsin)) {
    throw new Error(`Invalid ASIN format: ${asin}. Must be 10 alphanumeric characters (e.g. B09G9FPHY6).`);
  }

  const preferredDomain = domain || "amazon.com";
  const cached = readAmazonScrapeCache(normalizedAsin, preferredDomain);
  if (cached) return cached;

  try {
    // ASIN-only: no pasted marketplace — cross-marketplace search is allowed.
    const listing = await fetchListingAcrossMarketplacesForAsinOnly(normalizedAsin, preferredDomain);
    writeAmazonScrapeCache(normalizedAsin, preferredDomain, listing);
    return listing;
  } catch (err) {
    // Stale-while-error: if Amazon soft-blocks a re-fetch, reuse the last good scrape.
    const fallback = readAmazonScrapeCache(normalizedAsin, preferredDomain, { allowStale: true });
    if (fallback) return fallback;
    throw err;
  }
}

export async function fetchListingByUrl(url: string): Promise<FetchedListing> {
  const resolvedUrl = await resolveAmazonUrlForAsin(url);
  const asin = extractAsinFromUrl(resolvedUrl);
  if (!asin) {
    throw new Error(
      "Could not find an ASIN in that URL. Paste a full Amazon product page link that includes /dp/ASIN "
      + "(e.g. https://www.amazon.in/dp/B09G9FPHY6), or enter the 10-character ASIN alone.",
    );
  }
  const preferredDomain = extractMarketplaceDomain(resolvedUrl);
  const cached = readAmazonScrapeCache(asin, preferredDomain);
  if (cached) return cached;

  try {
    // URL imports stay on the pasted marketplace only (no silent .com/.uk substitute).
    const listing = await fetchListingOnPreferredDomainOnly(asin, preferredDomain);
    writeAmazonScrapeCache(asin, preferredDomain, listing);
    return listing;
  } catch (err) {
    const fallback = readAmazonScrapeCache(asin, preferredDomain, { allowStale: true });
    if (fallback) return fallback;
    throw err;
  }
}

export async function fetchListing(input: { asin?: string; url?: string }): Promise<FetchedListing> {
  if (input.asin) return fetchListingByAsin(input.asin);
  if (input.url) return fetchListingByUrl(input.url);
  throw new Error("Either asin or url must be provided");
}

/**
 * Lightweight scrape for Product description / A+ prose only.
 * Used when SP-API/catalog already supplied title/bullets/images but no description.
 * Does not fall back to feature bullets (those stay in bulletPoints).
 */
export async function scrapeAmazonProductDescription(opts: {
  asin: string;
  domain?: string;
  url?: string;
}): Promise<string | null> {
  const asin = opts.asin.trim().toUpperCase();
  if (!isValidAsin(asin)) return null;

  let domain = (opts.domain || "").trim().toLowerCase();
  if (!domain && opts.url?.trim()) {
    try {
      const resolved = await resolveAmazonUrlForAsin(opts.url);
      domain = extractMarketplaceDomain(resolved);
    } catch {
      domain = "amazon.com";
    }
  }
  if (!domain) domain = "amazon.com";

  // Prefer a fresh full-listing cache hit that already has a real description.
  const cached = readAmazonScrapeCache(asin, domain, { allowStale: true });
  if (
    cached?.description?.trim()
    && !isJunkAmazonDescription(cached.description)
    && !isDescriptionDuplicatingBullets(cached.description, cached.bulletPoints)
    && !isDescriptionDuplicatingTitle(cached.description, cached.title)
  ) {
    return cached.description.trim();
  }

  const attemptBudget = { remaining: 8 };
  const pathStyles: AmazonPathStyle[] = ["desktop", "product", "mobile"];

  for (let round = 0; round < 2; round++) {
    const cookies = await getSessionCookies(domain);
    for (const pathStyle of pathStyles) {
      if (attemptBudget.remaining <= 0) break;
      attemptBudget.remaining -= 1;
      try {
        const html = await fetchAmazonPage(asin, cookies, domain, pathStyle);
        const $ = cheerio.load(html);
        const title = extractAmazonTitle($);
        const description = extractAmazonDescription($);
        if (
          description?.trim()
          && !isJunkAmazonDescription(description)
          && !isDescriptionDuplicatingTitle(description, title)
        ) {
          return description.trim();
        }
      } catch {
        // Soft-block / captcha / 404 — try next style/round.
      }
    }
  }

  return null;
}
