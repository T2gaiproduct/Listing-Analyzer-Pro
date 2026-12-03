import assert from "node:assert/strict";
import sharp from "sharp";
import {
  aplusNeedsFrameExtend,
  buildAplusExtendCanvas,
} from "./aplus-frame-extend.js";

async function testNeedsExtendForPremiumWide(): Promise<void> {
  assert.equal(aplusNeedsFrameExtend(1536, 1024, { width: 1464, height: 600 }), true);
  assert.equal(aplusNeedsFrameExtend(1464, 600, { width: 1464, height: 600 }), false);
  assert.equal(aplusNeedsFrameExtend(970, 300, { width: 970, height: 300 }), false);
}

async function testCanvasKeepsFullHeightArt(): Promise<void> {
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

  const canvas = await buildAplusExtendCanvas(src, { width: 1464, height: 600 });
  const meta = await sharp(canvas).metadata();
  assert.equal(meta.width, 1464);
  assert.equal(meta.height, 600);

  const { data, info } = await sharp(canvas).raw().toBuffer({ resolveWithObject: true });
  const sample = (x: number, y: number) => {
    const i = (y * info.width + x) * info.channels;
    return [data[i]!, data[i + 1]!, data[i + 2]!];
  };
  // Contained art fills full height → top/mid bands remain visible in center column
  const topPx = sample(732, 20);
  const midPx = sample(732, 300);
  assert.ok(topPx[0]! > topPx[1]! && topPx[0]! > topPx[2]!, "top band preserved");
  assert.ok(midPx[1]! > midPx[0]! && midPx[1]! > midPx[2]!, "mid band preserved");
}

await testNeedsExtendForPremiumWide();
await testCanvasKeepsFullHeightArt();
console.log("aplus-frame-extend: canvas + aspect checks ok");
