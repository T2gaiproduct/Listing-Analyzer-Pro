/** Minimal ZIP (STORE only) builder for packing folders/images in the browser. */

function crc32(buf: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i]!;
    for (let j = 0; j < 8; j++) {
      const mask = -(crc & 1);
      crc = (crc >>> 1) ^ (0xedb88320 & mask);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function u16(n: number): Uint8Array {
  const b = new Uint8Array(2);
  b[0] = n & 0xff;
  b[1] = (n >>> 8) & 0xff;
  return b;
}

function u32(n: number): Uint8Array {
  const b = new Uint8Array(4);
  b[0] = n & 0xff;
  b[1] = (n >>> 8) & 0xff;
  b[2] = (n >>> 16) & 0xff;
  b[3] = (n >>> 24) & 0xff;
  return b;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function encodeName(name: string): Uint8Array {
  return new TextEncoder().encode(name.replace(/\\/g, "/"));
}

export type ZipEntryInput = {
  /** Path inside zip, e.g. `aura_022a16/aura_022a16_01.jpg` */
  path: string;
  data: ArrayBuffer | Uint8Array;
};

/** Build an uncompressed ZIP from file entries. */
export function buildStoreZip(entries: ZipEntryInput[]): Blob {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encodeName(entry.path);
    const data =
      entry.data instanceof Uint8Array ? entry.data : new Uint8Array(entry.data);
    const checksum = crc32(data);
    const localHeader = concat([
      u32(0x04034b50),
      u16(20),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(checksum),
      u32(data.length),
      u32(data.length),
      u16(nameBytes.length),
      u16(0),
      nameBytes,
    ]);

    centralParts.push(
      concat([
        u32(0x02014b50),
        u16(20),
        u16(20),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u32(checksum),
        u32(data.length),
        u32(data.length),
        u16(nameBytes.length),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u32(0),
        u32(offset),
        nameBytes,
      ]),
    );

    localParts.push(localHeader, data);
    offset += localHeader.length + data.length;
  }

  const central = concat(centralParts);
  const end = concat([
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(entries.length),
    u16(entries.length),
    u32(central.length),
    u32(offset),
    u16(0),
  ]);

  const zipBytes = concat([...localParts, central, end]);
  // Copy into a fresh ArrayBuffer-backed view so BlobPart typing accepts it under TS 5.9 DOM libs.
  const blobPart = Uint8Array.from(zipBytes);
  return new Blob([blobPart], { type: "application/zip" });
}

const IMAGE_EXT = /\.(jpe?g|png|webp|gif|bmp|tiff?|avif)$/i;

export function isImageFileName(name: string): boolean {
  return IMAGE_EXT.test(name);
}

/** Map browser FileList (files and/or webkitdirectory) into zip entry paths. */
export function filesToZipEntries(files: File[]): Array<{ path: string; file: File }> {
  const entries: Array<{ path: string; file: File }> = [];
  for (const file of files) {
    const relative = (file.webkitRelativePath || file.name).replace(/\\/g, "/");
    if (!relative || relative.includes("__MACOSX/") || relative.split("/").some((p) => p.startsWith("."))) {
      continue;
    }
    if (!isImageFileName(relative)) continue;

    const parts = relative.split("/").filter(Boolean);
    if (parts.length === 1) {
      entries.push({ path: `ungrouped/${parts[0]}`, file });
    } else {
      // Keep top-level folder + filename (flatten deeper nests under that folder)
      const folder = parts[0]!;
      const filename = parts[parts.length - 1]!;
      entries.push({ path: `${folder}/${filename}`, file });
    }
  }
  return entries;
}
