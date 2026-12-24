import { useState, useRef, useLayoutEffect, useCallback } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getGetAuditQueryKey } from "@workspace/api-client-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { ReferenceImageUploadField } from "@/components/reference-image-upload-field";
import { useToast } from "@/hooks/use-toast";
import { refreshCreditBalances } from "@/lib/credit-queries";
import { useTeam } from "@/hooks/use-team";
import { Check, Clock, Download, Maximize2, RefreshCw, Wand2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { ProtectedAppImage } from "@/components/protected-app-image";
import { downloadAppImage } from "@/lib/download-app-image";
import { resolveAppImageUrl } from "@/lib/protected-app-image";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

export interface AplusModuleVersion {
  url: string;
  isEdit: boolean;
  prompt?: string;
  generatedAt: string;
}

export interface AplusModuleItem {
  id: string;
  title: string;
  description: string;
  headline: string;
  body: string;
  imageUrl: string;
  aspectRatio?: string;
  imageWidth?: number;
  imageHeight?: number;
  versions?: AplusModuleVersion[];
}

type NormalizedAplusModuleItem = AplusModuleItem & { versions: AplusModuleVersion[] };

function normalizeModule(module: AplusModuleItem): NormalizedAplusModuleItem {
  const aspectRatio = module.aspectRatio ?? "970:300";
  return { ...module, aspectRatio, versions: module.versions ?? [] };
}

/** CSS aspect-ratio from module metadata (falls back to Standard A+ 970×300). */
function moduleAspectStyle(module: AplusModuleItem): { aspectRatio: string } {
  if (module.imageWidth && module.imageHeight && module.imageWidth > 0 && module.imageHeight > 0) {
    return { aspectRatio: `${module.imageWidth} / ${module.imageHeight}` };
  }
  const raw = (module.aspectRatio ?? "970:300").replace(":", " / ");
  return { aspectRatio: raw };
}

/** Cap preview at Amazon export pixels so the UI does not upscale 300×300 / 400×400 files (looks blurry). */
function modulePreviewFrameStyle(module: AplusModuleItem, compact: boolean): React.CSSProperties {
  const style = moduleAspectStyle(module);
  if (compact || !module.imageWidth || !module.imageHeight) {
    return style;
  }
  return {
    ...style,
    width: "100%",
    maxWidth: `${module.imageWidth}px`,
    marginInline: "auto",
  };
}

function moduleExportSizeLabel(module: AplusModuleItem): string | null {
  if (module.imageWidth && module.imageHeight && module.imageWidth > 0 && module.imageHeight > 0) {
    return `${module.imageWidth}×${module.imageHeight} px`;
  }
  return null;
}

function ActionBtn({ icon, title, onClick }: { icon: React.ReactNode; title: string; onClick: (e: React.MouseEvent) => void }) {
  return (
    <button
      type="button"
      title={title}
      onClick={(e) => {
        e.stopPropagation();
        onClick(e);
      }}
      className="p-2 rounded-full bg-white/90 hover:bg-white text-slate-800 transition-colors shadow-sm"
    >
      {icon}
    </button>
  );
}

function ModuleDescription({ body }: { body: string }) {
  const [expanded, setExpanded] = useState(false);
  const [showToggle, setShowToggle] = useState(false);
  const textRef = useRef<HTMLParagraphElement>(null);

  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el) return;

    if (expanded) {
      setShowToggle(true);
      return;
    }

    const clamped = el.scrollHeight > el.clientHeight + 1;
    setShowToggle(clamped || body.trim().length > 100);
  }, [body, expanded]);

  return (
    <div className="space-y-1.5">
      <p
        ref={textRef}
        className={cn(
          "text-xs text-slate-500 leading-relaxed",
          !expanded && "line-clamp-2",
        )}
      >
        {body}
      </p>
      {showToggle && (
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="text-xs font-medium text-orange-600 hover:text-orange-700"
        >
          {expanded ? "Show less" : "Show full description"}
        </button>
      )}
    </div>
  );
}

function AplusImageCard({
  module,
  isLoading,
  canEditAudits,
  onView,
  onRegenerate,
  onEdit,
  onHistory,
  onDownload,
  compact = false,
}: {
  module: AplusModuleItem;
  isLoading: boolean;
  canEditAudits: boolean;
  onView: () => void;
  onRegenerate: () => void;
  onEdit: () => void;
  onHistory: () => void;
  onDownload: () => void;
  compact?: boolean;
}) {
  const normalized = normalizeModule(module);

  const cardShell = compact
    ? "group relative rounded-lg border overflow-hidden bg-white hover:border-orange-300 transition-colors"
    : "w-full max-w-xl mx-auto border border-slate-200 rounded-xl overflow-hidden hover:border-orange-300 hover:shadow-sm transition-all bg-white";

  return (
    <div className={cardShell}>
      <div
        className="group relative w-full bg-slate-100"
        style={modulePreviewFrameStyle(normalized, compact)}
      >
        <ProtectedAppImage
          src={normalized.imageUrl}
          alt={normalized.title}
          className="w-full h-full object-contain [image-rendering:-webkit-optimize-contrast]"
        />
        {isLoading && (
          <div className="absolute inset-0 bg-black/60 flex flex-col items-center justify-center gap-2">
            <RefreshCw className="h-6 w-6 animate-spin text-white" />
            <span className="text-xs text-white/80">Generating…</span>
          </div>
        )}
        {!isLoading && (
          <div className="absolute inset-0 bg-black/55 opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
            <ActionBtn icon={<Maximize2 className="h-4 w-4" />} title="View full screen" onClick={onView} />
            {canEditAudits && (
              <>
                <ActionBtn icon={<RefreshCw className="h-4 w-4" />} title="Regenerate" onClick={onRegenerate} />
                <ActionBtn icon={<Wand2 className="h-4 w-4" />} title="Edit with AI" onClick={onEdit} />
              </>
            )}
            <ActionBtn icon={<Clock className="h-4 w-4" />} title="Version history" onClick={onHistory} />
            <ActionBtn icon={<Download className="h-4 w-4" />} title="Download" onClick={onDownload} />
          </div>
        )}
      </div>
      <div className={cn(
        "border-t bg-slate-50 flex items-center justify-between gap-2",
        compact ? "px-2 py-1.5" : "px-3 py-2",
      )}
      >
        <div className="flex items-center gap-2 min-w-0">
          <Badge variant="outline" className={cn("py-0 capitalize shrink-0", compact ? "text-[10px]" : "text-[10px]")}>
            {normalized.title}
          </Badge>
          <span className={cn("text-slate-400", compact ? "text-[10px]" : "text-xs")}>
            {moduleExportSizeLabel(normalized) ?? normalized.aspectRatio}
          </span>
        </div>
        {normalized.versions.length > 0 && (
          <span className={cn("text-slate-400 shrink-0", compact ? "text-[10px]" : "text-xs")}>
            {normalized.versions.length}v
          </span>
        )}
      </div>
      {!compact && (
        <div className="px-4 py-3 space-y-1.5 border-t border-slate-100">
          <p className="text-sm font-semibold text-slate-800">{normalized.headline}</p>
          <ModuleDescription body={normalized.body} />
        </div>
      )}
    </div>
  );
}

interface AplusModuleGalleryProps {
  auditId: number;
  modules: AplusModuleItem[];
  onModulesUpdate: (modules: AplusModuleItem[]) => void;
  /** When set, parent handles fullscreen preview (e.g. Build Your Brand page portal). */
  onLightbox?: (url: string) => void;
  layout?: "list" | "grid";
  compact?: boolean;
  showDownloadAll?: boolean;
}

export function AplusModuleGallery({
  auditId,
  modules,
  onModulesUpdate,
  onLightbox,
  layout = "list",
  compact = false,
  showDownloadAll = false,
}: AplusModuleGalleryProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { canEditAudits, isTeamMember, memberCredits } = useTeam();
  const [loadingIds, setLoadingIds] = useState<Set<string>>(new Set());
  const [editModule, setEditModule] = useState<AplusModuleItem | null>(null);
  const [editPrompt, setEditPrompt] = useState("");
  const [editReferenceImages, setEditReferenceImages] = useState<string[]>([]);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [historyModule, setHistoryModule] = useState<AplusModuleItem | null>(null);
  const closeLightbox = useCallback(() => {
    setLightboxUrl(null);
  }, []);

  const { data: creditRules = [] } = useQuery<{ featureType: string; creditsRequired: number }[]>({
    queryKey: ["credit-rules"],
    queryFn: () => fetch(`${basePath}/api/credit-rules`, { credentials: "include" }).then((r) => r.json()),
    staleTime: 60_000,
  });
  const editCreditCost = creditRules.find((r) => r.featureType === "graphics_edit")?.creditsRequired ?? 4;
  const regenerateCreditCost = creditRules.find((r) => r.featureType === "graphics")?.creditsRequired ?? 8;

  const setLoading = (moduleId: string, loading: boolean) => {
    setLoadingIds((prev) => {
      const next = new Set(prev);
      if (loading) next.add(moduleId);
      else next.delete(moduleId);
      return next;
    });
  };

  const updateModuleInList = (updated: AplusModuleItem) => {
    onModulesUpdate(modules.map((m) => (m.id === updated.id ? updated : m)));
    void queryClient.invalidateQueries({ queryKey: getGetAuditQueryKey(auditId) });
  };

  const openLightbox = (url: string) => {
    const resolved = resolveAppImageUrl(url);
    if (onLightbox) {
      onLightbox(resolved);
    } else {
      setLightboxUrl(resolved);
    }
  };

  const requireImageCredits = (amount: number, action: string): boolean => {
    if (!isTeamMember) return true;
    const available = memberCredits?.imageCredits ?? 0;
    if (available >= amount) return true;
    toast({
      title: "Insufficient image credits",
      description: `You need ${amount} image credits for ${action} but only have ${available}.`,
      variant: "destructive",
    });
    return false;
  };

  const editMutation = useMutation({
    mutationFn: async ({
      moduleId,
      prompt,
      referenceImageUrls,
    }: {
      moduleId: AplusModuleItem["id"];
      prompt: string;
      referenceImageUrls?: string[];
    }) => {
      const res = await fetch(`${basePath}/api/audits/${auditId}/aplus/${moduleId}/edit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          prompt,
          referenceImageUrls: referenceImageUrls?.length ? referenceImageUrls : undefined,
        }),
      });
      let data: { error?: string } = {};
      const text = await res.text();
      try {
        data = text ? JSON.parse(text) as { error?: string } : {};
      } catch {
        if (res.status === 404) {
          throw new Error("A+ edit API not found. Rebuild and restart the API server on latest-code.");
        }
      }
      if (!res.ok) throw new Error(data.error ?? `Failed (${res.status})`);
      return JSON.parse(text) as AplusModuleItem;
    },
    onMutate: ({ moduleId }) => setLoading(moduleId, true),
    onSuccess: (updated) => {
      updateModuleInList(updated);
      setEditModule(null);
      setEditPrompt("");
      setEditReferenceImages([]);
      void refreshCreditBalances(queryClient);
      toast({ title: "Edit applied", description: `${updated.title} was updated.` });
    },
    onError: (err: Error) => {
      toast({ title: "Edit failed", description: err.message, variant: "destructive" });
    },
    onSettled: (_data, _err, { moduleId }) => setLoading(moduleId, false),
  });

  const regenerateMutation = useMutation({
    mutationFn: async (moduleId: AplusModuleItem["id"]) => {
      const res = await fetch(`${basePath}/api/audits/${auditId}/aplus/${moduleId}/regenerate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({}),
      });
      let data: { error?: string } = {};
      const text = await res.text();
      try {
        data = text ? JSON.parse(text) as { error?: string } : {};
      } catch {
        if (res.status === 404) {
          throw new Error("A+ regenerate API not found. Rebuild and restart the API server on latest code.");
        }
      }
      if (!res.ok) throw new Error(data.error ?? `Failed (${res.status})`);
      return JSON.parse(text) as AplusModuleItem;
    },
    onMutate: (moduleId) => setLoading(moduleId, true),
    onSuccess: (updated) => {
      updateModuleInList(updated);
      void refreshCreditBalances(queryClient);
      toast({ title: "Module regenerated", description: `${updated.title} was updated.` });
    },
    onError: (err: Error) => {
      toast({ title: "Regenerate failed", description: err.message, variant: "destructive" });
    },
    onSettled: (_data, _err, moduleId) => setLoading(moduleId, false),
  });

  const restoreMutation = useMutation({
    mutationFn: async ({
      moduleId,
      versionUrl,
    }: {
      moduleId: AplusModuleItem["id"];
      versionUrl: string;
    }) => {
      const res = await fetch(`${basePath}/api/audits/${auditId}/aplus/${moduleId}/restore`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ versionUrl }),
      });
      const data = await res.json().catch(() => ({})) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? `Failed (${res.status})`);
      return data as AplusModuleItem;
    },
    onSuccess: (updated) => {
      updateModuleInList(updated);
      setHistoryModule(null);
      toast({ title: "Version restored" });
    },
    onError: (err: Error) => {
      toast({ title: "Restore failed", description: err.message, variant: "destructive" });
    },
  });

  const handleDownload = async (url: string, filename: string) => {
    try {
      await downloadAppImage(url, filename);
      toast({ title: "Download started", description: filename });
    } catch (err) {
      toast({
        title: "Download failed",
        description: err instanceof Error ? err.message : "Could not download this image.",
        variant: "destructive",
      });
    }
  };

  const handleDownloadAll = () => {
    modules.forEach((module, index) => {
      setTimeout(
        () => void handleDownload(module.imageUrl, `aplus-${module.id}.png`),
        index * 300,
      );
    });
  };

  return (
    <>
      <div className="space-y-5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h3 className={cn(
            "font-semibold text-slate-800",
            compact ? "text-[10px] uppercase tracking-wide text-slate-500" : "text-base",
          )}
          >
            {compact
              ? `Generated A+ content (${modules.length})`
              : `Generated A+ Modules (${modules.length})`}
          </h3>
          <div className="flex items-center gap-2">
            {showDownloadAll && modules.length > 0 && (
              <Button variant="outline" size="sm" className="h-7 text-[10px] gap-1" onClick={handleDownloadAll}>
                <Download className="w-3 h-3" />
                Download all
              </Button>
            )}
            {!compact && (
              <span className="text-sm text-orange-600 font-medium flex items-center gap-1">
                <Check className="w-4 h-4" /> Complete
              </span>
            )}
          </div>
        </div>
        <div className={cn(
          "grid gap-4",
          layout === "grid" ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1 max-w-xl",
        )}
        >
          {modules.map((module) => (
            <AplusImageCard
              key={module.id}
              module={module}
              compact={compact}
              isLoading={loadingIds.has(module.id)}
              canEditAudits={canEditAudits}
              onView={() => openLightbox(module.imageUrl)}
              onRegenerate={() => {
                if (!requireImageCredits(regenerateCreditCost, "regenerate")) return;
                regenerateMutation.mutate(module.id);
              }}
              onEdit={() => {
                setEditModule(module);
                setEditPrompt("");
                setEditReferenceImages([]);
              }}
              onHistory={() => setHistoryModule(module)}
              onDownload={() => void handleDownload(module.imageUrl, `aplus-${module.id}.png`)}
            />
          ))}
        </div>
      </div>

      <Dialog
        open={!!editModule}
        onOpenChange={(open) => {
          if (!open && editModule && !loadingIds.has(editModule.id)) {
            setEditModule(null);
            setEditPrompt("");
            setEditReferenceImages([]);
          }
        }}
      >
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Wand2 className="h-4 w-4" />
              Edit Image with AI
              {editModule && <span className="text-slate-500 font-normal text-sm">— {editModule.title}</span>}
            </DialogTitle>
          </DialogHeader>
          {editModule && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <p className="text-xs font-medium text-slate-500 mb-2">Current</p>
                  <div className="rounded-lg border bg-slate-50 aspect-[970/300] overflow-hidden">
                    <ProtectedAppImage
                      src={editModule.imageUrl}
                      alt="Current"
                      className="w-full h-full object-contain bg-slate-100"
                    />
                  </div>
                </div>
                <div>
                  <p className="text-xs font-medium text-slate-500 mb-2">After (shown on apply)</p>
                  <div className="rounded-lg border bg-slate-50/50 aspect-[970/300] flex flex-col items-center justify-center gap-3 text-slate-400">
                    {loadingIds.has(editModule.id) ? (
                      <>
                        <RefreshCw className="h-8 w-8 animate-spin text-orange-500" />
                        <p className="text-sm font-medium text-slate-700">Generating edit…</p>
                      </>
                    ) : (
                      <>
                        <Wand2 className="h-7 w-7 opacity-20" />
                        <span className="text-xs text-center px-4">Result appears after applying</span>
                      </>
                    )}
                  </div>
                </div>
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium">Edit Instructions</label>
                <Textarea
                  value={editPrompt}
                  onChange={(e) => setEditPrompt(e.target.value)}
                  placeholder="e.g. Warm the background, increase contrast on the product, soften text areas…"
                  rows={3}
                  className="resize-none"
                />
              </div>
              <ReferenceImageUploadField
                images={editReferenceImages}
                onImagesChange={setEditReferenceImages}
                label="Reference images (optional)"
                hint="Upload style or content references to guide the edit."
              />
              <div className="flex justify-end gap-2 pt-2 border-t">
                <Button
                  variant="outline"
                  onClick={() => setEditModule(null)}
                  disabled={loadingIds.has(editModule.id)}
                >
                  Cancel
                </Button>
                <Button
                  onClick={() => {
                    if (!requireImageCredits(editCreditCost, "AI edit")) return;
                    editMutation.mutate({
                      moduleId: editModule.id,
                      prompt: editPrompt,
                      referenceImageUrls: editReferenceImages.length > 0 ? editReferenceImages : undefined,
                    });
                  }}
                  disabled={!editPrompt.trim() || loadingIds.has(editModule.id)}
                  className="gap-2"
                >
                  {loadingIds.has(editModule.id) ? (
                    <RefreshCw className="h-4 w-4 animate-spin" />
                  ) : (
                    <Wand2 className="h-4 w-4" />
                  )}
                  {loadingIds.has(editModule.id) ? "Applying…" : "Apply Edit"}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!historyModule}
        onOpenChange={(open) => {
          if (!open) setHistoryModule(null);
        }}
      >
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Clock className="h-4 w-4" />
              Version History
              {historyModule && (
                <span className="text-slate-500 font-normal text-sm">— {historyModule.title}</span>
              )}
            </DialogTitle>
          </DialogHeader>
          {historyModule && (() => {
            const normalized = normalizeModule(historyModule);
            return (
              <div className="space-y-4">
                {normalized.versions.length === 0 ? (
                  <div className="py-12 flex flex-col items-center gap-2 text-slate-400">
                    <Clock className="h-8 w-8 opacity-30" />
                    <p className="text-sm">No version history yet.</p>
                    <p className="text-xs">Regenerate or edit this module to start tracking versions.</p>
                  </div>
                ) : (
                  <div className="space-y-3 max-h-[min(60vh,420px)] overflow-y-auto pr-1">
                    {[...normalized.versions].reverse().map((v, i) => (
                      <div key={`${v.url}-${i}`} className="flex items-center gap-3 p-3 rounded-lg border border-slate-100 bg-white">
                        <div
                          className="w-20 h-14 rounded-lg border bg-slate-50 overflow-hidden flex-shrink-0"
                          style={moduleAspectStyle(normalized)}
                        >
                          <ProtectedAppImage src={v.url} alt={`Version ${i + 1}`} className="w-full h-full object-contain" />
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <Badge variant="outline" className="text-[10px]">
                              {v.isEdit ? "Edit" : "Generate"}
                            </Badge>
                            <span className="text-xs text-slate-400">
                              {new Date(v.generatedAt).toLocaleString()}
                            </span>
                          </div>
                          {v.prompt ? <p className="text-xs text-slate-500 mt-1 truncate">{v.prompt}</p> : null}
                        </div>
                        <div className="flex flex-col gap-1 shrink-0">
                          {v.url === normalized.imageUrl ? (
                            <Badge variant="secondary" className="text-[10px] justify-center">
                              Current
                            </Badge>
                          ) : (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-8 text-[10px]"
                              disabled={restoreMutation.isPending}
                              onClick={() => restoreMutation.mutate({ moduleId: normalized.id, versionUrl: v.url })}
                            >
                              Use this version
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-8"
                            onClick={() => void handleDownload(v.url, `aplus-${normalized.id}-v${normalized.versions.length - i}.png`)}
                          >
                            <Download className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>

      {!onLightbox && (
        <Dialog open={lightboxUrl !== null} onOpenChange={(open) => { if (!open) closeLightbox(); }}>
          <DialogContent className="max-w-5xl p-2 sm:p-4 border-0 bg-transparent shadow-none">
            {lightboxUrl && (
              <div className="relative">
                <img
                  src={lightboxUrl}
                  alt="A+ module full size"
                  className="w-full max-h-[85vh] object-contain rounded-xl bg-black/20"
                />
                <button
                  type="button"
                  className="absolute top-2 right-2 w-8 h-8 rounded-full bg-white text-slate-700 flex items-center justify-center shadow-lg hover:bg-slate-100 transition-colors"
                  onClick={() => closeLightbox()}
                  aria-label="Close preview"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
