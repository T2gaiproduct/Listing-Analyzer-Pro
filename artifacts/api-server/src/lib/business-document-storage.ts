import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** Private (non-public) root for business report originals. */
const API_ROOT = path.resolve(
  typeof globalThis.__dirname === "string" ? globalThis.__dirname : process.cwd(),
  typeof globalThis.__dirname === "string" ? ".." : ".",
);

export const BUSINESS_DOCUMENTS_DIR = path.join(API_ROOT, "private", "business-documents");
export const BUSINESS_DOCUMENT_MAX_BYTES = 25 * 1024 * 1024;

export const BUSINESS_DOCUMENT_EXTENSIONS = [
  ".csv",
  ".tsv",
  ".xlsx",
  ".xls",
  ".pdf",
  ".docx",
  ".txt",
  ".md",
  ".markdown",
  ".json",
  ".html",
  ".htm",
  ".rtf",
  ".log",
  ".jpg",
  ".jpeg",
  ".jfif",
  ".png",
  ".gif",
  ".webp",
  ".bmp",
  ".heic",
  ".heif",
] as const;

export const BUSINESS_DOCUMENT_ACCEPT_LABEL =
  "CSV, TSV, Excel, PDF, Word (DOCX), TXT, Markdown, JSON, HTML, RTF, and images";

export function isBusinessImageExtension(ext: string): boolean {
  return [".jpg", ".jpeg", ".jfif", ".png", ".gif", ".webp", ".bmp", ".heic", ".heif"].includes(ext);
}

export function businessDocumentExtension(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot >= 0 ? filename.slice(dot).toLowerCase() : "";
}

export function isAllowedBusinessDocumentFilename(filename: string): boolean {
  const ext = businessDocumentExtension(filename);
  return (BUSINESS_DOCUMENT_EXTENSIONS as readonly string[]).includes(ext);
}

export function checksumBuffer(buffer: Buffer): string {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

export function ensureBusinessDocumentDir(workspaceId: number): string {
  const dir = path.join(BUSINESS_DOCUMENTS_DIR, String(workspaceId));
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function buildBusinessDocumentStorageKey(
  workspaceId: number,
  documentId: number,
  filename: string,
): string {
  const ext = businessDocumentExtension(filename) || ".bin";
  const safeBase = path
    .basename(filename, ext)
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .slice(0, 80) || "report";
  return path.join(String(workspaceId), `${documentId}_${safeBase}${ext}`);
}

export function absolutePathForStorageKey(storageKey: string): string {
  const resolved = path.resolve(BUSINESS_DOCUMENTS_DIR, storageKey);
  if (!resolved.startsWith(path.resolve(BUSINESS_DOCUMENTS_DIR) + path.sep)
    && resolved !== path.resolve(BUSINESS_DOCUMENTS_DIR)) {
    throw new Error("Invalid storage key");
  }
  return resolved;
}

export function writeBusinessDocumentFile(storageKey: string, buffer: Buffer): string {
  const abs = absolutePathForStorageKey(storageKey);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, buffer);
  return abs;
}

export function readBusinessDocumentFile(storageKey: string): Buffer {
  const abs = absolutePathForStorageKey(storageKey);
  return fs.readFileSync(abs);
}

export function mimeForBusinessDocument(filename: string): string {
  const ext = businessDocumentExtension(filename);
  if (ext === ".csv") return "text/csv";
  if (ext === ".tsv") return "text/tab-separated-values";
  if (ext === ".xlsx") return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if (ext === ".xls") return "application/vnd.ms-excel";
  if (ext === ".pdf") return "application/pdf";
  if (ext === ".docx") {
    return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  }
  if (ext === ".txt" || ext === ".log") return "text/plain";
  if (ext === ".md" || ext === ".markdown") return "text/markdown";
  if (ext === ".json") return "application/json";
  if (ext === ".html" || ext === ".htm") return "text/html";
  if (ext === ".rtf") return "application/rtf";
  if (ext === ".jpg" || ext === ".jpeg" || ext === ".jfif") return "image/jpeg";
  if (ext === ".png") return "image/png";
  if (ext === ".gif") return "image/gif";
  if (ext === ".webp") return "image/webp";
  if (ext === ".bmp") return "image/bmp";
  if (ext === ".heic") return "image/heic";
  if (ext === ".heif") return "image/heif";
  return "application/octet-stream";
}
