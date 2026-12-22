import { generateChatCompletion } from "./ai-provider";
import type { GeneratedContent } from "@workspace/db";
import { sanitizeHtmlDescription } from "./sanitize-html.js";
import {
  normalizeBulletPoints,
  normalizeListingHtmlDescription,
  stripInlineStrongFromParagraphs,
} from "./listing-content-format.js";
import {
  formatContentMarketplaceRulesForPrompt,
  resolveContentMarketplaceForGeneration,
} from "./content-marketplace-service.js";
import {
  extractGenerationInstructionsFromSkillText,
  resolveMarketplaceListingInstructions,
} from "./content-marketplace-skill-sync.js";
import {
  clampBulletsToMaxChars,
  clampTitleToMaxChars,
  formatHardCharacterLimitsForPrompt,
  mergeListingContentRules,
  resolveLimitsFromSkillInstructionsText,
} from "./content-skill-limits.js";

/** Remove "Why You'll Love It" (and common variants) from generated HTML descriptions. */
export function stripWhyYoullLoveItSection(html: string): string {
  const trimmed = html.trim();
  if (!trimmed) return trimmed;

  const sectionPattern = /<h3[^>]*>\s*(?:<strong>)?\s*why\s+you(?:'|&#39;|&apos;)ll\s+love\s+it\s*(?:<\/strong>)?\s*<\/h3>[\s\S]*?(?=<h3[^>]*>|$)/gi;
  let result = trimmed.replace(sectionPattern, "");
  result = result.replace(/\n{3,}/g, "\n\n").trim();
  return result;
}

const LISTING_JSON_OUTPUT_SPEC = `Return ONLY a JSON object:
{
  "title": "<optimized title>",
  "bulletPoints": ["<bullet 1>", "<bullet 2>", "<bullet 3>", "<bullet 4>", "<bullet 5>"],
  "keywords": ["<keyword 1>", "<keyword 2>", "<keyword 3>", "<keyword 4>", "<keyword 5>", "<keyword 6>", "<keyword 7>", "<keyword 8>", "<keyword 9>", "<keyword 10>"],
  "htmlDescription": "<p>Opening paragraph...</p><h3>Feature 1</h3><p>Details...</p>...",
  "attributes": [
    { "attribute": "Brand", "value": "<brand or Generic>" },
    { "attribute": "Material", "value": "<material>" }
  ]
}

Include "attributes": 8–16 marketplace-relevant product specification rows (attribute name + value), e.g. Brand, Color, Material, Size, Dimensions, MPN, Department, Style — use facts from product context only; do not invent compliance certifications.

Keywords must be a NEW unique search-term set. Do NOT copy the current Target Keywords list.

Return ONLY the JSON object, no markdown, no explanation.`;

function normalizeKeyword(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function parseGeneratedJson(content: string): Partial<GeneratedContent> {
  const stripped = content.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  try {
    return JSON.parse(stripped) as Partial<GeneratedContent>;
  } catch {
    const start = stripped.indexOf("{");
    const end = stripped.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(stripped.slice(start, end + 1)) as Partial<GeneratedContent>;
    }
    throw new Error("AI returned invalid JSON for section regenerate");
  }
}

function uniqueKeywordList(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    const key = normalizeKeyword(trimmed);
    if (!trimmed || seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function keywordSetsMatch(a: string[], b: string[]): boolean {
  const left = new Set(a.map(normalizeKeyword).filter(Boolean));
  const right = new Set(b.map(normalizeKeyword).filter(Boolean));
  if (left.size === 0 || right.size === 0 || left.size !== right.size) return false;
  for (const item of left) {
    if (!right.has(item)) return false;
  }
  return true;
}

/** Keep generated keywords only when they are a fresh unique set versus the current listing. */
export function ensureUniqueGeneratedKeywords(
  generated: unknown,
  currentKeywords: string[],
  title: string,
  bullets: string[],
): string[] {
  const current = uniqueKeywordList(currentKeywords);
  const currentSet = new Set(current.map(normalizeKeyword));
  const parsed = uniqueKeywordList(
    Array.isArray(generated) ? generated.map((item) => String(item ?? "")) : [],
  );
  const copiedCount = parsed.filter((kw) => currentSet.has(normalizeKeyword(kw))).length;
  const copiedMost = parsed.length > 0 && copiedCount >= Math.max(1, Math.ceil(parsed.length * 0.7));
  if (parsed.length > 0 && !keywordSetsMatch(parsed, current) && !copiedMost) {
    return parsed.slice(0, 20);
  }

  const fresh = parsed.filter((kw) => !currentSet.has(normalizeKeyword(kw)));
  const source = `${title} ${bullets.join(" ")}`;
  const tokens = source.toLowerCase().match(/[a-z0-9][a-z0-9+\-]{2,}/g) ?? [];
  for (const token of tokens) {
    if (currentSet.has(token) || fresh.some((kw) => normalizeKeyword(kw) === token)) continue;
    fresh.push(token);
    if (fresh.length >= 10) break;
  }
  if (title.trim()) {
    for (const phrase of [`${title.trim()} buy`, `best ${title.trim()}`]) {
      if (!currentSet.has(normalizeKeyword(phrase)) && !fresh.some((kw) => normalizeKeyword(kw) === normalizeKeyword(phrase))) {
        fresh.push(phrase);
      }
    }
  }
  return uniqueKeywordList(fresh).slice(0, 12);
}

const GENERATED_ATTRIBUTE_MAX = 24;

function normalizeGeneratedAttributes(raw: unknown): Array<{ attribute: string; value: string }> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{ attribute: string; value: string }> = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const row = item as { attribute?: unknown; value?: unknown };
    const attribute = String(row.attribute ?? "").trim();
    const value = String(row.value ?? "").trim();
    if (!attribute || !value) continue;
    const key = attribute.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ attribute, value });
    if (out.length >= GENERATED_ATTRIBUTE_MAX) break;
  }
  return out;
}

function buildProductContextBlock(data: {
  productName: string;
  asin?: string | null;
  brandName?: string | null;
  category?: string | null;
  productDescription?: string | null;
  imageUrls?: string[];
  currentTitle: string;
  currentBullets: string[];
  currentKeywords: string[];
  auditSummary?: string;
  customPrompt?: string;
  uploadReferenceContext?: string;
  marketplaceName: string;
}): string {
  return `Product: ${data.productName}
${data.brandName ? `Brand: ${data.brandName}` : ""}
${data.asin ? `ASIN: ${data.asin}` : ""}
${data.category ? `Category: ${data.category}` : ""}
${data.productDescription?.trim() ? `Product Description (from seller — use as factual source for benefits, materials, and use cases):\n${data.productDescription.trim()}` : ""}
${data.uploadReferenceContext?.trim() ? `\n--- UPLOAD STEP REFERENCE (attributes & competitor research) ---\n${data.uploadReferenceContext.trim()}` : ""}
${data.imageUrls && data.imageUrls.length > 0 ? `Product Images: ${data.imageUrls.length} product photo(s) uploaded on the Upload step` : ""}
${data.customPrompt?.trim() ? `\nSeller creative direction (incorporate where appropriate without violating ${data.marketplaceName} rules):\n${data.customPrompt.trim()}` : ""}

Current Title: ${data.currentTitle}
Current Bullet Points:
${data.currentBullets.map((b, i) => `${i + 1}. ${b}`).join("\n")}
Target Keywords: ${data.currentKeywords.join(", ")}
${data.auditSummary ? `Audit Summary: ${data.auditSummary}` : ""}`;
}

export type GenerateListingContentOptions = {
  /** Admin skill test: skill markdown body (or full file; see marketplaceSkillFullText). */
  marketplaceInstructionsOverride?: string | null;
  /** Full uploaded skill file (YAML header + --- + body) for limits when testing unsaved editor text. */
  marketplaceSkillFullText?: string | null;
};

export async function generateListingContent(data: {
  productName: string;
  asin?: string | null;
  category?: string | null;
  brandName?: string | null;
  productDescription?: string | null;
  imageUrls?: string[];
  currentTitle: string;
  currentBullets: string[];
  currentKeywords: string[];
  auditSummary?: string;
  customPrompt?: string;
  uploadReferenceContext?: string;
  contentMarketplaceId?: number | null;
  contentMarketplaceSlug?: string | null;
}, options: GenerateListingContentOptions = {}): Promise<GeneratedContent> {
  const marketplace = await resolveContentMarketplaceForGeneration({
    contentMarketplaceId: data.contentMarketplaceId,
    contentMarketplaceSlug: data.contentMarketplaceSlug,
  });

  const override = options.marketplaceInstructionsOverride?.trim();
  const overrideFull =
    options.marketplaceSkillFullText?.trim()
    || (override && override.length >= 20 ? override : "");

  let instructionPack: Awaited<ReturnType<typeof resolveMarketplaceListingInstructions>>;
  if (overrideFull.length >= 20) {
    instructionPack = {
      body:
        extractGenerationInstructionsFromSkillText(overrideFull).trim()
        || override
        || overrideFull,
      fullSkillText: overrideFull,
      fromAdminSkillFile: true,
    };
  } else {
    instructionPack = await resolveMarketplaceListingInstructions(marketplace, data.category);
  }

  const marketplaceInstructions = instructionPack.body;
  const useSkillFileOnly = instructionPack.fromAdminSkillFile;

  const effectiveRules = useSkillFileOnly && instructionPack.fullSkillText
    ? mergeListingContentRules({}, resolveLimitsFromSkillInstructionsText(instructionPack.fullSkillText))
    : mergeListingContentRules(marketplace.rules);

  const rulesBlock = useSkillFileOnly ? "" : formatContentMarketplaceRulesForPrompt(effectiveRules);
  const hardLimitsBlock = formatHardCharacterLimitsForPrompt(effectiveRules);
  const productBlock = buildProductContextBlock({ ...data, marketplaceName: marketplace.name });

  const titleMaxNote =
    effectiveRules?.titleMaxChars != null
      ? `\nThe JSON "title" string must be ≤ ${effectiveRules.titleMaxChars} characters (spaces count).`
      : "";

  const prompt = `You are an expert ${marketplace.name} listing copywriter and SEO specialist. Create optimized, compliant listing content for the following product on ${marketplace.name}. You MUST follow every rule below exactly.

--- MARKETPLACE-SPECIFIC INSTRUCTIONS (admin skill) ---
${marketplaceInstructions}

${hardLimitsBlock}${rulesBlock}
--- PRODUCT CONTEXT ---
${productBlock}

Generate optimized listing content for ${marketplace.name}. ${LISTING_JSON_OUTPUT_SPEC}${titleMaxNote}`;

  const { content } = await generateChatCompletion(
    [{ role: "user", content: prompt }],
    { maxTokens: 3600, useCase: "content_generation" },
  );

  try {
    const parsed = JSON.parse(content);
    const rawDescription = stripWhyYoullLoveItSection(
      parsed.htmlDescription ?? "<p>Description not available.</p>",
    );
    const normalizedDescription = stripInlineStrongFromParagraphs(
      normalizeListingHtmlDescription(rawDescription),
    );
    const attributes = normalizeGeneratedAttributes(parsed.attributes);
    const titleMax = effectiveRules?.titleMaxChars;
    const bulletMax = effectiveRules?.bulletMaxChars;
    const rawTitle = String(parsed.title ?? data.currentTitle);
    const rawBullets = normalizeBulletPoints(parsed.bulletPoints ?? data.currentBullets);
    const title = clampTitleToMaxChars(rawTitle, titleMax);
    const bulletPoints = clampBulletsToMaxChars(rawBullets, bulletMax);
    return {
      title,
      bulletPoints,
      keywords: ensureUniqueGeneratedKeywords(parsed.keywords, data.currentKeywords, title, bulletPoints),
      htmlDescription: sanitizeHtmlDescription(normalizedDescription),
      ...(attributes.length > 0 ? { attributes } : {}),
    };
  } catch {
    return {
      title: data.currentTitle,
      bulletPoints: data.currentBullets,
      keywords: ensureUniqueGeneratedKeywords([], data.currentKeywords, data.currentTitle, data.currentBullets),
      htmlDescription: "<p>Content generation failed. Please try again.</p>",
    };
  }
}

export type ContentRegenerateSection = "title" | "bulletPoints" | "keywords" | "htmlDescription";

export async function regenerateListingContentSection(
  data: {
    productName: string;
    asin?: string | null;
    category?: string | null;
    brandName?: string | null;
    productDescription?: string | null;
    imageUrls?: string[];
    currentTitle: string;
    currentBullets: string[];
    currentKeywords: string[];
    auditSummary?: string;
    customPrompt?: string;
    uploadReferenceContext?: string;
    contentMarketplaceId?: number | null;
    contentMarketplaceSlug?: string | null;
  },
  section: ContentRegenerateSection,
  existing: GeneratedContent,
  keep?: { bulletIndexes?: number[]; keywordIndexes?: number[]; regenerateBulletIndex?: number },
): Promise<Partial<GeneratedContent>> {
  const marketplace = await resolveContentMarketplaceForGeneration({
    contentMarketplaceId: data.contentMarketplaceId,
    contentMarketplaceSlug: data.contentMarketplaceSlug,
  });
  const instructionPack = await resolveMarketplaceListingInstructions(marketplace, data.category);
  const effectiveRules = instructionPack.fromAdminSkillFile && instructionPack.fullSkillText
    ? mergeListingContentRules({}, resolveLimitsFromSkillInstructionsText(instructionPack.fullSkillText))
    : mergeListingContentRules(marketplace.rules);
  const productBlock = buildProductContextBlock({ ...data, marketplaceName: marketplace.name });
  const regenerateBulletIndex =
    section === "bulletPoints"
    && Number.isInteger(keep?.regenerateBulletIndex)
    && (keep?.regenerateBulletIndex ?? -1) >= 0
    && (keep?.regenerateBulletIndex ?? -1) < existing.bulletPoints.length
      ? keep!.regenerateBulletIndex!
      : null;
  const keptBulletIndexes = regenerateBulletIndex == null
    ? (keep?.bulletIndexes ?? [])
    : existing.bulletPoints.map((_, index) => index).filter((index) => index !== regenerateBulletIndex);
  const keptBullets = keptBulletIndexes
    .map((index) => existing.bulletPoints[index])
    .filter((bullet): bullet is string => Boolean(bullet?.trim()));
  const keptKeywords = (keep?.keywordIndexes ?? [])
    .map((index) => existing.keywords[index])
    .filter((kw): kw is string => Boolean(kw?.trim()));
  const targetBullet = regenerateBulletIndex == null
    ? ""
    : (existing.bulletPoints[regenerateBulletIndex] ?? "").trim();

  const sectionSpec =
    section === "title"
      ? `Return ONLY JSON: {"title":"<new optimized title>"}. Write a different title from the current listing and from this previous AI title: ${existing.title}`
      : section === "htmlDescription"
        ? `Return ONLY JSON: {"htmlDescription":"<p>new description html</p>"}. Write a different description from the current listing.`
        : section === "keywords"
          ? `Return ONLY JSON: {"keywords":["..."]}. Return a NEW unique keyword set. Do not copy current Target Keywords. Keep these seller-selected keywords if still relevant: ${keptKeywords.join(", ") || "(none)"}.`
          : regenerateBulletIndex != null
            ? `Return ONLY JSON: {"bulletPoints":["<new bullet>"]}. Rewrite ONLY bullet ${regenerateBulletIndex + 1}. Write a different bullet from this previous version: ${targetBullet || "(empty)"}. Do not copy current listing bullets or these other AI bullets: ${keptBullets.join(" | ") || "(none)"}. Leave every other bullet unchanged.`
            : `Return ONLY JSON: {"bulletPoints":["..."]}. Keep these seller-selected bullets unchanged and in place: ${keptBullets.join(" | ") || "(none)"}. Rewrite the other bullets. Do not copy current listing bullets.`;

  const prompt = `You are an expert ${marketplace.name} listing copywriter. Regenerate only the ${section} for this product.

--- MARKETPLACE-SPECIFIC INSTRUCTIONS ---
${instructionPack.body}

${formatHardCharacterLimitsForPrompt(effectiveRules)}
--- PRODUCT CONTEXT ---
${productBlock}

Existing AI title: ${existing.title}
Existing AI bullets:
${existing.bulletPoints.map((b, i) => `${i + 1}. ${b}`).join("\n")}
Existing AI keywords: ${existing.keywords.join(", ")}

${sectionSpec}
Return ONLY the JSON object, no markdown.`;

  const { content } = await generateChatCompletion(
    [{ role: "user", content: prompt }],
    { maxTokens: section === "htmlDescription" ? 2400 : 1400, useCase: "content_generation" },
  );

  const parsed = parseGeneratedJson(content);
  if (section === "title") {
    const title = clampTitleToMaxChars(String(parsed.title ?? existing.title), effectiveRules?.titleMaxChars);
    return { title };
  }
  if (section === "htmlDescription") {
    const rawDescription = stripWhyYoullLoveItSection(
      String(parsed.htmlDescription ?? existing.htmlDescription ?? ""),
    );
    return {
      htmlDescription: sanitizeHtmlDescription(
        stripInlineStrongFromParagraphs(normalizeListingHtmlDescription(rawDescription)),
      ),
    };
  }
  if (section === "keywords") {
    const generated = ensureUniqueGeneratedKeywords(
      parsed.keywords,
      [...data.currentKeywords, ...existing.keywords],
      existing.title,
      existing.bulletPoints,
    );
    const keepAll =
      keptKeywords.length === 0 || keptKeywords.length === existing.keywords.length;
    const merged = keepAll ? generated : uniqueKeywordList([...keptKeywords, ...generated]);
    return { keywords: merged.slice(0, 20) };
  }

  const generatedBullets = clampBulletsToMaxChars(
    normalizeBulletPoints(parsed.bulletPoints ?? existing.bulletPoints),
    effectiveRules?.bulletMaxChars,
  );
  if (regenerateBulletIndex != null) {
    const replacement = pickReplacementBullet(
      generatedBullets,
      existing.bulletPoints,
      regenerateBulletIndex,
    );
    const nextBullets = existing.bulletPoints.map((bullet, index) => (
      index === regenerateBulletIndex ? replacement : bullet
    ));
    return { bulletPoints: nextBullets };
  }
  const keepSet = new Set(keep?.bulletIndexes ?? []);
  const keepAll =
    keepSet.size === 0 || keepSet.size === existing.bulletPoints.length;
  if (keepAll) return { bulletPoints: generatedBullets.length ? generatedBullets : existing.bulletPoints };
  const nextBullets = existing.bulletPoints.map((bullet, index) => {
    if (keepSet.has(index) && bullet.trim()) return bullet;
    return generatedBullets[index] ?? generatedBullets[0] ?? bullet;
  });
  return { bulletPoints: nextBullets };
}

function normalizeBulletKey(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function pickReplacementBullet(
  generatedBullets: string[],
  existingBullets: string[],
  regenerateBulletIndex: number,
): string {
  const original = existingBullets[regenerateBulletIndex] ?? "";
  const blocked = new Set(
    existingBullets
      .filter((_, index) => index !== regenerateBulletIndex)
      .map(normalizeBulletKey)
      .filter(Boolean),
  );
  const originalKey = normalizeBulletKey(original);
  const candidates = generatedBullets.map((bullet) => bullet.trim()).filter(Boolean);
  const different = candidates.find((bullet) => {
    const key = normalizeBulletKey(bullet);
    return key !== originalKey && !blocked.has(key);
  });
  return different ?? candidates[0] ?? original;
}
