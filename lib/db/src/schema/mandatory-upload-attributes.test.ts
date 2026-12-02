import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MANDATORY_UPLOAD_ATTRIBUTES,
  validateMandatoryUploadProductDetails,
} from "./mandatory-upload-attributes.js";

test("API validator rejects incomplete attributes", () => {
  const result = validateMandatoryUploadProductDetails([
    { attribute: "SKU", value: "X" },
    { attribute: "Number of Items", value: "nope" },
  ]);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.field === "Number of Items"));
  assert.ok(result.missing.length > 0);
});

test("API validator accepts complete valid attributes", () => {
  const rows = MANDATORY_UPLOAD_ATTRIBUTES.map((d) => ({
    attribute: d.name,
    value:
      d.kind === "integer"
        ? "1"
        : d.kind === "decimal"
          ? "2.5 cm"
          : d.name === "Country of Origin"
            ? "India"
            : "Value",
  }));
  const result = validateMandatoryUploadProductDetails(rows);
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
});
