/**
 * OCR + text extraction for Business Advisor documents (images + PDF).
 * Images: OpenAI vision. PDFs: pdf-parse text layer (no raster OCR unless empty).
 */
import CSSMatrix from "@thednp/dommatrix";
import { getOpenAIClient } from "./openai-client.js";
import { businessDocumentExtension } from "./business-document-storage.js";

const OCR_MODEL = "gpt-4o-mini";
const MAX_OCR_CHARS = 80_000;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

let pdfGlobalsReady = false;

function ensurePdfParseGlobals(): void {
  if (pdfGlobalsReady) return;
  const g = globalThis as typeof globalThis & { DOMMatrix?: typeof CSSMatrix };
  if (typeof g.DOMMatrix === "undefined") {
    g.DOMMatrix = CSSMatrix;
  }
  pdfGlobalsReady = true;
}

const IMAGE_EXTENSIONS = new Set([
  ".jpg",
  ".jpeg",
  ".png",
  ".gif",
  ".webp",
  ".bmp",
  ".jfif",
  ".heic",
  ".heif",
]);

export function isOcrImageExtension(filename: string): boolean {
  return IMAGE_EXTENSIONS.has(businessDocumentExtension(filename));
}

export function isPdfExtension(filename: string): boolean {
  return businessDocumentExtension(filename) === ".pdf";
}

function imageMime(filename: string): string {
  const ext = businessDocumentExtension(filename);
  const map: Record<string, string> = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".jfif": "image/jpeg",
    ".png": "image/png",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
    ".heic": "image/heic",
    ".heif": "image/heif",
  };
  return map[ext] || "image/jpeg";
}

export type DocumentTextExtractResult = {
  text: string;
  method: "vision_ocr" | "pdf_text" | "none";
  truncated: boolean;
  pageCount?: number;
};

/**
 * Run vision OCR on a screenshot / photo of a report, dashboard, or spreadsheet.
 */
export async function ocrImageBuffer(
  buffer: Buffer,
  filename: string,
): Promise<DocumentTextExtractResult> {
  if (buffer.length === 0) {
    return { text: "", method: "none", truncated: false };
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw new Error(
      `Image too large for OCR (${Math.round(buffer.length / 1024 / 1024)}MB). Max ${MAX_IMAGE_BYTES / 1024 / 1024}MB.`,
    );
  }

  const openai = await getOpenAIClient();
  const mime = imageMime(filename);
  const dataUrl = `data:${mime};base64,${buffer.toString("base64")}`;

  const response = await openai.chat.completions.create({
    model: OCR_MODEL,
    temperature: 0,
    max_tokens: 4096,
    messages: [
      {
        role: "system",
        content:
          "You are a vision assistant for an ecommerce Business Advisor (ChatGPT-style). "
          + "Always describe what the image shows in plain language first (products, people, scene, UI, charts, packaging, colors). "
          + "Then, if there is readable text (reports, screenshots, tables, labels), extract it accurately: titles, headers, cell values, totals, dates, ASIN/SKU, currency, percentages. "
          + "Use this structure:\n"
          + "VISUAL SUMMARY:\n<what you see>\n\n"
          + "EXTRACTED TEXT:\n<verbatim text, or (none)>\n"
          + "Preserve tables with tabs or pipes. Do not invent numbers. "
          + "If the image is blank or fully unreadable, reply with exactly: [UNREADABLE].",
      },
      {
        role: "user",
        content: [
          {
            type: "text",
            text:
              `Describe this image and extract any text (${filename}). `
              + "If it is a product photo, say what product/scene it is. If it is a report screenshot, prioritize accurate OCR.",
          },
          {
            type: "image_url",
            image_url: { url: dataUrl, detail: "high" },
          },
        ],
      },
    ],
  });

  let text = (response.choices[0]?.message?.content || "").trim();
  if (!text || text === "[UNREADABLE]") {
    return { text: "", method: "vision_ocr", truncated: false };
  }
  let truncated = false;
  if (text.length > MAX_OCR_CHARS) {
    text = text.slice(0, MAX_OCR_CHARS);
    truncated = true;
  }
  return { text, method: "vision_ocr", truncated };
}

/**
 * Extract embedded text from a PDF (Seller Central / Ads exports often have a text layer).
 */
export async function extractPdfText(buffer: Buffer): Promise<DocumentTextExtractResult> {
  if (buffer.length === 0) {
    return { text: "", method: "none", truncated: false };
  }
  ensurePdfParseGlobals();
  const { PDFParse } = await import("pdf-parse");
  const parser = new PDFParse({ data: buffer });
  try {
    const result = await parser.getText();
    let text = (result.text || "").replace(/\r\n/g, "\n").trim();
    let truncated = false;
    if (text.length > MAX_OCR_CHARS) {
      text = text.slice(0, MAX_OCR_CHARS);
      truncated = true;
    }
    return {
      text,
      method: text ? "pdf_text" : "none",
      truncated,
      pageCount: typeof result.total === "number" ? result.total : undefined,
    };
  } finally {
    await parser.destroy();
  }
}

/**
 * Extract machine-readable text from an image or PDF buffer.
 */
export async function extractDocumentText(
  buffer: Buffer,
  filename: string,
): Promise<DocumentTextExtractResult> {
  if (isOcrImageExtension(filename)) {
    return ocrImageBuffer(buffer, filename);
  }
  if (isPdfExtension(filename)) {
    return extractPdfText(buffer);
  }
  return { text: "", method: "none", truncated: false };
}

/**
 * Heuristic: OCR/PDF text that looks like a delimited table (for metric extraction).
 */
export function ocrTextLooksTabular(text: string): boolean {
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return false;
  const delim = lines.filter((l) => (l.match(/\|/g) || []).length >= 2 || (l.match(/\t/g) || []).length >= 1);
  return delim.length >= Math.min(3, lines.length);
}

/**
 * Convert pipe/tab OCR tables into CSV-ish text for the tabular parser.
 */
export function ocrTableToCsvLike(text: string): string {
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  return lines
    .map((line) => {
      if (line.includes("|")) {
        return line
          .split("|")
          .map((c) => c.trim())
          .filter((c, i, arr) => !(i === 0 && c === "") && !(i === arr.length - 1 && c === ""))
          .map((c) => (c.includes(",") ? `"${c.replace(/"/g, '""')}"` : c))
          .join(",");
      }
      if (line.includes("\t")) {
        return line
          .split("\t")
          .map((c) => c.trim())
          .map((c) => (c.includes(",") ? `"${c.replace(/"/g, '""')}"` : c))
          .join(",");
      }
      return line;
    })
    .join("\n");
}
