import assert from "node:assert/strict";
import sharp from "sharp";
import {
  aplusDeliveryExportSize,
  aplusExportSupersampleScale,
  aplusExportTargetsForSpec,
  aplusIsNarrowProductColumn,
  aplusNeedsFrameExtend,
  buildAplusExtendCanvas,
} from "./aplus-image-size.js";
import { finalizeAplusModuleBuffer, fitAplusBufferToExactSize } from "./aplus-frame-extend.js";
import { aplusCanCoverCropDownscale } from "./aplus-image-size.js";

function testSupersampleScale(): void {
  assert.equal(aplusExportSupersampleScale({ width: 970, height: 300 }, 1792, 1024), 2);
  assert.equal(aplusExportSupersampleScale({ width: 300, height: 300 }, 1024, 1024), 3);
  assert.equal(aplusExportSupersampleScale({ width: 2000, height: 800 }, 2048, 1024), 1);
  assert.equal(aplusIsNarrowProductColumn({ width: 150, height: 300 }), true);
  assert.equal(aplusIsNarrowProductColumn({ width: 300, height: 300 }), false);
}

testSupersampleScale();

function testDeliveryExportScale(): void {
  assert.deepEqual(aplusDeliveryExportSize({ width: 150, height: 300 }), { width: 300, height: 600 });
  assert.deepEqual(aplusDeliveryExportSize({ width: 970, height: 300 }), { width: 970, height: 300 });
  assert.deepEqual(aplusExportTargetsForSpec(300, 300).delivery, { width: 600, height: 600 });
}

testDeliveryExportScale();

async function testNeedsExtendForStandardWide(): Promise<void> {
  // Standard Hero / overlay banners 970×300 (~3.23:1) vs OpenAI landscape (~1.5:1)
  assert.equal(aplusNeedsFrameExtend(1536, 1024, { width: 970, height: 300 }), true);
  assert.equal(aplusNeedsFrameExtend(1536, 1024, { width: 900, height: 300 }), true);
  assert.equal(aplusNeedsFrameExtend(1536, 1024, { width: 1464, height: 600 }), true);
  assert.equal(aplusNeedsFrameExtend(1024, 1024, { width: 300, height: 300 }), false);
  assert.equal(aplusNeedsFrameExtend(1024, 1024, { width: 400, height: 400 }), false);
}

async function testStandardBannerKeepsTopBottom(): Promise<void> {
  const w = 1536;
  const h = 1024;
  const top = await sharp({
    create: { width: w, height: 160, channels: 3, background: { r: 220, g: 30, b: 30 } },
  }).png().toBuffer();
  const mid = await sharp({
    create: { width: w, height: h - 320, channels: 3, background: { r: 30, g: 180, b: 60 } },
  }).png().toBuffer();
  const bot = await sharp({
    create: { width: w, height: 160, channels: 3, background: { r: 30, g: 60, b: 220 } },
  }).png().toBuffer();
  const src = await sharp({
    create: { width: w, height: h, channels: 3, background: { r: 0, g: 0, b: 0 } },
  })
    .composite([
      { input: top, top: 0, left: 0 },
      { input: mid, top: 160, left: 0 },
      { input: bot, top: h - 160, left: 0 },
    ])
    .png()
    .toBuffer();

  const out = await buildAplusExtendCanvas(src, { width: 970, height: 300 });
  const meta = await sharp(out).metadata();
  assert.equal(meta.width, 970);
  assert.equal(meta.height, 300);

  const { data, info } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
  const sample = (x: number, y: number) => {
    const i = (y * info.width + x) * info.channels;
    return [data[i]!, data[i + 1]!, data[i + 2]!];
  };
  const topPx = sample(485, 10);
  const midPx = sample(485, 150);
  assert.ok(topPx[0]! > topPx[1]! && topPx[0]! > topPx[2]!, "standard banner keeps top band");
  assert.ok(midPx[1]! > midPx[0]! && midPx[1]! > midPx[2]!, "standard banner keeps mid band");
}

async function testCanvasNoBlurForComparisonColumn(): Promise<void> {
  // Tall Standard comparison column 150×300
  const src = await sharp({
    create: { width: 1024, height: 1024, channels: 3, background: { r: 40, g: 120, b: 200 } },
  }).png().toBuffer();
  const canvas = await buildAplusExtendCanvas(src, { width: 150, height: 300 });
  const meta = await sharp(canvas).metadata();
  assert.equal(meta.width, 150);
  assert.equal(meta.height, 300);
}

/**
 * Regression: tall Comparison Chart pads must NOT use flip/flop mirrors.
 * Distinct top/bottom markers would invert into the opposite pad if flip were used.
 */
async function testComparisonColumnPadsAreNotMirrored(): Promise<void> {
  const w = 200;
  const h = 200;
  const topBand = await sharp({
    create: { width: w, height: 40, channels: 3, background: { r: 255, g: 0, b: 0 } },
  }).png().toBuffer();
  const mid = await sharp({
    create: { width: w, height: h - 80, channels: 3, background: { r: 240, g: 240, b: 240 } },
  }).png().toBuffer();
  const botBand = await sharp({
    create: { width: w, height: 40, channels: 3, background: { r: 0, g: 0, b: 255 } },
  }).png().toBuffer();
  const src = await sharp({
    create: { width: w, height: h, channels: 3, background: { r: 0, g: 0, b: 0 } },
  })
    .composite([
      { input: topBand, top: 0, left: 0 },
      { input: mid, top: 40, left: 0 },
      { input: botBand, top: h - 40, left: 0 },
    ])
    .png()
    .toBuffer();

  // Portrait target forces top+bottom letterbox pads (200×200 → 150×300 contain).
  const canvas = await buildAplusExtendCanvas(src, { width: 150, height: 300 });
  const { data, info } = await sharp(canvas).raw().toBuffer({ resolveWithObject: true });
  const sample = (x: number, y: number) => {
    const i = (y * info.width + x) * info.channels;
    return [data[i]!, data[i + 1]!, data[i + 2]!];
  };

  // Center of contained art should still show red top / blue bottom (upright).
  const artTop = sample(75, 85);
  const artBot = sample(75, 215);
  assert.ok(artTop[0]! > 200 && artTop[2]! < 80, "art top band stays red (upright)");
  assert.ok(artBot[2]! > 200 && artBot[0]! < 80, "art bottom band stays blue (upright)");

  // Pad regions above/below art must be solid edge color — NOT a flipped blue/red strip.
  const padTop = sample(75, 5);
  const padBot = sample(75, 295);
  // Top pad samples the art's top edge → red-ish solid, never blue (would mean flipped bottom).
  assert.ok(padTop[0]! > padTop[2]!, "top pad is edge-red, not inverted blue");
  // Bottom pad samples the art's bottom edge → blue-ish solid, never red (would mean flipped top).
  assert.ok(padBot[2]! > padBot[0]!, "bottom pad is edge-blue, not inverted red");
}

async function testSmallSquareModuleExportsExactPixels(): Promise<void> {
  const src = await sharp({
    create: { width: 1024, height: 1024, channels: 3, background: { r: 90, g: 140, b: 190 } },
  })
    .png()
    .toBuffer();
  const { minimum, delivery } = aplusExportTargetsForSpec(300, 300);
  const out = await finalizeAplusModuleBuffer(src, delivery, { moduleMinimum: minimum });
  const meta = await sharp(out).metadata();
  assert.equal(meta.width, 600);
  assert.equal(meta.height, 600);
}

async function testWideBannerFinalizeUsesContainNotCrop(): Promise<void> {
  assert.equal(aplusCanCoverCropDownscale(1536, 1024, { width: 970, height: 300 }), true);
  const w = 1536;
  const h = 1024;
  const top = await sharp({
    create: { width: w, height: 120, channels: 3, background: { r: 240, g: 40, b: 40 } },
  }).png().toBuffer();
  const mid = await sharp({
    create: { width: w, height: h - 240, channels: 3, background: { r: 40, g: 200, b: 80 } },
  }).png().toBuffer();
  const bot = await sharp({
    create: { width: w, height: 120, channels: 3, background: { r: 40, g: 80, b: 240 } },
  }).png().toBuffer();
  const src = await sharp({
    create: { width: w, height: h, channels: 3, background: { r: 0, g: 0, b: 0 } },
  })
    .composite([
      { input: top, top: 0, left: 0 },
      { input: mid, top: 120, left: 0 },
      { input: bot, top: h - 120, left: 0 },
    ])
    .png()
    .toBuffer();

  const out = await finalizeAplusModuleBuffer(src, { width: 970, height: 300 });
  const meta = await sharp(out).metadata();
  assert.equal(meta.width, 970);
  assert.equal(meta.height, 300);

  const { data, info } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
  const sample = (x: number, y: number) => {
    const i = (y * info.width + x) * info.channels;
    return [data[i]!, data[i + 1]!, data[i + 2]!];
  };
  const topPx = sample(485, 8);
  const midPx = sample(485, 150);
  assert.ok(topPx[0]! > topPx[1]! && topPx[0]! > topPx[2]!, "wide banner finalize keeps top band (contain)");
  assert.ok(midPx[1]! > midPx[0]! && midPx[1]! > midPx[2]!, "wide banner finalize keeps mid band (contain)");
}

await testNeedsExtendForStandardWide();
await testStandardBannerKeepsTopBottom();
await testCanvasNoBlurForComparisonColumn();
await testComparisonColumnPadsAreNotMirrored();
await testSmallSquareModuleExportsExactPixels();
await testWideBannerFinalizeUsesContainNotCrop();
console.log("aplus-frame-extend: standard + premium frame checks ok");
