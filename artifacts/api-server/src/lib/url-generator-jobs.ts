import { randomBytes } from "node:crypto";
import {
  buildUrlGeneratorExcel,
  groupImagesFromZip,
  uploadFolderImagesToDropbox,
  urlGeneratorExportFilename,
  type UrlGeneratorProductRow,
} from "./url-generator-export.js";

export type UrlGeneratorJobStatus = "queued" | "running" | "done" | "error";

export type UrlGeneratorJob = {
  id: string;
  userId: string;
  status: UrlGeneratorJobStatus;
  createdAt: number;
  updatedAt: number;
  productCount: number;
  imageCount: number;
  processedImages: number;
  error?: string;
  filename?: string;
  excel?: Buffer;
};

const jobs = new Map<string, UrlGeneratorJob>();
const JOB_TTL_MS = 60 * 60 * 1000;

function pruneJobs(): void {
  const cutoff = Date.now() - JOB_TTL_MS;
  for (const [id, job] of jobs) {
    if (job.createdAt < cutoff) jobs.delete(id);
  }
}

function newJobId(): string {
  return `ug_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
}

export function getUrlGeneratorJob(jobId: string, userId: string): UrlGeneratorJob | null {
  pruneJobs();
  const job = jobs.get(jobId);
  if (!job || job.userId !== userId) return null;
  return job;
}

export function startUrlGeneratorJob(opts: {
  userId: string;
  zipBuffer: Buffer;
}): UrlGeneratorJob {
  pruneJobs();
  const folders = groupImagesFromZip(opts.zipBuffer);
  if (folders.size === 0) {
    throw new Error("No images found in the ZIP. Use folders of .jpg/.png/.webp images.");
  }

  const imageCount = [...folders.values()].reduce((sum, images) => sum + images.length, 0);
  const job: UrlGeneratorJob = {
    id: newJobId(),
    userId: opts.userId,
    status: "queued",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    productCount: folders.size,
    imageCount,
    processedImages: 0,
  };
  jobs.set(job.id, job);

  void runJob(job, folders);
  return job;
}

async function runJob(
  job: UrlGeneratorJob,
  folders: ReturnType<typeof groupImagesFromZip>,
): Promise<void> {
  job.status = "running";
  job.updatedAt = Date.now();
  try {
    const rows = await uploadFolderImagesToDropbox({
      userId: job.userId,
      folders,
      onImageUploaded: () => {
        job.processedImages += 1;
        job.updatedAt = Date.now();
      },
    });
    if (!rows.length) {
      throw new Error("No product image folders could be processed.");
    }
    const excel = await buildUrlGeneratorExcel(rows);
    job.excel = excel;
    job.filename = urlGeneratorExportFilename();
    job.productCount = rows.length;
    job.imageCount = rows.reduce((sum: number, row: UrlGeneratorProductRow) => sum + row.dropboxLinks.length, 0);
    job.processedImages = job.imageCount;
    job.status = "done";
    job.updatedAt = Date.now();
  } catch (err) {
    job.status = "error";
    job.error = err instanceof Error ? err.message : "Failed to generate Dropbox URL Excel";
    job.updatedAt = Date.now();
  }
}

export function toJobPublicView(job: UrlGeneratorJob) {
  return {
    jobId: job.id,
    status: job.status,
    productCount: job.productCount,
    imageCount: job.imageCount,
    processedImages: job.processedImages,
    error: job.error ?? null,
    filename: job.filename ?? null,
  };
}
