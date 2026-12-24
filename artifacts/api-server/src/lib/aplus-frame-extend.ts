import sharp from "sharp";
import {
  aplusCanCoverCropDownscale,
  aplusExportSupersampleScale,
  aplusIsNarrowProductColumn,
  aplusNeedsFrameExtend,
  buildAplusExtendCanvas,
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

/** Aspect gap above this uses contain + stretched background instead of a crop. */
const ASPECT_MATCH_THRESHOLD = 1.06;

/** Scale art to fit inside exact module pixels (contain); stretch background into leftover bands. */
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

/**
 * Finalize A+ art (Standard / Premium / Brand Story) to Amazon module pixels:
 * - Matching aspect: stepped downscale to exact size
 * - Aspect gap: contain the full layout, stretch the photo background into the
 *   leftover bands (no solid color bars, no crop of the product)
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
  void options?.quality;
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

  // 150×300 columns: skip extra canvas work when a cover downscale already fits.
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

  return containFitAplusToExactSize(buffer, target);
}
