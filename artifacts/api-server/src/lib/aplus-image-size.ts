import sharp from "sharp";

/** Fallback when a module has no Amazon dimension metadata (legacy). */
export const APLUS_MODULE_WIDTH = 970;
export const APLUS_MODULE_HEIGHT = 300;

const APLUS_SAFE_MARGIN_PROMPT =
  "Keep all text, product packaging, icons, and logos fully visible with safe margins inside the frame; nothing cropped or clipped at any edge. Do not zoom into a tiny product detail.";

const APLUS_EDGE_TO_EDGE_PROMPT =
  "Compose as one ultra-wide shallow horizontal band matching the target proportions. Spread product, headline, icons, and callouts across the width in a single readable row. Keep the full product and all typography legible—never cut off the top or bottom of the product, headline, or callout text.";

/** Re-export for module prompts (generation + resize pipeline). */
export { APLUS_SAFE_MARGIN_PROMPT, APLUS_EDGE_TO_EDGE_PROMPT };

export type AplusExportSize = { width: number; height: number };

export function resolveAplusExportSize(width?: number | null, height?: number | null): AplusExportSize {
  const w = typeof width === "number" && width > 0 ? Math.round(width) : APLUS_MODULE_WIDTH;
  const h = typeof height === "number" && height > 0 ? Math.round(height) : APLUS_MODULE_HEIGHT;
  return { width: w, height: h };
}

/** Pick an OpenAI image size closest to the Amazon module aspect ratio. */
export function openAiSizeForAplusDims(width: number, height: number): "1792x1024" | "1024x1024" | "1024x1792" {
  const ratio = width / Math.max(height, 1);
  if (ratio >= 1.35) return "1792x1024";
  if (ratio <= 0.75) return "1024x1792";
  return "1024x1024";
}

const ASPECT_GAP_THRESHOLD = 1.08;

/** True when the Amazon frame is meaningfully wider (or taller) than the generated art. */
export function aplusNeedsFrameExtend(
  sourceWidth: number,
  sourceHeight: number,
  target: AplusExportSize,
  threshold = ASPECT_GAP_THRESHOLD,
): boolean {
  const sourceRatio = sourceWidth / Math.max(sourceHeight, 1);
  const targetRatio = target.width / Math.max(target.height, 1);
  const wider = targetRatio / sourceRatio;
  const taller = sourceRatio / targetRatio;
  return wider >= threshold || taller >= threshold;
}

/**
 * Place source art fully visible (contain) on an exact module canvas and seed
 * empty side/top bands with mirrored edge strips (sharp — not blurred).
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

/**
 * Sharp-only fit when AI extend is unavailable.
 * Keeps the full subject visible with sharp mirrored edges — no blur, no cover-crop.
 */
export async function resizeAplusModuleBuffer(
  buffer: Buffer,
  size?: AplusExportSize | null,
): Promise<Buffer> {
  const target = resolveAplusExportSize(size?.width, size?.height);
  return buildAplusExtendCanvas(buffer, target);
}
