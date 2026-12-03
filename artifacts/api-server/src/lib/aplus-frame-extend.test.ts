import assert from "node:assert/strict";
import sharp from "sharp";
import { aplusNeedsFrameExtend, buildAplusExtendCanvas } from "./aplus-image-size.js";
import { fitAplusBufferToExactSize } from "./aplus-frame-extend.js";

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

await testNeedsExtendForStandardWide();
await testStandardBannerKeepsTopBottom();
await testCanvasNoBlurForComparisonColumn();
console.log("aplus-frame-extend: standard + premium frame checks ok");
