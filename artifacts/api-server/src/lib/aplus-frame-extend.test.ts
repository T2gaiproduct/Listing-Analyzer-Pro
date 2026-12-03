import assert from "node:assert/strict";
import sharp from "sharp";
import {
  aplusNeedsFrameExtend,
  aplusPreferSharpOnlyFinalize,
  buildAplusExtendCanvas,
} from "./aplus-image-size.js";
import {
  downscaleAplusToExactSize,
  finalizeAplusModuleBuffer,
  fitAplusBufferToExactSize,
} from "./aplus-frame-extend.js";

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

  const out = await fitAplusBufferToExactSize(src, { width: 970, height: 300 });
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

async function testComparisonChartUsesSharpOnlyFinalize(): Promise<void> {
  assert.equal(aplusPreferSharpOnlyFinalize({ width: 150, height: 300 }), true);
  assert.equal(aplusPreferSharpOnlyFinalize({ width: 970, height: 300 }), false);

  // High-contrast checkerboard survives 1024→150 cover better when we skip AI mush.
  const tile = 32;
  const big = 1024;
  const raw = Buffer.alloc(big * big * 3);
  for (let y = 0; y < big; y++) {
    for (let x = 0; x < big; x++) {
      const on = (Math.floor(x / tile) + Math.floor(y / tile)) % 2 === 0;
      const i = (y * big + x) * 3;
      const v = on ? 255 : 0;
      raw[i] = v;
      raw[i + 1] = v;
      raw[i + 2] = v;
    }
  }
  const src = await sharp(raw, { raw: { width: big, height: big, channels: 3 } }).png().toBuffer();
  const out = await finalizeAplusModuleBuffer(src, { width: 150, height: 300 });
  const meta = await sharp(out).metadata();
  assert.equal(meta.width, 150);
  assert.equal(meta.height, 300);

  const { data, info } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
  let min = 255;
  let max = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    const v = data[i]!;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  // Cover + sharpen must preserve strong contrast (not a washed/blurred mid-gray).
  assert.ok(max - min >= 180, `comparison downscale contrast too low: ${max - min}`);

  const covered = await downscaleAplusToExactSize(src, { width: 150, height: 300 });
  const coveredMeta = await sharp(covered).metadata();
  assert.equal(coveredMeta.width, 150);
  assert.equal(coveredMeta.height, 300);
}

await testNeedsExtendForStandardWide();
await testStandardBannerKeepsTopBottom();
await testCanvasNoBlurForComparisonColumn();
await testComparisonColumnPadsAreNotMirrored();
await testComparisonChartUsesSharpOnlyFinalize();
console.log("aplus-frame-extend: standard + premium frame checks ok");
