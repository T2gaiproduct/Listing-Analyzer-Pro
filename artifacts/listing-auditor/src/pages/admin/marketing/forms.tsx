import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Inbox, Mail, CheckCircle, Trash2, Download, Eye } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { readApiJson, ApiFetchError } from "@/lib/api-fetch";
import { format } from "date-fns";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

interface FormReply {
  message: string;
  sentAt: string;
  from?: "admin" | "customer";
}

interface FormSubmission {
  id: number;
  formType: string;
  email: string | null;
  name: string | null;
  data: (Record<string, unknown> & {
    subject?: string;
    message?: string;
    replies?: FormReply[];
  }) | null;
  isRead: boolean;
  createdAt: string;
}

function isFormSubmission(value: unknown): value is FormSubmission {
  return (
    value !== null
    && typeof value === "object"
    && typeof (value as FormSubmission).id === "number"
    && typeof (value as FormSubmission).formType === "string"
  );
}

function parseFormReplyResponse(data: unknown, sentMessage: string): FormSubmission {
  if (!data || typeof data !== "object") {
    throw new Error("Failed to send reply");
  }

  const record = data as { ticket?: FormSubmission; error?: string };
  if (isFormSubmission(record.ticket)) {
    return record.ticket;
  }

  if (isFormSubmission(data)) {
    const replies = data.data?.replies ?? [];
    if (replies.some((r) => r.message === sentMessage)) {
      return data;
    }
    throw new Error(
      "The API marked the submission read but did not send your reply. Restart the API server so it runs the latest code.",
    );
  }

  throw new Error(record.error ?? "Failed to send reply");
}

async function sendFormReply(id: number, message: string): Promise<FormSubmission> {
  const attempts: Array<{ url: string; method: "POST" | "PATCH"; body: Record<string, string> }> = [
    { url: `${basePath}/api/admin/forms/${id}/reply`, method: "POST", body: { message } },
    { url: `${basePath}/api/admin/forms/${id}/read`, method: "PATCH", body: { replyMessage: message } },
  ];

  let lastError = "Failed to send reply";
  for (const attempt of attempts) {
    const r = await fetch(attempt.url, {
      method: attempt.method,
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify(attempt.body),
    });

    try {
      const data = await readApiJson<unknown>(r);
      return parseFormReplyResponse(data, message);
    } catch (err) {
      lastError = err instanceof Error ? err.message : lastError;
      if (err instanceof ApiFetchError && err.status === 404) {
        continue;
      }
      throw err instanceof Error ? err : new Error(lastError);
    }
  }

  throw new Error(lastError);
}

function replySubjectFor(submission: FormSubmission): string {
  const subject = typeof submission.data?.subject === "string" ? submission.data.subject.trim() : "";
  if (subject) return subject;
  const labels: Record<string, string> = {
    support: "Support ticket",
    contact: "Contact form inquiry",
    newsletter: "Newsletter signup",
    enterprise: "Enterprise inquiry",
    demo: "Demo request",
  };
  return labels[submission.formType] ?? "Your inquiry";
}

export default function AdminMarketingForms() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const initialType = typeof window !== "undefined"
    ? new URLSearchParams(window.location.search).get("type") ?? "all"
    : "all";
  const [typeFilter, setTypeFilter] = useState(initialType);
  const [selected, setSelected] = useState<FormSubmission | null>(null);
  const [replyOpen, setReplyOpen] = useState(false);
  const [replyMessage, setReplyMessage] = useState("");

  const { data: submissions = [], isLoading } = useQuery<FormSubmission[]>({
    queryKey: ["admin-forms", typeFilter],
    queryFn: () => {
      const params = new URLSearchParams();
      if (typeFilter !== "all") params.set("type", typeFilter);
      return fetch(`${basePath}/api/admin/forms?${params}`, { credentials: "include" }).then((r) => r.json());
    },
  });

  const markReadMutation = useMutation({
    mutationFn: (id: number) =>
      fetch(`${basePath}/api/admin/forms/${id}/read`, { method: "PATCH", credentials: "include" }).then((r) => r.json()),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin-forms"] }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => fetch(`${basePath}/api/admin/forms/${id}`, { method: "DELETE", credentials: "include" }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["admin-forms"] }); setSelected(null); toast({ title: "Submission deleted" }); },
  });

  const replyMutation = useMutation({
    mutationFn: ({ id, message }: { id: number; message: string }) => sendFormReply(id, message),
    onSuccess: (submission) => {
      qc.invalidateQueries({ queryKey: ["admin-forms"] });
      setSelected(submission);
      setReplyOpen(false);
      setReplyMessage("");
      toast({ title: "Reply sent", description: `Email delivered to ${submission.email}` });
    },
    onError: (err: Error) => {
      toast({ title: "Reply failed", description: err.message, variant: "destructive" });
    },
  });

  function exportCsv() {
    if (!submissions.length) return;
    const rows = [["ID", "Type", "Name", "Email", "Date", "Data"]];
    for (const s of submissions) {
      rows.push([String(s.id), s.formType, s.name ?? "", s.email ?? "", format(new Date(s.createdAt), "yyyy-MM-dd"), JSON.stringify(s.data ?? {})]);
    }
    const csv = rows.map((r) => r.map((c) => `"${c.replace(/"/g, '""')}"`).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "form-submissions.csv"; a.click();
    URL.revokeObjectURL(url);
  }

  function typeBadge(type: string) {
    const colors: Record<string, string> = {
      contact: "bg-blue-100 text-blue-700",
      demo: "bg-purple-100 text-purple-700",
      newsletter: "bg-green-100 text-green-700",
      enterprise: "bg-orange-100 text-orange-700",
      support: "bg-amber-100 text-amber-700",
    };
    return <Badge className={`${colors[type] ?? "bg-slate-100 text-slate-600"} hover:opacity-90 capitalize`}>{type}</Badge>;
  }

  const unread = submissions.filter((s) => !s.isRead).length;
  const detailEntries = selected?.data
    ? Object.entries(selected.data).filter(([k]) => k !== "replies")
    : [];
  const replies = selected?.data?.replies ?? [];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <Inbox className="w-6 h-6 text-orange-500" /> {
              typeFilter === "contact" ? "Contact Messages"
                : typeFilter === "newsletter" ? "Newsletter signups"
                  : "Form Submissions"
            }
          </h1>
          <p className="text-slate-500 text-sm mt-1">
            {submissions.length} total {unread > 0 && <span className="text-orange-600 font-medium">· {unread} unread</span>}
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={exportCsv} disabled={!submissions.length}>
          <Download className="w-4 h-4 mr-2" /> Export CSV
        </Button>
      </div>

      <div className="flex gap-3">
        <Select value={typeFilter} onValueChange={setTypeFilter}>
          <SelectTrigger className="w-40 h-8 text-sm"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Forms</SelectItem>
            <SelectItem value="contact">Contact</SelectItem>
            <SelectItem value="demo">Demo Request</SelectItem>
            <SelectItem value="newsletter">Newsletter</SelectItem>
            <SelectItem value="enterprise">Enterprise</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="grid grid-cols-5 gap-4 min-h-[500px]">
        {/* List */}
        <div className="col-span-2 space-y-1.5">
          {isLoading ? (
            Array.from({ length: 6 }).map((_, i) => <div key={i} className="h-16 bg-slate-100 rounded-lg animate-pulse" />)
          ) : submissions.length === 0 ? (
            <div className="text-center py-16">
              <Inbox className="w-10 h-10 text-slate-300 mx-auto mb-3" />
              <p className="text-slate-400 text-sm">No submissions yet</p>
            </div>
          ) : (
            submissions.map((s) => (
              <div
                key={s.id}
                className={`p-3 rounded-lg border cursor-pointer transition-all ${selected?.id === s.id ? "border-orange-300 bg-orange-50" : s.isRead ? "border-slate-100 bg-white hover:bg-slate-50" : "border-orange-200 bg-orange-50/50 hover:bg-orange-50"}`}
                onClick={() => { setSelected(s); if (!s.isRead) markReadMutation.mutate(s.id); }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      {!s.isRead && <span className="w-2 h-2 rounded-full bg-orange-500 flex-shrink-0" />}
                      <p className="text-sm font-medium text-slate-800 truncate">{s.name || s.email || "Anonymous"}</p>
                    </div>
                    <p className="text-xs text-slate-400 truncate mt-0.5">{s.email ?? "No email"}</p>
                  </div>
                  {typeBadge(s.formType)}
                </div>
                <p className="text-xs text-slate-400 mt-1.5">{format(new Date(s.createdAt), "MMM d, yyyy HH:mm")}</p>
              </div>
            ))
          )}
        </div>

        {/* Detail */}
        <div className="col-span-3">
          {selected ? (
            <Card className="border-0 shadow-sm h-full">
              <CardHeader className="pb-3 border-b border-slate-100">
                <div className="flex items-start justify-between">
                  <div>
                    <CardTitle className="text-base font-semibold">{selected.name || "Anonymous"}</CardTitle>
                    {selected.email && <p className="text-sm text-slate-500 flex items-center gap-1 mt-0.5"><Mail className="w-3.5 h-3.5" />{selected.email}</p>}
                    <div className="flex items-center gap-2 mt-2">
                      {typeBadge(selected.formType)}
                      <span className="text-xs text-slate-400">{format(new Date(selected.createdAt), "MMM d, yyyy HH:mm")}</span>
                      {selected.isRead && <span className="text-xs text-green-600 flex items-center gap-1"><CheckCircle className="w-3 h-3" />Read</span>}
                    </div>
                  </div>
                  <Button variant="ghost" size="sm" className="h-7 px-2 text-slate-400 hover:text-red-600" onClick={() => confirm("Delete this submission?") && deleteMutation.mutate(selected.id)}>
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="p-5">
                <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-3">Submission Data</p>
                <div className="space-y-2">
                  {detailEntries.map(([k, v]) => (
                    <div key={k} className="grid grid-cols-3 gap-2 border-b border-slate-50 pb-2 last:border-0">
                      <p className="text-xs font-medium text-slate-500 capitalize col-span-1">{k.replace(/_/g, " ")}</p>
                      <p className="text-sm text-slate-800 col-span-2 break-words">{String(v ?? "—")}</p>
                    </div>
                  ))}
                  {detailEntries.length === 0 && <p className="text-sm text-slate-400">No additional data</p>}
                </div>

                {replies.length > 0 && (
                  <div className="mt-5">
                    <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-3">Reply history</p>
                    <div className="space-y-2">
                      {replies.map((reply, idx) => (
                        <div key={`${reply.sentAt}-${idx}`} className="rounded-lg border border-slate-100 bg-slate-50 p-3">
                          <p className="text-xs text-slate-400 mb-1.5">
                            <span className="font-medium text-slate-600">
                              {reply.from === "customer" ? "Customer" : "Admin"}
                            </span>
                            {reply.sentAt ? ` · ${format(new Date(reply.sentAt), "MMM d, yyyy HH:mm")}` : ""}
                          </p>
                          <p className="text-sm text-slate-800 whitespace-pre-wrap">{reply.message}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {selected.email && (
                  <Button
                    size="sm"
                    className="mt-4 bg-orange-500 hover:bg-orange-600"
                    onClick={() => setReplyOpen(true)}
                  >
                    <Mail className="w-4 h-4 mr-1.5" /> Reply via Email
                  </Button>
                )}
              </CardContent>
            </Card>
          ) : (
            <div className="h-full flex items-center justify-center text-slate-300">
              <div className="text-center">
                <Eye className="w-10 h-10 mx-auto mb-2" />
                <p className="text-sm">Select a submission to view details</p>
              </div>
            </div>
          )}
        </div>
      </div>

      <Dialog open={replyOpen} onOpenChange={(open) => { setReplyOpen(open); if (!open) setReplyMessage(""); }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Reply via email</DialogTitle>
          </DialogHeader>
          {selected?.email && (
            <p className="text-sm text-slate-500">
              To <span className="font-medium text-slate-700">{selected.email}</span>
              <> · Re: {replySubjectFor(selected)}</>
            </p>
          )}
          <Textarea
            placeholder="Write your reply…"
            rows={6}
            value={replyMessage}
            onChange={(e) => setReplyMessage(e.target.value)}
            className="resize-none"
          />
          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setReplyOpen(false)} disabled={replyMutation.isPending}>
              Cancel
            </Button>
            <Button
              className="bg-orange-500 hover:bg-orange-600"
              disabled={!replyMessage.trim() || replyMutation.isPending || !selected}
              onClick={() => selected && replyMutation.mutate({ id: selected.id, message: replyMessage.trim() })}
            >
              {replyMutation.isPending ? "Sending…" : "Send reply"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
