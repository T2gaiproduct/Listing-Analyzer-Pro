import sharp from "sharp";

/** Fallback when a module has no Amazon dimension metadata (legacy). */
export const APLUS_MODULE_WIDTH = 970;
export const APLUS_MODULE_HEIGHT = 300;

const APLUS_SAFE_MARGIN_PROMPT =
  "Keep all text, product packaging, icons, and logos fully visible with safe margins inside the frame; nothing cropped or clipped at any edge. Do not zoom into a tiny product detail. Render with pixel-crisp sharp detail: razor-legible typography, hard clean edges on text and icons, no motion blur, no soft focus, no fuzzy anti-aliased small type.";

/** Modules at or below this longest edge use 2× supersampled downscale before exact export. */
/** Standard (970) and Premium (1464) banner longest edges qualify for 2× export supersampling. */
export const APLUS_SUPER_SAMPLE_MAX_SIDE = 1464;

/**
 * Work-canvas multiplier before final downscale (never upscales source beyond native pixels).
 * Small Amazon tiles (300×300, 400×400) need more steps because AI art is ~1024px.
 */
export function aplusExportSupersampleScale(
  target: AplusExportSize,
  sourceWidth?: number,
  sourceHeight?: number,
): number {
  const maxT = Math.max(target.width, target.height);
  const maxS = Math.max(sourceWidth ?? 0, sourceHeight ?? 0);
  if (maxS > 0 && maxS <= maxT) return 1;

  const downscaleRatio = maxS > 0 ? maxS / maxT : 2;
  const fromRatio = Math.min(4, Math.max(1, Math.floor(downscaleRatio)));

  if (maxT <= 400) return Math.max(fromRatio, 3);
  if (maxT <= APLUS_SUPER_SAMPLE_MAX_SIDE) return Math.max(fromRatio, 2);
  return 1;
}

/** Halving-chain Lanczos downscale — crisper than a single large ratio step (e.g. 1024→300). */
export async function steppedLanczosDownscaleToExact(
  buffer: Buffer,
  target: AplusExportSize,
): Promise<Buffer> {
  const meta = await sharp(buffer).metadata();
  let cw = meta.width ?? target.width;
  let ch = meta.height ?? target.height;
  const { width: tw, height: th } = target;
  let current = buffer;

  while (Math.max(cw / tw, ch / th) > 1.75) {
    cw = Math.max(tw, Math.round(cw / 2));
    ch = Math.max(th, Math.round(ch / 2));
    current = await sharp(current)
      .resize(cw, ch, { fit: "inside", kernel: sharp.kernel.lanczos3 })
      .png()
      .toBuffer();
    const m2 = await sharp(current).metadata();
    cw = m2.width ?? cw;
    ch = m2.height ?? ch;
  }

  return sharp(current)
    .resize(tw, th, {
      fit: "fill",
      kernel: sharp.kernel.lanczos3,
    })
    .png()
    .toBuffer();
}

export function openAiSizeToPixels(
  size: "1792x1024" | "1024x1024" | "1024x1792",
): AplusExportSize {
  const [w, h] = size.split("x").map((n) => Number.parseInt(n, 10));
  return {
    width: Number.isFinite(w) && w > 0 ? w : 1024,
    height: Number.isFinite(h) && h > 0 ? h : 1024,
  };
}

const APLUS_EDGE_TO_EDGE_PROMPT =
  "Compose the full module layout inside the target aspect ratio so every element fits without cropping: product, headline, icons, and callouts must all stay fully visible with safe margins. Use a balanced horizontal layout for wide modules; do not zoom in or clip text, logos, or packaging at any edge.";

/** Re-export for module prompts (generation + resize pipeline). */
export { APLUS_SAFE_MARGIN_PROMPT, APLUS_EDGE_TO_EDGE_PROMPT };

export type AplusExportSize = { width: number; height: number };

/** Comparison Chart product column (150×300) and similar narrow portrait slots. */
export function aplusIsNarrowProductColumn(target: AplusExportSize): boolean {
  return target.width <= 200 && target.height >= target.width * 1.5;
}

/**
 * Extra instruction for tall narrow Amazon slots (e.g. 150×300).
 * Models can draw rich infographics; our job is to ask for legibility at the final pixel size.
 */
export const APLUS_NARROW_EXPORT_PROMPT =
  " The finished Amazon module is exactly {{width}}×{{height}} pixels (portrait). "
  + "Design like a high-quality ChatGPT or Gemini product infographic at this aspect ratio: one clear product hero, short headline, and up to five brief benefit lines with bold readable type and simple icons. "
  + "Use high contrast, large shapes, and no fine print — every element must stay legible after export to {{width}}×{{height}} px. No blurry soft focus.";

export function aplusNarrowExportPromptForSize(target: AplusExportSize): string {
  if (!aplusIsNarrowProductColumn(target)) return "";
  return APLUS_NARROW_EXPORT_PROMPT.replaceAll("{{width}}", String(target.width)).replaceAll(
    "{{height}}",
    String(target.height),
  );
}

export function resolveAplusExportSize(width?: number | null, height?: number | null): AplusExportSize {
  const w = typeof width === "number" && width > 0 ? Math.round(width) : APLUS_MODULE_WIDTH;
  const h = typeof height === "number" && height > 0 ? Math.round(height) : APLUS_MODULE_HEIGHT;
  return { width: w, height: h };
}

/** Amazon A+ upload limit for module images (RGB). */
export const APLUS_AMAZON_MAX_FILE_BYTES = 2 * 1024 * 1024;

/** Delivery multiplier vs. Amazon minimum module pixels (same aspect ratio). */
export const APLUS_DELIVERY_SCALE_MIN = 2;
export const APLUS_DELIVERY_SCALE_MAX = 4;

/**
 * Only upscale 2×–4× when the Amazon minimum module is a compact tile.
 * Standard (970×300) and Premium (1464×600) banners are already full width.
 */
export const APLUS_DELIVERY_UPSCALE_MAX_MIN_SIDE = 600;

function aplusDeliveryScaleFromEnv(): number {
  const raw = process.env.APLUS_EXPORT_SCALE;
  if (raw) {
    const n = Number.parseInt(raw, 10);
    if (Number.isFinite(n)) {
      return Math.min(APLUS_DELIVERY_SCALE_MAX, Math.max(APLUS_DELIVERY_SCALE_MIN, n));
    }
  }
  return APLUS_DELIVERY_SCALE_MIN;
}

/**
 * Final export pixels for disk/upload: 2×–4× the Amazon minimum when the module is a small tile.
 */
export function aplusDeliveryExportSize(
  minimum: AplusExportSize,
  preferredScale = aplusDeliveryScaleFromEnv(),
): AplusExportSize {
  const maxMin = Math.max(minimum.width, minimum.height);
  if (maxMin > APLUS_DELIVERY_UPSCALE_MAX_MIN_SIDE) {
    return { ...minimum };
  }
  const scale = Math.min(APLUS_DELIVERY_SCALE_MAX, Math.max(APLUS_DELIVERY_SCALE_MIN, preferredScale));
  return {
    width: minimum.width * scale,
    height: minimum.height * scale,
  };
}

export function aplusExportTargetsForSpec(imageWidth: number, imageHeight: number): {
  minimum: AplusExportSize;
  delivery: AplusExportSize;
} {
  const minimum = resolveAplusExportSize(imageWidth, imageHeight);
  return { minimum, delivery: aplusDeliveryExportSize(minimum) };
}

/**
 * RGB PNG at or under Amazon's size cap. Never exports below 2× minimum when delivery is upscaled.
 */
export async function ensureAplusRgbPngUnderMaxBytes(
  buffer: Buffer,
  context: { minimum: AplusExportSize; delivery: AplusExportSize },
  maxBytes = APLUS_AMAZON_MAX_FILE_BYTES,
): Promise<Buffer> {
  const encode = async (input: Buffer) =>
    sharp(input)
      .removeAlpha()
      .png({ compressionLevel: 9, adaptiveFiltering: true })
      .toBuffer();

  let out = await encode(buffer);
  if (out.length <= maxBytes) return out;

  const scaledDelivery = context.delivery.width > context.minimum.width;
  const meta = await sharp(buffer).metadata();
  let w = meta.width ?? context.delivery.width;
  let h = meta.height ?? context.delivery.height;
  const floorW = scaledDelivery ? context.minimum.width * APLUS_DELIVERY_SCALE_MIN : context.minimum.width;
  const floorH = scaledDelivery ? context.minimum.height * APLUS_DELIVERY_SCALE_MIN : context.minimum.height;

  while (out.length > maxBytes && w > floorW && h > floorH) {
    w = Math.max(floorW, Math.round(w * 0.9));
    h = Math.max(floorH, Math.round(h * 0.9));
    out = await sharp(buffer)
      .resize(w, h, { fit: "fill", kernel: sharp.kernel.lanczos3 })
      .removeAlpha()
      .png({ compressionLevel: 9, adaptiveFiltering: true })
      .toBuffer();
  }

  return out;
}

/** Pick an OpenAI image size closest to the Amazon module aspect ratio. */
export function openAiSizeForAplusDims(width: number, height: number): "1792x1024" | "1024x1024" | "1024x1792" {
  const ratio = width / Math.max(height, 1);
  if (ratio >= 1.35) return "1792x1024";
  if (ratio <= 0.75) return "1024x1792";
  return "1024x1024";
}

const ASPECT_GAP_THRESHOLD = 1.08;

/**
 * Cover-crop scale to exact module size. Values ≤ 1 mean we only downscale (sharp).
 * Values > 1 would upscale the source and soften detail.
 */
export function aplusCoverCropScale(
  sourceWidth: number,
  sourceHeight: number,
  target: AplusExportSize,
): number {
  const sw = Math.max(1, sourceWidth);
  const sh = Math.max(1, sourceHeight);
  return Math.max(target.width / sw, target.height / sh);
}

/** Prefer one lanczos cover-crop when the AI canvas is large enough — skips slow AI margin extension. */
export function aplusCanCoverCropDownscale(
  sourceWidth: number,
  sourceHeight: number,
  target: AplusExportSize,
): boolean {
  return aplusCoverCropScale(sourceWidth, sourceHeight, target) <= 1;
}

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

async function sampleEdgeFillColor(
  image: Buffer,
  region: { left: number; top: number; width: number; height: number },
): Promise<{ r: number; g: number; b: number }> {
  const { data, info } = await sharp(image)
    .extract(region)
    .resize(1, 1, { fit: "fill", kernel: sharp.kernel.nearest })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  void info;
  return { r: data[0] ?? 245, g: data[1] ?? 245, b: data[2] ?? 245 };
}

async function solidPad(
  width: number,
  height: number,
  color: { r: number; g: number; b: number },
): Promise<Buffer> {
  return sharp({
    create: {
      width: Math.max(1, width),
      height: Math.max(1, height),
      channels: 3,
      background: color,
    },
  })
    .png()
    .toBuffer();
}

/**
 * Place source art fully visible (contain) on an exact module canvas.
 * Empty bands are filled with a sampled edge color — never mirrored/flipped
 * strips (those inverted logos/text on tall modules like Comparison Chart).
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
    const color = await sampleEdgeFillColor(foreground, {
      left: 0,
      top: 0,
      width: Math.min(fw, 8),
      height: fh,
    });
    composites.push({ input: await solidPad(left, fh, color), left: 0, top });
  }

  if (rightPad > 0) {
    const color = await sampleEdgeFillColor(foreground, {
      left: Math.max(0, fw - 8),
      top: 0,
      width: Math.min(fw, 8),
      height: fh,
    });
    composites.push({ input: await solidPad(rightPad, fh, color), left: left + fw, top });
  }

  if (top > 0) {
    const color = await sampleEdgeFillColor(foreground, {
      left: 0,
      top: 0,
      width: fw,
      height: Math.min(fh, 8),
    });
    composites.push({ input: await solidPad(fw, top, color), left, top: 0 });
  }

  if (bottomPad > 0) {
    const color = await sampleEdgeFillColor(foreground, {
      left: 0,
      top: Math.max(0, fh - 8),
      width: fw,
      height: Math.min(fh, 8),
    });
    composites.push({ input: await solidPad(fw, bottomPad, color), left, top: top + fh });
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
 * Keeps the full subject visible with edge-color padding — no blur, no mirrored content.
 */
export async function resizeAplusModuleBuffer(
  buffer: Buffer,
  size?: AplusExportSize | null,
): Promise<Buffer> {
  const target = resolveAplusExportSize(size?.width, size?.height);
  return buildAplusExtendCanvas(buffer, target);
}
