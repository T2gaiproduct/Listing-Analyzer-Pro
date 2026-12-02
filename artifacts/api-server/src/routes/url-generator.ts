import { Router, type IRouter } from "express";
import { requireAuth } from "../lib/require-auth.js";
import { isDropboxExcelExportEnabled } from "../lib/dropbox-export-images.js";

const router: IRouter = Router();

router.get("/url-generator/status", requireAuth, (_req, res): void => {
  res.json({
    dropboxConfigured: isDropboxExcelExportEnabled(),
  });
});

export default router;
