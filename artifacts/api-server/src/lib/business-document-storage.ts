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

export const BUSINESS_DOCUMENT_EXTENSIONS = [".csv", ".xlsx", ".xls", ".pdf"] as const;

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
  if (ext === ".xlsx") return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if (ext === ".xls") return "application/vnd.ms-excel";
  if (ext === ".pdf") return "application/pdf";
  return "application/octet-stream";
}
