import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { generateImageWithReferenceProxy } from "./openai-image.js";
import {
  aplusCanCoverCropDownscale,
  aplusExportSupersampleScale,
  aplusIsNarrowProductColumn,
  aplusNeedsFrameExtend,
  buildAplusExtendCanvas,
  openAiSizeForAplusDims,
  openAiSizeToPixels,
  resolveAplusExportSize,
  steppedLanczosDownscaleToExact,
  type AplusExportSize,
} from "./aplus-image-size.js";

/** Mild sharpen after downscale — improves text/icons without heavy halos. */
export async function applyAplusOutputSharpening(
  buffer: Buffer,
  options?: { strong?: boolean },
): Promise<Buffer> {
  const sigma = options?.strong ? 0.9 : 0.75;
  return sharp(buffer)
    .sharpen({ sigma, m1: 1.0, m2: 0.4 })
    .png({ compressionLevel: 6, adaptiveFiltering: true })
    .toBuffer();
}

/** Aspect gap above this triggers AI margin extension before contain export. */
const ASPECT_MATCH_THRESHOLD = 1.06;

const SIDE_EXTEND_PROMPT = [
  "This is an Amazon A+ Content module canvas (Standard, Premium, or Brand Story).",
  "Keep the CENTER artwork fully visible and sharp: product packaging, headline, icons, logos, and all text must stay unchanged — do not crop, zoom, rewrite, stretch, flip, or move the center.",
  "ONLY paint into the solid-color LEFT/RIGHT and/or TOP/BOTTOM margin regions so the scene continues naturally to every edge.",
  "Never create upside-down, mirrored, or duplicated logos/text in the margins.",
  "Match lighting, colors, props, and background from the center. No blurred bars, no letterboxing, no empty margins, no watermarks, no UI chrome.",
  "Final image must be a clear, full-bleed module filling the entire frame edge-to-edge with upright content only.",
].join(" ");

/** Scale art to fit inside exact module pixels (contain); pads with sampled edge color. */
export async function containFitAplusToExactSize(buffer: Buffer, target: AplusExportSize): Promise<Buffer> {
  const meta = await sharp(buffer).metadata();
  const sw = meta.width ?? target.width;
  const sh = meta.height ?? target.height;
  const supersample = aplusExportSupersampleScale(target, sw, sh);
  const workTarget =
    supersample > 1
      ? { width: target.width * supersample, height: target.height * supersample }
      : target;

  let padded = await buildAplusExtendCanvas(buffer, workTarget);
  if (supersample > 1) {
    padded = await steppedLanczosDownscaleToExact(padded, target);
  }
  return applyAplusOutputSharpening(padded, { strong: supersample > 1 });
}

/** Fit buffer to exact module pixels without cropping the generated layout. */
export async function fitAplusBufferToExactSize(
  buffer: Buffer,
  target: AplusExportSize,
): Promise<Buffer> {
  return containFitAplusToExactSize(buffer, target);
}

async function aiExtendAplusFrame(
  source: Buffer,
  target: AplusExportSize,
  options?: { quality?: "high" | "standard" },
): Promise<Buffer> {
  const openAiSize = openAiSizeForAplusDims(target.width, target.height);
  // Extend at full OpenAI resolution — never pre-shrink to Amazon export pixels (that caused heavy blur).
  const extendCanvas = openAiSizeToPixels(openAiSize);
  const canvas = await buildAplusExtendCanvas(source, extendCanvas);
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "aplus-extend-"));
  const tmpFile = path.join(tmpDir, "canvas.png");
  try {
    await fs.promises.writeFile(tmpFile, canvas);
    const extended = await generateImageWithReferenceProxy(
      SIDE_EXTEND_PROMPT,
      tmpFile,
      openAiSize,
      { quality: options?.quality ?? "high", gptImageSize: "auto" },
    );
    return fitAplusBufferToExactSize(extended, target);
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Finalize A+ art (Standard / Premium / Brand Story) to Amazon module pixels:
 * - Default: contain (full layout visible) on exact module size + light sharpen
 * - Large aspect gap → AI paints margin bands, then contain
 * - AI failure → edge-color padded contain canvas (no crop, no mirrored logos)
 */
export async function finalizeAplusModuleBuffer(
  buffer: Buffer,
  size?: AplusExportSize | null,
  options?: {
    quality?: "high" | "standard";
    /** Amazon minimum module size (e.g. 150×300) when delivery is 2×–4× upscaled. */
    moduleMinimum?: AplusExportSize | null;
  },
): Promise<Buffer> {
  const target = resolveAplusExportSize(size?.width, size?.height);
  const moduleMin = options?.moduleMinimum
    ? resolveAplusExportSize(options.moduleMinimum.width, options.moduleMinimum.height)
    : target;
  const meta = await sharp(buffer).metadata();
  const sw = meta.width ?? target.width;
  const sh = meta.height ?? target.height;

  const steppedExport = async () => {
    const stepped = await steppedLanczosDownscaleToExact(buffer, target);
    return applyAplusOutputSharpening(stepped, { strong: true });
  };

  // 150×300 columns: skip AI margin extension (softens labels); stepped downscale only.
  if (aplusIsNarrowProductColumn(moduleMin) && aplusCanCoverCropDownscale(sw, sh, target)) {
    return steppedExport();
  }

  if (!aplusNeedsFrameExtend(sw, sh, target, ASPECT_MATCH_THRESHOLD)) {
    const maxT = Math.max(target.width, target.height);
    const narrowMinLongest = Math.max(moduleMin.width, moduleMin.height);
    const steppedThreshold = narrowMinLongest <= 320 ? 1100 : 500;
    if (maxT <= steppedThreshold && aplusCanCoverCropDownscale(sw, sh, target)) {
      return steppedExport();
    }
    return containFitAplusToExactSize(buffer, target);
  }

  try {
    return await aiExtendAplusFrame(buffer, target, options);
  } catch {
    return containFitAplusToExactSize(buffer, target);
  }
}
