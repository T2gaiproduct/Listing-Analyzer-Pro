import assert from "node:assert/strict";
import { extractAsinFromUrl } from "./amazon-fetcher.js";

function testDpPath(): void {
  assert.equal(
    extractAsinFromUrl("https://www.amazon.com/dp/B09G9FPHY6"),
    "B09G9FPHY6",
  );
  assert.equal(
    extractAsinFromUrl("https://www.amazon.in/dp/B09G9FPHY6?th=1"),
    "B09G9FPHY6",
  );
}

function testSlugPlusDp(): void {
  assert.equal(
    extractAsinFromUrl(
      "https://www.amazon.in/SWISSTYLE-Black-Chain-Ch/dp/B09G9FPHY6/ref=sr_1_1",
    ),
    "B09G9FPHY6",
  );
}

function testGpProduct(): void {
  assert.equal(
    extractAsinFromUrl("https://www.amazon.com/gp/product/B09G9FPHY6"),
    "B09G9FPHY6",
  );
  assert.equal(
    extractAsinFromUrl("https://www.amazon.com/gp/aw/d/B09G9FPHY6"),
    "B09G9FPHY6",
  );
}

function testAsinQuery(): void {
  assert.equal(
    extractAsinFromUrl("https://www.amazon.com/some-path?asin=B09G9FPHY6&psc=1"),
    "B09G9FPHY6",
  );
}

function testMissingAsin(): void {
  assert.equal(
    extractAsinFromUrl("https://www.amazon.in/SWISSTYLE-Black-Chain-Ch"),
    null,
  );
}

testDpPath();
testSlugPlusDp();
testGpProduct();
testAsinQuery();
testMissingAsin();
console.log("amazon-extract-asin.test.ts: ok");
