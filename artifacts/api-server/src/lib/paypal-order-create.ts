import { logger } from "./logger.js";
import {
  clientIdPrefix,
  formatParsedPayPalApiError,
  parsePayPalApiError,
  paypalErrorLogFields,
  type PayPalApiErrorBody,
  type ParsedPayPalApiError,
} from "./paypal-api-error.js";
import {
  fetchPayPalMerchantIdentity,
  getGatewaySettings,
  getPayPalAccessToken,
  normalizePayPalMode,
  paypalCredentialSummary,
  requestPayPalAccessToken,
} from "./paypal-client.js";

export type { PayPalApiErrorBody as PayPalOrderCreateErrorBody };

/** @deprecated Prefer formatParsedPayPalApiError — kept for existing unit tests. */
export function formatPayPalOrderCreateError(
  body: PayPalApiErrorBody,
  fallback = "Failed to create PayPal order",
  mode?: string,
): string {
  const parsed = parsePayPalApiError(body, 0, null);
  return formatParsedPayPalApiError(parsed, fallback, {
    mode,
    clientIdPrefix: undefined,
  });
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

type CreateOrderParams = {
  amountDollars: number;
  currency: string;
  returnUrl: string;
  cancelUrl: string;
  description?: string;
  /** Optional auth override (admin diagnostics). */
  access?: { token: string; baseUrl: string; mode: "live" | "sandbox"; clientId: string };
};

function buildOrderPayload(params: CreateOrderParams) {
  const currency = (params.currency || "USD").trim().toUpperCase() || "USD";
  // Intentionally omit purchase_units[].payee — PayPal uses the merchant that owns the OAuth app.
  return {
    intent: "CAPTURE" as const,
    purchase_units: [{
      amount: {
        currency_code: currency,
        value: params.amountDollars.toFixed(2),
      },
      ...(params.description ? { description: params.description.slice(0, 127) } : {}),
    }],
    application_context: {
      brand_name: "Ecommerce Guru",
      user_action: "PAY_NOW" as const,
      return_url: params.returnUrl,
      cancel_url: params.cancelUrl,
      shipping_preference: "NO_SHIPPING" as const,
    },
  };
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

  const clientId = (s.paypal_client_id ?? "").trim();
  const { token, baseUrl } = await getPayPalAccessToken();
  const payload = buildOrderPayload({ ...params, access: { token, baseUrl, mode, clientId } });

  const orderRes = await fetch(`${baseUrl}/v2/checkout/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });

  const orderJson = await orderRes.json() as PayPalApiErrorBody & {
    id?: string;
    links?: Array<{ rel: string; href: string }>;
    status?: string;
  };

  if (!orderJson.id || !orderRes.ok) {
    const parsed = parsePayPalApiError(orderJson, orderRes.status, orderRes.headers);
    logger.warn(
      paypalErrorLogFields(parsed, {
        ...paypalCredentialSummary(clientId, mode),
        endpoint: `${baseUrl}/v2/checkout/orders`,
        currency: payload.purchase_units[0]?.amount.currency_code,
        amount: payload.purchase_units[0]?.amount.value,
        intent: payload.intent,
        payeeConfigured: false,
      }),
      "PayPal create order failed",
    );
    throw new Error(
      formatParsedPayPalApiError(
        parsed,
        `Failed to create PayPal order (${orderRes.status})`,
        { mode, clientIdPrefix: clientIdPrefix(clientId) },
      ),
    );
  }

  const approvalUrl =
    orderJson.links?.find((l) => l.rel === "approve" || l.rel === "payer-action")?.href ?? "";
  if (!approvalUrl) {
    throw new Error("PayPal order created but no approval URL was returned. Check Live app Checkout permissions.");
  }

  return {
    orderId: orderJson.id,
    approvalUrl,
    clientId,
    mode,
  };
}

export type PayPalOrderCreateProbeResult = {
  ok: boolean;
  mode: "live" | "sandbox";
  apiHost: string;
  clientIdPrefix: string;
  merchant?: { payerId: string | null; email: string | null } | null;
  orderId?: string;
  orderStatus?: string;
  error?: ParsedPayPalApiError & { formatted: string };
};

/**
 * Admin diagnostic: OAuth + identity + create a tiny unpaid order (no capture).
 * Does not charge anyone — CREATED orders expire if never approved.
 */
export async function probePayPalOrderCreate(overrides?: {
  clientId?: string;
  clientSecret?: string;
  mode?: string;
  currency?: string;
}): Promise<PayPalOrderCreateProbeResult> {
  const s = await getGatewaySettings();
  const mode = normalizePayPalMode(overrides?.mode?.trim() || s.paypal_mode || "sandbox");
  const clientId = overrides?.clientId?.trim() || s.paypal_client_id?.trim() || "";
  const clientSecret = overrides?.clientSecret?.trim() || s.paypal_client_secret?.trim() || "";
  const summary = paypalCredentialSummary(clientId, mode);

  if (!clientId || !clientSecret) {
    throw new Error("PayPal Client ID and Client Secret are required.");
  }

  const { token, baseUrl } = await requestPayPalAccessToken({ clientId, clientSecret, mode });
  const merchant = await fetchPayPalMerchantIdentity(token, baseUrl);

  const currency = (overrides?.currency || s.default_currency || "USD").trim().toUpperCase() || "USD";
  const payload = buildOrderPayload({
    amountDollars: 1,
    currency,
    returnUrl: "https://example.com/paypal-probe-return",
    cancelUrl: "https://example.com/paypal-probe-cancel",
    description: "Ecommerce Guru PayPal order-create probe (do not pay)",
  });

  const orderRes = await fetch(`${baseUrl}/v2/checkout/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
  const orderJson = await orderRes.json() as PayPalApiErrorBody & { id?: string; status?: string };

  if (!orderRes.ok || !orderJson.id) {
    const parsed = parsePayPalApiError(orderJson, orderRes.status, orderRes.headers);
    logger.warn(
      paypalErrorLogFields(parsed, {
        ...summary,
        endpoint: `${baseUrl}/v2/checkout/orders`,
        probe: true,
        merchantPayerId: merchant?.payerId ?? null,
        merchantEmail: merchant?.email ?? null,
        payeeConfigured: false,
      }),
      "PayPal order-create probe failed",
    );
    return {
      ok: false,
      ...summary,
      merchant,
      error: {
        ...parsed,
        formatted: formatParsedPayPalApiError(parsed, `PayPal order create failed (${orderRes.status})`, {
          mode,
          clientIdPrefix: summary.clientIdPrefix,
        }),
      },
    };
  }

  return {
    ok: true,
    ...summary,
    merchant,
    orderId: orderJson.id,
    orderStatus: orderJson.status ?? "CREATED",
  };
}
