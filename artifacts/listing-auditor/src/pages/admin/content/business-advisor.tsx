import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { formatDistanceToNow } from "date-fns";
import {
  ArrowLeft,
  Download,
  FileSpreadsheet,
  Loader2,
  MessageSquare,
  RefreshCw,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { ResponsiveTable } from "@/components/responsive-table";
import { cn } from "@/lib/utils";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");
const PAGE_SIZE = 40;

type Overview = {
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
  workspaceName: string | null;
  accountOwnerId: string | null;
  uploadedBy: string;
  fileName: string;
  fileType: string;
  reportType: string;
  status: string;
  trainingEligible: boolean;
  fileSize: number;
  createdAt: string;
};

type AdminChat = {
  id: number;
  workspaceId: number;
  workspaceName: string | null;
  accountOwnerId: string | null;
  userId: string;
  title: string;
  pinned: boolean;
  trainingEligible: boolean;
  messageCount: number;
  updatedAt: string;
};

type Tab = "documents" | "chats";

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
  const [tab, setTab] = useState<Tab>("documents");
  const [page, setPage] = useState(0);
  const [trainingOnly, setTrainingOnly] = useState(false);
  const [selectedChatId, setSelectedChatId] = useState<number | null>(null);

  const overviewQuery = useQuery({
    queryKey: ["admin-ba-overview"],
    queryFn: () => fetchJson<Overview>(`${basePath}/api/admin/business-advisor/overview`),
  });

  const docsQuery = useQuery({
    queryKey: ["admin-ba-documents", page, trainingOnly],
    enabled: tab === "documents",
    queryFn: () =>
      fetchJson<{ documents: AdminDocument[]; total: number }>(
        `${basePath}/api/admin/business-advisor/documents?limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}${trainingOnly ? "&trainingOnly=1" : ""}`,
      ),
  });

  const chatsQuery = useQuery({
    queryKey: ["admin-ba-chats", page, trainingOnly],
    enabled: tab === "chats",
    queryFn: () =>
      fetchJson<{ chats: AdminChat[]; total: number }>(
        `${basePath}/api/admin/business-advisor/chats?limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}${trainingOnly ? "&trainingOnly=1" : ""}`,
      ),
  });

  const chatMessagesQuery = useQuery({
    queryKey: ["admin-ba-chat-messages", selectedChatId],
    enabled: selectedChatId != null,
    queryFn: () =>
      fetchJson<{
        chat: AdminChat;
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
      void qc.invalidateQueries({ queryKey: ["admin-ba-documents"] });
      void qc.invalidateQueries({ queryKey: ["admin-ba-overview"] });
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
      void qc.invalidateQueries({ queryKey: ["admin-ba-chats"] });
      void qc.invalidateQueries({ queryKey: ["admin-ba-overview"] });
      toast({ title: "Chat training flag updated" });
    },
    onError: (err) =>
      toast({
        title: "Update failed",
        description: err instanceof Error ? err.message : "Try again",
        variant: "destructive",
      }),
  });

  const total = tab === "documents" ? (docsQuery.data?.total ?? 0) : (chatsQuery.data?.total ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const overviewCards = useMemo(() => {
    const o = overviewQuery.data;
    if (!o) return [];
    return [
      { label: "Documents", value: o.documents, sub: `${o.documentsTrainingEligible} for training` },
      { label: "Chats", value: o.chats, sub: `${o.chatsTrainingEligible} for training` },
      { label: "Messages", value: o.messages, sub: "all workspaces" },
      { label: "Metric facts", value: o.metricFacts, sub: "extracted KPIs" },
    ];
  }, [overviewQuery.data]);

  function exportCorpus(kind: "all" | "documents" | "messages", trainingOnlyExport: boolean) {
    const qs = new URLSearchParams({ kind });
    if (!trainingOnlyExport) qs.set("includeAll", "1");
    window.open(`${basePath}/api/admin/business-advisor/export?${qs}`, "_blank");
  }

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
            Cross-workspace uploads and chats for review and AI training export (JSONL).
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void overviewQuery.refetch();
              void qc.invalidateQueries({ queryKey: ["admin-ba-documents"] });
              void qc.invalidateQueries({ queryKey: ["admin-ba-chats"] });
            }}
          >
            <RefreshCw className="w-4 h-4 mr-1.5" />
            Refresh
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => exportCorpus("all", true)}
          >
            <Download className="w-4 h-4 mr-1.5" />
            Export training JSONL
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => exportCorpus("all", false)}
          >
            Export all JSONL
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

      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant={tab === "documents" ? "default" : "outline"}
          className={tab === "documents" ? "bg-orange-500 hover:bg-orange-600" : ""}
          onClick={() => {
            setTab("documents");
            setPage(0);
            setSelectedChatId(null);
          }}
        >
          <FileSpreadsheet className="w-4 h-4 mr-1.5" />
          Uploads
        </Button>
        <Button
          size="sm"
          variant={tab === "chats" ? "default" : "outline"}
          className={tab === "chats" ? "bg-orange-500 hover:bg-orange-600" : ""}
          onClick={() => {
            setTab("chats");
            setPage(0);
          }}
        >
          <MessageSquare className="w-4 h-4 mr-1.5" />
          Chats
        </Button>
        <label className="ml-2 flex items-center gap-2 text-sm text-slate-600">
          <input
            type="checkbox"
            checked={trainingOnly}
            onChange={(e) => {
              setTrainingOnly(e.target.checked);
              setPage(0);
            }}
          />
          Training-eligible only
        </label>
      </div>

      {tab === "documents" ? (
        <Card className="border-0 shadow-sm">
          <ResponsiveTable minWidth="56rem">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50">
                  <th className="text-left px-4 py-3 text-xs font-medium text-slate-500 uppercase">ID</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-slate-500 uppercase">File</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-slate-500 uppercase">Workspace</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-slate-500 uppercase">Type</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-slate-500 uppercase">Status</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-slate-500 uppercase">Training</th>
                  <th className="text-right px-4 py-3 text-xs font-medium text-slate-500 uppercase">Actions</th>
                </tr>
              </thead>
              <tbody>
                {docsQuery.isLoading ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-400">
                      <Loader2 className="w-4 h-4 animate-spin inline mr-2" />
                      Loading uploads…
                    </td>
                  </tr>
                ) : (docsQuery.data?.documents ?? []).length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-400">
                      No documents yet.
                    </td>
                  </tr>
                ) : (
                  (docsQuery.data?.documents ?? []).map((doc) => (
                    <tr key={doc.id} className="border-b border-slate-50 hover:bg-orange-50/30">
                      <td className="px-4 py-3 text-xs text-slate-400">{doc.id}</td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-800 max-w-[220px] truncate">{doc.fileName}</div>
                        <div className="text-[11px] text-slate-400">
                          by {doc.uploadedBy.slice(0, 18)}
                          {doc.uploadedBy.length > 18 ? "…" : ""}
                          {" · "}
                          {formatDistanceToNow(new Date(doc.createdAt), { addSuffix: true })}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        <div>{doc.workspaceName ?? `WS ${doc.workspaceId}`}</div>
                        <div className="text-slate-400">#{doc.workspaceId}</div>
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <Badge variant="secondary" className="font-normal">{doc.reportType}</Badge>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">{doc.status}</td>
                      <td className="px-4 py-3">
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
                      </td>
                      <td className="px-4 py-3 text-right">
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-8"
                          onClick={() => {
                            window.open(
                              `${basePath}/api/admin/business-advisor/documents/${doc.id}/download`,
                              "_blank",
                            );
                          }}
                        >
                          <Download className="w-3.5 h-3.5 mr-1" />
                          File
                        </Button>
                        {doc.accountOwnerId ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-8"
                            onClick={() => nav(`/admin/customers/${doc.accountOwnerId}`)}
                          >
                            Customer
                          </Button>
                        ) : null}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </ResponsiveTable>
        </Card>
      ) : (
        <div className="grid lg:grid-cols-5 gap-4">
          <Card className="border-0 shadow-sm lg:col-span-3">
            <ResponsiveTable minWidth="40rem">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-100 bg-slate-50">
                    <th className="text-left px-4 py-3 text-xs font-medium text-slate-500 uppercase">Chat</th>
                    <th className="text-left px-4 py-3 text-xs font-medium text-slate-500 uppercase">Workspace</th>
                    <th className="text-left px-4 py-3 text-xs font-medium text-slate-500 uppercase">Msgs</th>
                    <th className="text-left px-4 py-3 text-xs font-medium text-slate-500 uppercase">Training</th>
                  </tr>
                </thead>
                <tbody>
                  {chatsQuery.isLoading ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-8 text-center text-slate-400">
                        <Loader2 className="w-4 h-4 animate-spin inline mr-2" />
                        Loading chats…
                      </td>
                    </tr>
                  ) : (chatsQuery.data?.chats ?? []).length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-8 text-center text-slate-400">
                        No chats yet.
                      </td>
                    </tr>
                  ) : (
                    (chatsQuery.data?.chats ?? []).map((chat) => (
                      <tr
                        key={chat.id}
                        className={cn(
                          "border-b border-slate-50 hover:bg-orange-50/30 cursor-pointer",
                          selectedChatId === chat.id && "bg-orange-50/60",
                        )}
                        onClick={() => setSelectedChatId(chat.id)}
                      >
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-800 max-w-[220px] truncate">
                            {chat.title}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            #{chat.id}
                            {" · "}
                            {formatDistanceToNow(new Date(chat.updatedAt), { addSuffix: true })}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600">
                          {chat.workspaceName ?? `WS ${chat.workspaceId}`}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600">{chat.messageCount}</td>
                        <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            className={cn(
                              "text-xs px-2 py-1 rounded-full border",
                              chat.trainingEligible
                                ? "bg-orange-50 border-orange-200 text-orange-700"
                                : "bg-slate-50 border-slate-200 text-slate-500",
                            )}
                            disabled={toggleChat.isPending}
                            onClick={() =>
                              toggleChat.mutate({
                                id: chat.id,
                                trainingEligible: !chat.trainingEligible,
                              })
                            }
                          >
                            {chat.trainingEligible ? "Eligible" : "Mark for training"}
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </ResponsiveTable>
          </Card>

          <Card className="border-0 shadow-sm lg:col-span-2">
            <CardContent className="p-4 space-y-3 max-h-[32rem] overflow-y-auto">
              {selectedChatId == null ? (
                <p className="text-sm text-slate-400">Select a chat to preview messages.</p>
              ) : chatMessagesQuery.isLoading ? (
                <div className="flex items-center gap-2 text-sm text-slate-500">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Loading messages…
                </div>
              ) : (
                (chatMessagesQuery.data?.messages ?? []).map((m) => (
                  <div
                    key={m.id}
                    className={cn(
                      "rounded-xl px-3 py-2 text-sm whitespace-pre-wrap",
                      m.role === "user"
                        ? "bg-orange-500 text-white ml-6"
                        : "bg-slate-100 text-slate-800 mr-6",
                    )}
                  >
                    <div className="text-[10px] opacity-70 mb-1 uppercase">{m.role}</div>
                    {m.content}
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </div>
      )}

      <div className="flex items-center justify-between text-sm text-slate-500">
        <span>
          Page {page + 1} of {totalPages} · {total} total
        </span>
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={page <= 0}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
          >
            Previous
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={page + 1 >= totalPages}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </Button>
        </div>
      </div>
    </div>
  );
}
