import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { formatDistanceToNow } from "date-fns";
import {
  ArrowLeft,
  Building2,
  ChevronDown,
  ChevronRight,
  Download,
  FolderOpen,
  Loader2,
  MessageSquare,
  RefreshCw,
  Search,
  User,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

type Overview = {
  accounts: number;
  documents: number;
  documentsTrainingEligible: number;
  chats: number;
  chatsTrainingEligible: number;
  messages: number;
  metricFacts: number;
};

type AdminDocument = {
  id: number;
  workspaceId: number;
  fileName: string;
  reportType: string;
  status: string;
  trainingEligible: boolean;
  uploadedBy: string;
  createdAt: string;
};

type AdminChat = {
  id: number;
  workspaceId: number;
  title: string;
  pinned: boolean;
  trainingEligible: boolean;
  messageCount: number;
  updatedAt: string;
};

type WorkspaceBucket = {
  workspaceId: number;
  workspaceName: string;
  isDefault: boolean;
  documentCount: number;
  chatCount: number;
  documents: AdminDocument[];
  chats: AdminChat[];
};

type AccountBucket = {
  accountOwnerId: string;
  customerName: string | null;
  customerEmail: string | null;
  companyName: string | null;
  workspaceCount: number;
  documentCount: number;
  chatCount: number;
  workspaces: WorkspaceBucket[];
};

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "include", ...init });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { error?: string }).error || res.statusText);
  }
  return res.json() as Promise<T>;
}

export default function AdminBusinessAdvisorData() {
  const [, nav] = useLocation();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [trainingOnly, setTrainingOnly] = useState(false);
  const [expandedAccounts, setExpandedAccounts] = useState<Record<string, boolean>>({});
  const [expandedWorkspaces, setExpandedWorkspaces] = useState<Record<string, boolean>>({});
  const [workspaceTab, setWorkspaceTab] = useState<Record<string, "uploads" | "chats">>({});
  const [selectedChatId, setSelectedChatId] = useState<number | null>(null);

  const overviewQuery = useQuery({
    queryKey: ["admin-ba-overview"],
    queryFn: () => fetchJson<Overview>(`${basePath}/api/admin/business-advisor/overview`),
  });

  const finetunePreviewQuery = useQuery({
    queryKey: ["admin-ba-finetune-preview"],
    queryFn: () =>
      fetchJson<{
        eligibleChats: number;
        exampleCount: number;
        skippedCount: number;
      }>(`${basePath}/api/admin/business-advisor/finetune-preview`),
  });

  const accountsQuery = useQuery({
    queryKey: ["admin-ba-accounts", trainingOnly, search],
    queryFn: () => {
      const qs = new URLSearchParams();
      if (trainingOnly) qs.set("trainingOnly", "1");
      if (search.trim()) qs.set("q", search.trim());
      return fetchJson<{ accounts: AccountBucket[]; totalAccounts: number }>(
        `${basePath}/api/admin/business-advisor/accounts?${qs}`,
      );
    },
  });

  const chatMessagesQuery = useQuery({
    queryKey: ["admin-ba-chat-messages", selectedChatId],
    enabled: selectedChatId != null,
    queryFn: () =>
      fetchJson<{
        messages: Array<{ id: number; role: string; content: string; createdAt: string }>;
      }>(`${basePath}/api/admin/business-advisor/chats/${selectedChatId}/messages`),
  });

  const toggleDoc = useMutation({
    mutationFn: ({ id, trainingEligible }: { id: number; trainingEligible: boolean }) =>
      fetchJson(`${basePath}/api/admin/business-advisor/documents/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ trainingEligible }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["admin-ba-accounts"] });
      void qc.invalidateQueries({ queryKey: ["admin-ba-overview"] });
      void qc.invalidateQueries({ queryKey: ["admin-ba-finetune-preview"] });
      toast({ title: "Document training flag updated" });
    },
    onError: (err) =>
      toast({
        title: "Update failed",
        description: err instanceof Error ? err.message : "Try again",
        variant: "destructive",
      }),
  });

  const toggleChat = useMutation({
    mutationFn: ({ id, trainingEligible }: { id: number; trainingEligible: boolean }) =>
      fetchJson(`${basePath}/api/admin/business-advisor/chats/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ trainingEligible }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["admin-ba-accounts"] });
      void qc.invalidateQueries({ queryKey: ["admin-ba-overview"] });
      void qc.invalidateQueries({ queryKey: ["admin-ba-finetune-preview"] });
      toast({ title: "Chat training flag updated" });
    },
    onError: (err) =>
      toast({
        title: "Update failed",
        description: err instanceof Error ? err.message : "Try again",
        variant: "destructive",
      }),
  });

  const overviewCards = useMemo(() => {
    const o = overviewQuery.data;
    if (!o) return [];
    return [
      { label: "Accounts", value: o.accounts, sub: "with BA activity" },
      { label: "Documents", value: o.documents, sub: `${o.documentsTrainingEligible} for training` },
      { label: "Chats", value: o.chats, sub: `${o.chatsTrainingEligible} for training` },
      { label: "Messages", value: o.messages, sub: `${o.metricFacts} metric facts` },
    ];
  }, [overviewQuery.data]);

  function exportCorpus(kind: "all" | "documents" | "messages", trainingOnlyExport: boolean) {
    const qs = new URLSearchParams({ kind });
    if (!trainingOnlyExport) qs.set("includeAll", "1");
    window.open(`${basePath}/api/admin/business-advisor/export?${qs}`, "_blank");
  }

  async function exportFineTuneJsonl() {
    const ready = finetunePreviewQuery.data?.exampleCount ?? 0;
    if (ready < 1) {
      toast({
        title: "No fine-tune examples yet",
        description: "Mark chats as training-eligible first. Need usable user→assistant replies.",
        variant: "destructive",
      });
      return;
    }
    const res = await fetch(`${basePath}/api/admin/business-advisor/finetune-export`, {
      credentials: "include",
    });
    if (!res.ok) {
      toast({
        title: "Fine-tune export failed",
        description: "Try again after marking eligible chats.",
        variant: "destructive",
      });
      return;
    }
    const blob = await res.blob();
    const disposition = res.headers.get("Content-Disposition") || "";
    const match = /filename="([^"]+)"/.exec(disposition);
    const filename = match?.[1] || "business-advisor-finetune.jsonl";
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function toggleAccount(id: string) {
    setExpandedAccounts((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  function toggleWorkspace(key: string) {
    setExpandedWorkspaces((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  const accounts = accountsQuery.data?.accounts ?? [];

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2">
        <Button
          variant="ghost"
          size="sm"
          className="text-slate-500 -ml-2"
          onClick={() => nav("/admin/dashboard")}
        >
          <ArrowLeft className="w-4 h-4 mr-1" />
          Back to Admin Dashboard
        </Button>
      </div>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Business Advisor Data</h1>
          <p className="text-slate-500 text-sm mt-1">
            Account-wise view (customer → workspaces) for review, training labels, and OpenAI fine-tune JSONL export.
            Mark good chats as Eligible, then export fine-tune JSONL (cleaned user→assistant examples).
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void overviewQuery.refetch();
              void accountsQuery.refetch();
              void finetunePreviewQuery.refetch();
            }}
          >
            <RefreshCw className="w-4 h-4 mr-1.5" />
            Refresh
          </Button>
          <Button variant="outline" size="sm" onClick={() => exportCorpus("all", true)}>
            <Download className="w-4 h-4 mr-1.5" />
            Export training JSONL
          </Button>
          <Button variant="secondary" size="sm" onClick={() => exportCorpus("all", false)}>
            Export all JSONL
          </Button>
          <Button size="sm" onClick={exportFineTuneJsonl}>
            <Download className="w-4 h-4 mr-1.5" />
            Export fine-tune JSONL
            {finetunePreviewQuery.data
              ? ` (${finetunePreviewQuery.data.exampleCount})`
              : ""}
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {overviewQuery.isLoading
          ? Array.from({ length: 4 }).map((_, i) => (
            <Card key={i} className="border-0 shadow-sm">
              <CardContent className="p-4">
                <div className="h-4 w-20 bg-slate-100 rounded animate-pulse mb-2" />
                <div className="h-7 w-12 bg-slate-100 rounded animate-pulse" />
              </CardContent>
            </Card>
          ))
          : overviewCards.map((c) => (
            <Card key={c.label} className="border-0 shadow-sm">
              <CardContent className="p-4">
                <div className="text-xs text-slate-500 uppercase tracking-wide">{c.label}</div>
                <div className="text-2xl font-semibold text-slate-900 mt-1">{c.value}</div>
                <div className="text-xs text-slate-400 mt-0.5">{c.sub}</div>
              </CardContent>
            </Card>
          ))}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[14rem] max-w-md">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search customer name, email, company, workspace…"
            className="pl-9"
          />
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          <input
            type="checkbox"
            checked={trainingOnly}
            onChange={(e) => setTrainingOnly(e.target.checked)}
          />
          Training-eligible only
        </label>
      </div>

      {accountsQuery.isLoading ? (
        <div className="flex items-center gap-2 text-sm text-slate-500 py-8 justify-center">
          <Loader2 className="w-4 h-4 animate-spin" />
          Loading accounts…
        </div>
      ) : accounts.length === 0 ? (
        <Card className="border-0 shadow-sm">
          <CardContent className="p-8 text-center text-slate-400 text-sm">
            No Business Advisor accounts match this filter.
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {accounts.map((account) => {
            const open = Boolean(expandedAccounts[account.accountOwnerId]);
            const displayName =
              account.customerName
              || account.customerEmail
              || account.accountOwnerId;
            return (
              <Card key={account.accountOwnerId} className="border border-slate-200/80 shadow-sm overflow-hidden">
                <button
                  type="button"
                  className="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-slate-50/80"
                  onClick={() => toggleAccount(account.accountOwnerId)}
                >
                  {open ? (
                    <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                  )}
                  <div className="w-9 h-9 rounded-full bg-orange-50 text-orange-600 flex items-center justify-center shrink-0">
                    <User className="w-4 h-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-slate-900 truncate">{displayName}</div>
                    <div className="text-xs text-slate-500 truncate">
                      {[account.customerEmail, account.companyName]
                        .filter(Boolean)
                        .join(" · ") || account.accountOwnerId}
                    </div>
                  </div>
                  <div className="hidden sm:flex items-center gap-2 shrink-0">
                    <Badge variant="secondary" className="font-normal">
                      <Building2 className="w-3 h-3 mr-1" />
                      {account.workspaceCount} workspace{account.workspaceCount === 1 ? "" : "s"}
                    </Badge>
                    <Badge variant="secondary" className="font-normal">
                      {account.documentCount} uploads
                    </Badge>
                    <Badge variant="secondary" className="font-normal">
                      {account.chatCount} chats
                    </Badge>
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="shrink-0"
                    onClick={(e) => {
                      e.stopPropagation();
                      nav(`/admin/customers/${account.accountOwnerId}`);
                    }}
                  >
                    Customer
                  </Button>
                </button>

                {open ? (
                  <div className="border-t border-slate-100 bg-slate-50/40 px-3 py-3 space-y-2">
                    {account.workspaces.map((ws) => {
                      const wsKey = `${account.accountOwnerId}:${ws.workspaceId}`;
                      const wsOpen = Boolean(expandedWorkspaces[wsKey]);
                      const tab = workspaceTab[wsKey] ?? "uploads";
                      return (
                        <div
                          key={ws.workspaceId}
                          className="rounded-xl border border-slate-200 bg-white overflow-hidden"
                        >
                          <button
                            type="button"
                            className="w-full flex items-center gap-2 px-3 py-2.5 text-left hover:bg-slate-50"
                            onClick={() => toggleWorkspace(wsKey)}
                          >
                            {wsOpen ? (
                              <ChevronDown className="w-4 h-4 text-slate-400" />
                            ) : (
                              <ChevronRight className="w-4 h-4 text-slate-400" />
                            )}
                            <FolderOpen className="w-4 h-4 text-orange-500" />
                            <span className="font-medium text-slate-800 text-sm">
                              {ws.workspaceName}
                            </span>
                            {ws.isDefault ? (
                              <Badge className="bg-orange-100 text-orange-700 hover:bg-orange-100 text-[10px]">
                                Default
                              </Badge>
                            ) : null}
                            <span className="text-xs text-slate-400 ml-auto">
                              #{ws.workspaceId} · {ws.documentCount} uploads · {ws.chatCount} chats
                            </span>
                          </button>

                          {wsOpen ? (
                            <div className="border-t border-slate-100 px-3 py-3 space-y-3">
                              <div className="flex gap-2">
                                <Button
                                  size="sm"
                                  variant={tab === "uploads" ? "default" : "outline"}
                                  className={cn(
                                    "h-8",
                                    tab === "uploads" && "bg-orange-500 hover:bg-orange-600",
                                  )}
                                  onClick={() =>
                                    setWorkspaceTab((p) => ({ ...p, [wsKey]: "uploads" }))
                                  }
                                >
                                  Uploads ({ws.documents.length})
                                </Button>
                                <Button
                                  size="sm"
                                  variant={tab === "chats" ? "default" : "outline"}
                                  className={cn(
                                    "h-8",
                                    tab === "chats" && "bg-orange-500 hover:bg-orange-600",
                                  )}
                                  onClick={() =>
                                    setWorkspaceTab((p) => ({ ...p, [wsKey]: "chats" }))
                                  }
                                >
                                  <MessageSquare className="w-3.5 h-3.5 mr-1" />
                                  Chats ({ws.chats.length})
                                </Button>
                              </div>

                              {tab === "uploads" ? (
                                ws.documents.length === 0 ? (
                                  <p className="text-xs text-slate-400 py-2">No uploads in this workspace.</p>
                                ) : (
                                  <div className="space-y-2">
                                    {ws.documents.map((doc) => (
                                      <div
                                        key={doc.id}
                                        className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-100 px-3 py-2 text-sm"
                                      >
                                        <div className="min-w-0 flex-1">
                                          <div className="font-medium text-slate-800 truncate">
                                            {doc.fileName}
                                          </div>
                                          <div className="text-[11px] text-slate-400">
                                            #{doc.id} · {doc.reportType} · {doc.status} ·{" "}
                                            {formatDistanceToNow(new Date(doc.createdAt), {
                                              addSuffix: true,
                                            })}
                                          </div>
                                        </div>
                                        <button
                                          type="button"
                                          className={cn(
                                            "text-xs px-2 py-1 rounded-full border",
                                            doc.trainingEligible
                                              ? "bg-orange-50 border-orange-200 text-orange-700"
                                              : "bg-slate-50 border-slate-200 text-slate-500",
                                          )}
                                          disabled={toggleDoc.isPending}
                                          onClick={() =>
                                            toggleDoc.mutate({
                                              id: doc.id,
                                              trainingEligible: !doc.trainingEligible,
                                            })
                                          }
                                        >
                                          {doc.trainingEligible ? "Eligible" : "Mark for training"}
                                        </button>
                                        <Button
                                          size="sm"
                                          variant="ghost"
                                          className="h-8"
                                          onClick={() =>
                                            window.open(
                                              `${basePath}/api/admin/business-advisor/documents/${doc.id}/download`,
                                              "_blank",
                                            )
                                          }
                                        >
                                          <Download className="w-3.5 h-3.5 mr-1" />
                                          File
                                        </Button>
                                      </div>
                                    ))}
                                  </div>
                                )
                              ) : (
                                <div className="grid lg:grid-cols-5 gap-3">
                                  <div className="lg:col-span-3 space-y-2">
                                    {ws.chats.length === 0 ? (
                                      <p className="text-xs text-slate-400 py-2">No chats in this workspace.</p>
                                    ) : (
                                      ws.chats.map((chat) => (
                                        <div
                                          key={chat.id}
                                          className={cn(
                                            "flex flex-wrap items-center gap-2 rounded-lg border border-slate-100 px-3 py-2 text-sm cursor-pointer",
                                            selectedChatId === chat.id && "bg-orange-50/70 border-orange-200",
                                          )}
                                          onClick={() => setSelectedChatId(chat.id)}
                                        >
                                          <div className="min-w-0 flex-1">
                                            <div className="font-medium text-slate-800 truncate">
                                              {chat.title}
                                            </div>
                                            <div className="text-[11px] text-slate-400">
                                              #{chat.id} · {chat.messageCount} msgs ·{" "}
                                              {formatDistanceToNow(new Date(chat.updatedAt), {
                                                addSuffix: true,
                                              })}
                                            </div>
                                          </div>
                                          <button
                                            type="button"
                                            className={cn(
                                              "text-xs px-2 py-1 rounded-full border",
                                              chat.trainingEligible
                                                ? "bg-orange-50 border-orange-200 text-orange-700"
                                                : "bg-slate-50 border-slate-200 text-slate-500",
                                            )}
                                            disabled={toggleChat.isPending}
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              toggleChat.mutate({
                                                id: chat.id,
                                                trainingEligible: !chat.trainingEligible,
                                              });
                                            }}
                                          >
                                            {chat.trainingEligible ? "Eligible" : "Mark for training"}
                                          </button>
                                        </div>
                                      ))
                                    )}
                                  </div>
                                  <div className="lg:col-span-2 rounded-lg border border-slate-100 bg-slate-50/50 p-3 max-h-72 overflow-y-auto space-y-2">
                                    {selectedChatId == null ? (
                                      <p className="text-xs text-slate-400">Select a chat to preview.</p>
                                    ) : chatMessagesQuery.isLoading ? (
                                      <div className="flex items-center gap-2 text-xs text-slate-500">
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                        Loading…
                                      </div>
                                    ) : (
                                      (chatMessagesQuery.data?.messages ?? []).map((m) => (
                                        <div
                                          key={m.id}
                                          className={cn(
                                            "rounded-lg px-2.5 py-1.5 text-xs whitespace-pre-wrap",
                                            m.role === "user"
                                              ? "bg-orange-500 text-white ml-4"
                                              : "bg-white text-slate-800 mr-4 border border-slate-100",
                                          )}
                                        >
                                          {m.content}
                                        </div>
                                      ))
                                    )}
                                  </div>
                                </div>
                              )}
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
