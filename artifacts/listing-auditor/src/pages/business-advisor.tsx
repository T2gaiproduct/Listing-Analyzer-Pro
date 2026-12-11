import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AudioLines,
  BarChart3,
  Brain,
  FileSpreadsheet,
  ImageIcon,
  Loader2,
  Mic,
  MoreHorizontal,
  Paperclip,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Send,
  Sparkles,
  Target,
  Trash2,
  TrendingUp,
  Upload,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useToast } from "@/hooks/use-toast";
import { useWorkspace } from "@/hooks/use-workspace";
import { ApiFetchError } from "@/lib/api-fetch";
import { cn } from "@/lib/utils";
import {
  confirmBusinessDocumentType,
  createBusinessAdvisorChat,
  deleteBusinessAdvisorChat,
  fetchBusinessAdvisorChats,
  fetchBusinessAdvisorMessages,
  fetchBusinessDocuments,
  fetchBusinessMetrics,
  postBusinessAdvisorMessage,
  processBusinessDocument,
  updateBusinessAdvisorChat,
  uploadBusinessDocument,
  type BusinessAdvisorChat,
  type BusinessAdvisorChatMessage,
  type BusinessDocument,
} from "@/lib/business-advisor-api";

const FILE_ACCEPT =
  ".csv,.xlsx,.xls,.pdf,.jpg,.jpeg,.png,.gif,.webp,.bmp,image/*,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel";

type SpeechRecognitionEventLike = {
  resultIndex: number;
  results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }>;
};

type SpeechRecognitionLike = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start: () => void;
  stop: () => void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
};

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

const STARTER_TOPICS = [
  {
    id: "ads",
    icon: TrendingUp,
    title: "Advertising performance",
    description: "ACOS, wasted spend, and campaign efficiency",
    prompt: "Help me review advertising performance and cut wasted spend.",
  },
  {
    id: "sales",
    icon: BarChart3,
    title: "Sales & conversion",
    description: "Sessions, units, and conversion trends",
    prompt: "Analyze sales and conversion trends for this workspace.",
  },
  {
    id: "goals",
    icon: Target,
    title: "Goals & priorities",
    description: "Set targets for revenue, profit, or returns",
    prompt: "Help me set clear business goals for this quarter.",
  },
  {
    id: "upload",
    icon: Upload,
    title: "Upload a report",
    description: "Excel or CSV Amazon ads / sales exports",
    prompt: "I want to upload an Amazon advertising or business report.",
  },
  {
    id: "memory",
    icon: Sparkles,
    title: "Workspace memory",
    description: "Ask about notes saved in this workspace only",
    prompt: "What have we discussed so far in this workspace?",
  },
] as const;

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

function ChatSidebarItem({
  chat,
  active,
  onSelect,
  onPin,
  onRename,
  onDelete,
}: {
  chat: BusinessAdvisorChat;
  active: boolean;
  onSelect: () => void;
  onPin: () => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  return (
    <div
      className={cn(
        "group relative flex items-center rounded-lg text-sm",
        active ? "bg-slate-100 text-slate-900" : "text-slate-700 hover:bg-slate-50",
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        className="flex-1 min-w-0 text-left px-2.5 py-2 truncate pr-8"
        title={chat.title}
      >
        {chat.title || "New chat"}
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className={cn(
              "absolute right-1 top-1/2 -translate-y-1/2 w-7 h-7 rounded-md flex items-center justify-center text-slate-400 hover:bg-slate-200 hover:text-slate-700",
              "opacity-0 group-hover:opacity-100 focus:opacity-100 data-[state=open]:opacity-100",
              active && "opacity-100",
            )}
            aria-label="Chat options"
            onClick={(e) => e.stopPropagation()}
          >
            <MoreHorizontal className="w-4 h-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-44">
          <DropdownMenuItem onSelect={onPin}>
            {chat.pinned ? (
              <>
                <PinOff className="w-4 h-4 mr-2" />
                Unpin
              </>
            ) : (
              <>
                <Pin className="w-4 h-4 mr-2" />
                Pin chat
              </>
            )}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onRename}>
            <Pencil className="w-4 h-4 mr-2" />
            Rename
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="text-red-600 focus:text-red-600"
            onSelect={onDelete}
          >
            <Trash2 className="w-4 h-4 mr-2" />
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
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
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [activeChatId, setActiveChatId] = useState<number | null>(null);
  const [hydratedChatId, setHydratedChatId] = useState<number | null>(null);
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [thinkEnabled, setThinkEnabled] = useState(false);
  const [listening, setListening] = useState(false);
  const recognitionRef = useRef<{ stop: () => void } | null>(null);

  const chatsQuery = useQuery({
    queryKey: ["business-advisor-chats", workspaceId],
    enabled: workspaceId > 0,
    queryFn: async () => (await fetchBusinessAdvisorChats(workspaceId)).chats,
  });

  const historyQuery = useQuery({
    queryKey: ["business-advisor-messages", workspaceId, activeChatId],
    enabled: workspaceId > 0 && activeChatId != null,
    queryFn: async () => {
      if (activeChatId == null) return [];
      return (await fetchBusinessAdvisorMessages(workspaceId, activeChatId)).messages;
    },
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

  const chats = chatsQuery.data ?? [];
  const pinnedChats = useMemo(() => chats.filter((c) => c.pinned), [chats]);
  const recentChats = useMemo(() => chats.filter((c) => !c.pinned), [chats]);

  // Hard isolation: reset local state when workspace changes.
  useEffect(() => {
    setDraft("");
    setPendingFiles((prev) => {
      for (const p of prev) {
        if (p.previewUrl) URL.revokeObjectURL(p.previewUrl);
      }
      return [];
    });
    setMessages([]);
    setActiveChatId(null);
    setHydratedChatId(null);
    setRenamingId(null);
  }, [workspaceId]);

  useEffect(() => {
    if (!historyQuery.isSuccess || historyQuery.data == null || activeChatId == null) return;
    if (hydratedChatId === activeChatId) return;
    setMessages(historyQuery.data.map(fromPersisted));
    setHydratedChatId(activeChatId);
  }, [historyQuery.isSuccess, historyQuery.dataUpdatedAt, historyQuery.data, activeChatId, hydratedChatId]);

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

  async function ensureActiveChat(): Promise<number> {
    if (activeChatId != null) return activeChatId;
    const created = await createBusinessAdvisorChat(workspaceId);
    await queryClient.invalidateQueries({ queryKey: ["business-advisor-chats", workspaceId] });
    setActiveChatId(created.chat.id);
    setHydratedChatId(created.chat.id);
    setMessages([]);
    return created.chat.id;
  }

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
      if (result.document && activeChatId != null) {
        const reply = assistantReplyForDocument(result.document, false);
        const saved = await postBusinessAdvisorMessage(workspaceId, {
          chatId: activeChatId,
          content: reply.content.replace(/\*\*/g, "").replace(/`/g, ""),
          role: "assistant",
          documentId: result.document.id,
          autoReply: false,
          metadata: { needsConfirm: false },
        });
        setMessages((prev) => [...prev, fromPersisted(saved.message)]);
        void queryClient.invalidateQueries({
          queryKey: ["business-advisor-messages", workspaceId, activeChatId],
        });
        void queryClient.invalidateQueries({ queryKey: ["business-advisor-chats", workspaceId] });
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

  function stopListening() {
    try {
      recognitionRef.current?.stop();
    } catch {
      /* ignore */
    }
    recognitionRef.current = null;
    setListening(false);
  }

  function startVoiceInput() {
    const SpeechRecognitionCtor =
      (window as unknown as {
        SpeechRecognition?: new () => SpeechRecognitionLike;
        webkitSpeechRecognition?: new () => SpeechRecognitionLike;
      }).SpeechRecognition
      ?? (window as unknown as {
        webkitSpeechRecognition?: new () => SpeechRecognitionLike;
      }).webkitSpeechRecognition;

    if (!SpeechRecognitionCtor) {
      toast({
        title: "Voice not supported",
        description: "This browser does not support speech recognition. Type your message instead.",
      });
      return;
    }

    if (listening) {
      stopListening();
      return;
    }

    const recognition = new SpeechRecognitionCtor();
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.lang = "en-US";
    recognitionRef.current = recognition;
    setListening(true);

    recognition.onresult = (event: SpeechRecognitionEventLike) => {
      let transcript = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        transcript += event.results[i]?.[0]?.transcript ?? "";
      }
      if (transcript) {
        setDraft((prev) => (prev ? `${prev.trim()} ${transcript}` : transcript).trim());
      }
    };
    recognition.onerror = () => {
      stopListening();
    };
    recognition.onend = () => {
      recognitionRef.current = null;
      setListening(false);
    };

    try {
      recognition.start();
    } catch {
      stopListening();
      toast({
        title: "Microphone unavailable",
        description: "Allow mic access or type your message.",
        variant: "destructive",
      });
    }
  }

  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.stop();
      } catch {
        /* ignore */
      }
    };
  }, []);

  async function handleNewChat() {
    try {
      const created = await createBusinessAdvisorChat(workspaceId);
      await queryClient.invalidateQueries({ queryKey: ["business-advisor-chats", workspaceId] });
      setActiveChatId(created.chat.id);
      setHydratedChatId(created.chat.id);
      setMessages([]);
      setDraft("");
      setPendingFiles((prev) => {
        for (const p of prev) {
          if (p.previewUrl) URL.revokeObjectURL(p.previewUrl);
        }
        return [];
      });
    } catch (err) {
      toast({
        title: "Could not start chat",
        description: err instanceof ApiFetchError ? err.message : "Try again",
        variant: "destructive",
      });
    }
  }

  async function handlePin(chat: BusinessAdvisorChat) {
    try {
      await updateBusinessAdvisorChat(workspaceId, chat.id, { pinned: !chat.pinned });
      await queryClient.invalidateQueries({ queryKey: ["business-advisor-chats", workspaceId] });
    } catch (err) {
      toast({
        title: "Could not update pin",
        description: err instanceof ApiFetchError ? err.message : "Try again",
        variant: "destructive",
      });
    }
  }

  async function handleRenameSubmit(chatId: number) {
    const title = renameDraft.trim();
    if (!title) {
      setRenamingId(null);
      return;
    }
    try {
      await updateBusinessAdvisorChat(workspaceId, chatId, { title });
      await queryClient.invalidateQueries({ queryKey: ["business-advisor-chats", workspaceId] });
      setRenamingId(null);
    } catch (err) {
      toast({
        title: "Rename failed",
        description: err instanceof ApiFetchError ? err.message : "Try again",
        variant: "destructive",
      });
    }
  }

  async function handleDelete(chat: BusinessAdvisorChat) {
    if (!window.confirm(`Delete “${chat.title}”? This cannot be undone.`)) return;
    try {
      await deleteBusinessAdvisorChat(workspaceId, chat.id);
      await queryClient.invalidateQueries({ queryKey: ["business-advisor-chats", workspaceId] });
      if (activeChatId === chat.id) {
        setActiveChatId(null);
        setHydratedChatId(null);
        setMessages([]);
      }
    } catch (err) {
      toast({
        title: "Delete failed",
        description: err instanceof ApiFetchError ? err.message : "Try again",
        variant: "destructive",
      });
    }
  }

  async function handleSend(overrideText?: string) {
    const text = (overrideText ?? draft).trim();
    const files = [...pendingFiles];
    if (!text && files.length === 0) return;
    if (!workspaceId) return;

    setDraft("");
    setPendingFiles([]);

    let chatId: number;
    try {
      chatId = await ensureActiveChat();
    } catch (err) {
      toast({
        title: "Could not open chat",
        description: err instanceof ApiFetchError ? err.message : "Try again",
        variant: "destructive",
      });
      return;
    }

    if (text && files.length === 0) {
      setMessages((prev) => [
        ...prev,
        { id: crypto.randomUUID(), role: "user", content: text, createdAt: Date.now() },
      ]);
      try {
        const result = await postBusinessAdvisorMessage(workspaceId, {
          chatId,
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
        void queryClient.invalidateQueries({
          queryKey: ["business-advisor-messages", workspaceId, chatId],
        });
        void queryClient.invalidateQueries({ queryKey: ["business-advisor-chats", workspaceId] });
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
          chatId,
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
          chatId,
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
          chatId,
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
    void queryClient.invalidateQueries({
      queryKey: ["business-advisor-messages", workspaceId, chatId],
    });
    void queryClient.invalidateQueries({ queryKey: ["business-advisor-chats", workspaceId] });
  }

  const factCount = metricsQuery.data?.summary.factCount ?? 0;
  const recentFacts = useMemo(
    () => (metricsQuery.data?.facts ?? []).slice(0, 8),
    [metricsQuery.data],
  );
  const showEmptyHome = activeChatId == null || (messages.length === 0 && !historyQuery.isLoading);

  if (workspacesLoading || !workspaceId) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground p-6">
        <Loader2 className="w-4 h-4 animate-spin" />
        Loading workspace…
      </div>
    );
  }

  return (
    <div
      className="flex h-[calc(100dvh-7rem)] min-h-[28rem] w-full max-w-6xl mx-auto border border-slate-200 rounded-xl overflow-hidden bg-[#f7f7f8]"
      key={workspaceId}
    >
      {/* Chat history sidebar — Pinned / Recents */}
      <aside className="w-[240px] shrink-0 border-r border-slate-200 bg-slate-50/80 flex flex-col">
        <div className="p-3 border-b border-slate-200">
          <Button
            type="button"
            variant="outline"
            className="w-full justify-start gap-2 h-9 text-sm"
            onClick={() => void handleNewChat()}
          >
            <Plus className="w-4 h-4" />
            New chat
          </Button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-2 py-3 space-y-4">
          {chatsQuery.isLoading ? (
            <div className="flex items-center gap-2 px-2 text-xs text-slate-500">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              Loading chats…
            </div>
          ) : chats.length === 0 ? (
            <p className="px-2 text-xs text-slate-400 leading-relaxed">
              No chats yet. Start a conversation — it stays private to this workspace.
            </p>
          ) : (
            <>
              {pinnedChats.length > 0 ? (
                <div>
                  <div className="px-2 mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                    Pinned
                  </div>
                  <div className="space-y-0.5">
                    {pinnedChats.map((chat) =>
                      renamingId === chat.id ? (
                        <form
                          key={chat.id}
                          className="px-1"
                          onSubmit={(e) => {
                            e.preventDefault();
                            void handleRenameSubmit(chat.id);
                          }}
                        >
                          <input
                            autoFocus
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            onBlur={() => void handleRenameSubmit(chat.id)}
                            className="w-full text-sm rounded-md border border-slate-300 px-2 py-1.5 outline-none focus:ring-1 focus:ring-orange-400"
                          />
                        </form>
                      ) : (
                        <ChatSidebarItem
                          key={chat.id}
                          chat={chat}
                          active={activeChatId === chat.id}
                          onSelect={() => {
                            setActiveChatId(chat.id);
                            setHydratedChatId(null);
                            setMessages([]);
                          }}
                          onPin={() => void handlePin(chat)}
                          onRename={() => {
                            setRenamingId(chat.id);
                            setRenameDraft(chat.title);
                          }}
                          onDelete={() => void handleDelete(chat)}
                        />
                      ),
                    )}
                  </div>
                </div>
              ) : null}

              <div>
                <div className="px-2 mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                  Recents
                </div>
                {recentChats.length === 0 ? (
                  <p className="px-2 text-xs text-slate-400">Pinned chats only — start a new one anytime.</p>
                ) : (
                  <div className="space-y-0.5">
                    {recentChats.map((chat) =>
                      renamingId === chat.id ? (
                        <form
                          key={chat.id}
                          className="px-1"
                          onSubmit={(e) => {
                            e.preventDefault();
                            void handleRenameSubmit(chat.id);
                          }}
                        >
                          <input
                            autoFocus
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            onBlur={() => void handleRenameSubmit(chat.id)}
                            className="w-full text-sm rounded-md border border-slate-300 px-2 py-1.5 outline-none focus:ring-1 focus:ring-orange-400"
                          />
                        </form>
                      ) : (
                        <ChatSidebarItem
                          key={chat.id}
                          chat={chat}
                          active={activeChatId === chat.id}
                          onSelect={() => {
                            setActiveChatId(chat.id);
                            setHydratedChatId(null);
                            setMessages([]);
                          }}
                          onPin={() => void handlePin(chat)}
                          onRename={() => {
                            setRenamingId(chat.id);
                            setRenameDraft(chat.title);
                          }}
                          onDelete={() => void handleDelete(chat)}
                        />
                      ),
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </aside>

      {/* Main pane */}
      <div className="flex-1 min-w-0 flex flex-col bg-[#f7f7f8]">
        <div className="shrink-0 px-5 py-3 bg-[#f7f7f8]">
          <h1 className="text-base font-semibold text-slate-900 flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-orange-500" />
            Business Advisor
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Workspace-private chats
            {factCount > 0 ? ` · ${factCount} metric facts` : ""}
          </p>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 bg-[#f7f7f8]">
          {showEmptyHome ? (
            <div className="max-w-xl mx-auto pt-4 space-y-1">
              <p className="text-sm text-slate-500 mb-4 px-1">
                Ask about ads, sales, or goals — or pick a topic to start.
              </p>
              {STARTER_TOPICS.map((topic) => {
                const Icon = topic.icon;
                return (
                  <button
                    key={topic.id}
                    type="button"
                    className="w-full flex items-center gap-3 px-2 py-3.5 text-left border-b border-slate-100 hover:bg-slate-50/80 transition-colors rounded-sm"
                    onClick={() => {
                      if (topic.id === "upload") {
                        void ensureActiveChat().then(() => fileRef.current?.click()).catch(() => undefined);
                        return;
                      }
                      void handleSend(topic.prompt);
                    }}
                  >
                    <Icon className="w-5 h-5 text-slate-500 shrink-0" strokeWidth={1.5} />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-semibold text-slate-900">{topic.title}</div>
                      <div className="text-xs text-slate-500 mt-0.5">{topic.description}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="max-w-2xl mx-auto space-y-4 pb-4">
              {historyQuery.isLoading && hydratedChatId !== activeChatId ? (
                <div className="flex items-center gap-2 text-sm text-slate-500">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Loading chat…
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

              {recentFacts.length > 0 && messages.length > 0 ? (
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
          )}
        </div>

        <div className="shrink-0 bg-[#f7f7f8] px-4 pt-2 pb-4">
          <div className="max-w-2xl mx-auto">
            {pendingFiles.length > 0 ? (
              <div className="flex flex-wrap gap-2 mb-2 px-1">
                {pendingFiles.map((pending) => (
                  <div
                    key={pending.id}
                    className="relative flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-2 py-1.5 pr-8 text-xs shadow-sm"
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

            {/* ChatGPT-style pill composer */}
            <div className="flex items-center gap-1.5 rounded-full border border-slate-200/90 bg-white pl-2 pr-2 py-1.5 shadow-[0_2px_12px_rgba(0,0,0,0.06)]">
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
                    aria-label="Add files"
                    className={cn(
                      "shrink-0 w-9 h-9 rounded-full flex items-center justify-center text-slate-700 hover:bg-slate-100",
                      "disabled:opacity-40 disabled:pointer-events-none",
                    )}
                  >
                    <Plus className="w-[18px] h-[18px]" strokeWidth={1.75} />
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

              <input
                type="text"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={listening ? "Listening…" : "Ask Business Advisor"}
                className="flex-1 min-w-0 bg-transparent border-0 outline-none text-[15px] text-slate-900 placeholder:text-slate-400 py-2"
                disabled={busy}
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

              <button
                type="button"
                aria-pressed={thinkEnabled}
                aria-label="Think"
                onClick={() => setThinkEnabled((v) => !v)}
                className={cn(
                  "hidden sm:inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 h-9 text-sm",
                  thinkEnabled
                    ? "bg-slate-100 text-slate-900"
                    : "text-slate-500 hover:bg-slate-100 hover:text-slate-700",
                )}
              >
                <Brain className="w-4 h-4" strokeWidth={1.75} />
                Think
              </button>

              <button
                type="button"
                aria-label={listening ? "Stop listening" : "Dictate with microphone"}
                onClick={() => startVoiceInput()}
                className={cn(
                  "shrink-0 w-9 h-9 rounded-full flex items-center justify-center",
                  listening
                    ? "bg-red-50 text-red-600"
                    : "text-slate-600 hover:bg-slate-100",
                )}
              >
                <Mic className="w-[18px] h-[18px]" strokeWidth={1.75} />
              </button>

              {draft.trim() || pendingFiles.length > 0 ? (
                <Button
                  type="button"
                  size="icon"
                  className="shrink-0 w-9 h-9 rounded-full bg-[#0d6efd] hover:bg-[#0b5ed7] text-white shadow-none"
                  disabled={busy}
                  onClick={() => void handleSend()}
                  aria-label="Send message"
                >
                  {busy ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Send className="w-4 h-4" />
                  )}
                </Button>
              ) : (
                <button
                  type="button"
                  aria-label="Voice mode"
                  onClick={() => startVoiceInput()}
                  className="shrink-0 w-9 h-9 rounded-full bg-[#0d6efd] hover:bg-[#0b5ed7] text-white flex items-center justify-center"
                >
                  <AudioLines className="w-[18px] h-[18px]" strokeWidth={2} />
                </button>
              )}
            </div>
            <p className="text-center text-[11px] text-slate-400 mt-2">
              Private to this workspace · Excel, CSV, and images via +
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
