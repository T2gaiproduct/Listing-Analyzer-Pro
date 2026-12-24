import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { generateImageWithReferenceProxy } from "./openai-image.js";
import {
  APLUS_SUPER_SAMPLE_MAX_SIDE,
  aplusCanCoverCropDownscale,
  aplusNeedsFrameExtend,
  buildAplusExtendCanvas,
  openAiSizeForAplusDims,
  resolveAplusExportSize,
  type AplusExportSize,
} from "./aplus-image-size.js";

const LANCZOS = sharp.kernel.lanczos3;

/** Mild sharpen after downscale — improves text/icons without heavy halos. */
export async function applyAplusOutputSharpening(buffer: Buffer): Promise<Buffer> {
  return sharp(buffer)
    .sharpen({ sigma: 0.65, m1: 0.75, m2: 0.35 })
    .png({ compressionLevel: 6, adaptiveFiltering: true })
    .toBuffer();
}

/** After AI extend, treat ratios within this as matched (allow mild cover). */
const ASPECT_MATCH_THRESHOLD = 1.06;

const SIDE_EXTEND_PROMPT = [
  "This is an Amazon A+ Content module canvas (Standard, Premium, or Brand Story).",
  "Keep the CENTER artwork fully visible and sharp: product packaging, headline, icons, logos, and all text must stay unchanged — do not crop, zoom, rewrite, stretch, flip, or move the center.",
  "ONLY paint into the solid-color LEFT/RIGHT and/or TOP/BOTTOM margin regions so the scene continues naturally to every edge.",
  "Never create upside-down, mirrored, or duplicated logos/text in the margins.",
  "Match lighting, colors, props, and background from the center. No blurred bars, no letterboxing, no empty margins, no watermarks, no UI chrome.",
  "Final image must be a clear, full-bleed module filling the entire frame edge-to-edge with upright content only.",
].join(" ");

export async function coverCropAplusToExactSize(buffer: Buffer, target: AplusExportSize): Promise<Buffer> {
  const maxTargetSide = Math.max(target.width, target.height);
  let working = buffer;

  if (maxTargetSide <= APLUS_SUPER_SAMPLE_MAX_SIDE) {
    working = await sharp(buffer)
      .resize(target.width * 2, target.height * 2, {
        fit: "cover",
        position: "centre",
        kernel: LANCZOS,
      })
      .png()
      .toBuffer();
  }

  const resized = await sharp(working)
    .resize(target.width, target.height, {
      fit: "cover",
      position: "centre",
      kernel: LANCZOS,
    })
    .png()
    .toBuffer();

  return applyAplusOutputSharpening(resized);
}

/** Fit buffer to exact module pixels; downscale cover-crop when possible. */
export async function fitAplusBufferToExactSize(
  buffer: Buffer,
  target: AplusExportSize,
): Promise<Buffer> {
  const meta = await sharp(buffer).metadata();
  const sw = meta.width ?? target.width;
  const sh = meta.height ?? target.height;

  if (aplusCanCoverCropDownscale(sw, sh, target)) {
    return coverCropAplusToExactSize(buffer, target);
  }

  if (!aplusNeedsFrameExtend(sw, sh, target, ASPECT_MATCH_THRESHOLD)) {
    return coverCropAplusToExactSize(buffer, target);
  }

  // Keep full subject visible; solid edge-color pads instead of blur/crop/mirror.
  const padded = await buildAplusExtendCanvas(buffer, target);
  return applyAplusOutputSharpening(padded);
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
    // Match OpenAI canvas to the Amazon module aspect (portrait for Comparison Chart, etc.)
    const openAiSize = openAiSizeForAplusDims(target.width, target.height);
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
 * - Large enough AI canvas → single downscale cover-crop (fast, sharp)
 * - Near-matching aspect → cover-fit
 * - Small source / aspect gap → AI edge extension, then exact fit
 * - AI failure → edge-color padded canvas (no blur, no mirrored logos)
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

  if (aplusCanCoverCropDownscale(sw, sh, target)) {
    return coverCropAplusToExactSize(buffer, target);
  }

  if (!aplusNeedsFrameExtend(sw, sh, target)) {
    return fitAplusBufferToExactSize(buffer, target);
  }

  try {
    return await aiExtendAplusFrame(buffer, target, options);
  } catch {
    return buildAplusExtendCanvas(buffer, target);
  }
}
