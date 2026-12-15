import { fetchJson } from "@/lib/api-fetch";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

export const BUSINESS_GOAL_TYPES = [
  "increase_revenue",
  "improve_profit",
  "reduce_ad_waste",
  "improve_conversion",
  "reduce_returns",
  "improve_inventory_health",
] as const;

export type BusinessGoalType = (typeof BUSINESS_GOAL_TYPES)[number];

export type BusinessProfile = {
  id: number;
  workspaceId: number;
  brandName: string;
  marketplace: string;
  region: string;
  storeIdentifier: string | null;
  businessModel: string | null;
  reportingCurrency: string;
  reportingPeriodStart: string | null;
  reportingPeriodEnd: string | null;
  asinSkuScope: { asins?: string[]; skus?: string[] };
  createdBy: string;
  createdAt: string;
  updatedAt: string;
};

export type BusinessGoal = {
  id: number;
  workspaceId: number;
  goalType: string;
  targetValue: number | null;
  targetPeriod: string | null;
  priority: number;
  status: string;
  notes: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
};

export type BusinessDocument = {
  id: number;
  workspaceId: number;
  uploadedBy: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  checksum: string;
  fileType: string;
  reportType: string;
  classificationConfidence: number | null;
  periodStart: string | null;
  periodEnd: string | null;
  status: string;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
};

export type BusinessMetricFact = {
  id: number;
  workspaceId: number;
  documentId: number;
  marketplace: string | null;
  asin: string | null;
  sku: string | null;
  metricName: string;
  metricValue: number;
  currency: string | null;
  metricDate: string | null;
  sourceRow: number | null;
  sourceSheet: string | null;
  createdAt: string;
};

export type BusinessQualityIssue = {
  id: number;
  documentId: number;
  workspaceId: number;
  sheetName: string | null;
  rowNumber: number | null;
  fieldName: string | null;
  issueType: string;
  details: string;
  resolutionStatus: string;
  createdAt: string;
};

export function goalTypeLabel(goalType: string): string {
  return goalType.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export async function fetchBusinessProfile(workspaceId: number) {
  return fetchJson<{ profile: BusinessProfile | null }>(
    `${basePath}/api/workspaces/${workspaceId}/business-profile`,
  );
}

export async function saveBusinessProfile(
  workspaceId: number,
  body: Partial<BusinessProfile> & {
    brandName: string;
    marketplace?: string;
    region?: string;
    reportingCurrency?: string;
    asinSkuScope?: { asins?: string[]; skus?: string[] };
  },
) {
  return fetchJson<{ profile: BusinessProfile }>(
    `${basePath}/api/workspaces/${workspaceId}/business-profile`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

export async function fetchBusinessGoals(workspaceId: number) {
  return fetchJson<{ goals: BusinessGoal[] }>(
    `${basePath}/api/workspaces/${workspaceId}/business-goals`,
  );
}

export async function createBusinessGoal(
  workspaceId: number,
  body: { goalType: BusinessGoalType; targetValue?: number | null; targetPeriod?: string | null; notes?: string },
) {
  return fetchJson<{ goal: BusinessGoal }>(
    `${basePath}/api/workspaces/${workspaceId}/business-goals`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

export async function fetchBusinessDocuments(workspaceId: number) {
  return fetchJson<{ documents: BusinessDocument[] }>(
    `${basePath}/api/workspaces/${workspaceId}/business-documents`,
  );
}

/** Authenticated inline preview/download URL for an uploaded Business Advisor file. */
export function businessDocumentContentUrl(documentId: number): string {
  return `${basePath}/api/business-documents/${documentId}/content`;
}

export async function uploadBusinessDocument(
  workspaceId: number,
  file: File,
) {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  const fileBase64 = btoa(binary);
  return fetchJson<{
    document: BusinessDocument;
    deduplicated: boolean;
    needsReprocess?: boolean;
  }>(
    `${basePath}/api/workspaces/${workspaceId}/business-documents`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fileName: file.name, fileBase64 }),
    },
  );
}

export async function processBusinessDocument(
  documentId: number,
  opts?: { wait?: boolean },
) {
  return fetchJson<{
    ok: boolean;
    documentId: number;
    status: string;
    document?: BusinessDocument | null;
  }>(
    `${basePath}/api/business-documents/${documentId}/process`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ wait: Boolean(opts?.wait) }),
    },
  );
}

export async function fetchBusinessAdvisorDocumentInsight(
  workspaceId: number,
  body: { documentId: number; chatId?: number; prompt?: string },
) {
  return fetchJson<{
    reply: string;
    mode: "llm" | "ack";
    document: BusinessDocument;
    assistantMessage: BusinessAdvisorChatMessage | null;
    workspaceId: number;
  }>(`${basePath}/api/workspaces/${workspaceId}/business-advisor/document-insight`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function confirmBusinessDocumentType(
  documentId: number,
  reportType: "amazon_advertising" | "amazon_business_sales",
) {
  return fetchJson<{ document: BusinessDocument | null }>(
    `${basePath}/api/business-documents/${documentId}/confirm-type`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reportType }),
    },
  );
}

export async function fetchBusinessMetrics(workspaceId: number, documentId?: number) {
  const qs = documentId ? `?documentId=${documentId}` : "";
  return fetchJson<{
    facts: BusinessMetricFact[];
    summary: { factCount: number; sumValue: number };
    qualityIssues: BusinessQualityIssue[];
  }>(`${basePath}/api/workspaces/${workspaceId}/business-metrics${qs}`);
}

export type BusinessAdvisorChat = {
  id: number;
  workspaceId: number;
  userId: string;
  title: string;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
};

export type BusinessAdvisorChatMessage = {
  id: number;
  workspaceId: number;
  chatId: number | null;
  userId: string;
  role: string;
  content: string;
  documentId: number | null;
  metadata: Record<string, unknown>;
  createdAt: string;
};

export async function fetchBusinessAdvisorChats(workspaceId: number) {
  return fetchJson<{ chats: BusinessAdvisorChat[]; workspaceId: number }>(
    `${basePath}/api/workspaces/${workspaceId}/business-advisor/chats`,
  );
}

export async function createBusinessAdvisorChat(
  workspaceId: number,
  body?: { title?: string },
) {
  return fetchJson<{ chat: BusinessAdvisorChat; workspaceId: number }>(
    `${basePath}/api/workspaces/${workspaceId}/business-advisor/chats`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    },
  );
}

export async function updateBusinessAdvisorChat(
  workspaceId: number,
  chatId: number,
  body: { title?: string; pinned?: boolean },
) {
  return fetchJson<{ chat: BusinessAdvisorChat; workspaceId: number }>(
    `${basePath}/api/workspaces/${workspaceId}/business-advisor/chats/${chatId}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

export async function deleteBusinessAdvisorChat(workspaceId: number, chatId: number) {
  return fetchJson<{ ok: boolean; workspaceId: number; chatId: number }>(
    `${basePath}/api/workspaces/${workspaceId}/business-advisor/chats/${chatId}`,
    { method: "DELETE" },
  );
}

export async function fetchBusinessAdvisorMessages(workspaceId: number, chatId: number) {
  return fetchJson<{
    messages: BusinessAdvisorChatMessage[];
    chat: BusinessAdvisorChat;
    workspaceId: number;
  }>(
    `${basePath}/api/workspaces/${workspaceId}/business-advisor/chats/${chatId}/messages`,
  );
}

export async function postBusinessAdvisorMessage(
  workspaceId: number,
  body: {
    chatId: number;
    content: string;
    role?: "user" | "assistant" | "system";
    documentId?: number | null;
    autoReply?: boolean;
    metadata?: Record<string, unknown>;
  },
) {
  return fetchJson<{
    message: BusinessAdvisorChatMessage;
    assistantMessage: BusinessAdvisorChatMessage | null;
    similar: Array<{
      id: number;
      messageId: number | null;
      documentId?: number | null;
      sourceType?: string;
      chunkText: string;
      distance: number;
    }>;
    chat: BusinessAdvisorChat | null;
    workspaceId: number;
  }>(`${basePath}/api/workspaces/${workspaceId}/business-advisor/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
