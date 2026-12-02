import assert from "node:assert/strict";
import { test } from "node:test";
import AdmZip from "adm-zip";
import { buildUrlGeneratorExcel, groupImagesFromZip } from "./url-generator-export.js";

function tinyPng(): Buffer {
  // 1x1 PNG
  return Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
}

test("groupImagesFromZip groups by top-level folder", () => {
  const zip = new AdmZip();
  zip.addFile("aura_022a16/aura_022a16_01.jpg", tinyPng());
  zip.addFile("aura_022a16/aura_022a16_02.jpg", tinyPng());
  zip.addFile("carre_92c894/carre_92c894_01.png", tinyPng());
  zip.addFile("ignore.txt", Buffer.from("nope"));

  const folders = groupImagesFromZip(zip.toBuffer());
  assert.equal(folders.size, 2);
  assert.equal(folders.get("aura_022a16")?.length, 2);
  assert.equal(folders.get("carre_92c894")?.[0]?.filename, "carre_92c894_01.png");
});

test("buildUrlGeneratorExcel creates dynamic Dropbox link columns", async () => {
  const buffer = await buildUrlGeneratorExcel([
    {
      itemSku: "aura_022a16",
      productFolder: "aura_022a16",
      image1Name: "aura_022a16_01.jpg",
      dropboxLinks: [
        "https://www.dropbox.com/scl/fi/a/one.jpg?dl=0",
        "https://www.dropbox.com/scl/fi/b/two.jpg?dl=0",
        "https://www.dropbox.com/scl/fi/c/three.jpg?dl=0",
      ],
    },
    {
      itemSku: "carre_92c894",
      productFolder: "carre_92c894",
      image1Name: "carre_92c894_01.png",
      dropboxLinks: ["https://www.dropbox.com/scl/fi/d/one.png?dl=0"],
    },
  ]);
  assert.ok(buffer.length > 100);
  // xlsx zip signature
  assert.equal(buffer[0], 0x50);
  assert.equal(buffer[1], 0x4b);
});
