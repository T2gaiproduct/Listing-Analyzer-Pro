import assert from "node:assert/strict";
import {
  assertPayPalChargeableAmount,
  formatPayPalOrderCreateError,
} from "./paypal-order-create.js";
import { formatParsedPayPalApiError, parsePayPalApiError } from "./paypal-api-error.js";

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
  assert.match(msg, /currency the receiving Live PayPal account accepts/i);
}

function testPayeeRestrictedHintDoesNotBlameVerification(): void {
  const parsed = parsePayPalApiError(
    {
      name: "UNPROCESSABLE_ENTITY",
      message: "The requested action could not be performed, semantically incorrect, or failed business validation.",
      debug_id: "abc123debug",
      details: [{
        issue: "PAYEE_ACCOUNT_RESTRICTED",
        description: "The merchant account is restricted.",
        field: "/purchase_units/@reference_id=='default'/payee",
      }],
    },
    422,
    null,
  );
  const msg = formatParsedPayPalApiError(parsed, "Failed", {
    mode: "live",
    clientIdPrefix: "ABcd1234…",
  });
  assert.match(msg, /PAYEE_ACCOUNT_RESTRICTED/);
  assert.match(msg, /debug_id: abc123debug/);
  assert.match(msg, /does not send a custom payee/i);
  assert.match(msg, /same REST app/i);
  assert.doesNotMatch(msg, /Complete PayPal business verification/i);
  assert.match(msg, /client ABcd1234/);
}

testZeroAmountBlocked();
testGenericLiveHint();
testIssueCodePreferred();
testPayeeRestrictedHintDoesNotBlameVerification();
console.log("paypal-order-create: checks ok");
