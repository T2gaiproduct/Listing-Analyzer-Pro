import { and, desc, eq } from "drizzle-orm";
import {
  aiSkillsTable,
  db,
  SOP_AUDIT_PARAMETERS,
  type AuditResult,
  type SopAuditParameterKey,
} from "@workspace/db";
import { extractGenerationInstructionsFromSkillText } from "./content-marketplace-skill-sync.js";

export type ListingAuditScoringModel = "legacy" | "sop_v1";

export type ListingAuditSkillConfig = {
  scoringModel: ListingAuditScoringModel;
  rubricAddon: string;
  weights: { title: number; bullet: number; image: number; keyword: number };
  sopMaxPoints: Record<SopAuditParameterKey, number>;
  show: { title: boolean; bullet: boolean; image: boolean; keyword: boolean };
  showSop: Record<SopAuditParameterKey, boolean>;
  scoreOffset: number;
  scoreFloor: number;
  scoreCeiling: number;
  aiModel: string;
};

const DEFAULT_SOP_MAX: Record<SopAuditParameterKey, number> = Object.fromEntries(
  SOP_AUDIT_PARAMETERS.map((p) => [p.key, p.defaultMaxPoints]),
) as Record<SopAuditParameterKey, number>;

const DEFAULT_SHOW_SOP: Record<SopAuditParameterKey, boolean> = Object.fromEntries(
  SOP_AUDIT_PARAMETERS.map((p) => [p.key, true]),
) as Record<SopAuditParameterKey, boolean>;

const DEFAULT_CONFIG: ListingAuditSkillConfig = {
  scoringModel: "legacy",
  rubricAddon: "",
  weights: { title: 25, bullet: 25, image: 25, keyword: 25 },
  sopMaxPoints: { ...DEFAULT_SOP_MAX },
  show: { title: true, bullet: true, image: true, keyword: true },
  showSop: { ...DEFAULT_SHOW_SOP },
  scoreOffset: 0,
  scoreFloor: 0,
  scoreCeiling: 100,
  aiModel: "",
};

function parseYesNo(value: string, fallback: boolean): boolean {
  const v = value.trim().toLowerCase();
  if (v === "yes" || v === "true" || v === "1" || v === "on") return true;
  if (v === "no" || v === "false" || v === "0" || v === "off") return false;
  return fallback;
}

function parseWeight(value: string, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

const SOP_WEIGHT_KEYS: Record<string, SopAuditParameterKey> = {
  title_weight: "title",
  bullet_weight: "bullets",
  bullets_weight: "bullets",
  description_weight: "description",
  attributes_weight: "attributes",
  image_weight: "images",
  images_weight: "images",
  aplus_weight: "aplus",
  a_plus_weight: "aplus",
  video_weight: "video",
  backend_seo_weight: "backend_seo",
  keyword_weight: "backend_seo",
  keywords_weight: "backend_seo",
  variations_weight: "variations",
  compliance_weight: "compliance",
};

const SOP_SPECIFIC_WEIGHT_KEYS = new Set([
  "description_weight",
  "attributes_weight",
  "aplus_weight",
  "a_plus_weight",
  "video_weight",
  "backend_seo_weight",
  "variations_weight",
  "compliance_weight",
]);

const SOP_SHOW_KEYS: Record<string, SopAuditParameterKey> = {
  show_title: "title",
  show_bullets: "bullets",
  show_description: "description",
  show_attributes: "attributes",
  show_images: "images",
  show_aplus: "aplus",
  show_a_plus: "aplus",
  show_video: "video",
  show_backend_seo: "backend_seo",
  show_keywords: "backend_seo",
  show_variations: "variations",
  show_compliance: "compliance",
};

function detectsSopRubric(instructionsText: string): boolean {
  return /Internal Listing Quality Scoring Model/i.test(instructionsText)
    || /Amazon Listing Quality Score Audit/i.test(instructionsText)
    || /scoring_model:\s*sop_v1/i.test(instructionsText);
}

export function parseListingAuditSkillInstructions(instructionsText: string): ListingAuditSkillConfig {
  const cfg: ListingAuditSkillConfig = {
    ...DEFAULT_CONFIG,
    sopMaxPoints: { ...DEFAULT_SOP_MAX },
    showSop: { ...DEFAULT_SHOW_SOP },
    rubricAddon: extractGenerationInstructionsFromSkillText(instructionsText),
  };

  let scoringModelExplicit: ListingAuditScoringModel | null = null;
  let sawSopWeight = false;

  for (const rawLine of instructionsText.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const colon = line.indexOf(":");
    if (colon < 1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (key === "scoring_model") {
      const v = value.toLowerCase();
      if (v === "sop_v1" || v === "sop") scoringModelExplicit = "sop_v1";
      else if (v === "legacy" || v === "four_bucket") scoringModelExplicit = "legacy";
      continue;
    }

    const sopWeightKey = SOP_WEIGHT_KEYS[key];
    if (sopWeightKey) {
      if (SOP_SPECIFIC_WEIGHT_KEYS.has(key)) sawSopWeight = true;
      cfg.sopMaxPoints[sopWeightKey] = parseWeight(value, cfg.sopMaxPoints[sopWeightKey]);
      if (key === "title_weight") cfg.weights.title = parseWeight(value, cfg.weights.title);
      if (key === "bullet_weight" || key === "bullets_weight") {
        cfg.weights.bullet = parseWeight(value, cfg.weights.bullet);
      }
      if (key === "image_weight" || key === "images_weight") {
        cfg.weights.image = parseWeight(value, cfg.weights.image);
      }
      if (key === "keyword_weight" || key === "backend_seo_weight") {
        cfg.weights.keyword = parseWeight(value, cfg.weights.keyword);
      }
      continue;
    }

    const sopShowKey = SOP_SHOW_KEYS[key];
    if (sopShowKey) {
      cfg.showSop[sopShowKey] = parseYesNo(value, cfg.showSop[sopShowKey]);
      if (key === "show_title") cfg.show.title = parseYesNo(value, cfg.show.title);
      if (key === "show_bullets") cfg.show.bullet = parseYesNo(value, cfg.show.bullet);
      if (key === "show_images") cfg.show.image = parseYesNo(value, cfg.show.image);
      if (key === "show_keywords" || key === "show_backend_seo") {
        cfg.show.keyword = parseYesNo(value, cfg.show.keyword);
      }
      continue;
    }

    switch (key) {
      case "title_weight":
        cfg.weights.title = parseWeight(value, cfg.weights.title);
        break;
      case "bullet_weight":
        cfg.weights.bullet = parseWeight(value, cfg.weights.bullet);
        break;
      case "image_weight":
        cfg.weights.image = parseWeight(value, cfg.weights.image);
        break;
      case "keyword_weight":
        cfg.weights.keyword = parseWeight(value, cfg.weights.keyword);
        break;
      case "show_title":
        cfg.show.title = parseYesNo(value, cfg.show.title);
        cfg.showSop.title = cfg.show.title;
        break;
      case "show_bullets":
        cfg.show.bullet = parseYesNo(value, cfg.show.bullet);
        cfg.showSop.bullets = cfg.show.bullet;
        break;
      case "show_images":
        cfg.show.image = parseYesNo(value, cfg.show.image);
        cfg.showSop.images = cfg.show.image;
        break;
      case "show_keywords":
        cfg.show.keyword = parseYesNo(value, cfg.show.keyword);
        cfg.showSop.backend_seo = cfg.show.keyword;
        break;
      case "score_offset":
        cfg.scoreOffset = Number(value) || 0;
        break;
      case "score_floor":
        cfg.scoreFloor = parseWeight(value, cfg.scoreFloor);
        break;
      case "score_ceiling":
        cfg.scoreCeiling = parseWeight(value, cfg.scoreCeiling);
        break;
      default:
        break;
    }
  }

  if (scoringModelExplicit) {
    cfg.scoringModel = scoringModelExplicit;
  } else if (sawSopWeight || detectsSopRubric(instructionsText)) {
    cfg.scoringModel = "sop_v1";
  } else {
    cfg.scoringModel = "legacy";
  }

  return cfg;
}

function clampScore(n: number, floor: number, ceiling: number): number {
  return Math.min(ceiling, Math.max(floor, Math.round(n)));
}

function adjustSectionScore(score: number, cfg: ListingAuditSkillConfig): number {
  return clampScore(score + cfg.scoreOffset, cfg.scoreFloor, cfg.scoreCeiling);
}

function toScoreDetail(pointsEarned: number, pointsMax: number): { score: number; issues: string[]; suggestions: string[] } {
  if (pointsMax <= 0) return { score: 0, issues: [], suggestions: [] };
  return {
    score: clampScore((pointsEarned / pointsMax) * 100, 0, 100),
    issues: [],
    suggestions: [],
  };
}

export function applyListingAuditSkillToResult(result: AuditResult, cfg: ListingAuditSkillConfig): AuditResult {
  if (result.scoringModel === "sop_v1" && result.sopScores?.length) {
    const displaySop = {
      showTitle: cfg.showSop.title,
      showBullets: cfg.showSop.bullets,
      showDescription: cfg.showSop.description,
      showAttributes: cfg.showSop.attributes,
      showImages: cfg.showSop.images,
      showAplus: cfg.showSop.aplus,
      showVideo: cfg.showSop.video,
      showBackendSeo: cfg.showSop.backend_seo,
      showVariations: cfg.showSop.variations,
      showCompliance: cfg.showSop.compliance,
    };
    let overall = clampScore(result.overallScore + cfg.scoreOffset, cfg.scoreFloor, cfg.scoreCeiling);
    const titleRow = result.sopScores.find((r) => r.key === "title");
    const bulletRow = result.sopScores.find((r) => r.key === "bullets");
    const imageRow = result.sopScores.find((r) => r.key === "images");
    const seoRow = result.sopScores.find((r) => r.key === "backend_seo");
    return {
      ...result,
      overallScore: overall,
      titleScore: titleRow
        ? {
            score: toScoreDetail(titleRow.pointsEarned, titleRow.pointsMax).score,
            issues: titleRow.issues,
            suggestions: titleRow.suggestions,
          }
        : result.titleScore,
      bulletScore: bulletRow
        ? {
            score: toScoreDetail(bulletRow.pointsEarned, bulletRow.pointsMax).score,
            issues: bulletRow.issues,
            suggestions: bulletRow.suggestions,
          }
        : result.bulletScore,
      imageScore: imageRow
        ? {
            score: toScoreDetail(imageRow.pointsEarned, imageRow.pointsMax).score,
            issues: imageRow.issues,
            suggestions: imageRow.suggestions,
          }
        : result.imageScore,
      keywordScore: seoRow
        ? {
            score: toScoreDetail(seoRow.pointsEarned, seoRow.pointsMax).score,
            issues: seoRow.issues,
            suggestions: seoRow.suggestions,
          }
        : result.keywordScore,
      display: {
        showTitle: cfg.showSop.title,
        showBullets: cfg.showSop.bullets,
        showImages: cfg.showSop.images,
        showKeywords: cfg.showSop.backend_seo,
      },
      displaySop,
    };
  }

  const title = adjustSectionScore(result.titleScore.score, cfg);
  const bullet = adjustSectionScore(result.bulletScore.score, cfg);
  const image = adjustSectionScore(result.imageScore.score, cfg);
  const keyword = adjustSectionScore(result.keywordScore.score, cfg);

  const w = cfg.weights;
  const totalW = w.title + w.bullet + w.image + w.keyword || 100;
  const overallRaw =
    (title * w.title + bullet * w.bullet + image * w.image + keyword * w.keyword) / totalW;

  return {
    ...result,
    titleScore: { ...result.titleScore, score: title },
    bulletScore: { ...result.bulletScore, score: bullet },
    imageScore: { ...result.imageScore, score: image },
    keywordScore: { ...result.keywordScore, score: keyword },
    overallScore: clampScore(overallRaw, cfg.scoreFloor, cfg.scoreCeiling),
    display: {
      showTitle: cfg.show.title,
      showBullets: cfg.show.bullet,
      showImages: cfg.show.image,
      showKeywords: cfg.show.keyword,
    },
  };
}

export async function resolvePublishedListingAuditSkill(
  productCategory?: string,
): Promise<{ config: ListingAuditSkillConfig; skillSlug: string | null } | null> {
  const cat = productCategory?.trim() ?? "";
  const published = and(eq(aiSkillsTable.status, "published"), eq(aiSkillsTable.skillType, "listing_audit"));

  const pick = async (category: string) => {
    const [row] = await db
      .select()
      .from(aiSkillsTable)
      .where(and(published, eq(aiSkillsTable.category, category)))
      .orderBy(desc(aiSkillsTable.updatedAt))
      .limit(1);
    return row ?? null;
  };

  let row = cat ? await pick(cat) : null;
  if (!row && cat) row = await pick("Default");
  if (!row) row = await pick("");
  if (!row) {
    const [any] = await db
      .select()
      .from(aiSkillsTable)
      .where(published)
      .orderBy(desc(aiSkillsTable.updatedAt))
      .limit(1);
    row = any ?? null;
  }

  if (!row) return null;

  const config = parseListingAuditSkillInstructions(row.instructionsText);
  if (row.aiModel?.trim()) config.aiModel = row.aiModel.trim();
  return { config, skillSlug: row.slug };
}