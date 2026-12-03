import { getGatewaySettings, getPayPalAccessToken, normalizePayPalMode } from "./paypal-client.js";

export type PayPalOrderCreateErrorBody = {
  id?: string;
  name?: string;
  message?: string;
  details?: Array<{
    issue?: string;
    description?: string;
    field?: string;
  }>;
  links?: Array<{ rel: string; href: string }>;
};

const LIVE_HINT =
  "If you just switched Sandbox → Live: set Mode to Live, paste the Live Client ID and Live Secret from the same PayPal app, save, then Test PayPal connection. The Live business account must be able to receive USD.";

/** Human-readable PayPal checkout/orders create failure (includes issue codes when present). */
export function formatPayPalOrderCreateError(
  body: PayPalOrderCreateErrorBody,
  fallback = "Failed to create PayPal order",
  mode?: string,
): string {
  const issue = body.details?.[0]?.issue?.trim();
  const description = body.details?.[0]?.description?.trim();
  const message = body.message?.trim();
  const name = body.name?.trim();

  const parts: string[] = [];
  if (issue) parts.push(issue);
  if (description) parts.push(description);
  else if (message) parts.push(message);
  else if (name) parts.push(name);

  let text = parts.length > 0 ? parts.join(": ") : fallback;

  const normalized = normalizePayPalMode(mode);
  const looksGenericBusinessValidation =
    /semantically incorrect|failed business validation/i.test(text);

  if (issue === "CURRENCY_NOT_SUPPORTED" || /CURRENCY_NOT_SUPPORTED/i.test(text)) {
    text += " Enable receiving USD on the Live PayPal business account, or change checkout currency.";
  } else if (
    issue === "PAYEE_ACCOUNT_RESTRICTED" ||
    issue === "PAYEE_ACCOUNT_NOT_VERIFIED" ||
    /PAYEE_ACCOUNT/i.test(text)
  ) {
    text += " Complete PayPal business verification and remove account restrictions in Live.";
  } else if (looksGenericBusinessValidation && normalized === "live") {
    text += ` ${LIVE_HINT}`;
  } else if (looksGenericBusinessValidation && normalized === "sandbox") {
    text += " Use a Sandbox buyer account, or switch Admin PayPal Mode to Live with Live credentials.";
  }

  return text;
}

export function assertPayPalChargeableAmount(amountDollars: number): void {
  if (!(amountDollars > 0) || !Number.isFinite(amountDollars)) {
    throw new Error(
      "PayPal cannot charge $0.00. Remove a 100% coupon or choose a paid plan before checkout.",
    );
  }
  if (amountDollars < 0.01) {
    throw new Error("PayPal order amount must be at least $0.01.");
  }
}

export async function createPayPalCheckoutOrder(params: {
  amountDollars: number;
  currency: string;
  returnUrl: string;
  cancelUrl: string;
  description?: string;
}): Promise<{ orderId: string; approvalUrl: string; clientId: string; mode: "live" | "sandbox" }> {
  assertPayPalChargeableAmount(params.amountDollars);

  const s = await getGatewaySettings();
  const mode = normalizePayPalMode(s.paypal_mode);
  if (s.paypal_enabled !== "true") {
    throw new Error("PayPal is not enabled in payment gateway settings");
  }

  const { token, baseUrl } = await getPayPalAccessToken();
  const currency = (params.currency || "USD").trim().toUpperCase() || "USD";

  const orderRes = await fetch(`${baseUrl}/v2/checkout/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      intent: "CAPTURE",
      purchase_units: [{
        amount: {
          currency_code: currency,
          value: params.amountDollars.toFixed(2),
        },
        ...(params.description ? { description: params.description.slice(0, 127) } : {}),
      }],
      application_context: {
        brand_name: "Ecommerce Guru",
        user_action: "PAY_NOW",
        return_url: params.returnUrl,
        cancel_url: params.cancelUrl,
        shipping_preference: "NO_SHIPPING",
      },
    }),
  });

  const order = await orderRes.json() as PayPalOrderCreateErrorBody;
  if (!order.id) {
    throw new Error(formatPayPalOrderCreateError(order, `Failed to create PayPal order (${orderRes.status})`, mode));
  }

  const approvalUrl =
    order.links?.find((l) => l.rel === "approve" || l.rel === "payer-action")?.href ?? "";
  if (!approvalUrl) {
    throw new Error("PayPal order created but no approval URL was returned. Check Live app Checkout permissions.");
  }

  return {
    orderId: order.id,
    approvalUrl,
    clientId: (s.paypal_client_id ?? "").trim(),
    mode,
  };
}
