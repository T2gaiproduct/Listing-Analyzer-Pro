import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BarChart3,
  FileSpreadsheet,
  ImageIcon,
  Loader2,
  Paperclip,
  Plus,
  Send,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useToast } from "@/hooks/use-toast";
import { useWorkspace } from "@/hooks/use-workspace";
import { ApiFetchError } from "@/lib/api-fetch";
import { cn } from "@/lib/utils";
import {
  confirmBusinessDocumentType,
  fetchBusinessAdvisorMessages,
  fetchBusinessDocuments,
  fetchBusinessMetrics,
  postBusinessAdvisorMessage,
  processBusinessDocument,
  uploadBusinessDocument,
  type BusinessAdvisorChatMessage,
  type BusinessDocument,
} from "@/lib/business-advisor-api";

const FILE_ACCEPT =
  ".csv,.xlsx,.xls,.pdf,.jpg,.jpeg,.png,.gif,.webp,.bmp,image/*,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel";

type ChatRole = "user" | "assistant";

type ChatMessage = {
  id: string;
  role: ChatRole;
  content: string;
  documentId?: number;
  needsConfirm?: boolean;
  createdAt: number;
  persistedId?: number;
};

type PendingFile = {
  id: string;
  file: File;
  previewUrl?: string;
};

const WELCOME: ChatMessage = {
  id: "welcome",
  role: "assistant",
  content:
    "Hi — drop Amazon ads or sales reports (Excel/CSV), or attach images for context. Ask anything about your business performance. Chats stay inside this workspace only.",
  createdAt: 0,
};

function isImageFile(file: File): boolean {
  return file.type.startsWith("image/") || /\.(jpe?g|png|gif|webp|bmp)$/i.test(file.name);
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function fromPersisted(row: BusinessAdvisorChatMessage): ChatMessage {
  const meta = row.metadata ?? {};
  return {
    id: `db-${row.id}`,
    persistedId: row.id,
    role: row.role === "user" ? "user" : "assistant",
    content: row.content,
    documentId: row.documentId ?? undefined,
    needsConfirm: Boolean(meta.needsConfirm),
    createdAt: new Date(row.createdAt).getTime(),
  };
}

function assistantReplyForDocument(doc: BusinessDocument, deduplicated: boolean): {
  content: string;
  needsConfirm: boolean;
} {
  if (deduplicated) {
    return {
      content: `Reused an existing completed upload for **${doc.fileName}** (same checksum).`,
      needsConfirm: false,
    };
  }
  if (doc.status === "needs_confirmation") {
    return {
      content:
        `Uploaded **${doc.fileName}**. I could not confidently classify this report.\n\n`
        + `${doc.errorMessage ?? "Please confirm whether this is an Advertising or Business/Sales export."}`,
      needsConfirm: true,
    };
  }
  if (doc.status === "failed") {
    return {
      content: `Could not process **${doc.fileName}**: ${doc.errorMessage ?? doc.errorCode ?? "unknown error"}`,
      needsConfirm: false,
    };
  }
  if (doc.status === "completed" && doc.errorMessage?.toLowerCase().includes("image")) {
    return {
      content: `Attached image **${doc.fileName}** for context. KPI extraction works from CSV/Excel reports.`,
      needsConfirm: false,
    };
  }
  if (doc.status === "completed") {
    return {
      content:
        `Processed **${doc.fileName}** as \`${doc.reportType}\`.`
        + (doc.classificationConfidence != null
          ? ` Confidence ${(doc.classificationConfidence * 100).toFixed(0)}%.`
          : ""),
      needsConfirm: false,
    };
  }
  return {
    content: `Received **${doc.fileName}** — processing now…`,
    needsConfirm: false,
  };
}

export default function BusinessAdvisorPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { activeWorkspaceId, isLoading: workspacesLoading } = useWorkspace();
  const workspaceId = activeWorkspaceId ?? 0;
  const fileRef = useRef<HTMLInputElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState("");
  const [pendingFiles, setPendingFiles] = useState<PendingFile[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([WELCOME]);
  const [hydratedWorkspaceId, setHydratedWorkspaceId] = useState<number | null>(null);

  const historyQuery = useQuery({
    queryKey: ["business-advisor-messages", workspaceId],
    enabled: workspaceId > 0,
    queryFn: async () => (await fetchBusinessAdvisorMessages(workspaceId)).messages,
  });

  const documentsQuery = useQuery({
    queryKey: ["business-documents", workspaceId],
    enabled: workspaceId > 0,
    queryFn: async () => (await fetchBusinessDocuments(workspaceId)).documents,
    refetchInterval: (query) => {
      const docs = query.state.data ?? [];
      return docs.some((d) => d.status === "pending" || d.status === "processing") ? 2000 : false;
    },
  });

  const metricsQuery = useQuery({
    queryKey: ["business-metrics", workspaceId],
    enabled: workspaceId > 0,
    queryFn: async () => fetchBusinessMetrics(workspaceId),
  });

  // Hard isolation: reset local chat when workspace changes.
  useEffect(() => {
    setDraft("");
    setPendingFiles((prev) => {
      for (const p of prev) {
        if (p.previewUrl) URL.revokeObjectURL(p.previewUrl);
      }
      return [];
    });
    setMessages([WELCOME]);
    setHydratedWorkspaceId(null);
  }, [workspaceId]);

  useEffect(() => {
    if (!historyQuery.isSuccess || historyQuery.data == null) return;
    if (hydratedWorkspaceId === workspaceId) return;
    const rows = historyQuery.data;
    if (rows.length === 0) {
      setMessages([WELCOME]);
    } else {
      setMessages(rows.map(fromPersisted));
    }
    setHydratedWorkspaceId(workspaceId);
  }, [historyQuery.isSuccess, historyQuery.dataUpdatedAt, historyQuery.data, workspaceId, hydratedWorkspaceId]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, pendingFiles.length]);

  useEffect(() => {
    const docs = documentsQuery.data ?? [];
    if (!docs.length) return;
    setMessages((prev) => {
      let changed = false;
      const next = prev.map((msg) => {
        if (!msg.documentId || msg.role !== "assistant") return msg;
        const doc = docs.find((d) => d.id === msg.documentId);
        if (!doc || doc.status === "pending" || doc.status === "processing") return msg;
        const refreshed = assistantReplyForDocument(doc, false);
        if (refreshed.content === msg.content && refreshed.needsConfirm === msg.needsConfirm) return msg;
        changed = true;
        return { ...msg, content: refreshed.content, needsConfirm: refreshed.needsConfirm };
      });
      return changed ? next : prev;
    });
    if (docs.some((d) => d.status === "completed")) {
      void queryClient.invalidateQueries({ queryKey: ["business-metrics", workspaceId] });
    }
  }, [documentsQuery.dataUpdatedAt, documentsQuery.data, queryClient, workspaceId]);

  const uploadMutation = useMutation({
    mutationFn: async (file: File) => {
      const uploaded = await uploadBusinessDocument(workspaceId, file);
      if (!uploaded.deduplicated) {
        await processBusinessDocument(uploaded.document.id);
        await new Promise((r) => setTimeout(r, 800));
        const docs = (await fetchBusinessDocuments(workspaceId)).documents;
        const latest = docs.find((d) => d.id === uploaded.document.id) ?? uploaded.document;
        return { document: latest, deduplicated: false };
      }
      return uploaded;
    },
  });

  const confirmMutation = useMutation({
    mutationFn: ({
      documentId,
      reportType,
    }: {
      documentId: number;
      reportType: "amazon_advertising" | "amazon_business_sales";
    }) => confirmBusinessDocumentType(documentId, reportType),
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: ["business-documents", workspaceId] });
      await queryClient.invalidateQueries({ queryKey: ["business-metrics", workspaceId] });
      if (result.document) {
        const reply = assistantReplyForDocument(result.document, false);
        const saved = await postBusinessAdvisorMessage(workspaceId, {
          content: reply.content.replace(/\*\*/g, "").replace(/`/g, ""),
          role: "assistant",
          documentId: result.document.id,
          autoReply: false,
          metadata: { needsConfirm: false },
        });
        setMessages((prev) => [
          ...prev,
          fromPersisted(saved.message),
        ]);
        void queryClient.invalidateQueries({ queryKey: ["business-advisor-messages", workspaceId] });
      }
    },
    onError: (err) => {
      toast({
        title: "Confirm failed",
        description: err instanceof ApiFetchError ? err.message : "Try again",
        variant: "destructive",
      });
    },
  });

  const busy = uploadMutation.isPending;

  function addFiles(fileList: FileList | File[]) {
    const files = Array.from(fileList);
    const next: PendingFile[] = [];
    for (const file of files) {
      const id = crypto.randomUUID();
      const previewUrl = isImageFile(file) ? URL.createObjectURL(file) : undefined;
      next.push({ id, file, previewUrl });
    }
    setPendingFiles((current) => [...current, ...next]);
  }

  function removePending(id: string) {
    setPendingFiles((current) => {
      const target = current.find((f) => f.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return current.filter((f) => f.id !== id);
    });
  }

  async function handleSend() {
    const text = draft.trim();
    const files = [...pendingFiles];
    if (!text && files.length === 0) return;
    if (!workspaceId) return;

    setDraft("");
    setPendingFiles([]);

    if (text && files.length === 0) {
      setMessages((prev) => [
        ...prev,
        { id: crypto.randomUUID(), role: "user", content: text, createdAt: Date.now() },
      ]);
      try {
        const result = await postBusinessAdvisorMessage(workspaceId, {
          content: text,
          role: "user",
          autoReply: true,
        });
        setMessages((prev) => {
          const withoutOptimisticTail = prev.slice(0, -1);
          const next = [...withoutOptimisticTail, fromPersisted(result.message)];
          if (result.assistantMessage) next.push(fromPersisted(result.assistantMessage));
          return next;
        });
        void queryClient.invalidateQueries({ queryKey: ["business-advisor-messages", workspaceId] });
      } catch (err) {
        setMessages((prev) => [
          ...prev,
          {
            id: crypto.randomUUID(),
            role: "assistant",
            content: err instanceof ApiFetchError ? err.message : "Could not save message",
            createdAt: Date.now(),
          },
        ]);
      }
      return;
    }

    if (text) {
      setMessages((prev) => [
        ...prev,
        { id: crypto.randomUUID(), role: "user", content: text, createdAt: Date.now() },
      ]);
      try {
        await postBusinessAdvisorMessage(workspaceId, {
          content: text,
          role: "user",
          autoReply: false,
        });
      } catch {
        /* upload path still continues */
      }
    }

    if (files.length) {
      const names = files.map((f) => f.file.name).join(", ");
      setMessages((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          role: "user",
          content: `Uploaded ${files.length === 1 ? files[0]!.file.name : names}`,
          createdAt: Date.now(),
        },
      ]);
      try {
        await postBusinessAdvisorMessage(workspaceId, {
          content: `Uploaded: ${names}`,
          role: "user",
          autoReply: false,
        });
      } catch {
        /* continue */
      }
    }

    for (const pending of files) {
      try {
        const result = await uploadMutation.mutateAsync(pending.file);
        await queryClient.invalidateQueries({ queryKey: ["business-documents", workspaceId] });
        const reply = assistantReplyForDocument(result.document, result.deduplicated);
        const saved = await postBusinessAdvisorMessage(workspaceId, {
          content: reply.content.replace(/\*\*/g, "").replace(/`/g, ""),
          role: "assistant",
          documentId: result.document.id,
          autoReply: false,
          metadata: { needsConfirm: reply.needsConfirm },
        });
        setMessages((prev) => [
          ...prev,
          {
            ...fromPersisted(saved.message),
            needsConfirm: reply.needsConfirm,
            documentId: result.document.id,
          },
        ]);
      } catch (err) {
        setMessages((prev) => [
          ...prev,
          {
            id: crypto.randomUUID(),
            role: "assistant",
            content:
              `Failed to upload **${pending.file.name}**: `
              + (err instanceof ApiFetchError ? err.message : "Try again"),
            createdAt: Date.now(),
          },
        ]);
      } finally {
        if (pending.previewUrl) URL.revokeObjectURL(pending.previewUrl);
      }
    }
    void queryClient.invalidateQueries({ queryKey: ["business-advisor-messages", workspaceId] });
  }

  const factCount = metricsQuery.data?.summary.factCount ?? 0;
  const recentFacts = useMemo(
    () => (metricsQuery.data?.facts ?? []).slice(0, 8),
    [metricsQuery.data],
  );

  if (workspacesLoading || !workspaceId) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground p-6">
        <Loader2 className="w-4 h-4 animate-spin" />
        Loading workspace…
      </div>
    );
  }

  return (
    <div className="flex flex-col h-[calc(100dvh-7rem)] min-h-[28rem] w-full max-w-3xl mx-auto" key={workspaceId}>
      <div className="shrink-0 px-1 pb-3">
        <h1 className="text-xl font-semibold flex items-center gap-2">
          <BarChart3 className="w-5 h-5 text-orange-500" />
          Business Advisor
        </h1>
        <p className="text-sm text-muted-foreground mt-0.5">
          Workspace-private chat memory (pgvector). Attach Excel, CSV, or images.
          {factCount > 0 ? ` · ${factCount} metric facts` : ""}
        </p>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-1 space-y-4 pb-4">
        {historyQuery.isLoading && hydratedWorkspaceId !== workspaceId ? (
          <div className="flex items-center gap-2 text-sm text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin" />
            Loading this workspace’s chat…
          </div>
        ) : null}

        {messages.map((message) => (
          <div
            key={message.id}
            className={cn(
              "flex",
              message.role === "user" ? "justify-end" : "justify-start",
            )}
          >
            <div
              className={cn(
                "max-w-[92%] rounded-2xl px-3.5 py-2.5 text-sm whitespace-pre-wrap",
                message.role === "user"
                  ? "bg-orange-500 text-white"
                  : "bg-slate-100 text-slate-800",
              )}
            >
              {message.content.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) => {
                if (part.startsWith("**") && part.endsWith("**")) {
                  return <strong key={i}>{part.slice(2, -2)}</strong>;
                }
                if (part.startsWith("`") && part.endsWith("`")) {
                  return (
                    <code key={i} className="text-xs bg-black/10 rounded px-1">
                      {part.slice(1, -1)}
                    </code>
                  );
                }
                return <span key={i}>{part}</span>;
              })}
              {message.needsConfirm && message.documentId ? (
                <div className="flex flex-wrap gap-2 mt-3">
                  <Button
                    size="sm"
                    variant="secondary"
                    className="h-8"
                    disabled={confirmMutation.isPending}
                    onClick={() =>
                      confirmMutation.mutate({
                        documentId: message.documentId!,
                        reportType: "amazon_advertising",
                      })
                    }
                  >
                    Advertising report
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    className="h-8"
                    disabled={confirmMutation.isPending}
                    onClick={() =>
                      confirmMutation.mutate({
                        documentId: message.documentId!,
                        reportType: "amazon_business_sales",
                      })
                    }
                  >
                    Business / sales report
                  </Button>
                </div>
              ) : null}
            </div>
          </div>
        ))}

        {busy ? (
          <div className="flex items-center gap-2 text-sm text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin" />
            Working…
          </div>
        ) : null}

        {recentFacts.length > 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
            <div className="text-xs font-medium text-slate-500 uppercase tracking-wide">
              Recent metric facts (this workspace)
            </div>
            <div className="space-y-1">
              {recentFacts.map((fact) => (
                <div key={fact.id} className="flex flex-wrap gap-2 text-xs text-slate-700">
                  <Badge variant="secondary" className="font-normal">{fact.metricName}</Badge>
                  <span>{fact.metricValue}</span>
                  {fact.asin ? <span className="text-slate-400">{fact.asin}</span> : null}
                </div>
              ))}
            </div>
          </div>
        ) : null}

        <div ref={messagesEndRef} />
      </div>

      <div className="shrink-0 border-t border-slate-200 bg-white pt-3 pb-1">
        <div className="rounded-2xl border border-slate-200 bg-white shadow-sm p-3">
          {pendingFiles.length > 0 ? (
            <div className="flex flex-wrap gap-2 mb-2">
              {pendingFiles.map((pending) => (
                <div
                  key={pending.id}
                  className="relative flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-2 py-1.5 pr-8 text-xs"
                >
                  {pending.previewUrl ? (
                    <img
                      src={pending.previewUrl}
                      alt=""
                      className="w-8 h-8 rounded object-cover"
                    />
                  ) : isImageFile(pending.file) ? (
                    <ImageIcon className="w-4 h-4 text-slate-500" />
                  ) : (
                    <FileSpreadsheet className="w-4 h-4 text-slate-500" />
                  )}
                  <div className="min-w-0">
                    <div className="truncate max-w-[10rem] font-medium text-slate-700">
                      {pending.file.name}
                    </div>
                    <div className="text-slate-400">{formatBytes(pending.file.size)}</div>
                  </div>
                  <button
                    type="button"
                    className="absolute top-1 right-1 rounded-full p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                    aria-label="Remove file"
                    onClick={() => removePending(pending.id)}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          <Textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Message this workspace’s Business Advisor…"
            className="min-h-[72px] resize-none border-0 shadow-none focus-visible:ring-0 text-sm"
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
            onPaste={(e) => {
              const items = e.clipboardData?.files;
              if (items && items.length > 0) {
                e.preventDefault();
                addFiles(items);
              }
            }}
          />

          <div className="flex items-center justify-between pt-2">
            <div className="flex items-center gap-2">
              <input
                ref={fileRef}
                type="file"
                multiple
                accept={FILE_ACCEPT}
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) addFiles(e.target.files);
                  e.target.value = "";
                }}
              />
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    disabled={busy}
                    aria-label="Attach files"
                    className={cn(
                      "w-8 h-8 rounded-lg border border-slate-200 flex items-center justify-center text-slate-500 hover:bg-slate-50",
                      "disabled:opacity-40 disabled:pointer-events-none",
                    )}
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  side="top"
                  align="start"
                  sideOffset={8}
                  className="z-[60] w-56 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg"
                >
                  <DropdownMenuItem
                    onSelect={(event) => {
                      event.preventDefault();
                      window.setTimeout(() => fileRef.current?.click(), 80);
                    }}
                  >
                    <Paperclip className="w-4 h-4 mr-2" />
                    Excel, CSV, or images
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <span className="text-[11px] text-slate-400 hidden sm:inline">
                private to this workspace
              </span>
            </div>
            <Button
              type="button"
              size="icon"
              className="rounded-full bg-orange-500 hover:bg-orange-600"
              disabled={busy || (!draft.trim() && pendingFiles.length === 0)}
              onClick={() => void handleSend()}
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
