import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { generateImageWithReferenceProxy } from "./openai-image.js";
import {
  aplusNeedsFrameExtend,
  aplusPreferSharpOnlyFinalize,
  buildAplusExtendCanvas,
  openAiSizeForAplusDims,
  openAiWorkingSize,
  resolveAplusExportSize,
  type AplusExportSize,
} from "./aplus-image-size.js";

/** After AI extend, treat ratios within this as matched (allow mild cover). */
const ASPECT_MATCH_THRESHOLD = 1.06;

const SIDE_EXTEND_PROMPT = [
  "This is an Amazon A+ Content module canvas (Standard, Premium, or Brand Story).",
  "Keep the CENTER artwork fully visible and sharp: product packaging, headline, icons, logos, and all text must stay unchanged — do not crop, zoom, rewrite, stretch, flip, or move the center.",
  "ONLY paint into the solid-color LEFT/RIGHT and/or TOP/BOTTOM margin regions so the scene continues naturally to every edge.",
  "Never create upside-down, mirrored, or duplicated logos/text in the margins.",
  "Match lighting, colors, props, and background from the center. No blurred bars, no letterboxing, no empty margins, no watermarks, no UI chrome.",
  "Final image must be a clear, full-bleed module filling the entire frame edge-to-edge with upright content only. Ultra-sharp commercial detail.",
].join(" ");

/**
 * One high-quality cover downscale to Amazon pixels.
 * Large shrinks (e.g. 1024→150 Comparison Chart) get a mild unsharp mask so text stays crisp.
 */
export async function downscaleAplusToExactSize(
  buffer: Buffer,
  target: AplusExportSize,
): Promise<Buffer> {
  const meta = await sharp(buffer).metadata();
  const sw = Math.max(1, meta.width ?? target.width);
  const sh = Math.max(1, meta.height ?? target.height);
  const scale = Math.min(target.width / sw, target.height / sh);

  let pipeline = sharp(buffer).resize(target.width, target.height, {
    fit: "cover",
    position: "centre",
    kernel: sharp.kernel.lanczos3,
  });

  if (scale < 0.55) {
    pipeline = pipeline.sharpen({ sigma: 0.85, m1: 1.15, m2: 0.55 });
  }

  return pipeline.png({ compressionLevel: 6, adaptiveFiltering: true }).toBuffer();
}

/** Fit buffer to exact module pixels without blurring; avoid cover-crop when aspect still mismatches. */
export async function fitAplusBufferToExactSize(
  buffer: Buffer,
  target: AplusExportSize,
): Promise<Buffer> {
  const meta = await sharp(buffer).metadata();
  const sw = meta.width ?? target.width;
  const sh = meta.height ?? target.height;

  if (!aplusNeedsFrameExtend(sw, sh, target, ASPECT_MATCH_THRESHOLD)) {
    return downscaleAplusToExactSize(buffer, target);
  }

  // Keep full subject visible; solid edge-color pads instead of blur/crop/mirror.
  const padded = await buildAplusExtendCanvas(buffer, target);
  const scale = Math.min(target.width / Math.max(sw, 1), target.height / Math.max(sh, 1));
  if (scale >= 0.55) return padded;
  return sharp(padded)
    .sharpen({ sigma: 0.85, m1: 1.15, m2: 0.55 })
    .png({ compressionLevel: 6, adaptiveFiltering: true })
    .toBuffer();
}

async function aiExtendAplusFrame(
  source: Buffer,
  target: AplusExportSize,
  options?: { quality?: "high" | "standard" },
): Promise<Buffer> {
  // Always seed AI from a high-res working canvas (never Amazon export pixels like 150×300).
  const work = openAiWorkingSize(target);
  const canvas = await buildAplusExtendCanvas(source, work);
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "aplus-extend-"));
  const tmpFile = path.join(tmpDir, "canvas.png");
  try {
    await fs.promises.writeFile(tmpFile, canvas);
    const openAiSize = openAiSizeForAplusDims(target.width, target.height);
    const extended = await generateImageWithReferenceProxy(
      SIDE_EXTEND_PROMPT,
      tmpFile,
      openAiSize,
      {
        quality: options?.quality ?? "high",
        // Pin size — "auto" can return a softer mismatched canvas for tall modules.
        gptImageSize:
          openAiSize === "1792x1024"
            ? "1536x1024"
            : openAiSize === "1024x1792"
              ? "1024x1536"
              : "1024x1024",
      },
    );
    return downscaleAplusToExactSize(extended, target);
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Finalize A+ art (Standard / Premium / Brand Story) to Amazon module pixels:
 * - Tiny frames (Comparison Chart 150×300) → sharp-only cover + sharpen (no AI re-render)
 * - Near-matching aspect → cover-fit
 * - Wide/tall aspect gap on large modules → AI edge extension at high-res working size, then one downscale
 * - AI failure → edge-color padded canvas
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

  // Comparison Chart and other tiny Amazon slots: one lanczos cover from the
  // high-res generation — AI-extend from a 150px seed was the blur source.
  if (aplusPreferSharpOnlyFinalize(target)) {
    return downscaleAplusToExactSize(buffer, target);
  }

  if (!aplusNeedsFrameExtend(sw, sh, target)) {
    return fitAplusBufferToExactSize(buffer, target);
  }

  try {
    return await aiExtendAplusFrame(buffer, target, options);
  } catch {
    return fitAplusBufferToExactSize(buffer, target);
  }
}
