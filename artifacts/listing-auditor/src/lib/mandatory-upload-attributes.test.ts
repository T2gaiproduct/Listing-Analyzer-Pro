import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyUnitsToUploadAttributes,
  areMandatoryUploadAttributesComplete,
  formatAttributeValueWithUnit,
  MANDATORY_UPLOAD_ATTRIBUTES,
  missingMandatoryUploadAttributes,
  normalizeMandatoryUploadAttributes,
} from "./mandatory-upload-attributes.ts";

test("mandatory list has expected Amazon fields", () => {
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

test("normalize seeds all mandatory rows and keeps custom extras", () => {
  const rows = normalizeMandatoryUploadAttributes([
    { attribute: "SKU", value: "A1" },
    { attribute: "Custom Spec", value: "Yes" },
  ]);
  assert.equal(rows.length, MANDATORY_UPLOAD_ATTRIBUTES.length + 1);
  assert.equal(rows[0]?.attribute, "SKU");
  assert.equal(rows[0]?.value, "A1");
  assert.equal(rows.at(-1)?.attribute, "Custom Spec");
});

test("missing mandatory detection", () => {
  const missing = missingMandatoryUploadAttributes([
    { attribute: "SKU", value: "A1" },
  ]);
  assert.ok(missing.length >= 20);
  assert.equal(areMandatoryUploadAttributesComplete([{ attribute: "SKU", value: "A1" }]), false);

  const filled = MANDATORY_UPLOAD_ATTRIBUTES.map((d) => ({
    attribute: d.name,
    value: "x",
  }));
  assert.equal(areMandatoryUploadAttributesComplete(filled), true);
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
