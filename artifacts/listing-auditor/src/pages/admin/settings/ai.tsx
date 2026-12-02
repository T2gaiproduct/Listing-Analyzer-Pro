import { useState, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { BrainCircuit, Save, KeyRound, CheckCircle, AlertCircle, Sparkles, Zap, Shield } from "lucide-react";
import {
  AdminAiProvidersByUseCase,
  hydrateCustomProvidersFromSettings,
  serializeCustomProvidersForSave,
} from "@/components/admin-ai-providers-by-use-case";
import type { AiUseCase, CustomAiProviderForm } from "@/lib/ai-settings-use-cases";

function fetchSettings(category: string): Promise<Record<string, string>> {
  return fetch(`/api/admin/settings?category=${category}`).then((r) => r.json());
}
function saveSettings(category: string, settings: Record<string, string>): Promise<unknown> {
  return fetch("/api/admin/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ category, settings }) }).then((r) => r.json());
}

function testOpenAIKey(key: string): Promise<{ valid: boolean; error?: string }> {
  return fetch("/api/admin/test-openai-key", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key }),
  }).then((r) => r.json());
}

function testGeminiKey(key: string): Promise<{ valid: boolean; error?: string }> {
  return fetch("/api/admin/test-gemini-key", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key }),
  }).then((r) => r.json());
}

function testClaudeKey(key: string, model: string): Promise<{ valid: boolean; error?: string }> {
  return fetch("/api/admin/test-claude-key", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key, model }),
  }).then((r) => r.json());
}

function testReplitAI(): Promise<{ valid: boolean; error?: string }> {
  return fetch("/api/admin/test-replit-ai", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
  }).then((r) => r.json());
}

const PROVIDERS = [
  {
    value: "openai",
    label: "OpenAI",
    subtitle: "GPT-4o + Image Model",
    icon: "openai",
  },
  {
    value: "gemini",
    label: "Google Gemini",
    subtitle: "Gemini 2.5 Flash + Image",
    icon: "gemini",
  },
  {
    value: "claude",
    label: "Anthropic Claude",
    subtitle: "Claude 4 Sonnet (chat)",
    icon: "claude",
  },
  {
    value: "replit",
    label: "Replit AI",
    subtitle: "Replit Agent + Image",
    icon: "replit",
  },
];

const DEFAULT_OPENAI_IMAGE_MODEL = "gpt-image-2.6-sunburst";

/** Retired OpenAI image models → current Image API replacement. */
const SHUTDOWN_OPENAI_IMAGE_MODELS: Record<string, string> = {
  "gpt-image-1": DEFAULT_OPENAI_IMAGE_MODEL,
  "gpt-image-1-mini": DEFAULT_OPENAI_IMAGE_MODEL,
  "gpt-image-1.5": DEFAULT_OPENAI_IMAGE_MODEL,
  "gpt-image-1.5-2025-12-16": DEFAULT_OPENAI_IMAGE_MODEL,
  "chatgpt-image-latest": DEFAULT_OPENAI_IMAGE_MODEL,
};

function resolveOpenAiImageModel(model: string | undefined | null): string {
  const raw = (model ?? "").trim() || DEFAULT_OPENAI_IMAGE_MODEL;
  return SHUTDOWN_OPENAI_IMAGE_MODELS[raw] ?? raw;
}

const OPENAI_IMAGE_MODELS = [
  { value: "gpt-image-2.6-sunburst", label: "GPT Image 2.6 Sunburst (Recommended)" },
  { value: "gpt-image-2.6-flare", label: "GPT Image 2.6 Flare" },
  { value: "gpt-image-2.5-sunburst", label: "GPT Image 2.5 Sunburst" },
  { value: "gpt-image-2.5-flare", label: "GPT Image 2.5 Flare" },
  { value: "dall-e-3", label: "DALL-E 3" },
  { value: "dall-e-2", label: "DALL-E 2 (Legacy)" },
];

const GEMINI_IMAGE_MODELS = [
  { value: "gemini-2.5-flash-image", label: "Gemini 2.5 Flash Image" },
  { value: "gemini-2.0-flash-exp-image", label: "Gemini 2.0 Flash Image" },
];

const REPLIT_IMAGE_MODELS = [
  { value: "gpt-image-2.6-sunburst", label: "GPT Image 2.6 Sunburst (Recommended)" },
  { value: "gpt-image-2.6-flare", label: "GPT Image 2.6 Flare" },
];

const CLAUDE_CHAT_MODELS = [
  { value: "claude-sonnet-4-20250514", label: "Claude Sonnet 4 (Recommended)" },
  { value: "claude-3-5-haiku-latest", label: "Claude 3.5 Haiku (Faster)" },
  { value: "claude-3-5-sonnet-latest", label: "Claude 3.5 Sonnet" },
  { value: "claude-opus-4-20250514", label: "Claude Opus 4" },
];

const MODEL_OPTIONS: Record<string, { value: string; label: string }[]> = {
  openai: OPENAI_IMAGE_MODELS,
  gemini: GEMINI_IMAGE_MODELS,
  replit: REPLIT_IMAGE_MODELS,
};

export default function AdminSettingsAI() {
  const { toast } = useToast();
  const [form, setForm] = useState({
    ai_provider: "openai",
    openai_api_key: "",
    openai_base_url: "https://api.openai.com/v1",
    openai_low_balance_usd: "25",
    gemini_api_key: "",
    claude_api_key: "",
    claude_chat_model: "claude-sonnet-4-20250514",
    openai_image_model: DEFAULT_OPENAI_IMAGE_MODEL,
    gemini_image_model: "gemini-2.5-flash-image",
    replit_image_model: DEFAULT_OPENAI_IMAGE_MODEL,
  });
  const [openaiTestStatus, setOpenaiTestStatus] = useState<"idle" | "testing" | "valid" | "invalid">("idle");
  const [geminiTestStatus, setGeminiTestStatus] = useState<"idle" | "testing" | "valid" | "invalid">("idle");
  const [claudeTestStatus, setClaudeTestStatus] = useState<"idle" | "testing" | "valid" | "invalid">("idle");
  const [replitTestStatus, setReplitTestStatus] = useState<"idle" | "testing" | "valid" | "invalid">("idle");
  const [customProviders, setCustomProviders] = useState<CustomAiProviderForm[]>([]);
  const [useCaseRouting, setUseCaseRouting] = useState<Partial<Record<AiUseCase, string>>>({});

  const { data } = useQuery({ queryKey: ["admin-settings-ai"], queryFn: () => fetchSettings("ai") });
  useEffect(() => {
    if (!data) return;
    setForm((f) => ({
      ...f,
      ...data,
      openai_image_model: resolveOpenAiImageModel(
        (data as { openai_image_model?: string }).openai_image_model,
      ),
      replit_image_model: resolveOpenAiImageModel(
        (data as { replit_image_model?: string }).replit_image_model,
      ),
    }));
    const hydrated = hydrateCustomProvidersFromSettings(data);
    setCustomProviders(hydrated.providers);
    setUseCaseRouting(hydrated.routing);
  }, [data]);

  type OpenAiBillingStatus = {
    level: "ok" | "low" | "depleted" | "unknown";
    availableUsd: number | null;
    lowThresholdUsd: number;
    checkedAt: string;
    detail?: string;
  };

  const provider = (form.ai_provider ?? "openai") as "openai" | "gemini" | "claude" | "replit";

  const billingQuery = useQuery({
    queryKey: ["admin", "openai", "billing-status"],
    queryFn: () =>
      fetch("/api/admin/openai/billing-status", { credentials: "include" }).then((r) =>
        r.json() as Promise<{ status: OpenAiBillingStatus }>,
      ),
    enabled: provider === "openai",
    staleTime: 120_000,
  });

  const billing = billingQuery.data?.status;

  const handleTestOpenAI = async () => {
    if (!form.openai_api_key.trim()) {
      toast({ title: "Please enter an OpenAI API key", variant: "destructive" });
      return;
    }
    setOpenaiTestStatus("testing");
    const result = await testOpenAIKey(form.openai_api_key);
    setOpenaiTestStatus(result.valid ? "valid" : "invalid");
    toast({
      title: result.valid ? "OpenAI API key is valid" : "OpenAI API key is invalid",
      variant: result.valid ? "default" : "destructive",
    });
    if (result.valid) {
      await fetch("/api/admin/openai/billing-status?refresh=1", { credentials: "include" });
      void billingQuery.refetch();
    }
  };

  const handleTestGemini = async () => {
    if (!form.gemini_api_key.trim()) {
      toast({ title: "Please enter a Gemini API key", variant: "destructive" });
      return;
    }
    setGeminiTestStatus("testing");
    const result = await testGeminiKey(form.gemini_api_key);
    setGeminiTestStatus(result.valid ? "valid" : "invalid");
    toast({
      title: result.valid ? "Gemini API key is valid" : "Gemini API key is invalid",
      variant: result.valid ? "default" : "destructive",
    });
  };

  const handleTestClaude = async () => {
    if (!form.claude_api_key.trim()) {
      toast({ title: "Please enter a Claude API key", variant: "destructive" });
      return;
    }
    setClaudeTestStatus("testing");
    const result = await testClaudeKey(form.claude_api_key, form.claude_chat_model);
    setClaudeTestStatus(result.valid ? "valid" : "invalid");
    toast({
      title: result.valid ? "Claude API key is valid" : "Claude API key is invalid",
      description: result.error,
      variant: result.valid ? "default" : "destructive",
    });
  };

  const handleTestReplit = async () => {
    setReplitTestStatus("testing");
    const result = await testReplitAI();
    setReplitTestStatus(result.valid ? "valid" : "invalid");
    toast({
      title: result.valid ? "Replit AI is connected" : "Replit AI connection failed",
      variant: result.valid ? "default" : "destructive",
    });
  };

  const save = useMutation({
    mutationFn: () =>
      saveSettings("ai", {
        ...form,
        ...serializeCustomProvidersForSave(customProviders, useCaseRouting),
      }),
    onSuccess: () => {
      toast({ title: "AI settings saved" });
      setOpenaiTestStatus("idle");
      setGeminiTestStatus("idle");
      setClaudeTestStatus("idle");
      setReplitTestStatus("idle");
      if (provider === "openai") {
        void billingQuery.refetch();
      }
    },
  });

  return (
    <>
      <div className="space-y-6 max-w-2xl">
        <div className="flex items-center gap-2">
          <BrainCircuit className="h-6 w-6 text-orange-500" />
          <h1 className="text-2xl font-bold">AI Settings</h1>
        </div>

        {/* Info banner */}
        <div className="flex items-start gap-3 rounded-lg border border-blue-100 bg-blue-50 px-4 py-3">
          <Shield className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
          <div>
            <p className="text-sm text-blue-900">
              You can switch providers anytime. Your settings and API keys are saved securely.
            </p>
          </div>
        </div>

        {/* Provider Cards */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Sparkles className="h-5 w-5" />
              Select AI Provider
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground mb-4">
              Global default when a use case has no override below. Keys for each provider stay in that provider&apos;s
              section (select the card to configure).
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {PROVIDERS.map((p) => (
                <label
                  key={p.value}
                  className={`cursor-pointer rounded-lg border-2 p-4 transition-all flex flex-col gap-2 ${
                    provider === p.value
                      ? "border-orange-500 bg-orange-50"
                      : "border-slate-200 hover:border-slate-300"
                  }`}
                >
                  <input
                    type="radio"
                    name="ai_provider"
                    value={p.value}
                    checked={provider === p.value}
                    onChange={(e) => setForm({ ...form, ai_provider: e.target.value })}
                    className="sr-only"
                  />
                  <div className="flex items-center justify-between">
                    <div className="font-semibold text-sm">{p.label}</div>
                    {provider === p.value && (
                      <div className="w-4 h-4 rounded-full bg-orange-500 border-2 border-white ring-2 ring-orange-500" />
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground">{p.subtitle}</div>
                </label>
              ))}
            </div>
          </CardContent>
        </Card>

        <AdminAiProvidersByUseCase
          providers={customProviders}
          onProvidersChange={setCustomProviders}
          routing={useCaseRouting}
          onRoutingChange={setUseCaseRouting}
        />

        {/* Provider-specific config */}
        {provider === "openai" && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center justify-between text-base">
                <div className="flex items-center gap-2">
                  <KeyRound className="h-5 w-5" />
                  Configure OpenAI
                </div>
                {openaiTestStatus === "valid" && (
                  <span className="flex items-center gap-1 text-sm text-green-600 font-medium">
                    <CheckCircle className="h-4 w-4" /> Connected
                  </span>
                )}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <label className="text-sm font-medium mb-1 block">API Key</label>
                <Input
                  type="password"
                  placeholder="sk-..."
                  value={form.openai_api_key}
                  onChange={(e) => setForm({ ...form, openai_api_key: e.target.value })}
                />
                <p className="text-xs text-slate-500 mt-1">
                  Your OpenAI API key. All AI features will use this key when OpenAI is selected.
                </p>
              </div>
              <div>
                <label className="text-sm font-medium mb-1 block">Base URL (optional)</label>
                <Input
                  type="text"
                  value={form.openai_base_url}
                  onChange={(e) => setForm({ ...form, openai_base_url: e.target.value })}
                />
                <p className="text-xs text-slate-500 mt-1">Default: https://api.openai.com/v1</p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50/80 px-4 py-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-medium">OpenAI prepaid credits</p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={billingQuery.isFetching}
                    onClick={async () => {
                      await fetch("/api/admin/openai/billing-status?refresh=1", { credentials: "include" });
                      void billingQuery.refetch();
                      toast({ title: "OpenAI billing refreshed" });
                    }}
                  >
                    {billingQuery.isFetching ? "Checking…" : "Check & notify"}
                  </Button>
                </div>
                {billingQuery.isLoading && (
                  <p className="text-xs text-muted-foreground">Loading billing status…</p>
                )}
                {billing && (
                  <>
                    <p className="text-sm">
                      Status:{" "}
                      <span
                        className={
                          billing.level === "ok"
                            ? "text-emerald-700 font-semibold"
                            : billing.level === "low"
                              ? "text-amber-800 font-semibold"
                              : billing.level === "depleted"
                                ? "text-red-700 font-semibold"
                                : "text-slate-600 font-semibold"
                        }
                      >
                        {billing.level === "ok"
                          ? "Healthy"
                          : billing.level === "low"
                            ? "Low"
                            : billing.level === "depleted"
                              ? "Depleted"
                              : "Unknown"}
                      </span>
                      {billing.availableUsd != null && (
                        <span className="text-muted-foreground">
                          {" "}
                          · ${billing.availableUsd.toFixed(2)} remaining
                        </span>
                      )}
                    </p>
                    {billing.detail && (
                      <p className="text-xs text-muted-foreground leading-relaxed">{billing.detail}</p>
                    )}
                    <p className="text-[11px] text-muted-foreground">
                      Admins get in-app alerts (and email when enabled) if prepaid balance is below your
                      threshold or content/image generation hits quota errors.
                    </p>
                  </>
                )}
              </div>
              <div>
                <label className="text-sm font-medium mb-1 block">Low balance alert (USD)</label>
                <Input
                  type="number"
                  min={0}
                  step={1}
                  value={form.openai_low_balance_usd}
                  onChange={(e) => setForm({ ...form, openai_low_balance_usd: e.target.value })}
                />
                <p className="text-xs text-slate-500 mt-1">
                  Notify all admins when prepaid OpenAI credits drop below this amount (default $25).
                </p>
              </div>
              <div>
                <label className="text-sm font-medium mb-1 block">Image Model</label>
                <select
                  className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm bg-white"
                  value={form.openai_image_model}
                  onChange={(e) => setForm({ ...form, openai_image_model: e.target.value })}
                >
                  {OPENAI_IMAGE_MODELS.map((m) => (
                    <option key={m.value} value={m.value}>{m.label}</option>
                  ))}
                </select>
                <p className="text-xs text-slate-500 mt-1">
                  The image model used for generating and editing images. GPT Image 2.6 Sunburst is recommended (gpt-image-1.5 was shut down by OpenAI).
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  onClick={handleTestOpenAI}
                  disabled={openaiTestStatus === "testing" || !form.openai_api_key.trim()}
                >
                  {openaiTestStatus === "testing" ? "Testing..." : "Test Connection"}
                </Button>
                {openaiTestStatus === "valid" && <CheckCircle className="h-5 w-5 text-green-500" />}
                {openaiTestStatus === "invalid" && <AlertCircle className="h-5 w-5 text-red-500" />}
              </div>
            </CardContent>
          </Card>
        )}

        {provider === "claude" && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center justify-between text-base">
                <div className="flex items-center gap-2">
                  <KeyRound className="h-5 w-5" />
                  Configure Anthropic Claude
                </div>
                {claudeTestStatus === "valid" && (
                  <span className="flex items-center gap-1 text-sm text-green-600 font-medium">
                    <CheckCircle className="h-4 w-4" /> Connected
                  </span>
                )}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="rounded-lg border border-amber-100 bg-amber-50/80 px-4 py-3 text-sm text-amber-900">
                Claude powers text (audits, content, agents). It does not generate images — keep OpenAI or Gemini keys
                for graphics, or route <span className="font-medium">Product &amp; graphics images</span> below.
              </div>
              <div>
                <label className="text-sm font-medium mb-1 block">API Key</label>
                <Input
                  type="password"
                  placeholder="sk-ant-..."
                  value={form.claude_api_key}
                  onChange={(e) => setForm({ ...form, claude_api_key: e.target.value })}
                />
                <p className="text-xs text-slate-500 mt-1">
                  Your Anthropic API key. Create one in the{" "}
                  <a
                    href="https://console.anthropic.com/settings/keys"
                    target="_blank"
                    rel="noreferrer"
                    className="text-orange-500 hover:underline"
                  >
                    Anthropic Console
                  </a>
                  .
                </p>
              </div>
              <div>
                <label className="text-sm font-medium mb-1 block">Chat model</label>
                <select
                  className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm bg-white"
                  value={form.claude_chat_model}
                  onChange={(e) => setForm({ ...form, claude_chat_model: e.target.value })}
                >
                  {CLAUDE_CHAT_MODELS.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
                <p className="text-xs text-slate-500 mt-1">
                  Model used for listing audits, content generation, and agents when Claude is selected.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  onClick={handleTestClaude}
                  disabled={claudeTestStatus === "testing" || !form.claude_api_key.trim()}
                >
                  {claudeTestStatus === "testing" ? "Testing..." : "Test Connection"}
                </Button>
                {claudeTestStatus === "valid" && <CheckCircle className="h-5 w-5 text-green-500" />}
                {claudeTestStatus === "invalid" && <AlertCircle className="h-5 w-5 text-red-500" />}
              </div>
            </CardContent>
          </Card>
        )}

        {provider === "gemini" && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center justify-between text-base">
                <div className="flex items-center gap-2">
                  <KeyRound className="h-5 w-5" />
                  Configure Google Gemini
                </div>
                {geminiTestStatus === "valid" && (
                  <span className="flex items-center gap-1 text-sm text-green-600 font-medium">
                    <CheckCircle className="h-4 w-4" /> Connected
                  </span>
                )}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <label className="text-sm font-medium mb-1 block">API Key</label>
                <Input
                  type="password"
                  placeholder="AIza..."
                  value={form.gemini_api_key}
                  onChange={(e) => setForm({ ...form, gemini_api_key: e.target.value })}
                />
                <p className="text-xs text-slate-500 mt-1">
                  Your Google Gemini API key. Get one at{" "}
                  <a href="https://aistudio.google.com/app/apikey" target="_blank" rel="noreferrer" className="text-orange-500 hover:underline">
                    Google AI Studio
                  </a>
                  . Used when Gemini is selected.
                </p>
              </div>
              <div>
                <label className="text-sm font-medium mb-1 block">Image Model</label>
                <select
                  className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm bg-white"
                  value={form.gemini_image_model}
                  onChange={(e) => setForm({ ...form, gemini_image_model: e.target.value })}
                >
                  {GEMINI_IMAGE_MODELS.map((m) => (
                    <option key={m.value} value={m.value}>{m.label}</option>
                  ))}
                </select>
                <p className="text-xs text-slate-500 mt-1">
                  The image model used for generating and editing images.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  onClick={handleTestGemini}
                  disabled={geminiTestStatus === "testing" || !form.gemini_api_key.trim()}
                >
                  {geminiTestStatus === "testing" ? "Testing..." : "Test Connection"}
                </Button>
                {geminiTestStatus === "valid" && <CheckCircle className="h-5 w-5 text-green-500" />}
                {geminiTestStatus === "invalid" && <AlertCircle className="h-5 w-5 text-red-500" />}
              </div>
            </CardContent>
          </Card>
        )}

        {provider === "replit" && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center justify-between text-base">
                <div className="flex items-center gap-2">
                  <Zap className="h-5 w-5" />
                  Replit AI
                </div>
                <span className="flex items-center gap-1 text-sm text-green-600 font-medium">
                  <CheckCircle className="h-4 w-4" /> Always Available
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-sm text-muted-foreground">
                Replit AI is powered by the Replit AI integration and is available without any API key.
                It uses GPT-5.4 for text generation and GPT-Image-1 for image generation.
              </p>
              <div>
                <label className="text-sm font-medium mb-1 block">Image Model</label>
                <select
                  className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm bg-white"
                  value={form.replit_image_model}
                  onChange={(e) => setForm({ ...form, replit_image_model: e.target.value })}
                >
                  {REPLIT_IMAGE_MODELS.map((m) => (
                    <option key={m.value} value={m.value}>{m.label}</option>
                  ))}
                </select>
                <p className="text-xs text-slate-500 mt-1">
                  The image model used by Replit AI for image generation.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  onClick={handleTestReplit}
                  disabled={replitTestStatus === "testing"}
                >
                  {replitTestStatus === "testing" ? "Testing..." : "Test Connection"}
                </Button>
                {replitTestStatus === "valid" && <CheckCircle className="h-5 w-5 text-green-500" />}
                {replitTestStatus === "invalid" && <AlertCircle className="h-5 w-5 text-red-500" />}
              </div>
            </CardContent>
          </Card>
        )}

        {/* Security notice */}
        <div className="flex items-start gap-3 rounded-lg border border-amber-100 bg-amber-50 px-4 py-3">
          <Shield className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-medium text-amber-900">Your data is secure</p>
            <p className="text-sm text-amber-800 mt-0.5">
              Your API keys are encrypted and never shared with third parties.
            </p>
          </div>
        </div>

        {/* Save buttons */}
        <div className="flex items-center gap-3">
          <Button onClick={() => save.mutate()} disabled={save.isPending}>
            <Save className="h-4 w-4 mr-2" />
            {save.isPending ? "Saving..." : "Save Changes"}
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              setForm({
                ai_provider: "openai",
                openai_api_key: "",
                openai_base_url: "https://api.openai.com/v1",
                openai_low_balance_usd: "25",
                gemini_api_key: "",
                claude_api_key: "",
                claude_chat_model: "claude-sonnet-4-20250514",
                openai_image_model: DEFAULT_OPENAI_IMAGE_MODEL,
                gemini_image_model: "gemini-2.5-flash-image",
                replit_image_model: DEFAULT_OPENAI_IMAGE_MODEL,
              });
              toast({ title: "Reset to defaults" });
            }}
          >
            Reset to Default
          </Button>
        </div>
      </div>
    </>
  );
}
