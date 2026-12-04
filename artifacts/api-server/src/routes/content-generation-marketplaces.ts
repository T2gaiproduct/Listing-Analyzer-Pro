import { Router, type IRouter } from "express";
import {
  listEnabledContentMarketplaces,
  serializeContentMarketplaceForClient,
} from "../lib/content-marketplace-service.js";

const router: IRouter = Router();

/** Public read of enabled marketplace tabs (no secrets) — used by public /walmart workflow UI. */
router.get("/content-marketplaces", async (_req, res): Promise<void> => {
  const rows = await listEnabledContentMarketplaces();
  res.json({ marketplaces: rows.map(serializeContentMarketplaceForClient) });
});

export default router;
