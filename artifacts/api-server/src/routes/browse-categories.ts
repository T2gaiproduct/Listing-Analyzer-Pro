import { Router, type IRouter } from "express";
import { listAmazonBrowseCategories } from "../lib/ensure-amazon-browse-categories.js";

const router: IRouter = Router();

router.get("/browse-categories", async (_req, res): Promise<void> => {
  const categories = await listAmazonBrowseCategories();
  res.json({ categories });
});

export default router;
