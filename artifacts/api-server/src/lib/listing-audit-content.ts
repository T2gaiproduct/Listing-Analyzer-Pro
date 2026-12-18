import { createHash } from "node:crypto";

/** Normalize listing image URL for fingerprinting (strip volatile query/hash). */
export function normalizeListingImageUrlForFingerprint(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("data:image/")) {
    // Stable enough for equality without hashing megabytes of base64.
    return `data:${trimmed.slice(0, 64)}:${trimmed.length}`;
  }
  try {
    if (/^https?:\/\//i.test(trimmed)) {
      const u = new URL(trimmed);
      return `${u.protocol}//${u.host.toLowerCase()}${u.pathname}`;
    }
  } catch {
    /* fall through */
  }
  return trimmed.split("?")[0]?.split("#")[0]?.trim() || trimmed;
}

function normalizeText(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

export type ListingAuditContentFields = {
  title?: string | null;
  bulletPoints?: string[] | null;
  imageUrls?: string[] | null;
  targetKeywords?: string[] | null;
  productDescription?: string | null;
};

/** Stable fingerprint of listing text + images used to skip redundant AI audits. */
export function listingAuditContentFingerprint(fields: ListingAuditContentFields): string {
  const payload = {
    title: normalizeText(fields.title),
    bullets: (fields.bulletPoints ?? []).map((b) => normalizeText(b)).filter(Boolean),
    images: (fields.imageUrls ?? [])
      .map(normalizeListingImageUrlForFingerprint)
      .filter(Boolean),
    keywords: (fields.targetKeywords ?? []).map((k) => normalizeText(k)).filter(Boolean).sort(),
    description: normalizeText(fields.productDescription),
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

export function listingAuditContentUnchanged(
  existing: ListingAuditContentFields,
  incoming: ListingAuditContentFields,
): boolean {
  return listingAuditContentFingerprint(existing) === listingAuditContentFingerprint(incoming);
}

export function auditHasReusableScore(audit: {
  result?: unknown | null;
  overallScore?: number | null;
  status?: string | null;
}): boolean {
  if (audit.status === "failed") return false;
  if (audit.result == null) return false;
  return (audit.overallScore ?? 0) > 0;
}
