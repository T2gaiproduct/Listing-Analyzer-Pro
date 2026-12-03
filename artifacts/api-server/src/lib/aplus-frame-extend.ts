import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { generateImageWithReferenceProxy } from "./openai-image.js";
import {
  resolveAplusExportSize,
  resizeAplusModuleBuffer,
  type AplusExportSize,
} from "./aplus-image-size.js";

const ASPECT_GAP_THRESHOLD = 1.1;

const SIDE_EXTEND_PROMPT = [
  "This is an Amazon A+ Premium module canvas.",
  "The CENTER artwork (product, headline, icons, logos, and all text) must stay sharp and unchanged — do not crop, zoom, rewrite, or move it.",
  "ONLY fill/replace the LEFT and RIGHT side regions so the scene continues naturally edge-to-edge.",
  "Match lighting, colors, props, and background from the center. No blurred bars, no letterboxing, no empty margins, no watermarks, no UI chrome.",
  "Final image must be a clear, full-bleed ultra-wide banner filling the entire frame.",
].join(" ");

/** True when the Amazon frame is meaningfully wider (or taller) than the generated art. */
export function aplusNeedsFrameExtend(
  sourceWidth: number,
  sourceHeight: number,
  target: AplusExportSize,
): boolean {
  const sourceRatio = sourceWidth / Math.max(sourceHeight, 1);
  const targetRatio = target.width / Math.max(target.height, 1);
  const wider = targetRatio / sourceRatio;
  const taller = sourceRatio / targetRatio;
  return wider >= ASPECT_GAP_THRESHOLD || taller >= ASPECT_GAP_THRESHOLD;
}

/**
 * Place source art fully visible (contain) on an exact module canvas and seed
 * empty side/top bands with mirrored edge strips so the edit model has context.
 */
export async function buildAplusExtendCanvas(
  source: Buffer,
  target: AplusExportSize,
): Promise<Buffer> {
  const { width, height } = target;
  const foreground = await sharp(source)
    .resize(width, height, { fit: "inside", kernel: sharp.kernel.lanczos3 })
    .ensureAlpha()
    .png()
    .toBuffer();

  const fgMeta = await sharp(foreground).metadata();
  const fw = fgMeta.width ?? width;
  const fh = fgMeta.height ?? height;
  const left = Math.max(0, Math.floor((width - fw) / 2));
  const top = Math.max(0, Math.floor((height - fh) / 2));
  const rightPad = Math.max(0, width - fw - left);
  const bottomPad = Math.max(0, height - fh - top);

  const composites: sharp.OverlayOptions[] = [];

  if (left > 0) {
    const stripW = Math.min(fw, Math.max(12, Math.min(left, 160)));
    const leftStrip = await sharp(foreground)
      .extract({ left: 0, top: 0, width: stripW, height: fh })
      .flop()
      .resize(left, fh, { fit: "fill", kernel: sharp.kernel.lanczos3 })
      .png()
      .toBuffer();
    composites.push({ input: leftStrip, left: 0, top });
  }

  if (rightPad > 0) {
    const stripW = Math.min(fw, Math.max(12, Math.min(rightPad, 160)));
    const rightStrip = await sharp(foreground)
      .extract({ left: Math.max(0, fw - stripW), top: 0, width: stripW, height: fh })
      .flop()
      .resize(rightPad, fh, { fit: "fill", kernel: sharp.kernel.lanczos3 })
      .png()
      .toBuffer();
    composites.push({ input: rightStrip, left: left + fw, top });
  }

  if (top > 0) {
    const stripH = Math.min(fh, Math.max(12, Math.min(top, 120)));
    const topStrip = await sharp(foreground)
      .extract({ left: 0, top: 0, width: fw, height: stripH })
      .flip()
      .resize(fw, top, { fit: "fill", kernel: sharp.kernel.lanczos3 })
      .png()
      .toBuffer();
    composites.push({ input: topStrip, left, top: 0 });
  }

  if (bottomPad > 0) {
    const stripH = Math.min(fh, Math.max(12, Math.min(bottomPad, 120)));
    const bottomStrip = await sharp(foreground)
      .extract({ left: 0, top: Math.max(0, fh - stripH), width: fw, height: stripH })
      .flip()
      .resize(fw, bottomPad, { fit: "fill", kernel: sharp.kernel.lanczos3 })
      .png()
      .toBuffer();
    composites.push({ input: bottomStrip, left, top: top + fh });
  }

  composites.push({ input: foreground, left, top });

  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 245, g: 245, b: 245 },
    },
  })
    .composite(composites)
    .png()
    .toBuffer();
}

async function aiExtendAplusFrame(
  source: Buffer,
  target: AplusExportSize,
  options?: { quality?: "high" | "standard" },
): Promise<Buffer> {
  const canvas = await buildAplusExtendCanvas(source, target);
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "aplus-extend-"));
  const tmpFile = path.join(tmpDir, "canvas.png");
  try {
    await fs.promises.writeFile(tmpFile, canvas);
    // size maps unused when gptImageSize=auto — keep a wide hint for non-gpt providers
    const extended = await generateImageWithReferenceProxy(
      SIDE_EXTEND_PROMPT,
      tmpFile,
      "1792x1024",
      { quality: options?.quality ?? "high", gptImageSize: "auto" },
    );
    return sharp(extended)
      .resize(target.width, target.height, {
        fit: "cover",
        position: "centre",
        kernel: sharp.kernel.lanczos3,
      })
      .png({ compressionLevel: 6, adaptiveFiltering: true })
      .toBuffer();
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Finalize A+ art to Amazon module pixels:
 * - If aspect already matches, cover-fit (no side bars).
 * - If wider/taller gap, AI side/edge extension then cover-fit.
 * - On AI failure, fall back to contain + soft blur fill.
 */
export async function finalizeAplusModuleBuffer(
  buffer: Buffer,
  size?: AplusExportSize | null,
  options?: { quality?: "high" | "standard" },
): Promise<Buffer> {
  const target = resolveAplusExportSize(size?.width, size?.height);
  const meta = await sharp(buffer).metadata();
  const sw = meta.width ?? target.width;
  const sh = meta.height ?? target.height;

  if (!aplusNeedsFrameExtend(sw, sh, target)) {
    return sharp(buffer)
      .resize(target.width, target.height, {
        fit: "cover",
        position: "centre",
        kernel: sharp.kernel.lanczos3,
      })
      .png({ compressionLevel: 6, adaptiveFiltering: true })
      .toBuffer();
  }

  try {
    return await aiExtendAplusFrame(buffer, target, options);
  } catch {
    return resizeAplusModuleBuffer(buffer, target);
  }
}
