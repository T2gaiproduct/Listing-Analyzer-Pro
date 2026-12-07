import assert from "node:assert/strict";
import {
  detectImportMarketplaceFromUrl,
  marketplaceMatchesUrl,
} from "./import-link-marketplace";

assert.equal(detectImportMarketplaceFromUrl("B09G9FPHY6"), "amazon");
assert.equal(
  detectImportMarketplaceFromUrl("https://www.amazon.com/dp/B09G9FPHY6"),
  "amazon",
);
assert.equal(
  detectImportMarketplaceFromUrl("https://brand.myshopify.com/products/tee"),
  "shopify",
);
assert.equal(
  detectImportMarketplaceFromUrl("https://shop.example.com/products/tee"),
  "shopify",
);
assert.equal(
  detectImportMarketplaceFromUrl("https://shop.example.com/product/beanie"),
  "woocommerce",
);
assert.equal(
  detectImportMarketplaceFromUrl("https://www.ebay.com/itm/123456789012"),
  "ebay",
);
assert.equal(
  detectImportMarketplaceFromUrl("https://www.etsy.com/listing/123/foo"),
  "etsy",
);
assert.equal(
  detectImportMarketplaceFromUrl("https://www.walmart.com/ip/123456789"),
  "walmart",
);

assert.equal(
  marketplaceMatchesUrl("amazon", "https://www.amazon.in/dp/B09G9FPHY6"),
  true,
);
assert.equal(
  marketplaceMatchesUrl("shopify", "https://www.amazon.com/dp/B09G9FPHY6"),
  false,
);
assert.equal(
  marketplaceMatchesUrl("woocommerce", "https://shop.example.com/product/beanie"),
  true,
);
assert.equal(
  marketplaceMatchesUrl("etsy", "https://www.etsy.com/listing/1/x"),
  true,
);

console.log("import-link-marketplace.test.ts: ok");
