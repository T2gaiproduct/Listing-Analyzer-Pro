import {
  computeSopOverallScore,
  SOP_AUDIT_PARAMETERS,
  sopInternalClassification,
  type AuditResult,
  type SopAuditParameterKey,
} from "@workspace/db";
import { generateChatCompletion } from "./ai-provider.js";
import type { ListingAuditSkillConfig } from "./listing-audit-skill.js";

export type ListingAuditInput = {
  title: string;
  bulletPoints: string[];
  imageUrls: string[];
  targetKeywords: string[];
  category?: string;
  productDescription?: string;
  storeDescriptionHtml?: string;
  asin?: string;
  brandName?: string;
  variationsSummary?: string;
};

function stripHtml(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function sopParameterDefs(cfg: ListingAuditSkillConfig) {
  return SOP_AUDIT_PARAMETERS.map((p) => ({
    key: p.key,
    label: p.label,
    pointsMax: cfg.sopMaxPoints[p.key] ?? p.defaultMaxPoints,
  }));
}

function buildSopPrompt(data: ListingAuditInput, cfg: ListingAuditSkillConfig): string {
  const params = sopParameterDefs(cfg);
  const desc =
    data.productDescription?.trim()
    || (data.storeDescriptionHtml ? stripHtml(data.storeDescriptionHtml) : "")
    || "(not provided)";

  const rubric = cfg.rubricAddon.trim()
    || "Use the Amazon Listing Quality Score Audit SOP 100-point internal model.";

  return `You are an Amazon listing quality auditor. Score this listing STRICTLY using the audit rubric and scoring rules below — not generic e-commerce advice.

## Published audit rubric (follow exactly)
${rubric}

## Scoring rules (mandatory)
- Internal model total = 100 points across parameters below. Score only criteria that apply to this listing.
- If a parameter does not apply (e.g. no video on listing, no A+), set "applicable": false — it is excluded from the denominator (not scored as zero).
- For each applicable parameter, assign pointsEarned from 0 to pointsMax using the SOP bands:
  Fully optimized = 100% of pointsMax; minor issues = 75%; several gaps = 50%; major issues = 25%; missing/non-compliant = 0.
- Tag each issue with a priority prefix: [Critical], [High], [Medium], or [Low] per the SOP priority classification.
- Do NOT invent Amazon LQI percentage — if unknown, set amazonLqiClassification to null.
- Return evidence-based issues and actionable suggestions per parameter.

## Parameters (pointsMax from admin skill)
${params.map((p) => `- ${p.key}: ${p.label} (max ${p.pointsMax} points)`).join("\n")}

## Listing data to audit
Category: ${data.category || "General"}
Brand: ${data.brandName || "(unknown)"}
ASIN: ${data.asin || "(unknown)"}
Title: ${data.title}

Bullet points (${data.bulletPoints.length}):
${data.bulletPoints.map((bp, i) => `${i + 1}. ${bp}`).join("\n") || "(none)"}

Product description:
${desc.slice(0, 4000)}

Images provided (${data.imageUrls.length}):
${data.imageUrls.slice(0, 10).join("\n") || "(none)"}

Target / backend keywords: ${data.targetKeywords.join(", ") || "(none)"}

Variations: ${data.variationsSummary || "(none or not provided)"}

Return ONLY valid JSON:
{
  "amazonLqiClassification": null,
  "parameters": [
    {
      "key": "<parameter key>",
      "applicable": true,
      "pointsEarned": <number>,
      "issues": ["[High] ..."],
      "suggestions": ["..."]
    }
  ],
  "summary": "2-4 sentences: internal score interpretation, top priorities, classification label"
}`;
}

function normalizeKey(raw: string): SopAuditParameterKey | null {
  const k = raw.trim().toLowerCase().replace(/\s+/g, "_");
  const aliases: Record<string, SopAuditParameterKey> = {
    title: "title",
    bullets: "bullets",
    bullet_points: "bullets",
    description: "description",
    product_description: "description",
    attributes: "attributes",
    product_attributes: "attributes",
    images: "images",
    product_images: "images",
    aplus: "aplus",
    a_plus: "aplus",
    a_plus_content: "aplus",
    video: "video",
    product_video: "video",
    backend_seo: "backend_seo",
    seo: "backend_seo",
    keywords: "backend_seo",
    variations: "variations",
    variation_accuracy: "variations",
    compliance: "compliance",
    policy: "compliance",
  };
  return aliases[k] ?? null;
}

function parseSopAiJson(
  content: string,
  cfg: ListingAuditSkillConfig,
): Omit<AuditResult, "display" | "displaySop"> {
  const parsed = JSON.parse(content) as {
    parameters?: Array<{
      key?: string;
      applicable?: boolean;
      pointsEarned?: number;
      issues?: string[];
      suggestions?: string[];
    }>;
    summary?: string;
    amazonLqiClassification?: string | null;
  };

  type ParamRow = NonNullable<typeof parsed.parameters>[number];
  const byKey = new Map<SopAuditParameterKey, ParamRow>();
  for (const row of parsed.parameters ?? []) {
    const key = row?.key ? normalizeKey(row.key) : null;
    if (key) byKey.set(key, row);
  }

  const sopScores = sopParameterDefs(cfg).map((def) => {
    const row = byKey.get(def.key);
    const applicable = row?.applicable !== false;
    const pointsMax = def.pointsMax;
    let pointsEarned = applicable ? Number(row?.pointsEarned ?? 0) : 0;
    if (!Number.isFinite(pointsEarned)) pointsEarned = 0;
    pointsEarned = Math.max(0, Math.min(pointsEarned, pointsMax));
    return {
      key: def.key,
      label: def.label,
      pointsEarned,
      pointsMax,
      applicable,
      issues: Array.isArray(row?.issues)
        ? row.issues.filter((s: unknown): s is string => typeof s === "string")
        : [],
      suggestions: Array.isArray(row?.suggestions)
        ? row.suggestions.filter((s: unknown): s is string => typeof s === "string")
        : [],
    };
  });

  const { overallScore, pointsEarned, pointsApplicable } = computeSopOverallScore(sopScores);
  const internalClassification = sopInternalClassification(overallScore);

  const pick = (key: SopAuditParameterKey) => sopScores.find((s) => s.key === key);
  const detail = (key: SopAuditParameterKey) => {
    const row = pick(key);
    if (!row || !row.applicable || row.pointsMax <= 0) {
      return { score: 0, issues: [] as string[], suggestions: [] as string[] };
    }
    return {
      score: Math.round((row.pointsEarned / row.pointsMax) * 100),
      issues: row.issues,
      suggestions: row.suggestions,
    };
  };

  return {
    scoringModel: "sop_v1",
    sopScores,
    pointsEarned,
    pointsApplicable,
    internalClassification,
    amazonLqiClassification: parsed.amazonLqiClassification ?? null,
    titleScore: detail("title"),
    bulletScore: detail("bullets"),
    imageScore: detail("images"),
    keywordScore: detail("backend_seo"),
    overallScore,
    summary:
      parsed.summary?.trim()
      || `Internal listing quality score: ${overallScore}/100 (${internalClassification}).`,
  };
}

export async function analyzeListingWithSopAI(
  data: ListingAuditInput,
  skillCfg: ListingAuditSkillConfig,
): Promise<AuditResult> {
  const prompt = buildSopPrompt(data, skillCfg);
  const { content } = await generateChatCompletion([{ role: "user", content: prompt }], {
    maxTokens: 4096,
    useCase: "listing_audit",
    skillChatRoute: skillCfg.aiModel,
  });

  try {
    const cleaned = content.trim().replace(/^```json\s*/i, "").replace(/```\s*$/i, "");
    return parseSopAiJson(cleaned, skillCfg);
  } catch {
    return {
      scoringModel: "sop_v1",
      sopScores: [],
      titleScore: { score: 0, issues: ["SOP audit could not be parsed"], suggestions: [] },
      bulletScore: { score: 0, issues: [], suggestions: [] },
      imageScore: { score: 0, issues: [], suggestions: [] },
      keywordScore: { score: 0, issues: [], suggestions: [] },
      overallScore: 0,
      summary: "Analysis could not be completed. Check skill instructions and try again.",
    };
  }
}