import path from "node:path";
import AdmZip from "adm-zip";
import ExcelJS from "exceljs";
import pLimit from "p-limit";
import {
  getDropboxExportPrefix,
  isDropboxExcelExportEnabled,
  uploadBufferAndCreateDropboxShareUrl,
} from "./dropbox-export-images.js";

/**
 * Keep Dropbox write concurrency low — Dropbox returns
 * too_many_write_operations when many uploads hit the same namespace.
 * Background jobs already avoid nginx 504, so speed is less critical than reliability.
 */
const DROPBOX_UPLOAD_CONCURRENCY = 2;

const IMAGE_EXT = new Set([
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".gif",
  ".bmp",
  ".tif",
  ".tiff",
  ".avif",
]);

export type UrlGeneratorProductRow = {
  itemSku: string;
  productFolder: string;
  image1Name: string;
  dropboxLinks: string[];
};

function isImageFilename(name: string): boolean {
  return IMAGE_EXT.has(path.extname(name).toLowerCase());
}

function sanitizeSegment(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[\\/]+/g, "-")
    .replace(/[^\w.\-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned || "item";
}

function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

type FolderImages = Map<string, Array<{ filename: string; buffer: Buffer }>>;

/** Group zip entries by top-level product folder (or synthetic folder for root files). */
export function groupImagesFromZip(zipBuffer: Buffer): FolderImages {
  const zip = new AdmZip(zipBuffer);
  const folders: FolderImages = new Map();

  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const entryPath = entry.entryName.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!entryPath || entryPath.includes("__MACOSX/") || entryPath.split("/").some((p) => p.startsWith("."))) {
      continue;
    }
    const filename = path.posix.basename(entryPath);
    if (!filename || !isImageFilename(filename)) continue;

    const parts = entryPath.split("/").filter(Boolean);
    const folder = parts.length > 1 ? parts[0]! : "ungrouped";
    const list = folders.get(folder) ?? [];
    list.push({ filename, buffer: entry.getData() });
    folders.set(folder, list);
  }

  for (const [folder, images] of folders) {
    images.sort((a, b) => naturalCompare(a.filename, b.filename));
    folders.set(folder, images);
  }

  return folders;
}

export async function uploadFolderImagesToDropbox(opts: {
  userId: string;
  folders: FolderImages;
  onImageUploaded?: () => void;
}): Promise<UrlGeneratorProductRow[]> {
  if (!isDropboxExcelExportEnabled()) {
    throw new Error(
      "Dropbox is not configured. Set DROPBOX_REFRESH_TOKEN with DROPBOX_APP_KEY and DROPBOX_APP_SECRET.",
    );
  }

  const batchId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const prefix = `${getDropboxExportPrefix()}/url-generator/${sanitizeSegment(opts.userId)}/${batchId}`;
  const limit = pLimit(DROPBOX_UPLOAD_CONCURRENCY);
  const folderNames = [...opts.folders.keys()].sort(naturalCompare);

  const rowResults = await Promise.all(
    folderNames.map(async (folderName) => {
      const images = opts.folders.get(folderName) ?? [];
      if (!images.length) return null;

      const safeFolder = sanitizeSegment(folderName);
      const linkSlots = await Promise.all(
        images.map((image, i) =>
          limit(async () => {
            const dropboxPath = `${prefix}/${safeFolder}/${String(i + 1).padStart(2, "0")}_${sanitizeSegment(image.filename)}`;
            const url = await uploadBufferAndCreateDropboxShareUrl(image.buffer, dropboxPath);
            opts.onImageUploaded?.();
            return { index: i, url };
          }),
        ),
      );

      const dropboxLinks = linkSlots
        .sort((a, b) => a.index - b.index)
        .map((slot) => slot.url);

      return {
        itemSku: folderName,
        productFolder: folderName,
        image1Name: images[0]!.filename,
        dropboxLinks,
      } satisfies UrlGeneratorProductRow;
    }),
  );

  return rowResults.filter((row): row is UrlGeneratorProductRow => row != null);
}

export async function buildUrlGeneratorExcel(rows: UrlGeneratorProductRow[]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Ecommerce Guru";
  const sheet = workbook.addWorksheet("Image URL Generator");

  const maxImages = rows.reduce((max, row) => Math.max(max, row.dropboxLinks.length), 0);
  const headers = ["Item SKU", "Product folder", "Image 1 name"];
  for (let i = 1; i <= Math.max(maxImages, 1); i++) {
    headers.push(`Image ${i} Dropbox link`);
  }

  sheet.addRow(headers);
  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: "FFFFFFFF" } };
  headerRow.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF1E3A5F" },
  };

  for (const row of rows) {
    const values: Array<string | number> = [row.itemSku, row.productFolder, row.image1Name];
    for (let i = 0; i < Math.max(maxImages, 1); i++) {
      values.push(row.dropboxLinks[i] ?? "");
    }
    sheet.addRow(values);
  }

  sheet.columns = headers.map((header, index) => ({
    header,
    key: `c${index}`,
    width: index <= 2 ? 28 : 55,
  }));

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

export function urlGeneratorExportFilename(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  return `url-generator-${stamp}.xlsx`;
}
