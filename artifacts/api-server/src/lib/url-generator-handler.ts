import type { Request, Response } from "express";
import { getRequestUserId } from "./request-auth.js";
import { isDropboxExcelExportEnabled } from "./dropbox-export-images.js";
import {
  getUrlGeneratorJob,
  startUrlGeneratorJob,
  toJobPublicView,
} from "./url-generator-jobs.js";

function readZipBuffer(req: Request): Buffer {
  return Buffer.isBuffer(req.body)
    ? req.body
    : Buffer.isBuffer((req.body as { buffer?: Buffer } | undefined)?.buffer)
      ? (req.body as { buffer: Buffer }).buffer
      : typeof req.body === "string"
        ? Buffer.from(req.body)
        : Buffer.alloc(0);
}

/** Accept ZIP, start background Dropbox upload job, return quickly (avoids nginx 504). */
export async function handleUrlGeneratorExport(req: Request, res: Response): Promise<void> {
  try {
    const userId = getRequestUserId(req);
    if (!userId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const buffer = readZipBuffer(req);

    if (buffer.length === 0) {
      res.status(400).json({
        error:
          "Empty upload received. Re-select your ZIP/folder/images and try again. If this keeps happening, redeploy/restart the API (pm2) so /api/url-generator/export is live.",
      });
      return;
    }

    if (buffer.length < 22) {
      res.status(400).json({
        error: "Upload is too small to be a ZIP. Upload a .zip or use Folder/Images.",
      });
      return;
    }

    if (buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
      res.status(400).json({
        error: "File is not a valid ZIP archive. Upload a .zip or use Folder/Images (we pack them automatically).",
      });
      return;
    }

    if (!isDropboxExcelExportEnabled()) {
      res.status(503).json({
        error:
          "Dropbox is not configured on this server. Set DROPBOX_REFRESH_TOKEN, DROPBOX_APP_KEY, and DROPBOX_APP_SECRET in the server .env, then restart pm2.",
      });
      return;
    }

    const job = startUrlGeneratorJob({ userId, zipBuffer: buffer });
    res.status(202).json({
      ...toJobPublicView(job),
      message: "Upload accepted. Poll job status until done, then download the Excel file.",
    });
  } catch (err) {
    req.log?.error?.({ err }, "URL generator export failed");
    res.status(500).json({
      error: err instanceof Error ? err.message : "Failed to start Dropbox URL Excel job",
    });
  }
}

export function handleUrlGeneratorJobStatus(req: Request, res: Response): void {
  const userId = getRequestUserId(req);
  if (!userId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const jobId = String(req.params.jobId ?? "");
  const job = getUrlGeneratorJob(jobId, userId);
  if (!job) {
    res.status(404).json({ error: "Job not found or expired" });
    return;
  }
  res.json(toJobPublicView(job));
}

export function handleUrlGeneratorJobDownload(req: Request, res: Response): void {
  const userId = getRequestUserId(req);
  if (!userId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const jobId = String(req.params.jobId ?? "");
  const job = getUrlGeneratorJob(jobId, userId);
  if (!job) {
    res.status(404).json({ error: "Job not found or expired" });
    return;
  }
  if (job.status === "error") {
    res.status(500).json({ error: job.error ?? "Job failed" });
    return;
  }
  if (job.status !== "done" || !job.excel) {
    res.status(409).json({ error: "Job is still running. Poll status until done." });
    return;
  }

  const filename = job.filename ?? "url-generator.xlsx";
  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.setHeader("X-Url-Generator-Products", String(job.productCount));
  res.setHeader("X-Url-Generator-Images", String(job.imageCount));
  res.send(job.excel);
}
