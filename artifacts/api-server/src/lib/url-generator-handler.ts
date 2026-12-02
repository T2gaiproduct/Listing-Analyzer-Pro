import type { Request, Response } from "express";
import { getRequestUserId } from "./request-auth.js";
import { isDropboxExcelExportEnabled } from "./dropbox-export-images.js";
import {
  buildUrlGeneratorExcel,
  groupImagesFromZip,
  uploadFolderImagesToDropbox,
  urlGeneratorExportFilename,
} from "./url-generator-export.js";

export async function handleUrlGeneratorExport(req: Request, res: Response): Promise<void> {
  try {
    const userId = getRequestUserId(req);
    if (!userId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    if (!isDropboxExcelExportEnabled()) {
      res.status(503).json({
        error:
          "Dropbox is not configured on this server. Set DROPBOX_REFRESH_TOKEN, DROPBOX_APP_KEY, and DROPBOX_APP_SECRET.",
      });
      return;
    }

    const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body ?? []);
    if (buffer.length < 22) {
      res.status(400).json({
        error: "Upload a ZIP of product folders (or use the page to pack folders/images into a ZIP).",
      });
      return;
    }

    if (buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
      res.status(400).json({ error: "File is not a valid ZIP archive." });
      return;
    }

    const folders = groupImagesFromZip(buffer);
    if (folders.size === 0) {
      res.status(400).json({
        error: "No images found in the ZIP. Use folders of .jpg/.png/.webp images.",
      });
      return;
    }

    const rows = await uploadFolderImagesToDropbox({ userId, folders });
    if (!rows.length) {
      res.status(400).json({ error: "No product image folders could be processed." });
      return;
    }

    const excel = await buildUrlGeneratorExcel(rows);
    const filename = urlGeneratorExportFilename();
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("X-Url-Generator-Products", String(rows.length));
    res.setHeader(
      "X-Url-Generator-Images",
      String(rows.reduce((sum, row) => sum + row.dropboxLinks.length, 0)),
    );
    res.send(excel);
  } catch (err) {
    req.log?.error?.({ err }, "URL generator export failed");
    res.status(500).json({
      error: err instanceof Error ? err.message : "Failed to generate Dropbox URL Excel",
    });
  }
}
