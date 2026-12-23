/** Config header (key: value lines) prepended when admins upload a PDF/plain SOP body. */
export const LISTING_AUDIT_SKILL_CONFIG_HEADER = `name: Amazon Listing Quality Score Audit SOP
scoring_model: sop_v1
title_weight: 10
bullet_weight: 10
description_weight: 5
attributes_weight: 15
image_weight: 20
aplus_weight: 10
video_weight: 5
backend_seo_weight: 10
variations_weight: 5
compliance_weight: 10
show_title: yes
show_bullets: yes
show_description: yes
show_attributes: yes
show_images: yes
show_aplus: yes
show_video: yes
show_backend_seo: yes
show_variations: yes
show_compliance: yes
score_offset: 0
score_floor: 0
score_ceiling: 100`;

const BODY_SEPARATOR = "\n---\n";
const MIN_SOP_RUBRIC_CHARS = 400;

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
}

export function isRawPdfSkillText(instructionsText: string): boolean {
  return normalizeNewlines(instructionsText).startsWith("%PDF");
}

function lineLooksLikeSkillHeader(line: string): boolean {
  const t = line.trim();
  if (!t || t.startsWith("#")) return true;
  const colon = t.indexOf(":");
  return colon > 0;
}

function headerPrefixBeforeBody(normalized: string): string {
  const idx = normalized.indexOf(BODY_SEPARATOR);
  if (idx >= 0) {
    const header = normalized.slice(0, idx);
    if (header.split("\n").every(lineLooksLikeSkillHeader)) {
      return header;
    }
  }
  if (!/(^|\n)scoring_model\s*:/i.test(normalized)) return "";
  const lines = normalized.split("\n");
  let end = 0;
  for (; end < lines.length; end++) {
    const t = lines[end]?.trim() ?? "";
    if (!t) continue;
    if (t.startsWith("#")) continue;
    if (!lineLooksLikeSkillHeader(lines[end] ?? "")) break;
  }
  return lines.slice(0, end).join("\n").trim();
}

/** Rubric / SOP body injected into listing-audit AI prompts (text after the config header). */
export function extractListingAuditRubric(instructionsText: string): string {
  const normalized = normalizeNewlines(instructionsText);
  if (isRawPdfSkillText(normalized)) return "";

  const idx = normalized.indexOf(BODY_SEPARATOR);
  if (idx >= 0) {
    const header = normalized.slice(0, idx);
    if (header.split("\n").every(lineLooksLikeSkillHeader)) {
      return normalized.slice(idx + BODY_SEPARATOR.length).trim();
    }
  }

  const header = headerPrefixBeforeBody(normalized);
  if (header) {
    const rest = normalized.slice(header.length).replace(/^\n+/, "").trim();
    if (rest.startsWith("---")) {
      return rest.replace(/^---\s*\n?/, "").trim();
    }
    return rest;
  }

  return normalized;
}

export function composeListingAuditSkillInstructions(rubricOrFull: string): string {
  const normalized = normalizeNewlines(rubricOrFull);
  if (!normalized) return normalized;
  if (isRawPdfSkillText(normalized)) {
    throw new Error(
      "Skill instructions look like a raw PDF file. Upload the .pdf again so we can extract readable SOP text.",
    );
  }

  const existingHeader = headerPrefixBeforeBody(normalized);
  const rubric = extractListingAuditRubric(normalized) || normalized;

  if (existingHeader && /scoring_model\s*:/i.test(existingHeader)) {
    return `${existingHeader}${BODY_SEPARATOR}${rubric}`.trim();
  }

  return `${LISTING_AUDIT_SKILL_CONFIG_HEADER}${BODY_SEPARATOR}${rubric}`.trim();
}

export function normalizeListingAuditSkillInstructions(instructionsText: string): string {
  return composeListingAuditSkillInstructions(instructionsText);
}

export function assertListingAuditSkillReady(instructionsText: string): void {
  if (isRawPdfSkillText(instructionsText)) {
    throw new Error(
      "Skill instructions contain raw PDF data. Re-upload your SOP as a .pdf file, then Publish skill.",
    );
  }
  const rubric = extractListingAuditRubric(instructionsText).trim();
  if (rubric.length < MIN_SOP_RUBRIC_CHARS) {
    throw new Error(
      "SOP rubric is too short for scoring. Upload the full audit SOP PDF (or paste the complete rubric after the --- line), then Publish skill.",
    );
  }
}