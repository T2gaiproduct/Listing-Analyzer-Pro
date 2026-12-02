import { Router, type IRouter } from "express";
import { requireAuth } from "../lib/require-auth.js";
import { isDropboxExcelExportEnabled } from "../lib/dropbox-export-images.js";
import {
  handleUrlGeneratorJobDownload,
  handleUrlGeneratorJobStatus,
} from "../lib/url-generator-handler.js";

const router: IRouter = Router();

router.get("/url-generator/status", requireAuth, (_req, res): void => {
  res.json({
    dropboxConfigured: isDropboxExcelExportEnabled(),
  });
});

router.get("/url-generator/jobs/:jobId", requireAuth, (req, res): void => {
  handleUrlGeneratorJobStatus(req, res);
});

router.get("/url-generator/jobs/:jobId/download", requireAuth, (req, res): void => {
  handleUrlGeneratorJobDownload(req, res);
});

export default router;
