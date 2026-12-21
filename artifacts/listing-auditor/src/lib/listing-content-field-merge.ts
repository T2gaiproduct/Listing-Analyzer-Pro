import type { GeneratedContent } from "@workspace/api-client-react";

export type ListingContentFieldKey =
  | "title"
  | "bulletPoints"
  | "keywords"
  | "htmlDescription"
  | "attributes";

export type ListingContentFieldSource = "current" | "ai";
export type ListingContentFieldSources = Partial<Record<ListingContentFieldKey, ListingContentFieldSource>>;

export const LISTING_CONTENT_FIELD_KEYS: ListingContentFieldKey[] = [
  "title",
  "bulletPoints",
  "keywords",
  "htmlDescription",
  "attributes",
];

export type ContentVariantWithMeta = GeneratedContent & {
  fieldSources?: ListingContentFieldSources;
  aiSnapshot?: GeneratedContent;
};

export function defaultFieldSourcesAi(): ListingContentFieldSources {
  return {
    title: "ai",
    bulletPoints: "ai",
    keywords: "ai",
    htmlDescription: "ai",
    attributes: "ai",
  };
}

export function resolveAiSnapshot(variant: ContentVariantWithMeta): GeneratedContent {
  if (variant.aiSnapshot?.title?.trim()) {
    return variant.aiSnapshot;
  }
  const { fieldSources: _fs, aiSnapshot: _ai, ...rest } = variant;
  return rest;
}

/** User-approved merged copy for listing preview (after ✓/✕ field picks). */
export function variantToPreviewGeneratedContent(
  raw: ContentVariantWithMeta | undefined | null,
  existing: GeneratedContent | null | undefined,
): GeneratedContent | null {
  if (!raw) return null;
  const ai = resolveAiSnapshot(raw);
  const fieldSources = raw.fieldSources ?? defaultFieldSourcesAi();
  const existingGc: GeneratedContent = existing ?? {
    title: "",
    bulletPoints: [],
    keywords: [],
    htmlDescription: "",
  };
  const merged = mergeListingContentByFieldSources(existingGc, ai, fieldSources);
  const hasCopy = Boolean(
    merged.title?.trim()
    || (merged.bulletPoints?.some((b) => b.trim()))
    || (merged.keywords?.some((k) => k.trim()))
    || merged.htmlDescription?.trim()
    || (merged.attributes?.length ?? 0) > 0,
  );
  if (!hasCopy) return null;
  return merged;
}

export type ListingPreviewLiveDraft = {
  fieldSources: ListingContentFieldSources;
  aiSnapshot: GeneratedContent;
  keptBulletIndexes?: number[];
  keptKeywordIndexes?: number[];
};

export function defaultKeptIndexes(count: number): number[] {
  return Array.from({ length: count }, (_, index) => index);
}

export function keptIndexListsEqual(a: number[] | undefined, b: number[] | undefined): boolean {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

/** Keep only AI bullets/keywords the user left checked (empty keep list = none). */
export function applyKeptIndexesToAi(
  ai: GeneratedContent,
  keptBulletIndexes?: number[],
  keptKeywordIndexes?: number[],
): GeneratedContent {
  let bulletPoints = ai.bulletPoints ?? [];
  let keywords = ai.keywords ?? [];
  if (keptBulletIndexes !== undefined) {
    const keep = new Set(keptBulletIndexes);
    bulletPoints = bulletPoints.filter((_, index) => keep.has(index));
  }
  if (keptKeywordIndexes !== undefined) {
    const keep = new Set(keptKeywordIndexes);
    keywords = keywords.filter((_, index) => keep.has(index));
  }
  return { ...ai, bulletPoints, keywords };
}

/** Optimized tab draft → Listing Preview (edits, ✓/✕ picks, unchecked bullets/keywords). */
export function buildListingPreviewFromLiveDraft(
  existing: GeneratedContent | null | undefined,
  draft: ListingPreviewLiveDraft,
): GeneratedContent | null {
  const existingGc: GeneratedContent = existing ?? {
    title: "",
    bulletPoints: [],
    keywords: [],
    htmlDescription: "",
  };
  const ai = applyKeptIndexesToAi(
    draft.aiSnapshot,
    draft.keptBulletIndexes,
    draft.keptKeywordIndexes,
  );
  const merged = mergeListingContentByFieldSources(existingGc, ai, draft.fieldSources);
  const hasCopy = Boolean(
    merged.title?.trim()
    || (merged.bulletPoints?.some((b) => b.trim()))
    || (merged.keywords?.some((k) => k.trim()))
    || merged.htmlDescription?.trim()
    || (merged.attributes?.length ?? 0) > 0,
  );
  return hasCopy ? merged : null;
}

export function mergeListingContentByFieldSources(
  existing: GeneratedContent,
  ai: GeneratedContent,
  fieldSources: ListingContentFieldSources | undefined,
): GeneratedContent {
  const pick = (key: ListingContentFieldKey) => {
    const source = fieldSources?.[key] ?? "ai";
    if (source === "current") {
      if (key === "attributes") {
        return existing.attributes?.length ? existing.attributes : ai.attributes;
      }
      return existing[key];
    }
    if (key === "attributes") {
      return ai.attributes?.length ? ai.attributes : existing.attributes;
    }
    return ai[key];
  };

  return {
    title: pick("title") as string,
    bulletPoints: pick("bulletPoints") as string[],
    keywords: pick("keywords") as string[],
    htmlDescription: pick("htmlDescription") as string,
    attributes: pick("attributes") as GeneratedContent["attributes"],
  };
}
