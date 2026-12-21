import assert from "node:assert/strict";
import {
  compareClaimsToImageFacts,
  compareLabeledValuesToImageFacts,
  extractContentClaims,
  isOriginalContentVerifyImageUrl,
  measurementsMatch,
  normalizeOriginalContentVerifyImageUrl,
  shouldIgnoreMeasurementClaim,
} from "./content-image-verify.js";

assert.equal(isOriginalContentVerifyImageUrl("/api/images/4/source_0.jpg"), true);
assert.equal(isOriginalContentVerifyImageUrl("https://m.media-amazon.com/images/I/bottle.jpg"), true);
assert.equal(isOriginalContentVerifyImageUrl("/api/images/graphics/2/source_0.jpg"), true);
assert.equal(isOriginalContentVerifyImageUrl("/api/images/graphics/2/upload_bottle.jpg"), true);
assert.equal(isOriginalContentVerifyImageUrl("/api/images/graphics/2/lifestyle_0_1.png"), false);
assert.equal(isOriginalContentVerifyImageUrl("/api/images/4/main_0.png"), false);
assert.equal(
  normalizeOriginalContentVerifyImageUrl(
    "/agent/repos/Listing-Analyzer-Pro/artifacts/api-server/public/images/graphics/2/source/upload_bottle.jpg",
    2,
  ),
  "/api/images/graphics/2/upload_bottle.jpg",
);
assert.equal(
  isOriginalContentVerifyImageUrl(
    normalizeOriginalContentVerifyImageUrl(
      "/workspace/artifacts/api-server/public/images/graphics/2/source/upload_bottle.jpg",
    ),
  ),
  true,
);
assert.equal(
  isOriginalContentVerifyImageUrl(
    normalizeOriginalContentVerifyImageUrl(
      "/workspace/artifacts/api-server/public/images/graphics/2/lifestyle_0.png",
      2,
    ),
  ),
  false,
);

assert.equal(measurementsMatch("32", "oz", "32", "ounces"), true);
assert.equal(measurementsMatch("1", "l", "1000", "ml"), true);
assert.equal(measurementsMatch("32", "oz", "24", "oz"), false);

assert.equal(shouldIgnoreMeasurementClaim("5G", "g", "Dual 5G connectivity", 5), true);
assert.equal(shouldIgnoreMeasurementClaim("32 g", "g", "Contains 32 g protein", 9), false);

const phoneClaims = extractContentClaims({
  title: "Phone 5G 6.78 inch display",
  bulletPoints: ["5G ready", "Screen 6.78 inches"],
  keywords: ["5G phone", "6.78 inch"],
  htmlDescription: "<p>5G and 6.78 in</p>",
  attributes: [{ attribute: "Size", value: "6.78 inch" }],
});
assert.equal(phoneClaims.some((claim) => claim.text.toUpperCase() === "5G"), false);
const uniquePhoneMeasurements = new Set(phoneClaims.map((claim) => `${claim.value}:${claim.unit}`));
assert.equal(uniquePhoneMeasurements.size, 1);

const colorOnlyFacts = [{ kind: "color", value: "black", unit: "", text: "black phone", imageIndex: 0, evidence: "photo" }];
assert.equal(compareClaimsToImageFacts(phoneClaims, colorOnlyFacts).length, 0);

const screenFactText = [{
  kind: "other",
  value: "",
  unit: "",
  text: "6.78 inch display size",
  imageIndex: 0,
  evidence: "spec overlay",
}];
assert.equal(compareClaimsToImageFacts(phoneClaims, screenFactText).length, 0);

const claims = extractContentClaims({
  title: "Steel Bottle 32 oz",
  bulletPoints: ["Holds 24 oz of water"],
  keywords: ["32 oz bottle"],
  htmlDescription: "<p>Capacity 32 oz</p>",
  attributes: [{ attribute: "Capacity", value: "32 oz" }],
});
assert.ok(claims.some((claim) => claim.field === "title" && claim.value === "32"));
assert.ok(claims.some((claim) => claim.field === "bulletPoints" && claim.value === "24"));
assert.ok(claims.some((claim) => claim.field === "keywords"));
assert.ok(claims.some((claim) => claim.field === "htmlDescription"));
assert.ok(claims.some((claim) => claim.field === "attributes"));

const issues = compareClaimsToImageFacts(claims, [
  {
    kind: "capacity",
    value: "32",
    unit: "oz",
    text: "32 oz",
    imageIndex: 0,
    evidence: "printed on bottle",
  },
]);
assert.equal(issues.some((issue) => issue.claim.includes("24") && issue.status === "mismatch"), true);
assert.equal(issues.some((issue) => issue.claim.includes("32")), false);

const colorIssues = compareLabeledValuesToImageFacts(
  {
    title: "Blue Crystal Bottle",
    bulletPoints: [],
    keywords: [],
    htmlDescription: "",
  },
  [{ kind: "color", value: "black", unit: "", text: "black bottle", imageIndex: 0, evidence: "visible" }],
);
assert.equal(colorIssues.length, 1);
assert.equal(colorIssues[0]!.claim, "blue");

console.log("content-image-verify: original images and measurement checks");
