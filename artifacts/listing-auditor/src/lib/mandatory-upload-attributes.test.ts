import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyUnitsToUploadAttributes,
  areMandatoryUploadAttributesComplete,
  formatAttributeValueWithUnit,
  MANDATORY_UPLOAD_ATTRIBUTES,
  missingMandatoryUploadAttributes,
  normalizeMandatoryUploadAttributes,
  validateMandatoryUploadAttributes,
} from "./mandatory-upload-attributes.js";

test("attribute list has expected Amazon fields", () => {
  assert.equal(MANDATORY_UPLOAD_ATTRIBUTES.length, 24);
  assert.ok(MANDATORY_UPLOAD_ATTRIBUTES.some((d) => d.name === "SKU"));
  assert.ok(MANDATORY_UPLOAD_ATTRIBUTES.some((d) => d.name === "Country of Origin"));
  assert.equal(
    MANDATORY_UPLOAD_ATTRIBUTES.find((d) => d.name === "Item Weight")?.unit,
    "kg",
  );
  assert.equal(
    MANDATORY_UPLOAD_ATTRIBUTES.find((d) => d.name === "Item Length")?.unit,
    "cm",
  );
});

test("normalize seeds all listed rows and keeps custom extras", () => {
  const rows = normalizeMandatoryUploadAttributes([
    { attribute: "SKU", value: "A1" },
    { attribute: "Custom Spec", value: "Yes" },
  ]);
  assert.equal(rows.length, MANDATORY_UPLOAD_ATTRIBUTES.length + 1);
  assert.equal(rows[0]?.attribute, "SKU");
  assert.equal(rows[0]?.value, "A1");
  assert.equal(rows.at(-1)?.attribute, "Custom Spec");
});

test("empty attributes are optional and valid", () => {
  const empty = validateMandatoryUploadAttributes([]);
  assert.equal(empty.ok, true);
  assert.deepEqual(empty.errors, []);
  assert.deepEqual(empty.missing, []);
  assert.equal(areMandatoryUploadAttributesComplete([]), true);
  assert.deepEqual(missingMandatoryUploadAttributes([]), []);
});

test("validate rejects invalid filled numeric fields but allows blanks", () => {
  const partial = validateMandatoryUploadAttributes([
    { attribute: "SKU", value: "A1" },
    { attribute: "Number of Items", value: "abc" },
    { attribute: "Item Length", value: "-5" },
    { attribute: "Brand Name", value: "" },
  ]);
  assert.equal(partial.ok, false);
  assert.ok(partial.errors.some((e) => e.field === "Number of Items"));
  assert.ok(partial.errors.some((e) => e.field === "Item Length"));
  assert.equal(partial.errors.some((e) => e.field === "Brand Name"), false);
  assert.equal(partial.missing.length, 0);
});

test("validate accepts a complete valid set", () => {
  const filled = MANDATORY_UPLOAD_ATTRIBUTES.map((d) => ({
    attribute: d.name,
    value:
      d.kind === "integer"
        ? "2"
        : d.kind === "decimal"
          ? "1.5"
          : d.name === "Country of Origin"
            ? "India"
            : "Sample",
  }));
  const result = validateMandatoryUploadAttributes(filled);
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(missingMandatoryUploadAttributes(filled), []);
});

test("units append for bare numbers", () => {
  assert.equal(formatAttributeValueWithUnit("12", "cm"), "12 cm");
  assert.equal(formatAttributeValueWithUnit("12 cm", "cm"), "12 cm");
  const applied = applyUnitsToUploadAttributes([
    { attribute: "Item Length", value: "24" },
    { attribute: "SKU", value: "S1" },
  ]);
  assert.equal(applied.find((r) => r.attribute === "Item Length")?.value, "24 cm");
  assert.equal(applied.find((r) => r.attribute === "SKU")?.value, "S1");
});
