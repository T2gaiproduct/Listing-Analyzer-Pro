import { Router, type IRouter } from "express";
import { requireAdmin, requireAdminPermission } from "../lib/admin-auth.js";
import { importAmazonBrowseCategories } from "../lib/ensure-amazon-browse-categories.js";
import {
  decodeSpreadsheetDataUrl,
  parseAmazonBrowseXlsm,
} from "../lib/parse-amazon-browse-xlsm.js";

const router: IRouter = Router();

router.post(
  "/admin/browse-categories/import",
  requireAdmin,
  requireAdminPermission("manage_settings"),
  async (req, res): Promise<void> => {
    const dataUrl = typeof req.body?.dataUrl === "string" ? req.body.dataUrl : "";
    const filenameRaw = typeof req.body?.filename === "string" ? req.body.filename.trim() : "";
    const filename = filenameRaw.replace(/[/\\]/g, "").slice(0, 180) || "amazon-template.xlsm";

    if (!dataUrl.trim()) {
      res.status(400).json({ error: "Upload an Amazon listing template (.xlsm)." });
      return;
    }
    if (!/\.(xlsm|xlsx)$/i.test(filename)) {
      res.status(400).json({ error: "Upload an Amazon listing template (.xlsm or .xlsx)." });
      return;
    }

    try {
      const buffer = decodeSpreadsheetDataUrl(dataUrl);
      const rows = parseAmazonBrowseXlsm(buffer);
      const result = await importAmazonBrowseCategories(rows, filename);
      res.json({ ok: true, filename, ...result });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not import browse categories.";
      res.status(400).json({ error: message });
    }
  },
);

export default router;
