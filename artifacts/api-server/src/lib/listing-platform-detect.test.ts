import assert from "node:assert/strict";
import {
  detectListingPlatform,
  isBotChallengeHtml,
} from "./listing-fetcher.js";

assert.equal(
  detectListingPlatform("https://www.amazon.in/dp/B09G9FPHY6"),
  "amazon",
);
assert.equal(
  detectListingPlatform("https://shop.example.com/products/wool-runners"),
  "shopify",
);
assert.equal(
  detectListingPlatform("https://store.example.com/product/beanie/"),
  "woocommerce",
);
assert.equal(
  detectListingPlatform("https://www.ebay.co.uk/itm/Title-Slug/256456789012"),
  "ebay",
);
assert.equal(
  detectListingPlatform("https://www.etsy.com/listing/1264185870/cutting-board"),
  "etsy",
);
assert.equal(
  detectListingPlatform("https://www.walmart.com/ip/AirPods/1752686519"),
  "walmart",
);

assert.equal(
  isBotChallengeHtml("<html><head><title>Robot or human?</title></head><body>challenge</body></html>"),
  true,
);
assert.equal(
  isBotChallengeHtml(
    `<html><head><title>Beanie – Store</title></head><body>${"x".repeat(60000)}grecaptcha captcha script</body></html>`,
  ),
  false,
);
assert.equal(
  isBotChallengeHtml(
    '<html><head><title>Product</title><script type="application/ld+json">{"@type":"Product"}</script></head><body>ok</body></html>',
  ),
  false,
);

console.log("listing-platform-detect.test.ts: ok");
