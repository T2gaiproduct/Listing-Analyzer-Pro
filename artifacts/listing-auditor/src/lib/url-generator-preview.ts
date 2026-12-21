import { filesToZipEntries, isImageFileName } from "@/lib/build-store-zip";

export type UrlGeneratorPreviewItem = {
  id: string;
  name: string;
  path: string;
  url: string;
  file: File;
};

export type UrlGeneratorPreviewGroup = {
  folder: string;
  items: UrlGeneratorPreviewItem[];
};

function u16(view: DataView, offset: number): number {
  return view.getUint16(offset, true);
}

function u32(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("This browser cannot preview ZIP images.");
  }
  const stream = new Blob([Uint8Array.from(data)]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

function mimeFromName(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".bmp")) return "image/bmp";
  if (lower.endsWith(".avif")) return "image/avif";
  if (lower.endsWith(".tif") || lower.endsWith(".tiff")) return "image/tiff";
  return "image/jpeg";
}

/** Extract image blobs from a ZIP for in-page preview (STORE + DEFLATE). */
export async function extractZipImageFiles(zipFile: File): Promise<File[]> {
  const buffer = await zipFile.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  let eocd = -1;
  const min = Math.max(0, bytes.length - 22 - 65535);
  for (let i = bytes.length - 22; i >= min; i--) {
    if (u32(view, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return [];

  const entryCount = u16(view, eocd + 10);
  let offset = u32(view, eocd + 16);
  const decoder = new TextDecoder();
  const files: File[] = [];

  for (let i = 0; i < entryCount; i++) {
    if (offset + 46 > bytes.length || u32(view, offset) !== 0x02014b50) break;
    const method = u16(view, offset + 10);
    const compressedSize = u32(view, offset + 20);
    const nameLen = u16(view, offset + 28);
    const extraLen = u16(view, offset + 30);
    const commentLen = u16(view, offset + 32);
    const localOffset = u32(view, offset + 42);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLen)).replace(/\\/g, "/");
    offset += 46 + nameLen + extraLen + commentLen;

    if (!name || name.endsWith("/") || name.includes("__MACOSX/") || name.split("/").some((p) => p.startsWith("."))) {
      continue;
    }
    if (!isImageFileName(name)) continue;
    if (localOffset + 30 > bytes.length || u32(view, localOffset) !== 0x04034b50) continue;

    const localNameLen = u16(view, localOffset + 26);
    const localExtraLen = u16(view, localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compressed = bytes.subarray(dataStart, dataStart + compressedSize);

    let raw: Uint8Array;
    if (method === 0) {
      raw = compressed;
    } else if (method === 8) {
      raw = await inflateRaw(compressed);
    } else {
      continue;
    }

    const filename = name.split("/").filter(Boolean).pop() || name;
    const file = new File([Uint8Array.from(raw)], filename, { type: mimeFromName(filename) });
    Object.defineProperty(file, "webkitRelativePath", {
      configurable: true,
      value: name,
    });
    files.push(file);
  }

  return files;
}

function groupMappedImages(
  mapped: Array<{ path: string; file: File }>,
): UrlGeneratorPreviewGroup[] {
  const groups = new Map<string, UrlGeneratorPreviewItem[]>();
  for (const item of mapped) {
    const parts = item.path.split("/").filter(Boolean);
    const folder = parts.length > 1 ? parts[0]! : "ungrouped";
    const name = parts[parts.length - 1] || item.file.name;
    const list = groups.get(folder) ?? [];
    list.push({
      id: item.path,
      name,
      path: item.path,
      url: URL.createObjectURL(item.file),
      file: item.file,
    });
    groups.set(folder, list);
  }
  return Array.from(groups.entries()).map(([folder, items]) => ({ folder, items }));
}

export function previewItemIds(groups: UrlGeneratorPreviewGroup[]): string[] {
  return groups.flatMap((group) => group.items.map((item) => item.id));
}

export function selectedPreviewFiles(
  groups: UrlGeneratorPreviewGroup[],
  selectedIds: Set<string>,
): File[] {
  return groups.flatMap((group) =>
    group.items.filter((item) => selectedIds.has(item.id)).map((item) => item.file),
  );
}

export function revokePreviewGroups(groups: UrlGeneratorPreviewGroup[]): void {
  for (const group of groups) {
    for (const item of group.items) {
      URL.revokeObjectURL(item.url);
    }
  }
}

/** Build thumbnail groups for folder/images, or images packed inside a ZIP. */
export async function buildUrlGeneratorPreviewGroups(files: File[]): Promise<UrlGeneratorPreviewGroup[]> {
  if (!files.length) return [];

  const onlyZip = files.length === 1 && /\.zip$/i.test(files[0]!.name);
  if (onlyZip) {
    const extracted = await extractZipImageFiles(files[0]!);
    return groupMappedImages(filesToZipEntries(extracted));
  }

  return groupMappedImages(filesToZipEntries(files));
}
