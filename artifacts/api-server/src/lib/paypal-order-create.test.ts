import assert from "node:assert/strict";
import {
  assertPayPalChargeableAmount,
  formatPayPalOrderCreateError,
} from "./paypal-order-create.js";

function testZeroAmountBlocked(): void {
  assert.throws(
    () => assertPayPalChargeableAmount(0),
    /cannot charge \$0\.00/i,
  );
  assert.throws(
    () => assertPayPalChargeableAmount(-1),
    /cannot charge \$0\.00/i,
  );
  assert.doesNotThrow(() => assertPayPalChargeableAmount(9.99));
}

function testGenericLiveHint(): void {
  const msg = formatPayPalOrderCreateError(
    {
      name: "UNPROCESSABLE_ENTITY",
      message: "The requested action could not be performed, semantically incorrect, or failed business validation.",
    },
    "Failed to create PayPal order",
    "live",
  );
  assert.match(msg, /semantically incorrect/i);
  assert.match(msg, /Sandbox → Live|Live Client ID/i);
}

function testIssueCodePreferred(): void {
  const msg = formatPayPalOrderCreateError(
    {
      message: "The requested action could not be performed, semantically incorrect, or failed business validation.",
      details: [{
        issue: "CURRENCY_NOT_SUPPORTED",
        description: "Currency code is not supported.",
      }],
    },
    "Failed",
    "live",
  );
  assert.match(msg, /CURRENCY_NOT_SUPPORTED/);
  assert.match(msg, /Currency code is not supported/);
  assert.match(msg, /Enable receiving USD/i);
}

testZeroAmountBlocked();
testGenericLiveHint();
testIssueCodePreferred();
console.log("paypal-order-create: checks ok");
