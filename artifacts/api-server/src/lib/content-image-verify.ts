import fs from "node:fs";
import path from "node:path";
import type { Audit, GeneratedContent, ImageRecord } from "@workspace/db";
import { db, graphicsProjectsTable } from "@workspace/db";
import { and, desc, eq } from "drizzle-orm";
import { getOpenAIClient } from "./openai-client.js";
import { IMAGES_DIR } from "./image-storage.js";
import { loadImageBuffer } from "./listing-export-shared.js";

export type ContentVerifyField =
  | "title"
  | "bulletPoints"
  | "keywords"
  | "htmlDescription"
  | "attributes";

export type ImageFact = {
  kind: string;
  value: string;
  unit: string;
  text: string;
  imageIndex: number;
  evidence: string;
};

export type ContentClaim = {
  field: ContentVerifyField;
  text: string;
  kind: string;
  value: string;
  unit: string;
};

export type ContentVerifyIssue = {
  field: ContentVerifyField;
  claim: string;
  status: "mismatch" | "unsupported";
  imageValue: string | null;
  detail: string;
};

export type ContentVerifyReport = {
  status: "pass" | "fail" | "no_image_facts";
  imageCount: number;
  facts: ImageFact[];
  issues: ContentVerifyIssue[];
  summary: string;
};

const MAX_IMAGES = 8;

function filenameOf(url: string): string {
  const withoutQuery = url.split("?")[0] ?? url;
  return (withoutQuery.split("/").pop() ?? "").toLowerCase();
}

function graphicsProjectIdFromPath(url: string): number | null {
  const match = url.match(/\/(?:api\/images\/)?graphics\/(\d+)\//i);
  if (!match) return null;
  const id = Number.parseInt(match[1]!, 10);
  return Number.isFinite(id) && id > 0 ? id : null;
}

/** Build Brand stores uploads as on-disk paths. Verification reads the public graphics URL. */
export function normalizeOriginalContentVerifyImageUrl(url: string, graphicsProjectId?: number | null): string {
  const trimmed = url.trim();
  if (!trimmed) return "";
  if (
    trimmed.startsWith("data:image/")
    || /^https?:\/\//i.test(trimmed)
    || trimmed.startsWith("/api/images/")
  ) {
    return trimmed;
  }
  const projectId = graphicsProjectId && graphicsProjectId > 0
    ? graphicsProjectId
    : graphicsProjectIdFromPath(trimmed);
  if (!projectId) return trimmed;
  const filename = filenameOf(trimmed);
  if (!filename) return trimmed;
  return `/api/images/graphics/${projectId}/${filename}`;
}

function readStoredOriginalImage(url: string): Buffer | null {
  if (!url.startsWith("/")) return null;
  let resolved: string;
  let root: string;
  try {
    resolved = fs.realpathSync(url);
    root = fs.realpathSync(IMAGES_DIR);
  } catch {
    return null;
  }
  if (resolved !== root && !resolved.startsWith(root + path.sep)) return null;
  if (!fs.statSync(resolved).isFile()) return null;
  const buffer = fs.readFileSync(resolved);
  return buffer.length >= 1024 ? buffer : null;
}

/** Generated graphics are not original listing or upload images. */
export function isOriginalContentVerifyImageUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("data:image/")) return true;
  const name = filenameOf(trimmed);
  if (!name && !/^https?:\/\//i.test(trimmed)) return false;
  if (name.startsWith("edit_ref") || name.includes("aplus_source") || name.startsWith("aplus_")) return false;
  if (/^(lifestyle|feature|main|infographic)_/i.test(name) && trimmed.includes("/api/images/")) return false;
  if (/^publish_\d+_\d+\./i.test(name)) return false;
  return true;
}

function pushUnique(
  urls: string[],
  seen: Set<string>,
  url: string | undefined | null,
  graphicsProjectId?: number | null,
): void {
  const normalized = normalizeOriginalContentVerifyImageUrl(url ?? "", graphicsProjectId);
  if (!normalized || seen.has(normalized) || !isOriginalContentVerifyImageUrl(normalized)) return;
  seen.add(normalized);
  urls.push(normalized);
}

export async function collectOriginalContentVerifyImageUrls(audit: Audit): Promise<string[]> {
  const urls: string[] = [];
  const seen = new Set<string>();

  for (const url of (audit.imageUrls as string[] | null) ?? []) {
    pushUnique(urls, seen, url);
  }

  const records = (audit.imageRecords as ImageRecord[] | null) ?? [];
  for (const record of records) {
    const type = record.type?.toLowerCase() ?? "";
    if (type && type !== "source" && type !== "upload") continue;
    pushUnique(urls, seen, record.currentUrl);
  }

  const projects = await db
    .select({
      id: graphicsProjectsTable.id,
      sourceImageUrls: graphicsProjectsTable.sourceImageUrls,
    })
    .from(graphicsProjectsTable)
    .where(and(
      eq(graphicsProjectsTable.auditId, audit.id),
      eq(graphicsProjectsTable.isDeleted, 0),
    ))
    .orderBy(desc(graphicsProjectsTable.updatedAt))
    .limit(5);

  for (const project of projects) {
    for (const url of project.sourceImageUrls ?? []) {
      pushUnique(urls, seen, url, project.id);
    }
  }

  return urls.slice(0, MAX_IMAGES);
}

function mimeForBuffer(buf: Buffer): string {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50) return "image/png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8) return "image/jpeg";
  if (buf.length >= 6 && buf.subarray(0, 3).toString() === "GIF") return "image/gif";
  if (buf.length >= 12 && buf.subarray(8, 12).toString() === "WEBP") return "image/webp";
  return "image/jpeg";
}

function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

const UNIT_ALIASES: Record<string, string> = {
  oz: "oz",
  ounce: "oz",
  ounces: "oz",
  "fl oz": "floz",
  floz: "floz",
  ml: "ml",
  milliliter: "ml",
  milliliters: "ml",
  millilitre: "ml",
  millilitres: "ml",
  l: "l",
  liter: "l",
  liters: "l",
  litre: "l",
  litres: "l",
  g: "g",
  gram: "g",
  grams: "g",
  kg: "kg",
  lb: "lb",
  lbs: "lb",
  pound: "lb",
  pounds: "lb",
  in: "in",
  inch: "in",
  inches: "in",
  '"': "in",
  cm: "cm",
  mm: "mm",
  ft: "ft",
  pack: "count",
  packs: "count",
  count: "count",
  pc: "count",
  pcs: "count",
  piece: "count",
  pieces: "count",
};

const KIND_FOR_UNIT: Record<string, string> = {
  oz: "weight",
  floz: "capacity",
  ml: "capacity",
  l: "capacity",
  g: "weight",
  kg: "weight",
  lb: "weight",
  in: "dimension",
  cm: "dimension",
  mm: "dimension",
  ft: "dimension",
  count: "count",
};

export function normalizeUnit(unit: string): string {
  const key = unit.trim().toLowerCase().replace(/\./g, "");
  return UNIT_ALIASES[key] ?? key;
}

function toBase(value: number, unit: string): { value: number; unit: string } | null {
  switch (unit) {
    case "ml": return { value, unit: "ml" };
    case "l": return { value: value * 1000, unit: "ml" };
    case "floz": return { value: value * 29.5735, unit: "ml" };
    case "g": return { value, unit: "g" };
    case "kg": return { value: value * 1000, unit: "g" };
    case "lb": return { value: value * 453.592, unit: "g" };
    case "oz": return { value: value * 28.3495, unit: "g" };
    case "mm": return { value, unit: "mm" };
    case "cm": return { value: value * 10, unit: "mm" };
    case "in": return { value: value * 25.4, unit: "mm" };
    case "ft": return { value: value * 304.8, unit: "mm" };
    case "count": return { value, unit: "count" };
    default: return null;
  }
}

export function measurementsMatch(aValue: string, aUnit: string, bValue: string, bUnit: string): boolean {
  const left = Number.parseFloat(aValue);
  const right = Number.parseFloat(bValue);
  if (!Number.isFinite(left) || !Number.isFinite(right)) {
    return aValue.trim().toLowerCase() === bValue.trim().toLowerCase()
      && normalizeUnit(aUnit) === normalizeUnit(bUnit);
  }
  const unitA = normalizeUnit(aUnit);
  const unitB = normalizeUnit(bUnit);
  if (unitA === unitB) return Math.abs(left - right) < 0.05;
  const baseA = toBase(left, unitA);
  const baseB = toBase(right, unitB);
  if (!baseA || !baseB || baseA.unit !== baseB.unit) return false;
  const tolerance = Math.max(0.6, Math.max(baseA.value, baseB.value) * 0.03);
  return Math.abs(baseA.value - baseB.value) <= tolerance;
}

const CLAIM_RE = /(\d+(?:\.\d+)?)\s*(fl\.?\s*oz|ounces?|oz|millilit(?:er|re)s?|ml|lit(?:er|re)s?|l|kilograms?|kg|grams?|g|pounds?|lbs?|inches|inch|in|"|cm|mm|ft|pack|packs|pcs|pc|pieces?|count)\b/gi;

/** Skip 5G/4G and GB/MB storage tokens that the measurement regex can misread as grams. */
export function shouldIgnoreMeasurementClaim(
  fullMatch: string,
  unit: string,
  source: string,
  matchIndex: number,
): boolean {
  const normalizedUnit = normalizeUnit(unit);
  const compact = fullMatch.replace(/\s+/g, "").toLowerCase();
  if (normalizedUnit === "g") {
    if (/^[345]g$/.test(compact)) return true;
    const tail = source.slice(matchIndex + fullMatch.length).toLowerCase();
    if (tail.startsWith("b")) return true;
  }
  if (normalizedUnit === "l" && compact.endsWith("l")) {
    const tail = source.slice(matchIndex + fullMatch.length).toLowerCase();
    if (tail.startsWith("te") || tail.startsWith("t")) return true;
  }
  return false;
}

export function measurementClaimKey(claim: ContentClaim): string {
  return `${claim.value}:${normalizeUnit(claim.unit)}`;
}

function embeddedMeasurementClaimsFromText(text: string): ContentClaim[] {
  return extractContentClaims({
    title: text,
    bulletPoints: [],
    keywords: [],
    htmlDescription: "",
    attributes: [],
  });
}

function imageFactsIncludeMeasurementKind(facts: ImageFact[], kind: string): boolean {
  for (const fact of facts) {
    const unit = normalizeUnit(fact.unit ?? "");
    const factKind = KIND_FOR_UNIT[unit] ?? fact.kind;
    if (factKind === kind && fact.value?.trim()) return true;
    for (const embedded of embeddedMeasurementClaimsFromText(fact.text ?? "")) {
      if (embedded.kind === kind) return true;
    }
  }
  return false;
}

function findMatchingImageFact(claim: ContentClaim, facts: ImageFact[]): ImageFact | null {
  const measurementFacts = facts.filter((fact) => {
    const unit = normalizeUnit(fact.unit ?? "");
    return Boolean(fact.value?.trim()) && Boolean(KIND_FOR_UNIT[unit]);
  });
  const sameKind = measurementFacts.filter((fact) => {
    const kind = KIND_FOR_UNIT[normalizeUnit(fact.unit ?? "")] ?? fact.kind;
    return kind === claim.kind || normalizeUnit(fact.unit ?? "") === claim.unit;
  });
  const structured = sameKind.find((fact) =>
    measurementsMatch(claim.value, claim.unit, fact.value, fact.unit),
  );
  if (structured) return structured;

  const claimValue = claim.value.trim();
  for (const fact of facts) {
    const hay = `${fact.text} ${fact.value} ${fact.unit}`;
    for (const embedded of embeddedMeasurementClaimsFromText(hay)) {
      if (measurementsMatch(claim.value, claim.unit, embedded.value, embedded.unit)) return fact;
    }
    if (claimValue && hay.includes(claimValue)) {
      const unitHint = claim.unit === "in"
        ? /\b(inches?|in|")\b/i.test(hay)
        : new RegExp(`\\b${claim.unit}\\b`, "i").test(hay);
      if (unitHint) return fact;
    }
  }
  return null;
}

export function extractContentClaims(content: GeneratedContent): ContentClaim[] {
  const claims: ContentClaim[] = [];
  const scan = (field: ContentVerifyField, text: string) => {
    const source = text.trim();
    if (!source) return;
    CLAIM_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = CLAIM_RE.exec(source))) {
      const unit = normalizeUnit(match[2] ?? "");
      const fullMatch = match[0].trim();
      if (shouldIgnoreMeasurementClaim(fullMatch, unit, source, match.index ?? 0)) continue;
      claims.push({
        field,
        text: fullMatch,
        kind: KIND_FOR_UNIT[unit] ?? "other",
        value: match[1] ?? "",
        unit,
      });
    }
  };

  scan("title", content.title ?? "");
  for (const bullet of content.bulletPoints ?? []) scan("bulletPoints", bullet ?? "");
  for (const keyword of content.keywords ?? []) scan("keywords", keyword ?? "");
  scan("htmlDescription", stripHtml(content.htmlDescription ?? ""));
  for (const row of content.attributes ?? []) {
    scan("attributes", `${row.attribute ?? ""} ${row.value ?? ""}`);
  }
  return claims;
}

function factLabel(fact: ImageFact): string {
  const unit = fact.unit?.trim();
  const value = fact.value?.trim();
  if (value && unit) return `${value} ${unit}`;
  return fact.text?.trim() || value || "";
}

const COLOR_WORDS = [
  "black", "white", "red", "blue", "green", "pink", "purple", "gold", "silver",
  "clear", "brown", "grey", "gray", "orange", "yellow", "beige", "navy",
];

function contentFieldTexts(content: GeneratedContent): Array<{ field: ContentVerifyField; text: string }> {
  return [
    { field: "title", text: content.title ?? "" },
    ...(content.bulletPoints ?? []).map((text) => ({ field: "bulletPoints" as const, text: text ?? "" })),
    ...(content.keywords ?? []).map((text) => ({ field: "keywords" as const, text: text ?? "" })),
    { field: "htmlDescription", text: stripHtml(content.htmlDescription ?? "") },
    ...(content.attributes ?? []).map((row) => ({
      field: "attributes" as const,
      text: `${row.attribute ?? ""} ${row.value ?? ""}`,
    })),
  ];
}

/** Flag colors stated in content that the original images do not show or label. */
export function compareLabeledValuesToImageFacts(
  content: GeneratedContent,
  facts: ImageFact[],
): ContentVerifyIssue[] {
  const colorFacts = facts.filter((fact) => fact.kind === "color" || COLOR_WORDS.some((word) => fact.text.toLowerCase().includes(word)));
  if (colorFacts.length === 0) return [];
  const imageColors = new Set<string>();
  for (const fact of colorFacts) {
    const hay = `${fact.value} ${fact.text}`.toLowerCase();
    for (const word of COLOR_WORDS) {
      if (hay.includes(word)) imageColors.add(word === "gray" ? "grey" : word);
    }
  }
  if (imageColors.size === 0) return [];

  const issues: ContentVerifyIssue[] = [];
  const seen = new Set<string>();
  for (const row of contentFieldTexts(content)) {
    const lower = row.text.toLowerCase();
    for (const word of COLOR_WORDS) {
      const normalized = word === "gray" ? "grey" : word;
      if (!new RegExp(`\\b${word}\\b`, "i").test(lower)) continue;
      if (imageColors.has(normalized) || imageColors.has(word)) continue;
      const key = `${row.field}:${normalized}`;
      if (seen.has(key)) continue;
      seen.add(key);
      issues.push({
        field: row.field,
        claim: word,
        status: "mismatch",
        imageValue: [...imageColors].join(", "),
        detail: `Content uses the color ${word}, but the original images show ${[...imageColors].join(", ")}.`,
      });
    }
  }
  return issues;
}

export function compareClaimsToImageFacts(
  claims: ContentClaim[],
  facts: ImageFact[],
): ContentVerifyIssue[] {
  const issues: ContentVerifyIssue[] = [];
  const measurementFacts = facts.filter((fact) => {
    const unit = normalizeUnit(fact.unit ?? "");
    return Boolean(fact.value?.trim()) && Boolean(KIND_FOR_UNIT[unit] || unit);
  });

  const claimsByKey = new Map<string, ContentClaim[]>();
  for (const claim of claims) {
    const key = measurementClaimKey(claim);
    const list = claimsByKey.get(key) ?? [];
    list.push(claim);
    claimsByKey.set(key, list);
  }

  for (const grouped of claimsByKey.values()) {
    const claim = grouped[0]!;
    if (findMatchingImageFact(claim, facts)) continue;

    const sameKind = measurementFacts.filter((fact) => {
      const kind = KIND_FOR_UNIT[normalizeUnit(fact.unit ?? "")] ?? fact.kind;
      return kind === claim.kind || normalizeUnit(fact.unit ?? "") === claim.unit;
    });
    const label = claim.text;
    const fieldsNote = grouped.length > 1
      ? ` (in ${[...new Set(grouped.map((row) => row.field))].join(", ")})`
      : "";

    if (sameKind.length > 0) {
      issues.push({
        field: claim.field,
        claim: label,
        status: "mismatch",
        imageValue: factLabel(sameKind[0]!),
        detail: `Content says ${label}${fieldsNote}, but the original image shows ${factLabel(sameKind[0]!)}.`,
      });
      continue;
    }

    if (facts.length === 0 || imageFactsIncludeMeasurementKind(facts, claim.kind)) {
      issues.push({
        field: claim.field,
        claim: label,
        status: "unsupported",
        imageValue: null,
        detail: `Content says ${label}${fieldsNote}, and that measurement was not found on the original images.`,
      });
    }
  }

  return issues;
}

function parseFacts(raw: string, imageCount: number): ImageFact[] {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return [];
  }
  const rows = (parsed as { facts?: unknown }).facts;
  if (!Array.isArray(rows)) return [];
  const facts: ImageFact[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const item = row as Record<string, unknown>;
    const value = String(item.value ?? "").trim();
    const text = String(item.text ?? "").trim();
    if (!value && !text) continue;
    const imageIndex = Number(item.imageIndex);
    facts.push({
      kind: String(item.kind ?? "other").trim() || "other",
      value,
      unit: String(item.unit ?? "").trim(),
      text: text || [value, String(item.unit ?? "").trim()].filter(Boolean).join(" "),
      imageIndex: Number.isFinite(imageIndex) ? Math.max(0, Math.min(imageCount - 1, imageIndex)) : 0,
      evidence: String(item.evidence ?? "").trim(),
    });
  }
  return facts;
}

export async function verifyContentAgainstOriginalImages(opts: {
  audit: Audit;
  content: GeneratedContent;
}): Promise<ContentVerifyReport> {
  const urls = await collectOriginalContentVerifyImageUrls(opts.audit);
  if (urls.length === 0) {
    throw new Error("No original listing or upload images found to verify against.");
  }

  const loaded: Array<{ index: number; dataUrl: string }> = [];
  for (const [index, url] of urls.entries()) {
    const buffer = await loadImageBuffer({ auditId: opts.audit.id, sourceUrl: url })
      ?? readStoredOriginalImage(url);
    if (!buffer) continue;
    loaded.push({
      index,
      dataUrl: `data:${mimeForBuffer(buffer)};base64,${buffer.toString("base64")}`,
    });
  }
  if (loaded.length === 0) {
    throw new Error("Original images could not be read for verification.");
  }

  const client = await getOpenAIClient();
  const response = await client.chat.completions.create({
    model: "gpt-5.4",
    max_completion_tokens: 1200,
    temperature: 0,
    messages: [
      {
        role: "system",
        content:
          "You read product listing photos and uploaded product photos. Return only JSON. Extract measurements and explicit values that are printed, labeled, or clearly shown: capacity, weight, length, width, height, screen or display size, pack count, color, material, and other labeled specs. Include dimensions even when shown in a spec table, infographic, or overlay on the image. Do not invent values that are not visible. If a photo has no readable measurement, omit it.",
      },
      {
        role: "user",
        content: [
          {
            type: "text",
            text:
              "Images are in order, starting at imageIndex 0. Return JSON: {\"facts\":[{\"kind\":\"capacity|dimension|weight|count|color|material|other\",\"value\":\"6.78\",\"unit\":\"in\",\"text\":\"6.78 inch screen\",\"imageIndex\":0,\"evidence\":\"spec graphic\"}]}. Use kind dimension for size/length/width/height/screen measurements. Use an empty facts array when nothing measurable or labeled is visible.",
          },
          ...loaded.map((img) => ({
            type: "image_url" as const,
            image_url: { url: img.dataUrl },
          })),
        ],
      },
    ],
  });

  const facts = parseFacts(response.choices[0]?.message?.content ?? "", loaded.length);
  const claims = extractContentClaims(opts.content);
  const measurementFacts = facts.filter((fact) => {
    const unit = normalizeUnit(fact.unit);
    return Boolean(fact.value) && Boolean(KIND_FOR_UNIT[unit]);
  });

  const issues = [
    ...compareClaimsToImageFacts(claims, facts),
    ...compareLabeledValuesToImageFacts(opts.content, facts),
  ];

  if (facts.length === 0 && claims.length === 0 && issues.length === 0) {
    return {
      status: "no_image_facts",
      imageCount: loaded.length,
      facts,
      issues: [],
      summary: "No printed measurements or labeled values were found on the original images, and the content does not state a measurement.",
    };
  }

  if (issues.length > 0) {
    return {
      status: "fail",
      imageCount: loaded.length,
      facts,
      issues,
      summary: `${issues.length} ${issues.length === 1 ? "value" : "values"} in the content ${issues.length === 1 ? "does" : "do"} not match the original images.`,
    };
  }

  return {
    status: facts.length === 0 ? "no_image_facts" : "pass",
    imageCount: loaded.length,
    facts,
    issues: [],
    summary: facts.length === 0
      ? "No printed measurements or labeled values were found on the original images."
      : "Measurements and labeled values in the content match the original images.",
  };
}
