import assert from "node:assert/strict";
import {
  amazonUrlToAsinIfPresent,
  extractAsinFromAmazonUrl,
  parseListingFetchInput,
} from "./listing-input";

function testParseAsinOnly(): void {
  assert.deepEqual(parseListingFetchInput("B09G9FPHY6"), { asin: "B09G9FPHY6" });
  assert.deepEqual(parseListingFetchInput("asin: b09g9fphy6"), { asin: "B09G9FPHY6" });
}

function testParseAmazonUrlIncludesAsin(): void {
  assert.deepEqual(
    parseListingFetchInput("https://www.amazon.in/dp/B09G9FPHY6"),
    {
      asin: "B09G9FPHY6",
      url: "https://www.amazon.in/dp/B09G9FPHY6",
    },
  );
  assert.deepEqual(
    parseListingFetchInput(
      "https://www.amazon.com/Some-Product-Name/dp/B09G9FPHY6/ref=sr_1_1",
    ),
    {
      asin: "B09G9FPHY6",
      url: "https://www.amazon.com/Some-Product-Name/dp/B09G9FPHY6/ref=sr_1_1",
    },
  );
}

function testParseNonAmazonUrl(): void {
  assert.deepEqual(
    parseListingFetchInput("https://www.walmart.com/ip/123456"),
    { url: "https://www.walmart.com/ip/123456" },
  );
}

function testExtractHelpers(): void {
  assert.equal(
    extractAsinFromAmazonUrl("https://www.amazon.de/gp/product/B09G9FPHY6"),
    "B09G9FPHY6",
  );
  assert.equal(extractAsinFromAmazonUrl("https://www.amazon.in/no-asin-here"), null);
}

function testAmazonUrlToAsinIfPresent(): void {
  assert.equal(
    amazonUrlToAsinIfPresent("https://www.amazon.in/dp/B09G9FPHY6?th=1"),
    "B09G9FPHY6",
  );
  assert.equal(amazonUrlToAsinIfPresent("B09G9FPHY6"), null);
  assert.equal(amazonUrlToAsinIfPresent("https://www.walmart.com/ip/123"), null);
}

testParseAsinOnly();
testParseAmazonUrlIncludesAsin();
testParseNonAmazonUrl();
testExtractHelpers();
testAmazonUrlToAsinIfPresent();
console.log("listing-input.test.ts: ok");
