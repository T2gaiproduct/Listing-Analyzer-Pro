import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link2, Upload, FolderOpen, FileArchive, Loader2, Download, ImageIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { buildStoreZip, filesToZipEntries, isImageFileName } from "@/lib/build-store-zip";
import { apiFetch, ApiFetchError, readApiJson } from "@/lib/api-fetch";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

type StatusResponse = { dropboxConfigured: boolean };

async function fetchStatus(): Promise<StatusResponse> {
  const res = await apiFetch(`${basePath}/api/url-generator/status`);
  return readApiJson<StatusResponse>(res);
}

async function readExportError(res: Response): Promise<string> {
  const text = await res.text();
  if (!text.trim()) {
    return res.status === 404
      ? "URL Generator API is missing on the server. Deploy/restart the API from the pradyuman branch, then try again."
      : `Server error (${res.status}) with empty body. Check API/pm2 logs and nginx upload limits.`;
  }
  if (text.trimStart().startsWith("<")) {
    if (res.status === 413) {
      return "Upload rejected as too large (413). Lower nginx client_max_body_size or upload a smaller ZIP.";
    }
    if (res.status === 502 || res.status === 503 || res.status === 504) {
      return `API timed out or is unavailable (${res.status}). Dropbox upload may need a longer nginx/proxy timeout, or restart pm2.`;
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
  if (!files.length) return "No files selected";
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

export default function UrlGeneratorPage() {
  const { toast } = useToast();
  const zipInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const imagesInputRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);

  const { data: status, isLoading: statusLoading } = useQuery({
    queryKey: ["url-generator-status"],
    queryFn: fetchStatus,
  });

  function onPick(list: FileList | null) {
    if (!list?.length) return;
    setFiles(Array.from(list));
  }

  async function onGenerate() {
    if (!files.length) {
      toast({ title: "Choose files first", description: "Upload a ZIP, a folder, or images.", variant: "destructive" });
      return;
    }
    setBusy(true);
    try {
      const zipBlob = await packFilesToZipBlob(files);
      const zipBytes = zipBlob instanceof Blob ? zipBlob : new Blob([zipBlob], { type: "application/zip" });
      const res = await apiFetch(`${basePath}/api/url-generator/export`, {
        method: "POST",
        headers: {
          "Content-Type": "application/zip",
          Accept: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, application/json",
        },
        body: zipBytes,
      });

      if (!res.ok) {
        throw new Error(await readExportError(res));
      }

      const blob = await res.blob();
      const disposition = res.headers.get("Content-Disposition") ?? "";
      const match = /filename="([^"]+)"/i.exec(disposition);
      const filename = match?.[1] ?? "url-generator.xlsx";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);

      const products = res.headers.get("X-Url-Generator-Products");
      const images = res.headers.get("X-Url-Generator-Images");
      toast({
        title: "Excel ready",
        description: products && images
          ? `Uploaded ${images} image(s) across ${products} product folder(s) to Dropbox.`
          : "Dropbox links Excel downloaded.",
      });
    } catch (err) {
      const description =
        err instanceof ApiFetchError
          ? err.message
          : err instanceof Error
            ? err.message
            : "Try again";
      toast({
        title: "URL Generator failed",
        description,
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 p-4 sm:p-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
          <Link2 className="w-6 h-6 text-orange-500" />
          URL Generator
        </h1>
        <p className="text-slate-500 text-sm mt-1">
          Upload product folders, images, or a ZIP. We upload to Dropbox and download an Excel sheet of image URLs.
        </p>
      </div>

      <Card className="border-slate-200 shadow-sm">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Upload</CardTitle>
          <CardDescription>
            Each top-level folder becomes one Excel row (Item SKU = folder name). Nested images are included.
          </CardDescription>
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
            onChange={(e) => onPick(e.target.files)}
          />
          <input
            ref={folderInputRef}
            type="file"
            className="hidden"
            multiple
            {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
            onChange={(e) => onPick(e.target.files)}
          />
          <input
            ref={imagesInputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => onPick(e.target.files)}
          />

          <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 px-4 py-6 text-center">
            <Upload className="w-8 h-8 text-slate-300 mx-auto mb-2" />
            <p className="text-sm font-medium text-slate-700">{summarizeSelection(files)}</p>
            <p className="text-xs text-slate-400 mt-1">
              Excel columns: Item SKU, Product folder, Image 1 name, Image 1…N Dropbox links
            </p>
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
                Uploading & building Excel…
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
