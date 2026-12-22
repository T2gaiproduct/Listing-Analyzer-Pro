import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import {
  amazonBrowseCategoriesTable,
  db,
  graphicsProductCategoriesTable,
} from "@workspace/db";
import { ensureGraphicsProductCategoriesReady } from "./ensure-graphics-product-categories.js";
import type { AmazonBrowseCategoryRecord } from "./parse-amazon-browse-xlsm.js";

function resolvePfaBrowseJsonPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "../../../listing-auditor/src/data/pfa-browse-categories.json"),
    path.resolve(here, "../../listing-auditor/src/data/pfa-browse-categories.json"),
    path.resolve(process.cwd(), "artifacts/listing-auditor/src/data/pfa-browse-categories.json"),
    path.resolve(process.cwd(), "../listing-auditor/src/data/pfa-browse-categories.json"),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0];
}

type PfaBrowseCatalog = {
  sources?: string[];
  categories?: Array<{ browseNodeId?: string; browsePath?: string; label?: string }>;
};

let migrated = false;
let readyPromise: Promise<void> | null = null;

export type AmazonBrowseCategoryDto = {
  browseNodeId: string;
  browsePath: string;
  label: string;
};

export function ensureAmazonBrowseCategoriesReady(): Promise<void> {
  if (!readyPromise) {
    readyPromise = seedAmazonBrowseCategories().catch((err) => {
      readyPromise = null;
      throw err;
    });
  }
  return readyPromise;
}

export async function ensureAmazonBrowseCategoriesSchemaMigrated(): Promise<void> {
  if (migrated) return;

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS amazon_browse_categories (
      id serial PRIMARY KEY,
      browse_node_id text NOT NULL,
      browse_path text NOT NULL,
      label text NOT NULL,
      source_filename text,
      created_at timestamp NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS amazon_browse_categories_browse_node_id_uidx
    ON amazon_browse_categories (browse_node_id)
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS amazon_browse_categories_browse_path_uidx
    ON amazon_browse_categories (browse_path)
  `);

  migrated = true;
}

function loadBundledBrowseCatalog(): AmazonBrowseCategoryRecord[] {
  let raw: PfaBrowseCatalog;
  try {
    raw = JSON.parse(fs.readFileSync(resolvePfaBrowseJsonPath(), "utf8")) as PfaBrowseCatalog;
  } catch {
    return [];
  }

  const out: AmazonBrowseCategoryRecord[] = [];
  const seen = new Set<string>();
  for (const row of raw.categories ?? []) {
    const browseNodeId = row.browseNodeId?.trim() ?? "";
    const browsePath = row.browsePath?.trim() ?? "";
    if (!browseNodeId || !browsePath || seen.has(browseNodeId)) continue;
    seen.add(browseNodeId);
    out.push({
      browseNodeId,
      browsePath,
      label: row.label?.trim() || browsePath.split(">").pop()?.trim() || browsePath,
    });
  }
  return out;
}

async function insertBrowseCategories(
  rows: AmazonBrowseCategoryRecord[],
  sourceFilename: string | null,
): Promise<number> {
  if (rows.length === 0) return 0;

  const existing = await db
    .select({
      browseNodeId: amazonBrowseCategoriesTable.browseNodeId,
      browsePath: amazonBrowseCategoriesTable.browsePath,
    })
    .from(amazonBrowseCategoriesTable);
  const existingIds = new Set(existing.map((row) => row.browseNodeId));
  const existingPaths = new Set(existing.map((row) => row.browsePath));

  const fresh = rows.filter(
    (row) => !existingIds.has(row.browseNodeId) && !existingPaths.has(row.browsePath),
  );
  if (fresh.length === 0) return 0;

  const chunkSize = 200;
  let inserted = 0;
  for (let i = 0; i < fresh.length; i += chunkSize) {
    const chunk = fresh.slice(i, i + chunkSize);
    const result = await db
      .insert(amazonBrowseCategoriesTable)
      .values(
        chunk.map((row) => ({
          browseNodeId: row.browseNodeId,
          browsePath: row.browsePath,
          label: row.label,
          sourceFilename,
        })),
      )
      .onConflictDoNothing()
      .returning({ id: amazonBrowseCategoriesTable.id });
    inserted += result.length;
  }
  return inserted;
}

async function insertGraphicsCategoryPaths(paths: string[]): Promise<void> {
  await ensureGraphicsProductCategoriesReady();
  const unique = [...new Set(paths.map((p) => p.trim()).filter(Boolean))];
  const chunkSize = 200;
  for (let i = 0; i < unique.length; i += chunkSize) {
    const chunk = unique.slice(i, i + chunkSize);
    await db
      .insert(graphicsProductCategoriesTable)
      .values(
        chunk.map((name, j) => ({
          name,
          isSystem: 1,
          sortOrder: 4000 + i + j,
        })),
      )
      .onConflictDoNothing({ target: graphicsProductCategoriesTable.name });
  }
}

export async function seedAmazonBrowseCategories(): Promise<void> {
  await ensureAmazonBrowseCategoriesSchemaMigrated();
  const bundled = loadBundledBrowseCatalog();
  await insertBrowseCategories(bundled, "pfa-browse-categories.json");
  await insertGraphicsCategoryPaths(bundled.map((row) => row.browsePath));
}

export async function listAmazonBrowseCategories(): Promise<AmazonBrowseCategoryDto[]> {
  await ensureAmazonBrowseCategoriesReady();
  const rows = await db
    .select({
      browseNodeId: amazonBrowseCategoriesTable.browseNodeId,
      browsePath: amazonBrowseCategoriesTable.browsePath,
      label: amazonBrowseCategoriesTable.label,
    })
    .from(amazonBrowseCategoriesTable);

  if (rows.length === 0) {
    return loadBundledBrowseCatalog();
  }

  return rows.sort((a, b) => a.browsePath.localeCompare(b.browsePath, undefined, { sensitivity: "base" }));
}

export async function importAmazonBrowseCategories(
  rows: AmazonBrowseCategoryRecord[],
  sourceFilename: string,
): Promise<{ imported: number; skipped: number; totalInFile: number; catalogSize: number }> {
  await ensureAmazonBrowseCategoriesReady();
  const imported = await insertBrowseCategories(rows, sourceFilename);
  await insertGraphicsCategoryPaths(rows.map((row) => row.browsePath));
  const catalog = await listAmazonBrowseCategories();
  return {
    imported,
    skipped: rows.length - imported,
    totalInFile: rows.length,
    catalogSize: catalog.length,
  };
}
