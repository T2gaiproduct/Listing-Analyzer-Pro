import { eq } from "drizzle-orm";
import { db, settingsTable } from "@workspace/db";
import { clientIdPrefix } from "./paypal-api-error.js";

export async function getGatewaySettings(): Promise<Record<string, string>> {
  const rows = await db
    .select()
    .from(settingsTable)
    .where(eq(settingsTable.category, "payment_gateway"));
  const m: Record<string, string> = {};
  for (const r of rows) m[r.key] = r.value;
  return m;
}

export function normalizePayPalMode(mode: string | undefined): "live" | "sandbox" {
  return mode?.trim().toLowerCase() === "live" ? "live" : "sandbox";
}

export async function requestPayPalAccessToken(params: {
  clientId: string;
  clientSecret: string;
  mode?: string;
}): Promise<{ token: string; baseUrl: string; mode: "live" | "sandbox" }> {
  const clientId = params.clientId.trim();
  const clientSecret = params.clientSecret.trim();
  const mode = normalizePayPalMode(params.mode);
  if (!clientId || !clientSecret) {
    throw new Error("PayPal credentials not configured");
  }

  const baseUrl = mode === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com";
  const r = await fetch(`${baseUrl}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
    },
    body: "grant_type=client_credentials",
  });
  const d = await r.json() as { access_token?: string; error?: string };
  if (!d.access_token) {
    const modeLabel = mode === "live" ? "Live" : "Sandbox";
    const hint =
      d.error === "invalid_client"
        ? `Use ${modeLabel} Client ID and Secret from the same PayPal app, save settings, then test again.`
        : mode === "live"
          ? "Check that Live credentials are used with Live mode."
          : "Check that Sandbox credentials are used with Sandbox mode.";
    throw new Error(`PayPal auth failed: ${d.error ?? "unknown"}. ${hint}`);
  }
  return { token: d.access_token, baseUrl, mode };
}

export async function getPayPalAccessToken(): Promise<{ token: string; baseUrl: string; mode: "live" | "sandbox" }> {
  const s = await getGatewaySettings();
  return requestPayPalAccessToken({
    clientId: s.paypal_client_id ?? "",
    clientSecret: s.paypal_client_secret ?? "",
    mode: s.paypal_mode,
  });
}

/** Best-effort merchant identity for the OAuth client (never logs secrets). */
export async function fetchPayPalMerchantIdentity(
  token: string,
  baseUrl: string,
): Promise<{ payerId: string | null; email: string | null } | null> {
  try {
    const r = await fetch(`${baseUrl}/v1/identity/oauth2/userinfo?schema=paypalv1.1`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!r.ok) return null;
    const d = await r.json() as {
      payer_id?: string;
      user_id?: string;
      email?: string;
      emails?: Array<{ value?: string }>;
    };
    return {
      payerId: d.payer_id?.trim() || d.user_id?.trim() || null,
      email: d.emails?.[0]?.value?.trim() || d.email?.trim() || null,
    };
  } catch {
    return null;
  }
}

export function paypalCredentialSummary(clientId: string, mode: string) {
  return {
    mode: normalizePayPalMode(mode),
    clientIdPrefix: clientIdPrefix(clientId),
    apiHost: normalizePayPalMode(mode) === "live" ? "api-m.paypal.com" : "api-m.sandbox.paypal.com",
  };
}
