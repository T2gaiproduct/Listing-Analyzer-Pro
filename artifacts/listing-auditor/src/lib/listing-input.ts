/** Amazon ASIN: 10 alphanumeric characters */
const AMAZON_ASIN_RE = /^[A-Z0-9]{10}$/i;

const HAS_PROTOCOL_RE = /^https?:\/\//i;

/** Hostname with TLD, optional www — e.g. walmart.com, shop.example.co.uk */
const DOMAIN_LIKE_RE = /^(www\.)?[a-z0-9][-a-z0-9]*(\.[a-z0-9][-a-z0-9]*)+([/?#]|$)/i;

const AMAZON_HOST_RE = /(^|\.)amazon\.[a-z.]+$/i;

export type ListingFetchInput = { asin?: string; url?: string };

/** Extract a 10-character ASIN from common Amazon product URL shapes. */
export function extractAsinFromAmazonUrl(url: string): string | null {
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

function isAmazonProductUrl(url: string): boolean {
  try {
    return AMAZON_HOST_RE.test(new URL(url).hostname);
  } catch {
    return /amazon\./i.test(url);
  }
}

/**
 * Normalize user input into either an Amazon ASIN or a product page URL.
 * Accepts full URLs, bare domains (https:// added), and Amazon ASINs.
 * Amazon product URLs also include the extracted ASIN so fetch can fall back
 * across marketplaces the same way ASIN-only import does.
 */
export function parseListingFetchInput(raw: string): ListingFetchInput {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Enter a product page URL or Amazon ASIN.");
  }

  if (HAS_PROTOCOL_RE.test(trimmed) || DOMAIN_LIKE_RE.test(trimmed)) {
    const url = HAS_PROTOCOL_RE.test(trimmed) ? trimmed : `https://${trimmed}`;
    if (isAmazonProductUrl(url)) {
      const asin = extractAsinFromAmazonUrl(url);
      if (asin) return { asin, url };
    }
    return { url };
  }

  const asinCandidate = trimmed.replace(/^(asin:?\s*)/i, "").trim().toUpperCase();
  if (AMAZON_ASIN_RE.test(asinCandidate)) {
    return { asin: asinCandidate };
  }

  // Slugs/paths without a clear domain — still try as URL
  if (trimmed.includes("/")) {
    const url = `https://${trimmed}`;
    if (isAmazonProductUrl(url)) {
      const asin = extractAsinFromAmazonUrl(url);
      if (asin) return { asin, url };
    }
    return { url };
  }

  throw new Error(
    "Enter a valid product page URL (Amazon, Shopify, Walmart, eBay, Etsy, etc.) or a 10-character Amazon ASIN.",
  );
}

export function isLikelyProductUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (HAS_PROTOCOL_RE.test(trimmed) || DOMAIN_LIKE_RE.test(trimmed)) return true;
  if (trimmed.includes("/")) return true;
  return false;
}

/**
 * If the raw field is an Amazon product URL with an extractable ASIN,
 * return that ASIN (uppercase). Already-ASIN input returns null (no change).
 */
export function amazonUrlToAsinIfPresent(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = parseListingFetchInput(trimmed);
    if (parsed.asin && parsed.url) return parsed.asin;
  } catch {
    /* ignore invalid input while typing */
  }
  return null;
}
