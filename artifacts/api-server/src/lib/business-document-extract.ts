/**
 * Universal text extraction for Business Advisor uploads.
 * Spreadsheets → tabular text; PDF/images → OCR helpers; office/text → plain text.
 */
import AdmZip from "adm-zip";
import {
  businessDocumentExtension,
  isBusinessImageExtension,
} from "./business-document-storage.js";
import {
  extractDocumentText as extractOcrOrPdfText,
  isOcrImageExtension,
  isPdfExtension,
} from "./business-document-ocr.js";
import { loadTabularSheets } from "./business-report-tabular.js";

const MAX_TEXT_CHARS = 80_000;

export type UniversalExtractResult = {
  text: string;
  method:
    | "csv"
    | "spreadsheet"
    | "plain_text"
    | "json"
    | "html"
    | "rtf"
    | "docx"
    | "vision_ocr"
    | "pdf_text"
    | "none";
  truncated: boolean;
  pageCount?: number;
  /** True when content is primarily rows/columns (KPI path candidate). */
  looksTabular: boolean;
};

function truncate(text: string): { text: string; truncated: boolean } {
  const cleaned = text.replace(/\r\n/g, "\n").trim();
  if (cleaned.length <= MAX_TEXT_CHARS) return { text: cleaned, truncated: false };
  return { text: cleaned.slice(0, MAX_TEXT_CHARS), truncated: true };
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function stripRtf(rtf: string): string {
  return rtf
    .replace(/\\'[0-9a-fA-F]{2}/g, " ")
    .replace(/\\[a-zA-Z]+-?\d* ?/g, " ")
    .replace(/[{}]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractDocxText(buffer: Buffer): string {
  const zip = new AdmZip(buffer);
  const entry = zip.getEntry("word/document.xml");
  if (!entry) return "";
  const xml = entry.getData().toString("utf8");
  return xml
    .replace(/<w:tab\/>/g, "\t")
    .replace(/<w:br\/>/g, "\n")
    .replace(/<\/w:p>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function sheetsToText(
  sheets: Array<{ name: string; headers: string[]; rows: string[][] }>,
): string {
  const parts: string[] = [];
  for (const sheet of sheets) {
    if (!sheet.headers.length) continue;
    const lines = [sheet.headers.join(",")];
    for (const row of sheet.rows.slice(0, 2000)) {
      lines.push(
        row
          .map((c) => (c.includes(",") || c.includes('"') ? `"${c.replace(/"/g, '""')}"` : c))
          .join(","),
      );
    }
    parts.push(`## Sheet: ${sheet.name}\n${lines.join("\n")}`);
  }
  return parts.join("\n\n").trim();
}

function isProbablyBinary(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, Math.min(buffer.length, 800));
  let weird = 0;
  for (const b of sample) {
    if (b === 0) return true;
    if (b < 7 || (b > 13 && b < 32)) weird += 1;
  }
  return weird / Math.max(sample.length, 1) > 0.3;
}

/**
 * Extract readable text from any allowed Business Advisor upload.
 */
export async function extractAnyDocumentText(
  buffer: Buffer,
  filename: string,
): Promise<UniversalExtractResult> {
  const ext = businessDocumentExtension(filename);

  if (isPdfExtension(filename) || isBusinessImageExtension(ext) || isOcrImageExtension(filename)) {
    const ocr = await extractOcrOrPdfText(buffer, filename);
    const { text, truncated } = truncate(ocr.text);
    return {
      text,
      method: ocr.method === "vision_ocr" ? "vision_ocr" : ocr.method === "pdf_text" ? "pdf_text" : "none",
      truncated: truncated || ocr.truncated,
      pageCount: ocr.pageCount,
      looksTabular: false,
    };
  }

  if (ext === ".csv" || ext === ".tsv" || ext === ".xlsx" || ext === ".xls") {
    const { sheets, error } = await loadTabularSheets(buffer, filename);
    if (error) throw new Error(error);
    const text = sheetsToText(sheets);
    const { text: out, truncated } = truncate(text);
    return {
      text: out,
      method: ext === ".csv" || ext === ".tsv" ? "csv" : "spreadsheet",
      truncated,
      looksTabular: sheets.some((s) => s.headers.length > 0),
    };
  }

  if (ext === ".docx") {
    const { text, truncated } = truncate(extractDocxText(buffer));
    return { text, method: "docx", truncated, looksTabular: false };
  }

  if (ext === ".html" || ext === ".htm") {
    const { text, truncated } = truncate(stripHtml(buffer.toString("utf8")));
    return { text, method: "html", truncated, looksTabular: false };
  }

  if (ext === ".rtf") {
    const { text, truncated } = truncate(stripRtf(buffer.toString("utf8")));
    return { text, method: "rtf", truncated, looksTabular: false };
  }

  if (ext === ".json") {
    try {
      const parsed = JSON.parse(buffer.toString("utf8"));
      const pretty = typeof parsed === "string" ? parsed : JSON.stringify(parsed, null, 2);
      const { text, truncated } = truncate(pretty);
      return { text, method: "json", truncated, looksTabular: false };
    } catch {
      const { text, truncated } = truncate(buffer.toString("utf8"));
      return { text, method: "plain_text", truncated, looksTabular: false };
    }
  }

  if (ext === ".txt" || ext === ".md" || ext === ".markdown" || ext === ".log") {
    const { text, truncated } = truncate(buffer.toString("utf8"));
    return { text, method: "plain_text", truncated, looksTabular: false };
  }

  // Fallback: treat as UTF-8 text when it is not obviously binary.
  if (!isProbablyBinary(buffer)) {
    const { text, truncated } = truncate(buffer.toString("utf8"));
    return { text, method: "plain_text", truncated, looksTabular: false };
  }

  return { text: "", method: "none", truncated: false, looksTabular: false };
}

export function methodLabel(method: UniversalExtractResult["method"]): string {
  switch (method) {
    case "vision_ocr":
      return "vision OCR";
    case "pdf_text":
      return "PDF text extract";
    case "spreadsheet":
      return "spreadsheet parse";
    case "csv":
      return "CSV parse";
    case "docx":
      return "Word document extract";
    case "html":
      return "HTML extract";
    case "rtf":
      return "RTF extract";
    case "json":
      return "JSON parse";
    case "plain_text":
      return "text extract";
    default:
      return "document extract";
  }
}
