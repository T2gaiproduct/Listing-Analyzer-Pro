import { normalizeBulletPoint } from "@/lib/listing-content-format";

/** Plain text safe for Overview bullets and titles (no raw HTML / entities). */
export function isJunkListingDescription(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  if (/\.aplus-v2\b|\.premium-aplus-module\b/i.test(t)) return true;
  if (/\bfunction\s+logShoppableMetrics/i.test(t) || /\bwindow\.ue\b/i.test(t)) return true;
  if (/\{\s*position\s*:/i.test(t) && /overflow\s*:/i.test(t)) return true;
  const braces = (t.match(/[{}]/g) ?? []).length;
  return braces >= 6 && braces / Math.max(t.length, 1) > 0.015;
}

export function displayListingDescription(text: string | null | undefined): string | null {
  const trimmed = text?.trim();
  if (!trimmed || isJunkListingDescription(trimmed)) return null;
  return cleanListingDisplayText(trimmed);
}

/** Hide description when it is just the bullet list glued together (duplicate Content panel). */
export function isDescriptionDuplicatingBullets(
  description: string | null | undefined,
  bullets: string[] | null | undefined,
): boolean {
  const desc = cleanListingDisplayText(description || "").toLowerCase();
  const list = (bullets ?? [])
    .map((b) => cleanListingDisplayText(b))
    .filter(Boolean);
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
  return cleanListingDisplayText(text || "")
    .toLowerCase()
    .replace(/\s*[:|]\s*amazon\.[a-z.]+.*$/i, "")
    .replace(/\s*[:|]\s*(grocery|electronics|home|kitchen|beauty|fashion)\s*$/i, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Hide description when it is basically the product title (meta/og chrome). */
export function isDescriptionDuplicatingTitle(
  description: string | null | undefined,
  title: string | null | undefined,
): boolean {
  const desc = normalizeForTitleCompare(description || "");
  const ttl = normalizeForTitleCompare(title || "");
  if (!desc || !ttl || desc.length < 20) return false;
  if (desc === ttl) return true;
  if (desc.startsWith(ttl) || ttl.startsWith(desc)) {
    const longer = Math.max(desc.length, ttl.length);
    const shorter = Math.min(desc.length, ttl.length);
    if (shorter / longer >= 0.85) return true;
  }
  return false;
}

export function cleanListingDisplayText(text: string): string {
  const decoded = text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
  const withoutTags = decoded.replace(/<[^>]*>/g, " ");
  return normalizeBulletPoint(withoutTags.replace(/\s+/g, " "));
}
