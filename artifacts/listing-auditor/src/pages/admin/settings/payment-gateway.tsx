import { useState, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { Wallet, Save, Eye, EyeOff, CheckCircle2, PlugZap } from "lucide-react";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

const SECRET_FIELD_NAMES = new Set([
  "stripe_secret_key", "stripe_webhook_secret",
  "razorpay_key_secret", "razorpay_webhook_secret",
  "paypal_client_secret",
]);

function fetchSettings(category: string): Promise<Record<string, string>> {
  return fetch(`${basePath}/api/admin/settings?category=${category}`, { credentials: "include" }).then((r) => r.json());
}

function saveSettings(category: string, settings: Record<string, string>): Promise<unknown> {
  return fetch(`${basePath}/api/admin/settings`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ category, settings }),
  }).then((r) => r.json());
}

function SecretInput({
  label, value, onChange, hasSavedValue, placeholder,
}: {
  label: string; value: string; onChange: (v: string) => void;
  hasSavedValue?: boolean; placeholder?: string;
}) {
  const [show, setShow] = useState(false);
  return (
    <div>
      <label className="text-sm font-medium mb-1 block">{label}</label>
      <div className="relative">
        <Input
          type={show ? "text" : "password"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="pr-10"
          placeholder={hasSavedValue ? "Value saved — re-enter to update" : (placeholder ?? "sk_...")}
        />
        <button type="button" className="absolute right-3 top-2.5 text-muted-foreground" onClick={() => setShow((s) => !s)}>
          {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
        </button>
      </div>
      {hasSavedValue && value === "" && (
        <p className="text-xs text-green-600 mt-1 flex items-center gap-1">
          <CheckCircle2 className="h-3 w-3" /> Client Secret is stored securely (hidden). Leave blank to keep it, or type a new value to replace it.
        </p>
      )}
    </div>
  );
}

export default function AdminSettingsPaymentGateway() {
  const { toast } = useToast();
  const [form, setForm] = useState({
    stripe_enabled: "false", stripe_publishable_key: "", stripe_secret_key: "", stripe_webhook_secret: "", stripe_mode: "test",
    razorpay_enabled: "false", razorpay_key_id: "", razorpay_key_secret: "", razorpay_webhook_secret: "",
    paypal_enabled: "false", paypal_client_id: "", paypal_client_secret: "", paypal_mode: "sandbox",
    default_currency: "USD", default_gateway: "stripe",
  });
  const [maskedFields, setMaskedFields] = useState<Set<string>>(new Set());

  const { data } = useQuery({
    queryKey: ["admin-settings-gateway"],
    queryFn: () => fetchSettings("payment_gateway"),
  });

  useEffect(() => {
    if (!data) return;
    const masked = new Set<string>();
    const merged = { ...form };
    for (const [k, v] of Object.entries(data)) {
      if (v === "***") {
        masked.add(k);
        merged[k as keyof typeof merged] = "";
      } else {
        merged[k as keyof typeof merged] = v;
      }
    }
    setMaskedFields(masked);
    setForm(merged);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const save = useMutation({
    mutationFn: () => {
      const settingsToSave: Record<string, string> = {};
      for (const [k, v] of Object.entries(form)) {
        if (v === "" && maskedFields.has(k)) continue;
        settingsToSave[k] = v;
      }
      return saveSettings("payment_gateway", settingsToSave);
    },
    onSuccess: () => toast({ title: "Payment gateway settings saved" }),
    onError: () => toast({ title: "Failed to save settings", variant: "destructive" }),
  });

  function paypalTestBody() {
    return {
      paypal_client_id: form.paypal_client_id.trim(),
      paypal_mode: form.paypal_mode,
      ...(form.paypal_client_secret.trim()
        ? { paypal_client_secret: form.paypal_client_secret.trim() }
        : {}),
    };
  }

  const testPaypal = useMutation({
    mutationFn: () =>
      fetch(`${basePath}/api/admin/settings/test-paypal`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(paypalTestBody()),
      }).then(async (r) => {
        const d = await r.json() as { ok?: boolean; message?: string; error?: string };
        if (!r.ok || !d.ok) throw new Error(d.error ?? "PayPal test failed");
        return d.message ?? "PayPal credentials are valid";
      }),
    onSuccess: (message) => toast({ title: "PayPal OAuth OK", description: message }),
    onError: (e: Error) => toast({ title: "PayPal OAuth failed", description: e.message, variant: "destructive" }),
  });

  const testPaypalOrder = useMutation({
    mutationFn: () =>
      fetch(`${basePath}/api/admin/settings/test-paypal-order`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(paypalTestBody()),
      }).then(async (r) => {
        const d = await r.json() as {
          ok?: boolean;
          message?: string;
          error?: string;
          paypal?: { issue?: string | null; debugId?: string | null; field?: string | null };
          merchant?: { email?: string | null; payerId?: string | null } | null;
          mode?: string;
          clientIdPrefix?: string;
        };
        if (!r.ok || !d.ok) {
          const bits = [
            d.error,
            d.paypal?.issue ? `issue=${d.paypal.issue}` : null,
            d.paypal?.debugId ? `debug_id=${d.paypal.debugId}` : null,
            d.clientIdPrefix ? `client=${d.clientIdPrefix}` : null,
            d.mode ? `mode=${d.mode}` : null,
          ].filter(Boolean);
          throw new Error(bits.join(" · ") || "PayPal order create failed");
        }
        return d.message ?? "PayPal order create OK";
      }),
    onSuccess: (message) => toast({ title: "PayPal order create OK", description: message }),
    onError: (e: Error) => toast({
      title: "PayPal order create failed",
      description: e.message,
      variant: "destructive",
    }),
  });

  const set = (key: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [key]: value }));

  const paypalEnabled = form.paypal_enabled === "true";
  const defaultGatewayTab = paypalEnabled ? "paypal" : form.stripe_enabled === "true" ? "stripe" : form.razorpay_enabled === "true" ? "razorpay" : "stripe";

  const GatewayBadge = ({ enabled }: { enabled: boolean }) =>
    enabled
      ? <Badge className="ml-2 bg-orange-100 text-orange-700"><CheckCircle2 className="h-3 w-3 mr-1" />Active</Badge>
      : <Badge variant="secondary" className="ml-2">Disabled</Badge>;

  return (
    <>
      <div className="space-y-6 max-w-2xl">
        <div className="flex items-center gap-2">
          <Wallet className="h-6 w-6 text-orange-500" />
          <h1 className="text-2xl font-bold">Payment Gateway</h1>
        </div>

        <Card>
          <CardHeader><CardTitle>General</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <div>
              <label className="text-sm font-medium mb-1 block">Default Currency</label>
              <select value={form.default_currency} onChange={(e) => setForm({ ...form, default_currency: e.target.value })} className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm">
                {["USD", "EUR", "GBP", "INR", "CAD", "AUD"].map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
          </CardContent>
        </Card>

        <Tabs defaultValue={defaultGatewayTab} key={defaultGatewayTab}>
          <TabsList className="grid w-full grid-cols-3">
            <TabsTrigger value="stripe">Stripe<GatewayBadge enabled={form.stripe_enabled === "true"} /></TabsTrigger>
            <TabsTrigger value="razorpay">Razorpay<GatewayBadge enabled={form.razorpay_enabled === "true"} /></TabsTrigger>
            <TabsTrigger value="paypal">PayPal<GatewayBadge enabled={form.paypal_enabled === "true"} /></TabsTrigger>
          </TabsList>

          <TabsContent value="stripe">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between">
                <CardTitle>Stripe Configuration</CardTitle>
                <label className="flex items-center gap-2 cursor-pointer text-sm font-medium">
                  <input type="checkbox" className="h-4 w-4" checked={form.stripe_enabled === "true"} onChange={(e) => {
                    const enabled = e.target.checked;
                    setForm({ ...form, stripe_enabled: String(enabled), razorpay_enabled: "false", paypal_enabled: "false", default_gateway: "stripe" });
                  }} />
                  Enable Stripe
                </label>
              </CardHeader>
              <CardContent className="space-y-4">
                <div>
                  <label className="text-sm font-medium mb-1 block">Mode</label>
                  <select value={form.stripe_mode} onChange={(e) => setForm({ ...form, stripe_mode: e.target.value })} className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm">
                    <option value="test">Test</option>
                    <option value="live">Live</option>
                  </select>
                </div>
                <div>
                  <label className="text-sm font-medium mb-1 block">Publishable Key</label>
                  <Input
                    value={form.stripe_publishable_key}
                    onChange={(e) => setForm({ ...form, stripe_publishable_key: e.target.value })}
                    placeholder="pk_test_..."
                  />
                </div>
                <SecretInput
                  label="Secret Key"
                  value={form.stripe_secret_key}
                  onChange={set("stripe_secret_key")}
                  hasSavedValue={maskedFields.has("stripe_secret_key")}
                  placeholder="sk_test_..."
                />
                <SecretInput
                  label="Webhook Secret"
                  value={form.stripe_webhook_secret}
                  onChange={set("stripe_webhook_secret")}
                  hasSavedValue={maskedFields.has("stripe_webhook_secret")}
                  placeholder="whsec_..."
                />
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="razorpay">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between">
                <CardTitle>Razorpay Configuration</CardTitle>
                <label className="flex items-center gap-2 cursor-pointer text-sm font-medium">
                  <input type="checkbox" className="h-4 w-4" checked={form.razorpay_enabled === "true"} onChange={(e) => {
                    const enabled = e.target.checked;
                    setForm({ ...form, razorpay_enabled: String(enabled), stripe_enabled: "false", paypal_enabled: "false", default_gateway: "razorpay" });
                  }} />
                  Enable Razorpay
                </label>
              </CardHeader>
              <CardContent className="space-y-4">
                <div>
                  <label className="text-sm font-medium mb-1 block">Key ID</label>
                  <Input value={form.razorpay_key_id} onChange={(e) => setForm({ ...form, razorpay_key_id: e.target.value })} placeholder="rzp_test_..." />
                </div>
                <SecretInput
                  label="Key Secret"
                  value={form.razorpay_key_secret}
                  onChange={set("razorpay_key_secret")}
                  hasSavedValue={maskedFields.has("razorpay_key_secret")}
                />
                <SecretInput
                  label="Webhook Secret"
                  value={form.razorpay_webhook_secret}
                  onChange={set("razorpay_webhook_secret")}
                  hasSavedValue={maskedFields.has("razorpay_webhook_secret")}
                />
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="paypal">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between">
                <CardTitle>PayPal Configuration</CardTitle>
                <label className="flex items-center gap-2 cursor-pointer text-sm font-medium">
                  <input type="checkbox" className="h-4 w-4" checked={form.paypal_enabled === "true"} onChange={(e) => {
                    const enabled = e.target.checked;
                    setForm({ ...form, paypal_enabled: String(enabled), stripe_enabled: "false", razorpay_enabled: "false", default_gateway: "paypal" });
                  }} />
                  Enable PayPal
                </label>
              </CardHeader>
              <CardContent className="space-y-4">
                <div>
                  <label className="text-sm font-medium mb-1 block">Mode</label>
                  <select value={form.paypal_mode} onChange={(e) => setForm({ ...form, paypal_mode: e.target.value })} className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm">
                    <option value="sandbox">Sandbox</option>
                    <option value="live">Live</option>
                  </select>
                </div>
                <div>
                  <label className="text-sm font-medium mb-1 block">Client ID</label>
                  <Input
                    value={form.paypal_client_id}
                    onChange={(e) => setForm({ ...form, paypal_client_id: e.target.value.trim() })}
                  />
                </div>
                <SecretInput
                  label="Client Secret"
                  value={form.paypal_client_secret}
                  onChange={set("paypal_client_secret")}
                  hasSavedValue={maskedFields.has("paypal_client_secret")}
                />
                {form.paypal_mode === "sandbox" && (
                  <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">
                    Sandbox mode: customers must pay with a PayPal <strong>sandbox buyer</strong> account. Real PayPal logins will not complete checkout.
                  </p>
                )}
                {form.paypal_mode === "live" && (
                  <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">
                    Live checklist: use the Developer app <strong>Live</strong> Client ID + Secret for the Business account
                    that should receive Ecommerce Guru payments (not Sandbox keys). Paste a new secret if the field is masked,
                    Save, then run both tests below. Ecommerce Guru does <strong>not</strong> set a custom payee — money goes
                    to the account that owns those Live credentials. Other websites may use a different PayPal product/app;
                    OAuth OK does not prove Orders checkout can receive funds.
                  </p>
                )}
                <div className="flex flex-col sm:flex-row gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    className="border-orange-200 text-orange-700 hover:bg-orange-50"
                    disabled={testPaypal.isPending || testPaypalOrder.isPending}
                    onClick={() => testPaypal.mutate()}
                  >
                    <PlugZap className="h-4 w-4 mr-2" />
                    {testPaypal.isPending ? "Testing…" : "Test OAuth connection"}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    className="border-orange-200 text-orange-700 hover:bg-orange-50"
                    disabled={testPaypal.isPending || testPaypalOrder.isPending}
                    onClick={() => testPaypalOrder.mutate()}
                  >
                    <PlugZap className="h-4 w-4 mr-2" />
                    {testPaypalOrder.isPending ? "Creating…" : "Test order create"}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Test order create builds a $1.00 unpaid Orders API order (not captured). Use it to reproduce
                  PAYEE_ACCOUNT_RESTRICTED and get a PayPal debug_id for support.
                </p>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>

        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={() => save.mutate()} disabled={save.isPending}>
            <Save className="h-4 w-4 mr-2" />{save.isPending ? "Saving…" : "Save Gateway Settings"}
          </Button>
          {paypalEnabled && (
            <>
              <Button
                type="button"
                variant="outline"
                className="border-orange-200 text-orange-700 hover:bg-orange-50"
                disabled={testPaypal.isPending || testPaypalOrder.isPending}
                onClick={() => testPaypal.mutate()}
              >
                <PlugZap className="h-4 w-4 mr-2" />
                {testPaypal.isPending ? "Testing…" : "Test OAuth connection"}
              </Button>
              <Button
                type="button"
                variant="outline"
                className="border-orange-200 text-orange-700 hover:bg-orange-50"
                disabled={testPaypal.isPending || testPaypalOrder.isPending}
                onClick={() => testPaypalOrder.mutate()}
              >
                <PlugZap className="h-4 w-4 mr-2" />
                {testPaypalOrder.isPending ? "Creating…" : "Test order create"}
              </Button>
            </>
          )}
        </div>
        {paypalEnabled && (
          <p className="text-xs text-slate-500">
            <strong>Test PayPal connection</strong> checks the Client ID and Secret in this form (paste the secret if it is hidden). Save settings after a successful test.
          </p>
        )}
      </div>
    </>
  );
}
