import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AudioLines,
  Brain,
  ChevronDown,
  ChevronRight,
  File,
  FileCode2,
  FileSpreadsheet,
  FileText,
  ImageIcon,
  Loader2,
  Mic,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Send,
  Trash2,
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
  businessDocumentContentUrl,
  confirmBusinessDocumentType,
  createBusinessAdvisorChat,
  deleteBusinessAdvisorChat,
  fetchBusinessAdvisorChats,
  fetchBusinessAdvisorDocumentInsight,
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

/** Keep accept extension-focused — long mixed MIME lists break some Chromium pickers. */
const FILE_ACCEPT =
  ".csv,.tsv,.xlsx,.xls,.pdf,.docx,.txt,.md,.markdown,.json,.html,.htm,.rtf,.log,.jpg,.jpeg,.jfif,.png,.gif,.webp,.bmp,.heic,.heif";

const BA_FILE_INPUT_ID = "business-advisor-file-input";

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

type ChatAttachmentKind = "spreadsheet" | "pdf" | "image" | "document" | "code" | "file";

type SheetPreview = {
  headers: string[];
  rows: string[][];
};

type ChatAttachment = {
  fileName: string;
  label: string;
  kind: ChatAttachmentKind;
  documentId?: number;
  /** Local blob URL or authenticated content URL so the file is visible in chat. */
  previewUrl?: string;
  sheetPreview?: SheetPreview;
};

type ChatMessage = {
  id: string;
  role: ChatRole;
  content: string;
  documentId?: number;
  needsConfirm?: boolean;
  createdAt: number;
  persistedId?: number;
  attachments?: ChatAttachment[];
  /** ChatGPT-style in-progress analysis row (assistant). */
  analyzing?: boolean;
  analysisTitle?: string;
  analysisDetail?: string;
  analysisOpen?: boolean;
};

type PendingFile = {
  id: string;
  file: File;
  previewUrl?: string;
  sheetPreview?: SheetPreview;
};

function isImageFile(file: File): boolean {
  return file.type.startsWith("image/") || /\.(jpe?g|jfif|png|gif|webp|bmp|heic|heif)$/i.test(file.name);
}

function isSpreadsheetFile(file: File): boolean {
  return (
    /spreadsheet|excel|csv|tab-separated/i.test(file.type)
    || /\.(csv|tsv|xlsx|xls)$/i.test(file.name)
  );
}

function isPdfFile(file: File): boolean {
  return file.type === "application/pdf" || /\.pdf$/i.test(file.name);
}

function isDocFile(file: File): boolean {
  return (
    /wordprocessingml|msword|rtf/i.test(file.type)
    || /\.(docx|doc|rtf)$/i.test(file.name)
  );
}

function isCodeLikeFile(file: File): boolean {
  return (
    /json|javascript|html|xml/i.test(file.type)
    || /\.(json|html|htm|xml|md|markdown|log)$/i.test(file.name)
  );
}

function truncateFileName(name: string, max = 14): string {
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  if (base.length <= max) return name;
  return `${base.slice(0, max)}…${ext}`;
}

function truncateMidFileName(name: string, max = 28): string {
  if (name.length <= max) return name;
  return `${name.slice(0, max - 1)}…`;
}

function attachmentMetaForFile(file: File): ChatAttachment {
  if (isSpreadsheetFile(file)) {
    return { fileName: file.name, label: "Spreadsheet", kind: "spreadsheet" };
  }
  if (isPdfFile(file)) {
    return { fileName: file.name, label: "PDF", kind: "pdf" };
  }
  if (isDocFile(file)) {
    return { fileName: file.name, label: "Document", kind: "document" };
  }
  if (isImageFile(file)) {
    return { fileName: file.name, label: "Image", kind: "image" };
  }
  if (isCodeLikeFile(file)) {
    return { fileName: file.name, label: "File", kind: "code" };
  }
  return { fileName: file.name, label: "File", kind: "file" };
}

function attachmentMetaFromName(fileName: string): ChatAttachment {
  const fake = { name: fileName, type: "" } as File;
  // Use name-based helpers via a lightweight shim
  if (/\.(csv|tsv|xlsx|xls)$/i.test(fileName)) {
    return { fileName, label: "Spreadsheet", kind: "spreadsheet" };
  }
  if (/\.pdf$/i.test(fileName)) return { fileName, label: "PDF", kind: "pdf" };
  if (/\.(docx?|rtf)$/i.test(fileName)) return { fileName, label: "Document", kind: "document" };
  if (/\.(jpe?g|jfif|png|gif|webp|bmp|heic|heif)$/i.test(fileName)) {
    return { fileName, label: "Image", kind: "image" };
  }
  if (/\.(json|html?|md|markdown|log|txt)$/i.test(fileName)) {
    return { fileName, label: "File", kind: "code" };
  }
  void fake;
  return { fileName, label: "File", kind: "file" };
}

function analysisTitleForAttachment(att: ChatAttachment): string {
  switch (att.kind) {
    case "spreadsheet":
      return "Inspecting Excel workbook sheets";
    case "pdf":
      return "Inspecting PDF document";
    case "image":
      return "Inspecting image with OCR";
    case "document":
      return "Inspecting document";
    default:
      return "Inspecting uploaded file";
  }
}

function MessageAttachmentCard({ attachment }: { attachment: ChatAttachment }) {
  const icon =
    attachment.kind === "spreadsheet" ? (
      <FileSpreadsheet className="w-5 h-5 text-emerald-600" strokeWidth={2} />
    ) : attachment.kind === "pdf" ? (
      <FileText className="w-5 h-5 text-rose-600" strokeWidth={2} />
    ) : attachment.kind === "image" ? (
      <ImageIcon className="w-5 h-5 text-slate-600" strokeWidth={2} />
    ) : attachment.kind === "document" ? (
      <FileText className="w-5 h-5 text-sky-600" strokeWidth={2} />
    ) : attachment.kind === "code" ? (
      <FileCode2 className="w-5 h-5 text-violet-600" strokeWidth={2} />
    ) : (
      <File className="w-5 h-5 text-slate-500" strokeWidth={2} />
    );

  const iconWrap =
    attachment.kind === "spreadsheet"
      ? "bg-emerald-50"
      : attachment.kind === "pdf"
        ? "bg-rose-50"
        : attachment.kind === "document"
          ? "bg-sky-50"
          : attachment.kind === "image"
            ? "bg-slate-100"
            : "bg-slate-100";

  // ChatGPT-style: show the actual image in the thread, not only a file chip.
  if (attachment.kind === "image" && attachment.previewUrl) {
    return (
      <a
        href={attachment.previewUrl}
        target="_blank"
        rel="noreferrer"
        className="block max-w-[min(100%,18rem)] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"
        title={attachment.fileName}
      >
        <img
          src={attachment.previewUrl}
          alt={attachment.fileName}
          className="max-h-64 w-full object-contain bg-slate-50"
        />
        <div className="truncate border-t border-slate-100 px-3 py-1.5 text-left text-[12px] text-slate-600">
          {truncateMidFileName(attachment.fileName)}
        </div>
      </a>
    );
  }

  if (attachment.kind === "spreadsheet" && attachment.sheetPreview?.headers.length) {
    return (
      <div className="max-w-[min(100%,18rem)] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="max-h-28 overflow-hidden bg-slate-50 p-2">
          <table className="w-full border-collapse text-[9px] leading-tight text-slate-600">
            <thead>
              <tr className="bg-emerald-50/80">
                {attachment.sheetPreview.headers.map((h) => (
                  <th
                    key={h}
                    className="truncate border border-slate-200/80 px-1 py-0.5 text-left font-semibold text-slate-700"
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {attachment.sheetPreview.rows.map((row, i) => (
                <tr key={i}>
                  {row.map((cell, j) => (
                    <td key={`${i}-${j}`} className="truncate border border-slate-200/70 px-1 py-0.5">
                      {cell || " "}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="truncate border-t border-slate-100 px-3 py-1.5 text-[12px] text-slate-600">
          {truncateMidFileName(attachment.fileName)}
        </div>
      </div>
    );
  }

  const contentHref = attachment.documentId
    ? businessDocumentContentUrl(attachment.documentId)
    : attachment.previewUrl;

  return (
    <div className="inline-flex max-w-[min(100%,18rem)] items-center gap-2.5 rounded-2xl border border-slate-200 bg-white px-3 py-2.5 shadow-sm">
      <div className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-lg", iconWrap)}>
        {icon}
      </div>
      <div className="min-w-0 text-left">
        {contentHref ? (
          <a
            href={contentHref}
            target="_blank"
            rel="noreferrer"
            className="block truncate text-[13px] font-medium text-slate-800 underline-offset-2 hover:underline"
            title={attachment.fileName}
          >
            {truncateMidFileName(attachment.fileName)}
          </a>
        ) : (
          <div className="truncate text-[13px] font-medium text-slate-800" title={attachment.fileName}>
            {truncateMidFileName(attachment.fileName)}
          </div>
        )}
        <div className="text-[12px] text-slate-500">{attachment.label}</div>
      </div>
    </div>
  );
}

function AnalyzingStatus({
  title,
  detail,
  open,
  onToggle,
}: {
  title: string;
  detail?: string;
  open?: boolean;
  onToggle?: () => void;
}) {
  return (
    <div className="max-w-[92%] space-y-1 text-[14px] text-slate-500">
      <button
        type="button"
        className="inline-flex items-center gap-1 text-left hover:text-slate-700"
        onClick={onToggle}
      >
        <span>{title}</span>
        {open ? (
          <ChevronDown className="w-3.5 h-3.5 opacity-70" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 opacity-70" />
        )}
      </button>
      {open && detail ? (
        <div className="rounded-xl border border-slate-200 bg-white/80 px-3 py-2 text-[12px] text-slate-600 whitespace-pre-wrap">
          {detail}
        </div>
      ) : null}
      <div className="flex items-center gap-1.5">
        <span>Analyzing</span>
        <span className="inline-flex gap-0.5">
          <span className="h-1 w-1 animate-pulse rounded-full bg-slate-400" />
          <span className="h-1 w-1 animate-pulse rounded-full bg-slate-400 [animation-delay:120ms]" />
          <span className="h-1 w-1 animate-pulse rounded-full bg-slate-400 [animation-delay:240ms]" />
        </span>
      </div>
    </div>
  );
}

function parseDelimitedPreview(text: string, delim: string): SheetPreview {
  const lines = text
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .filter((l) => l.trim().length > 0)
    .slice(0, 5);
  const split = (line: string) => {
    if (delim === "\t") return line.split("\t").map((c) => c.trim());
    const out: string[] = [];
    let cur = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!;
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
        continue;
      }
      if (ch === "," && !inQuotes) {
        out.push(cur.trim());
        cur = "";
        continue;
      }
      cur += ch;
    }
    out.push(cur.trim());
    return out;
  };
  if (lines.length === 0) return { headers: [], rows: [] };
  const headers = split(lines[0]!).slice(0, 4);
  const rows = lines.slice(1, 4).map((l) => split(l).slice(0, 4));
  return { headers, rows };
}

async function buildPendingFile(file: File): Promise<PendingFile> {
  const id = crypto.randomUUID();
  if (isImageFile(file)) {
    return { id, file, previewUrl: URL.createObjectURL(file) };
  }
  if (/\.(csv|tsv)$/i.test(file.name) || file.type === "text/csv" || file.type === "text/tab-separated-values") {
    try {
      const text = await file.slice(0, 12_000).text();
      const delim = /\.tsv$/i.test(file.name) || file.type.includes("tab-separated") ? "\t" : ",";
      const sheetPreview = parseDelimitedPreview(text, delim);
      return { id, file, sheetPreview };
    } catch {
      return { id, file };
    }
  }
  return { id, file };
}

function AttachmentTypeIcon({ file }: { file: File }) {
  if (isSpreadsheetFile(file)) {
    return <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" strokeWidth={2} />;
  }
  if (isPdfFile(file)) {
    return <FileText className="w-3.5 h-3.5 text-rose-600" strokeWidth={2} />;
  }
  if (isDocFile(file)) {
    return <FileText className="w-3.5 h-3.5 text-sky-600" strokeWidth={2} />;
  }
  if (isCodeLikeFile(file)) {
    return <FileCode2 className="w-3.5 h-3.5 text-violet-600" strokeWidth={2} />;
  }
  if (isImageFile(file)) {
    return <ImageIcon className="w-3.5 h-3.5 text-slate-600" strokeWidth={2} />;
  }
  return <File className="w-3.5 h-3.5 text-slate-500" strokeWidth={2} />;
}

function AttachmentPreviewCard({
  pending,
  onRemove,
}: {
  pending: PendingFile;
  onRemove: () => void;
}) {
  return (
    <div className="group relative w-[7.25rem] shrink-0 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <button
        type="button"
        className="absolute right-1 top-1 z-10 rounded-full bg-white/95 p-0.5 text-slate-500 shadow-sm ring-1 ring-slate-200/80 hover:text-slate-800"
        aria-label={`Remove ${pending.file.name}`}
        onClick={onRemove}
      >
        <X className="w-3.5 h-3.5" />
      </button>

      <div className="h-[4.6rem] overflow-hidden bg-slate-50">
        {pending.previewUrl ? (
          <img
            src={pending.previewUrl}
            alt=""
            className="h-full w-full object-cover object-top"
          />
        ) : pending.sheetPreview && pending.sheetPreview.headers.length > 0 ? (
          <div className="h-full w-full overflow-hidden p-1.5">
            <table className="w-full border-collapse text-[7px] leading-tight text-slate-600">
              <thead>
                <tr className="bg-emerald-50/80">
                  {pending.sheetPreview.headers.map((h) => (
                    <th
                      key={h}
                      className="truncate border border-slate-200/80 px-0.5 py-0.5 text-left font-semibold text-slate-700"
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {pending.sheetPreview.rows.map((row, i) => (
                  <tr key={i}>
                    {row.map((cell, j) => (
                      <td
                        key={`${i}-${j}`}
                        className="truncate border border-slate-200/70 px-0.5 py-0.5"
                      >
                        {cell || " "}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div
            className={cn(
              "flex h-full w-full items-center justify-center",
              isSpreadsheetFile(pending.file) && "bg-gradient-to-br from-emerald-50 to-white",
              isPdfFile(pending.file) && "bg-gradient-to-br from-rose-50 to-white",
              isDocFile(pending.file) && "bg-gradient-to-br from-sky-50 to-white",
              !isSpreadsheetFile(pending.file)
                && !isPdfFile(pending.file)
                && !isDocFile(pending.file)
                && "bg-gradient-to-br from-slate-50 to-white",
            )}
          >
            <AttachmentTypeIcon file={pending.file} />
          </div>
        )}
      </div>

      <div className="flex items-center gap-1 border-t border-slate-100 px-2 py-1.5">
        <AttachmentTypeIcon file={pending.file} />
        <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-slate-700" title={pending.file.name}>
          {truncateFileName(pending.file.name)}
        </span>
      </div>
    </div>
  );
}

function isImageFileName(fileName: string): boolean {
  return /\.(jpe?g|jfif|png|gif|webp|bmp|heic|heif)$/i.test(fileName);
}

function fromPersisted(row: BusinessAdvisorChatMessage): ChatMessage {
  const meta = row.metadata ?? {};
  const rawAttachments = Array.isArray(meta.attachments) ? meta.attachments : [];
  const mappedAttachments: Array<ChatAttachment | null> = rawAttachments
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const rec = item as Record<string, unknown>;
      const fileName = String(rec.fileName ?? "").trim();
      if (!fileName) return null;
      const kind = String(rec.kind ?? "file") as ChatAttachmentKind;
      const label = String(rec.label ?? attachmentMetaFromName(fileName).label);
      const documentId = rec.documentId != null ? Number(rec.documentId) : undefined;
      const previewUrl =
        typeof rec.previewUrl === "string" && rec.previewUrl.startsWith("/")
          ? rec.previewUrl
          : documentId && (kind === "image" || isImageFileName(fileName))
            ? businessDocumentContentUrl(documentId)
            : row.documentId && (kind === "image" || isImageFileName(fileName))
              ? businessDocumentContentUrl(row.documentId)
              : undefined;
      return {
        fileName,
        label,
        kind,
        documentId: documentId && !Number.isNaN(documentId) ? documentId : undefined,
        previewUrl,
      };
    });
  const attachments = mappedAttachments.filter((a): a is ChatAttachment => a != null);

  return {
    id: `db-${row.id}`,
    persistedId: row.id,
    role: row.role === "user" ? "user" : "assistant",
    content: row.content,
    documentId: row.documentId ?? undefined,
    needsConfirm: Boolean(meta.needsConfirm),
    createdAt: new Date(row.createdAt).getTime(),
    attachments: attachments.length ? attachments : undefined,
  };
}

function assistantReplyForDocument(doc: BusinessDocument): {
  content: string;
  needsConfirm: boolean;
} {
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
  if (doc.status === "pending" || doc.status === "processing") {
    return {
      content: `Received **${doc.fileName}** — analyzing now…`,
      needsConfirm: false,
    };
  }
  return {
    content: `Finished analyzing **${doc.fileName}**. Ask me what it shows or what to improve.`,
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
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    try {
      return localStorage.getItem("ba-chat-sidebar-open") !== "0";
    } catch {
      return true;
    }
  });
  const recognitionRef = useRef<{ stop: () => void } | null>(null);

  function setSidebarOpenPersist(open: boolean) {
    setSidebarOpen(open);
    try {
      localStorage.setItem("ba-chat-sidebar-open", open ? "1" : "0");
    } catch {
      /* ignore */
    }
  }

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
        let nextMsg = msg;
        if (msg.attachments?.length) {
          const enriched = msg.attachments.map((att) => {
            if (att.previewUrl && !att.previewUrl.startsWith("blob:")) return att;
            const byId = att.documentId
              ? docs.find((d) => d.id === att.documentId)
              : undefined;
            const byName = docs.find((d) => d.fileName === att.fileName);
            const doc = byId ?? byName;
            if (!doc) return att;
            if (att.kind === "image" || isImageFileName(doc.fileName)) {
              changed = true;
              return {
                ...att,
                documentId: doc.id,
                previewUrl: businessDocumentContentUrl(doc.id),
              };
            }
            if (!att.documentId) {
              changed = true;
              return { ...att, documentId: doc.id };
            }
            return att;
          });
          nextMsg = { ...nextMsg, attachments: enriched };
        }
        if (!nextMsg.documentId || nextMsg.role !== "assistant") return nextMsg;
        // Do not overwrite LLM insight replies with processing status templates.
        if (!nextMsg.needsConfirm) return nextMsg;
        const doc = docs.find((d) => d.id === nextMsg.documentId);
        if (!doc || doc.status === "pending" || doc.status === "processing") return nextMsg;
        const refreshed = assistantReplyForDocument(doc);
        if (refreshed.content === nextMsg.content && refreshed.needsConfirm === nextMsg.needsConfirm) {
          return nextMsg;
        }
        changed = true;
        return { ...nextMsg, content: refreshed.content, needsConfirm: refreshed.needsConfirm };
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
      const shouldProcess = !uploaded.deduplicated || Boolean(uploaded.needsReprocess);
      if (shouldProcess) {
        const processed = await processBusinessDocument(uploaded.document.id, { wait: true });
        const latest = processed.document
          ?? (await fetchBusinessDocuments(workspaceId)).documents.find((d) => d.id === uploaded.document.id)
          ?? uploaded.document;
        return { document: latest, deduplicated: uploaded.deduplicated };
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
        const reply = assistantReplyForDocument(result.document);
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
    if (files.length === 0) return;

    // Show cards immediately so a slow CSV preview parse cannot look like a failed attach.
    const placeholders: PendingFile[] = files.map((file) => ({
      id: crypto.randomUUID(),
      file,
      previewUrl: isImageFile(file) ? URL.createObjectURL(file) : undefined,
    }));
    setPendingFiles((current) => [...current, ...placeholders]);

    void (async () => {
      const enriched = await Promise.all(
        placeholders.map(async (pending) => {
          if (pending.previewUrl || !/\.(csv|tsv)$/i.test(pending.file.name)) {
            return pending;
          }
          try {
            const built = await buildPendingFile(pending.file);
            return { ...pending, sheetPreview: built.sheetPreview };
          } catch {
            return pending;
          }
        }),
      );
      setPendingFiles((current) =>
        current.map((item) => enriched.find((e) => e.id === item.id) ?? item),
      );
    })();
  }

  function onFileInputChange(e: ChangeEvent<HTMLInputElement>) {
    const list = e.target.files;
    if (list?.length) addFiles(list);
    // Reset after reading so the same file can be chosen again.
    e.target.value = "";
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

    const attachments: ChatAttachment[] = files.map((f) => ({
      ...attachmentMetaForFile(f.file),
      previewUrl: f.previewUrl,
      sheetPreview: f.sheetPreview,
    }));
    const userContent = text || (files.length === 1 ? `Analyze ${files[0]!.file.name}` : "Analyze these files");
    const userLocalId = crypto.randomUUID();
    const analyzingId = crypto.randomUUID();
    const primaryAtt = attachments[0]!;

    setMessages((prev) => [
      ...prev,
      {
        id: userLocalId,
        role: "user",
        content: userContent,
        attachments,
        createdAt: Date.now(),
      },
      {
        id: analyzingId,
        role: "assistant",
        content: "",
        analyzing: true,
        analysisTitle: analysisTitleForAttachment(primaryAtt),
        analysisDetail: `Preparing ${primaryAtt.fileName}…`,
        analysisOpen: false,
        createdAt: Date.now(),
      },
    ]);

    // Persist attachment metadata without ephemeral blob: URLs.
    const persistedAttachments = attachments.map(({ fileName, label, kind }) => ({
      fileName,
      label,
      kind,
    }));
    try {
      await postBusinessAdvisorMessage(workspaceId, {
        chatId,
        content: userContent,
        role: "user",
        autoReply: false,
        metadata: { attachments: persistedAttachments },
      });
    } catch {
      /* upload path still continues */
    }

    const insertBeforeAnalyzing = (msg: ChatMessage) => {
      setMessages((prev) => {
        const idx = prev.findIndex((m) => m.id === analyzingId);
        if (idx < 0) return [...prev, msg];
        return [...prev.slice(0, idx), msg, ...prev.slice(idx)];
      });
    };

    for (const pending of files) {
      const att = attachmentMetaForFile(pending.file);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === analyzingId
            ? {
                ...m,
                analysisTitle: analysisTitleForAttachment(att),
                analysisDetail: `Reading ${att.fileName} (${att.label})…`,
              }
            : m,
        ),
      );
      try {
        const result = await uploadMutation.mutateAsync(pending.file);
        const serverPreview = businessDocumentContentUrl(result.document.id);
        setMessages((prev) =>
          prev.map((m) => {
            if (m.id === analyzingId) {
              return {
                ...m,
                analysisDetail: `Analyzing ${att.fileName} — describing content and drafting recommendations…`,
              };
            }
            if (m.id !== userLocalId || !m.attachments?.length) return m;
            return {
              ...m,
              documentId: result.document.id,
              attachments: m.attachments.map((a) =>
                a.fileName === att.fileName
                  ? {
                      ...a,
                      documentId: result.document.id,
                      // Prefer durable server URL so blob revoke does not blank the chat preview.
                      previewUrl: a.kind === "image" ? serverPreview : a.previewUrl,
                    }
                  : a,
              ),
            };
          }),
        );
        await queryClient.invalidateQueries({ queryKey: ["business-documents", workspaceId] });

        if (result.document.status === "needs_confirmation" || result.document.status === "failed") {
          const reply = assistantReplyForDocument(result.document);
          const saved = await postBusinessAdvisorMessage(workspaceId, {
            chatId,
            content: reply.content.replace(/\*\*/g, "").replace(/`/g, ""),
            role: "assistant",
            documentId: result.document.id,
            autoReply: false,
            metadata: { needsConfirm: reply.needsConfirm },
          });
          insertBeforeAnalyzing({
            ...fromPersisted(saved.message),
            needsConfirm: reply.needsConfirm,
            documentId: result.document.id,
          });
        } else {
          const insight = await fetchBusinessAdvisorDocumentInsight(workspaceId, {
            chatId,
            documentId: result.document.id,
            prompt: userContent,
          });
          if (insight.assistantMessage) {
            insertBeforeAnalyzing(fromPersisted(insight.assistantMessage));
          } else {
            const saved = await postBusinessAdvisorMessage(workspaceId, {
              chatId,
              content: insight.reply,
              role: "assistant",
              documentId: result.document.id,
              autoReply: false,
              metadata: { insight: true, replyMode: insight.mode },
            });
            insertBeforeAnalyzing(fromPersisted(saved.message));
          }
        }
      } catch (err) {
        insertBeforeAnalyzing({
          id: crypto.randomUUID(),
          role: "assistant",
          content:
            `Failed to upload **${pending.file.name}**: `
            + (err instanceof ApiFetchError ? err.message : "Try again"),
          createdAt: Date.now(),
        });
      } finally {
        if (pending.previewUrl) URL.revokeObjectURL(pending.previewUrl);
      }
    }

    setMessages((prev) => prev.filter((m) => m.id !== analyzingId));
    void queryClient.invalidateQueries({
      queryKey: ["business-advisor-messages", workspaceId, chatId],
    });
    void queryClient.invalidateQueries({ queryKey: ["business-advisor-chats", workspaceId] });
  }

  const recentFacts = useMemo(
    () => (metricsQuery.data?.facts ?? []).slice(0, 8),
    [metricsQuery.data],
  );
  // Home greeting only when no chat is selected. Selecting a sidebar chat always
  // opens the thread pane (even while messages are still loading / empty).
  const showEmptyHome = activeChatId == null;

  const composerBlock = (
    <div className="rounded-[28px] border border-slate-200/90 bg-white px-2.5 pt-2.5 pb-2 shadow-[0_2px_12px_rgba(0,0,0,0.06)]">
      {pendingFiles.length > 0 ? (
        <div className="mb-2 flex gap-2 overflow-x-auto px-1 pb-1">
          {pendingFiles.map((pending) => (
            <AttachmentPreviewCard
              key={pending.id}
              pending={pending}
              onRemove={() => removePending(pending.id)}
            />
          ))}
        </div>
      ) : null}

      <div className="flex items-end gap-1.5">
        <button
          type="button"
          aria-label="Add files"
          title="Attach a document"
          disabled={busy}
          onClick={() => {
            const input = fileRef.current ?? document.getElementById(BA_FILE_INPUT_ID);
            if (input instanceof HTMLInputElement) input.click();
          }}
          className={cn(
            "mb-0.5 shrink-0 w-9 h-9 rounded-full flex items-center justify-center text-slate-700 hover:bg-slate-100",
            "disabled:opacity-40 disabled:pointer-events-none",
          )}
        >
          <Plus className="w-[18px] h-[18px]" strokeWidth={1.75} />
        </button>

        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={listening ? "Listening…" : "Ask Business Advisor"}
          className="flex-1 min-w-0 bg-transparent border-0 outline-none text-[15px] text-slate-900 placeholder:text-slate-400 py-2.5"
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
            "mb-0.5 hidden sm:inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 h-9 text-sm",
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
            "mb-0.5 shrink-0 w-9 h-9 rounded-full flex items-center justify-center",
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
            className="mb-0.5 shrink-0 w-9 h-9 rounded-full bg-orange-500 hover:bg-orange-600 text-white shadow-none"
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
            className="mb-0.5 shrink-0 w-9 h-9 rounded-full bg-orange-500 hover:bg-orange-600 text-white flex items-center justify-center"
          >
            <AudioLines className="w-[18px] h-[18px]" strokeWidth={2} />
          </button>
        )}
      </div>
    </div>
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
    <div
      className="flex h-[calc(100dvh-7rem)] min-h-[28rem] w-full max-w-6xl mx-auto overflow-hidden bg-[#f7f7f8]"
      key={workspaceId}
    >
      {/* Stable file input — keep mounted outside composer so dialog selection survives re-renders. */}
      <input
        id={BA_FILE_INPUT_ID}
        ref={fileRef}
        type="file"
        multiple
        accept={FILE_ACCEPT}
        className="sr-only"
        tabIndex={-1}
        onChange={onFileInputChange}
      />

      {/* Chat history sidebar — hidden when minimized */}
      {sidebarOpen ? (
        <aside className="w-[240px] shrink-0 border-r border-slate-200 bg-slate-50/80 flex flex-col">
          <div className="p-3 border-b border-slate-200 space-y-2">
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="outline"
                className="flex-1 justify-start gap-2 h-9 text-sm"
                onClick={() => void handleNewChat()}
              >
                <Plus className="w-4 h-4" />
                New chat
              </Button>
              <button
                type="button"
                aria-label="Minimize chat sidebar"
                title="Minimize"
                onClick={() => setSidebarOpenPersist(false)}
                className="shrink-0 w-9 h-9 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 flex items-center justify-center"
              >
                <PanelLeftClose className="w-4 h-4" />
              </button>
            </div>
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
      ) : null}

      {/* Main pane */}
      <div className="flex-1 min-w-0 flex flex-col bg-[#f7f7f8] relative">
        {!sidebarOpen ? (
          <div className="absolute top-3 left-3 z-10">
            <button
              type="button"
              aria-label="Maximize chat sidebar"
              title="Show chats"
              onClick={() => setSidebarOpenPersist(true)}
              className="w-9 h-9 rounded-lg text-slate-600 hover:bg-slate-200/70 flex items-center justify-center"
            >
              <PanelLeftOpen className="w-4 h-4" />
            </button>
          </div>
        ) : null}

        {showEmptyHome ? (
          <div className="flex-1 min-h-0 flex flex-col items-center justify-center px-4 pb-8">
            <h2 className="text-[1.65rem] sm:text-[1.85rem] font-medium text-slate-800 text-center tracking-tight mb-8">
              What’s on your mind today?
            </h2>
            <div className="w-full max-w-[720px]">
              {composerBlock}
              <p className="mt-3 text-center text-[11px] text-slate-400">
                Business Advisor can make mistakes. Check important info.
              </p>
            </div>
          </div>
        ) : (
          <>
            <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 bg-[#f7f7f8]">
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
                    {message.analyzing ? (
                      <AnalyzingStatus
                        title={message.analysisTitle || "Inspecting document"}
                        detail={message.analysisDetail}
                        open={message.analysisOpen}
                        onToggle={() =>
                          setMessages((prev) =>
                            prev.map((m) =>
                              m.id === message.id
                                ? { ...m, analysisOpen: !m.analysisOpen }
                                : m,
                            ),
                          )
                        }
                      />
                    ) : message.role === "user" ? (
                      <div className="flex max-w-[92%] flex-col items-end gap-2">
                        {message.attachments?.length ? (
                          <div className="flex flex-wrap justify-end gap-2">
                            {message.attachments.map((att) => (
                              <MessageAttachmentCard
                                key={`${message.id}-${att.fileName}`}
                                attachment={att}
                              />
                            ))}
                          </div>
                        ) : null}
                        {message.content.trim() ? (
                          <div className="rounded-full bg-[#e8eaf6] px-4 py-2.5 text-[15px] text-slate-800 whitespace-pre-wrap">
                            {message.content}
                          </div>
                        ) : null}
                      </div>
                    ) : (
                      <div className="max-w-[92%] rounded-2xl bg-transparent px-0.5 py-0.5 text-[15px] text-slate-800 whitespace-pre-wrap">
                        {message.content.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) => {
                          if (part.startsWith("**") && part.endsWith("**")) {
                            return <strong key={i}>{part.slice(2, -2)}</strong>;
                          }
                          if (part.startsWith("`") && part.endsWith("`")) {
                            return (
                              <code key={i} className="text-xs bg-black/5 rounded px-1">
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
                    )}
                  </div>
                ))}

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
            </div>

            <div className="shrink-0 bg-[#f7f7f8] px-4 pt-2 pb-3">
              <div className="max-w-2xl mx-auto">{composerBlock}</div>
              <p className="mt-2 text-center text-[11px] text-slate-400">
                Business Advisor can make mistakes. Check important info.
              </p>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
