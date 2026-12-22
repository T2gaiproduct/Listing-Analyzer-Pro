import { pgTable, text, serial, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const amazonBrowseCategoriesTable = pgTable(
  "amazon_browse_categories",
  {
    id: serial("id").primaryKey(),
    browseNodeId: text("browse_node_id").notNull(),
    browsePath: text("browse_path").notNull(),
    label: text("label").notNull(),
    sourceFilename: text("source_filename"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => ({
    browseNodeIdUidx: uniqueIndex("amazon_browse_categories_browse_node_id_uidx").on(table.browseNodeId),
    browsePathUidx: uniqueIndex("amazon_browse_categories_browse_path_uidx").on(table.browsePath),
  }),
);

export const insertAmazonBrowseCategorySchema = createInsertSchema(amazonBrowseCategoriesTable).omit({
  id: true,
  createdAt: true,
});

export type AmazonBrowseCategoryRow = typeof amazonBrowseCategoriesTable.$inferSelect;
export type InsertAmazonBrowseCategory = z.infer<typeof insertAmazonBrowseCategorySchema>;
