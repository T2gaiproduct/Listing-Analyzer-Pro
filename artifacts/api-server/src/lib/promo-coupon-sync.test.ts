import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseSuppressedPromoCouponCodes } from "./promo-coupon-sync.js";

describe("parseSuppressedPromoCouponCodes", () => {
  it("returns empty for missing/invalid values", () => {
    assert.deepEqual(parseSuppressedPromoCouponCodes(null), []);
    assert.deepEqual(parseSuppressedPromoCouponCodes(""), []);
    assert.deepEqual(parseSuppressedPromoCouponCodes("not-json"), []);
    assert.deepEqual(parseSuppressedPromoCouponCodes("{}"), []);
  });

  it("normalizes and dedupes codes", () => {
    assert.deepEqual(
      parseSuppressedPromoCouponCodes(JSON.stringify(["launch20", "LAUNCH20", " SAVE10 "])),
      ["LAUNCH20", "SAVE10"],
    );
  });
});
