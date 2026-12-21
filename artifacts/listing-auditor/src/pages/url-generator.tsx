import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link2, Upload, FolderOpen, FileArchive, Loader2, Download, ImageIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { buildStoreZip, filesToZipEntries, isImageFileName } from "@/lib/build-store-zip";
import {
  buildUrlGeneratorPreviewGroups,
  revokePreviewGroups,
  type UrlGeneratorPreviewGroup,
} from "@/lib/url-generator-preview";
import { apiFetch, ApiFetchError, readApiJson } from "@/lib/api-fetch";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

type StatusResponse = { dropboxConfigured: boolean };

async function fetchStatus(): Promise<StatusResponse> {
  const res = await apiFetch(`${basePath}/api/url-generator/status`);
  return readApiJson<StatusResponse>(res);
}

type JobStatusResponse = {
  jobId: string;
  status: "queued" | "running" | "done" | "error";
  productCount: number;
  imageCount: number;
  processedImages: number;
  error?: string | null;
  filename?: string | null;
};

async function readExportError(res: Response): Promise<string> {
  const text = await res.text();
  if (!text.trim()) {
    return res.status === 404
      ? "Image URL Generator API is missing on the server. Deploy/restart the API, then try again."
      : `Server error (${res.status}) with empty body. Check API/pm2 logs and nginx upload limits.`;
  }
  if (text.trimStart().startsWith("<")) {
    if (res.status === 413) {
      return "Upload rejected as too large (413). Raise nginx client_max_body_size or upload a smaller ZIP.";
    }
    if (res.status === 502 || res.status === 503 || res.status === 504) {
      return `API timed out or is unavailable (${res.status}) while uploading the ZIP. Raise nginx proxy_read_timeout / client_max_body_size, then retry.`;
    }
    return `API returned a web page instead of JSON (${res.status}). Redeploy/restart the API so /api/url-generator/export is live.`;
  }
  try {
    const data = JSON.parse(text) as { error?: string; message?: string };
    return data.error ?? data.message ?? `Export failed (${res.status})`;
  } catch {
    return text.slice(0, 240) || `Export failed (${res.status})`;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pollJobUntilDone(
  jobId: string,
  onProgress: (job: JobStatusResponse) => void,
): Promise<JobStatusResponse> {
  const started = Date.now();
  const maxMs = 30 * 60 * 1000;
  while (Date.now() - started < maxMs) {
    const res = await apiFetch(`${basePath}/api/url-generator/jobs/${encodeURIComponent(jobId)}`);
    const job = await readApiJson<JobStatusResponse>(res);
    onProgress(job);
    if (job.status === "done") return job;
    if (job.status === "error") {
      throw new Error(job.error?.trim() || "Dropbox URL generation failed");
    }
    await sleep(1500);
  }
  throw new Error("Timed out waiting for Dropbox uploads. Try fewer images or check Dropbox credentials.");
}

async function packFilesToZipBlob(files: File[]): Promise<Blob> {
  const onlyZip = files.length === 1 && /\.zip$/i.test(files[0]!.name);
  if (onlyZip) {
    return files[0]!;
  }

  const mapped = filesToZipEntries(files);
  if (!mapped.length) {
    throw new Error("No image files found. Upload a ZIP, folder, or image files (.jpg, .png, .webp…).");
  }

  const entries = [];
  for (const item of mapped) {
    const data = await item.file.arrayBuffer();
    entries.push({ path: item.path, data });
  }
  return buildStoreZip(entries);
}

function summarizeSelection(files: File[]): string {
  if (!files.length) return "Click or drop files here";
  if (files.length === 1 && /\.zip$/i.test(files[0]!.name)) {
    return `ZIP: ${files[0]!.name}`;
  }
  const imageCount = files.filter((f) => isImageFileName(f.name)).length;
  const folders = new Set(
    files
      .map((f) => (f.webkitRelativePath || f.name).split("/")[0])
      .filter(Boolean),
  );
  return `${imageCount} image${imageCount === 1 ? "" : "s"} · ${folders.size} folder${folders.size === 1 ? "" : "s"}`;
}

async function collectDroppedFiles(dataTransfer: DataTransfer): Promise<File[]> {
  const items = Array.from(dataTransfer.items ?? []);
  if (!items.length) {
    return Array.from(dataTransfer.files ?? []);
  }

  type FileSystemEntryLike = {
    isFile: boolean;
    isDirectory: boolean;
    name: string;
    fullPath?: string;
    file: (
      successCallback: (file: File) => void,
      errorCallback?: (err: DOMException) => void,
    ) => void;
    createReader: () => {
      readEntries: (
        successCallback: (entries: FileSystemEntryLike[]) => void,
        errorCallback?: (err: DOMException) => void,
      ) => void;
    };
  };

  const readAllEntries = async (reader: ReturnType<FileSystemEntryLike["createReader"]>) => {
    const all: FileSystemEntryLike[] = [];
    for (;;) {
      const batch = await new Promise<FileSystemEntryLike[]>((resolve, reject) => {
        reader.readEntries(resolve, reject);
      });
      if (!batch.length) break;
      all.push(...batch);
    }
    return all;
  };

  const walk = async (entry: FileSystemEntryLike, prefix: string): Promise<File[]> => {
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => {
        entry.file(resolve, reject);
      });
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      return [new File([file], file.name, { type: file.type, lastModified: file.lastModified })].map(
        (f) => {
          Object.defineProperty(f, "webkitRelativePath", {
            configurable: true,
            value: relative,
          });
          return f;
        },
      );
    }

    if (entry.isDirectory) {
      const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
      const children = await readAllEntries(entry.createReader());
      const nested = await Promise.all(children.map((child) => walk(child, nextPrefix)));
      return nested.flat();
    }

    return [];
  };

  const collected: File[] = [];
  for (const item of items) {
    const rawEntry = (
      item as DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntry | null }
    ).webkitGetAsEntry?.();
    if (rawEntry) {
      collected.push(...(await walk(rawEntry as unknown as FileSystemEntryLike, "")));
      continue;
    }
    const file = item.getAsFile();
    if (file) collected.push(file);
  }

  return collected.length ? collected : Array.from(dataTransfer.files ?? []);
}

export default function UrlGeneratorPage() {
  const { toast } = useToast();
  const zipInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const imagesInputRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [previewGroups, setPreviewGroups] = useState<UrlGeneratorPreviewGroup[]>([]);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string>("");
  const [dragOver, setDragOver] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setPreviewError(null);
    if (!files.length) {
      setPreviewGroups((prev) => {
        revokePreviewGroups(prev);
        return [];
      });
      setPreviewLoading(false);
      return;
    }

    setPreviewLoading(true);
    void buildUrlGeneratorPreviewGroups(files)
      .then((groups) => {
        if (cancelled) {
          revokePreviewGroups(groups);
          return;
        }
        setPreviewGroups((prev) => {
          revokePreviewGroups(prev);
          return groups;
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setPreviewGroups((prev) => {
          revokePreviewGroups(prev);
          return [];
        });
        setPreviewError(err instanceof Error ? err.message : "Could not preview selected images.");
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [files]);

  useEffect(() => {
    return () => {
      setPreviewGroups((prev) => {
        revokePreviewGroups(prev);
        return [];
      });
    };
  }, []);

  const { data: status, isLoading: statusLoading } = useQuery({
    queryKey: ["url-generator-status"],
    queryFn: fetchStatus,
  });

  function onPick(list: FileList | null, input?: HTMLInputElement | null) {
    if (!list?.length) return;
    setFiles(Array.from(list));
    if (input) input.value = "";
  }

  async function onGenerate() {
    if (!files.length) {
      toast({ title: "Choose files first", description: "Drop a ZIP, folder, or images.", variant: "destructive" });
      return;
    }
    setBusy(true);
    setProgress("Packing upload…");
    try {
      const zipBlob = await packFilesToZipBlob(files);
      const zipBytes = zipBlob instanceof Blob ? zipBlob : new Blob([zipBlob], { type: "application/zip" });
      setProgress("Uploading ZIP to server…");
      const res = await apiFetch(`${basePath}/api/url-generator/export`, {
        method: "POST",
        headers: {
          "Content-Type": "application/zip",
          Accept: "application/json",
        },
        body: zipBytes,
      });

      if (!res.ok) {
        throw new Error(await readExportError(res));
      }

      const started = await readApiJson<JobStatusResponse>(res);
      if (!started.jobId) {
        throw new Error("Server did not return a job id. Redeploy/restart the API and try again.");
      }

      setProgress(`Uploading to Dropbox (0/${started.imageCount || "?"})…`);
      const done = await pollJobUntilDone(started.jobId, (job) => {
        setProgress(
          `Uploading to Dropbox (${job.processedImages}/${job.imageCount})…`,
        );
      });

      setProgress("Downloading Excel…");
      const downloadRes = await apiFetch(
        `${basePath}/api/url-generator/jobs/${encodeURIComponent(done.jobId)}/download`,
      );
      if (!downloadRes.ok) {
        throw new Error(await readExportError(downloadRes));
      }

      const blob = await downloadRes.blob();
      const disposition = downloadRes.headers.get("Content-Disposition") ?? "";
      const match = /filename="([^"]+)"/i.exec(disposition);
      const filename = match?.[1] ?? done.filename ?? "url-generator.xlsx";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);

      toast({
        title: "Excel ready",
        description: `Uploaded ${done.imageCount} image(s) across ${done.productCount} product folder(s) to Dropbox.`,
      });
      setProgress("");
    } catch (err) {
      const description =
        err instanceof ApiFetchError
          ? err.message
          : err instanceof Error
            ? err.message
            : "Try again";
      toast({
        title: "Image URL Generator failed",
        description,
        variant: "destructive",
      });
      setProgress("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 p-4 sm:p-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
          <Link2 className="w-6 h-6 text-orange-500" />
          Image URL Generator
        </h1>
        <p className="mt-1 text-sm text-slate-500">
          Convert your images into marketplace-ready Dropbox links
        </p>
      </div>

      <Card className="border-slate-200 shadow-sm">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Upload</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {!statusLoading && status && !status.dropboxConfigured && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
              Dropbox is not configured on the server. Ask an admin to set Dropbox export credentials.
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <Button
              type="button"
              variant="outline"
              className="justify-start h-11"
              onClick={() => zipInputRef.current?.click()}
              disabled={busy}
            >
              <FileArchive className="w-4 h-4 mr-2 text-orange-500" />
              ZIP file
            </Button>
            <Button
              type="button"
              variant="outline"
              className="justify-start h-11"
              onClick={() => folderInputRef.current?.click()}
              disabled={busy}
            >
              <FolderOpen className="w-4 h-4 mr-2 text-orange-500" />
              Folder
            </Button>
            <Button
              type="button"
              variant="outline"
              className="justify-start h-11"
              onClick={() => imagesInputRef.current?.click()}
              disabled={busy}
            >
              <ImageIcon className="w-4 h-4 mr-2 text-orange-500" />
              Images
            </Button>
          </div>

          <input
            ref={zipInputRef}
            type="file"
            accept=".zip,application/zip"
            className="hidden"
            onChange={(e) => onPick(e.target.files, e.target)}
          />
          <input
            ref={folderInputRef}
            type="file"
            className="hidden"
            multiple
            {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
            onChange={(e) => onPick(e.target.files, e.target)}
          />
          <input
            ref={imagesInputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => onPick(e.target.files, e.target)}
          />

          <div
            onDragEnter={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={(e) => {
              e.preventDefault();
              setDragOver(false);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              void collectDroppedFiles(e.dataTransfer).then((dropped) => {
                if (dropped.length) setFiles(dropped);
              });
            }}
            className={`w-full rounded-lg border border-dashed px-4 py-8 text-center transition-colors ${
              dragOver
                ? "border-orange-400 bg-orange-50"
                : "border-slate-200 bg-slate-50"
            }`}
          >
            <Upload className="w-8 h-8 text-slate-300 mx-auto mb-2" />
            <p className="text-sm font-medium text-slate-700">
              Supported: zip, images, normal folder
            </p>
            {files.length > 0 && (
              <p className="text-xs text-slate-500 mt-2">{summarizeSelection(files)}</p>
            )}
            {previewLoading && (
              <p className="text-xs text-slate-500 mt-2">Loading image preview…</p>
            )}
            {previewError && (
              <p className="text-xs text-rose-600 mt-2">{previewError}</p>
            )}
            {!previewLoading && previewGroups.length > 0 && (
              <div className="mt-4 space-y-4 text-left">
                {previewGroups.map((group) => (
                  <div key={group.folder} className="space-y-2">
                    <p className="text-xs font-semibold text-slate-600">
                      {group.folder} · {group.items.length} image{group.items.length === 1 ? "" : "s"}
                    </p>
                    <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2">
                      {group.items.map((item) => (
                        <div
                          key={`${group.folder}/${item.name}/${item.url}`}
                          className="overflow-hidden rounded-md border border-slate-200 bg-white"
                        >
                          <img
                            src={item.url}
                            alt={item.name}
                            loading="lazy"
                            className="h-20 w-full object-cover bg-slate-100"
                          />
                          <p className="truncate px-1.5 py-1 text-[10px] text-slate-500" title={item.name}>
                            {item.name}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <Button
            type="button"
            className="w-full sm:w-auto bg-orange-500 hover:bg-orange-600"
            disabled={busy || !files.length || status?.dropboxConfigured === false}
            onClick={() => void onGenerate()}
          >
            {busy ? (
              <>
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                {progress || "Working…"}
              </>
            ) : (
              <>
                <Download className="w-4 h-4 mr-2" />
                Generate Dropbox URL Excel
              </>
            )}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
