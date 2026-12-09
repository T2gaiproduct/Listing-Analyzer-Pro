import * as cheerio from "cheerio";

const JUNK_BULLET_PATTERNS = [
  /image not available/i,
  /image unavailable/i,
  /^\s*<\s*img\b/i,
  /\bbrand deals\b/i,
  /make sure this fits/i,
  /^see more/i,
  /^click to open/i,
  /^visit the/i,
  /^sponsored/i,
  // Warranty / protection-plan / returns chrome scraped from wrong page sections (esp. amazon.ae).
  /\baccidental damage plan\b/i,
  /\bextended warranty\b/i,
  /\bprotection plan\b/i,
  /\bdigital(?:ly)? fulfilled\b/i,
  /\bno physical kit\b/i,
  /\bcracked screens?\b/i,
  /\bbuyer\/?seller messages\b/i,
  /\bgo to orders\b/i,
  /\bselect a refund method\b/i,
  /\boriginal packaging\b/i,
  /\bamazon gift coupon\b/i,
  /\binternational coverage\b/i,
  /\bunlimited number of claims\b/i,
  /\bhelpline\b/i,
  /\bprice in (uae|ksa|india|uk|usa)\b/i,
  /\bfree returns?\b/i,
  /\breturn (this|the) item\b/i,
  /\bshipping (rates?|details|and returns)\b/i,
  /\bcust(omer)? service\b.*\b(call|phone|hotline)\b/i,
  /^\s*whats?\s*covered\b/i,
  /^\s*delivery\s*&\s*claim\b/i,
  /^\s*validity\b/i,
  /^\s*fulfillment\b/i,
  /\bplan will be digitally\b/i,
  /\bnew devices or appliances\b/i,
];

export function decodeHtmlEntities(text: string): string {
  if (!text.includes("&")) return text;
  try {
    return cheerio.load(`<span>${text}</span>`)("span").text();
  } catch {
    return text
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'");
  }
}

export function stripHtmlToPlainText(html: string): string {
  const trimmed = html.trim();
  if (!trimmed) return "";
  if (!/[<>]/.test(trimmed) && !trimmed.includes("&lt;")) {
    return decodeHtmlEntities(trimmed).replace(/\s+/g, " ").trim();
  }
  const plain = cheerio.load(`<body>${trimmed}</body>`)("body").text();
  return decodeHtmlEntities(plain).replace(/\s+/g, " ").trim();
}

export function cleanAmazonListingLine(text: string, maxLen = 500): string {
  let line = stripHtmlToPlainText(text);
  line = line.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
  if (line.length > maxLen) line = `${line.slice(0, maxLen - 1)}…`;
  return line;
}

export function isJunkAmazonBullet(text: string): boolean {
  const line = cleanAmazonListingLine(text, 600);
  if (line.length < 12) return true;
  if (JUNK_BULLET_PATTERNS.some((re) => re.test(line))) return true;
  if (/^colour\s*:?\s*$/i.test(line)) return true;
  if (/^color\s*:?\s*$/i.test(line)) return true;
  // Warranty add-on / policy blocks are often long legalistic paragraphs, not product features.
  if (
    /\b(warranty|protection plan|damage plan|refund|return policy|claim)\b/i.test(line)
    && /\b(amazon|plan|months?|repair|replacement|reimbursement)\b/i.test(line)
  ) {
    return true;
  }
  const alpha = line.replace(/[^a-zA-Z]/g, "");
  if (alpha.length < 4) return true;
  return false;
}

export function normalizeAmazonBulletPoints(bullets: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of bullets) {
    const line = cleanAmazonListingLine(raw, 600);
    if (!line || isJunkAmazonBullet(line)) continue;
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(line);
  }
  // Amazon listings often have 5–10 bullets; keep the full useful set.
  return out.slice(0, 12);
}

/** True when description is just "About this item" bullets glued together (would duplicate UI). */
export function isDescriptionDuplicatingBullets(
  description: string | null | undefined,
  bullets: string[] | null | undefined,
): boolean {
  const desc = cleanAmazonListingLine(description || "", 12000).toLowerCase();
  const list = (bullets ?? []).map((b) => cleanAmazonListingLine(b, 600)).filter(Boolean);
  if (!desc || list.length === 0) return false;

  const joinedNn = list.join("\n\n").toLowerCase();
  const joinedSpace = list.join(" ").toLowerCase();
  if (desc === joinedNn || desc === joinedSpace) return true;

  const hits = list.filter((b) => {
    const needle = b.toLowerCase().slice(0, Math.min(48, b.length));
    return needle.length >= 12 && desc.includes(needle);
  }).length;
  return hits >= Math.max(2, Math.ceil(list.length * 0.7));
}

function normalizeForTitleCompare(text: string): string {
  return cleanAmazonListingLine(text, 12000)
    .toLowerCase()
    // Strip marketplace chrome that often trails document/meta titles.
    .replace(/\s*[:|]\s*amazon\.[a-z.]+.*$/i, "")
    .replace(/\s*[:|]\s*(grocery|electronics|home|kitchen|beauty|fashion)\s*$/i, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** True when description is basically the product title (meta/og chrome), not real prose. */
export function isDescriptionDuplicatingTitle(
  description: string | null | undefined,
  title: string | null | undefined,
): boolean {
  const desc = normalizeForTitleCompare(description || "");
  const ttl = normalizeForTitleCompare(title || "");
  if (!desc || !ttl || desc.length < 20) return false;
  if (desc === ttl) return true;
  // Meta description is often the title with minor trailing differences.
  if (desc.startsWith(ttl) || ttl.startsWith(desc)) {
    const longer = Math.max(desc.length, ttl.length);
    const shorter = Math.min(desc.length, ttl.length);
    if (shorter / longer >= 0.85) return true;
  }
  return false;
}

/** Reject Amazon A+ embedded CSS/JS and other non-prose scraped into description fields. */
export function isJunkAmazonDescription(text: string): boolean {
  const line = text.trim();
  if (line.length < 20) return true;
  // Meta / document chrome masquerading as product description.
  if (/^Amazon\.[a-z.]+\s*:/i.test(line)) return true;
  if (/\bAmazon\.[a-z.]+\s*:\s*(Grocery|Electronics|Home)/i.test(line)) return true;
  if (/^Buy\s+.+\s+online/i.test(line)) return true;
  if (/\.aplus-v2\b|\.premium-aplus-module\b|\.aplus-module\b/i.test(line)) return true;
  if (/function\s*\(\s*\)/i.test(line) || /\bfunction\s+logShoppableMetrics/i.test(line)) return true;
  if (/\bwindow\.(ue|Amazon)\b/i.test(line)) return true;
  if (/\{\s*position\s*:/i.test(line) && /overflow\s*:/i.test(line)) return true;
  const braces = (line.match(/[{}]/g) ?? []).length;
  if (braces >= 6 && braces / Math.max(line.length, 1) > 0.015) return true;
  const semicolons = (line.match(/;/g) ?? []).length;
  const colons = (line.match(/:/g) ?? []).length;
  if (semicolons > 12 && colons > 15 && line.length > 400) return true;
  const words = line.match(/[a-zA-Z]{3,}/g) ?? [];
  if (words.length < 6 && line.length > 250) return true;
  return false;
}

export function normalizeAmazonDescription(text: string | null | undefined): string | null {
  if (!text?.trim()) return null;
  const cleaned = cleanAmazonListingLine(text, 12000);
  if (!cleaned || isJunkAmazonDescription(cleaned)) return null;
  return cleaned;
}

export function normalizeAmazonAttributes(
  rows: Array<{ attribute: string; value: string }>,
): Array<{ attribute: string; value: string }> {
  const out: Array<{ attribute: string; value: string }> = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const attribute = cleanAmazonListingLine(row.attribute, 160);
    const value = cleanAmazonListingLine(
      row.value.replace(/[\u200e\u200f\u202a-\u202e]/g, ""),
      800,
    );
    if (!attribute || !value) continue;
    const key = attribute.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ attribute, value });
  }
  return out.slice(0, 80);
}
