import { ApiFetchError, fetchJson } from "@/lib/api-fetch";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");
const STORAGE_KEY = "walmart-guest-session";

export type WalmartGuestSession = {
  auditId: number;
  guestToken: string;
};

export function readWalmartGuestSession(): WalmartGuestSession | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as WalmartGuestSession;
    if (!parsed?.auditId || !parsed?.guestToken) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeWalmartGuestSession(session: WalmartGuestSession): void {
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(session));
}

export function clearWalmartGuestSession(): void {
  sessionStorage.removeItem(STORAGE_KEY);
}

function guestHeaders(token: string, json = true): HeadersInit {
  return {
    ...(json ? { "Content-Type": "application/json" } : {}),
    "X-Walmart-Guest-Token": token,
  };
}

export async function createWalmartGuestDraft(body: Record<string, unknown>): Promise<
  { id: number; guestToken: string }
> {
  const audit = await fetchJson<{ id: number; guestToken: string }>(
    `${basePath}/api/public/walmart/draft`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  writeWalmartGuestSession({ auditId: audit.id, guestToken: audit.guestToken });
  return audit;
}

export async function patchWalmartGuestResearch(
  auditId: number,
  guestToken: string,
  payload: unknown,
): Promise<unknown> {
  return fetchJson(`${basePath}/api/public/walmart/${auditId}/reference-research`, {
    method: "PATCH",
    headers: guestHeaders(guestToken),
    body: JSON.stringify(payload),
  });
}

export async function generateWalmartGuestContent(
  auditId: number,
  guestToken: string,
  contentMarketplaceIds: number[],
) {
  return fetchJson<{
    title: string;
    bulletPoints: string[];
    keywords: string[];
    htmlDescription: string;
    contentMarketplaceId?: number;
    contentVariants?: unknown[];
    batchResults?: Array<{ contentMarketplaceId: number; ok: boolean; error?: string }>;
  }>(`${basePath}/api/public/walmart/${auditId}/generate-content`, {
    method: "POST",
    headers: guestHeaders(guestToken),
    body: JSON.stringify({
      contentMarketplaceIds,
      contentMarketplaceSlug: "walmart",
    }),
  });
}

export async function startWalmartGuestGraphics(opts: {
  auditId: number;
  guestToken: string;
  name: string;
  productName: string;
  category: string;
  sourceImageUrls: string[];
  imageTypes: string[];
  typeConfigs?: Record<string, unknown>;
}) {
  return fetchJson<{
    id: number;
    status: string;
    generatedCount?: number;
    lifestyleCount?: number;
    featureCount?: number;
    imageRecords?: Array<{ id?: string; currentUrl?: string; type?: string; index?: number }>;
  }>(`${basePath}/api/public/walmart/${opts.auditId}/graphics`, {
    method: "POST",
    headers: guestHeaders(opts.guestToken),
    body: JSON.stringify({
      name: opts.name,
      productName: opts.productName,
      category: opts.category,
      sourceImageUrls: opts.sourceImageUrls,
      imageTypes: opts.imageTypes,
      typeConfigs: opts.typeConfigs,
    }),
  });
}

export async function pollWalmartGuestGraphics(projectId: number, guestToken: string) {
  return fetchJson<{
    id: number;
    status: string;
    generatedCount: number;
    lifestyleCount: number;
    featureCount: number;
    errorMessage?: string | null;
    imageRecords?: Array<{ id?: string; currentUrl?: string; type?: string; index?: number; imageType?: string }>;
  }>(`${basePath}/api/public/walmart/graphics/${projectId}`, {
    headers: guestHeaders(guestToken, false),
  });
}

export async function downloadWalmartGuestExport(opts: {
  auditId: number;
  guestToken: string;
  format: "csv" | "excel";
  marketplace?: string;
}): Promise<void> {
  const params = new URLSearchParams({
    guestToken: opts.guestToken,
    marketplace: opts.marketplace ?? "US",
  });
  const url = `${basePath}/api/public/walmart/${opts.auditId}/export/${opts.format}?${params}`;
  const res = await fetch(url);
  if (!res.ok) {
    const err = await res.json().catch(() => ({})) as { error?: string };
    throw new ApiFetchError(err.error ?? `Export failed (${res.status})`, res.status);
  }
  const blob = await res.blob();
  const disposition = res.headers.get("Content-Disposition") ?? "";
  const match = disposition.match(/filename="([^"]+)"/);
  const filename = match?.[1] ?? `walmart-listing.${opts.format === "csv" ? "csv" : "xlsx"}`;
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(objectUrl);
}

export function walmartGuestExportPreviewUrl(
  auditId: number,
  guestToken: string,
  marketplace = "US",
): string {
  const params = new URLSearchParams({ guestToken, marketplace });
  return `${basePath}/api/public/walmart/${auditId}/export/preview?${params}`;
}
