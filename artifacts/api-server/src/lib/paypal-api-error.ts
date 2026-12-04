/** Safe parse of PayPal REST error bodies (no secrets). */

export type PayPalApiErrorDetail = {
  issue?: string;
  description?: string;
  field?: string;
  location?: string;
};

export type PayPalApiErrorBody = {
  id?: string;
  name?: string;
  message?: string;
  debug_id?: string;
  details?: PayPalApiErrorDetail[];
  links?: Array<{ rel?: string; href?: string }>;
};

export type ParsedPayPalApiError = {
  httpStatus: number;
  name: string | null;
  message: string | null;
  issue: string | null;
  description: string | null;
  field: string | null;
  debugId: string | null;
  orderId: string | null;
};

export function clientIdPrefix(clientId: string | undefined | null): string {
  const id = (clientId ?? "").trim();
  if (!id) return "";
  return id.length <= 10 ? `${id.slice(0, 4)}…` : `${id.slice(0, 8)}…`;
}

export function parsePayPalApiError(
  body: unknown,
  httpStatus: number,
  responseHeaders?: Headers | null,
): ParsedPayPalApiError {
  const parsed = (body && typeof body === "object" ? body : {}) as PayPalApiErrorBody;
  const detail = parsed.details?.[0];
  const headerDebug =
    responseHeaders?.get("paypal-debug-id")
    ?? responseHeaders?.get("PayPal-Debug-Id")
    ?? null;

  return {
    httpStatus,
    name: parsed.name?.trim() || null,
    message: parsed.message?.trim() || null,
    issue: detail?.issue?.trim() || null,
    description: detail?.description?.trim() || null,
    field: detail?.field?.trim() || null,
    debugId: parsed.debug_id?.trim() || headerDebug?.trim() || null,
    // Error bodies rarely include an order id; callers pass orderId separately when known.
    orderId: null,
  };
}

export function formatParsedPayPalApiError(
  err: ParsedPayPalApiError,
  fallback: string,
  opts?: { mode?: string; clientIdPrefix?: string },
): string {
  const parts: string[] = [];
  if (err.issue) parts.push(err.issue);
  if (err.description) parts.push(err.description);
  else if (err.message) parts.push(err.message);
  else if (err.name) parts.push(err.name);

  let text = parts.length > 0 ? parts.join(": ") : fallback;
  if (err.debugId) text += ` (PayPal debug_id: ${err.debugId})`;

  const mode = opts?.mode?.trim().toLowerCase();
  const issue = err.issue ?? "";

  if (issue === "CURRENCY_NOT_SUPPORTED") {
    text += " Use a currency the receiving Live PayPal account accepts, or enable that currency in PayPal.";
  } else if (
    issue === "PAYEE_ACCOUNT_RESTRICTED"
    || issue === "PAYEE_ACCOUNT_NOT_VERIFIED"
    || issue === "PAYEE_ACCOUNT_LOCKED_OR_CLOSED"
    || issue === "PAYEE_ACCOUNT_INVALID"
  ) {
    text +=
      " Ecommerce Guru does not send a custom payee — funds go to the PayPal Business account that owns the Live Client ID/Secret in Admin."
      + " Confirm those Live credentials are from the same REST app as the account that receives payments on your other websites."
      + " Other sites may use a different PayPal product (Buttons/email) that is not blocked the same way as Orders API Checkout."
      + " Share the debug_id with PayPal support if the account and Live app are already correct.";
  } else if (/semantically incorrect|failed business validation/i.test(text) && mode === "live") {
    text +=
      " If you just switched Sandbox → Live: set Mode to Live, paste the Live Client ID and Live Secret from the same PayPal app, save, then run Test connection and Test order create.";
  } else if (/semantically incorrect|failed business validation/i.test(text) && mode !== "live") {
    text += " Use a Sandbox buyer account, or switch Admin PayPal Mode to Live with Live credentials.";
  }

  if (opts?.clientIdPrefix) {
    text += ` [client ${opts.clientIdPrefix}, mode ${mode || "unknown"}]`;
  }

  return text;
}

/** Log-safe PayPal failure fields (never includes tokens/secrets). */
export function paypalErrorLogFields(
  err: ParsedPayPalApiError,
  extra?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    paypalHttpStatus: err.httpStatus,
    paypalName: err.name,
    paypalIssue: err.issue,
    paypalDescription: err.description,
    paypalField: err.field,
    paypalDebugId: err.debugId,
    ...extra,
  };
}
