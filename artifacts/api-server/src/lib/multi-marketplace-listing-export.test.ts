import assert from "node:assert/strict";
import type { GeneratedContent } from "@workspace/db";
import {
  buildMarketplaceSheetRow,
  collectUniqueSpecificationAttributes,
} from "./multi-marketplace-listing-export.js";

function testOneColumnPerAttribute(): void {
  const content: GeneratedContent = {
    title: "Test Bed",
    bulletPoints: ["B1"],
    keywords: ["bed"],
    htmlDescription: "<p>Desc</p>",
    attributes: [
      { attribute: "Brand", value: "Furryfits" },
      { attribute: "Product Type", value: "Dog Bed" },
      { attribute: "Compliance Regulation Type", value: "CDPR Pest Identification" },
      { attribute: "Regulatory Identification", value: "1AB1331-121A" },
      { attribute: "Compliance Regulation Type", value: "CDPR Pest Identification" },
      { attribute: "Regulatory Identification", value: "1AB1331-121A" },
    ],
  };

  const { headers, values } = buildMarketplaceSheetRow(content);

  assert.equal(headers.includes("Attributes"), false);
  assert.deepEqual(headers, [
    "Title",
    "Bullet 1",
    "Bullet 2",
    "Bullet 3",
    "Bullet 4",
    "Bullet 5",
    "Keywords",
    "Description",
    "Brand",
    "Product Type",
    "Compliance Regulation Type",
    "Regulatory Identification",
  ]);
  assert.equal(values[values.length - 2], "CDPR Pest Identification");
  assert.equal(values[values.length - 1], "1AB1331-121A");
}

function testDedupeCaseInsensitive(): void {
  const { headers } = buildMarketplaceSheetRow({
    title: "T",
    bulletPoints: [],
    keywords: [],
    htmlDescription: "",
    attributes: [
      { attribute: "Brand", value: "A" },
      { attribute: "brand", value: "B" },
    ],
  });
  assert.equal(headers.filter((h) => h.toLowerCase() === "brand").length, 1);
}

function testIncludeUploadProductDetailsUniques(): void {
  const content: GeneratedContent = {
    title: "Cream",
    bulletPoints: [],
    keywords: [],
    htmlDescription: "",
    attributes: [
      { attribute: "Material", value: "Skin Care Cream" },
      { attribute: "Style", value: "Cream" },
      { attribute: "Color", value: "White" },
    ],
  };

  const { headers, values } = buildMarketplaceSheetRow(content, {
    productDetails: [
      { attribute: "Brand", value: "TrueBare" },
      { attribute: "Model Name", value: "LumiBright Whitening Cream" },
      { attribute: "MPN", value: "TB-LB-CRM-001" },
      { attribute: "SKU", value: "TB-LB-CRM-001" },
      { attribute: "Handling Time (AE)", value: "2" },
      { attribute: "Material", value: "Skin Care Cream" },
      { attribute: "material", value: "Duplicate ignored" },
    ],
  });

  assert.ok(headers.includes("Brand"));
  assert.ok(headers.includes("Model Name"));
  assert.ok(headers.includes("MPN"));
  assert.ok(headers.includes("SKU"));
  assert.ok(headers.includes("Handling Time (AE)"));
  assert.equal(headers.filter((h) => h.toLowerCase() === "material").length, 1);
  assert.equal(values[headers.indexOf("Material")], "Skin Care Cream");
  assert.equal(values[headers.indexOf("Brand")], "TrueBare");
}

function testCollectUniqueDropsDuplicateNames(): void {
  const rows = collectUniqueSpecificationAttributes({
    generatedAttributes: [
      { attribute: "Brand", value: "AI Brand" },
      { attribute: "Color", value: "White" },
    ],
    productDetails: [
      { attribute: "Brand", value: "Seller Brand" },
      { attribute: "SKU", value: "SKU-1" },
    ],
  });
  const brands = rows.filter((r) => r.attribute.toLowerCase() === "brand");
  assert.equal(brands.length, 1);
  assert.equal(brands[0]!.value, "AI Brand");
  assert.ok(rows.some((r) => r.attribute === "SKU" && r.value === "SKU-1"));
}

testOneColumnPerAttribute();
testDedupeCaseInsensitive();
testIncludeUploadProductDetailsUniques();
testCollectUniqueDropsDuplicateNames();
console.log("multi-marketplace-listing-export: unique Specs attributes for Excel");
