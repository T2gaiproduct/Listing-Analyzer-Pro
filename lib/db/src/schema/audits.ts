import { pgTable, text, serial, integer, timestamp, jsonb } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import type { ReferenceResearchData } from "./reference-research.js";
import type { ListingVariationsData } from "./listing-variations.js";
import type { GeneratedContent } from "./generated-content";
export {
  generatedListingAttributeSchema,
  generatedContentSchema,
  type GeneratedContent,
} from "./generated-content";

export const scoreDetailSchema = z.object({
  score: z.number(),
  issues: z.array(z.string()),
  suggestions: z.array(z.string()),
});

export const auditResultDisplaySchema = z.object({
  showTitle: z.boolean(),
  showBullets: z.boolean(),
  showImages: z.boolean(),
  showKeywords: z.boolean(),
});

export const sopParameterScoreSchema = z.object({
  key: z.string(),
  label: z.string(),
  pointsEarned: z.number(),
  pointsMax: z.number(),
  applicable: z.boolean(),
  issues: z.array(z.string()),
  suggestions: z.array(z.string()),
});

export const auditResultDisplaySopSchema = z.object({
  showTitle: z.boolean().optional(),
  showBullets: z.boolean().optional(),
  showDescription: z.boolean().optional(),
  showAttributes: z.boolean().optional(),
  showImages: z.boolean().optional(),
  showAplus: z.boolean().optional(),
  showVideo: z.boolean().optional(),
  showBackendSeo: z.boolean().optional(),
  showVariations: z.boolean().optional(),
  showCompliance: z.boolean().optional(),
});

export const auditResultSchema = z.object({
  titleScore: scoreDetailSchema,
  bulletScore: scoreDetailSchema,
  imageScore: scoreDetailSchema,
  keywordScore: scoreDetailSchema,
  overallScore: z.number(),
  summary: z.string(),
  /** Set from published listing_audit admin skill — controls Audit Results UI. */
  display: auditResultDisplaySchema.optional(),
  /** Amazon Listing Quality Score Audit SOP (admin skill scoring_model: sop_v1). */
  scoringModel: z.enum(["legacy", "sop_v1"]).optional(),
  sopScores: z.array(sopParameterScoreSchema).optional(),
  pointsEarned: z.number().optional(),
  pointsApplicable: z.number().optional(),
  internalClassification: z.string().optional(),
  amazonLqiClassification: z.string().optional().nullable(),
  displaySop: auditResultDisplaySopSchema.optional(),
});

export const generatedImagesSchema = z.object({
  main: z.array(z.string()),
  infographic: z.array(z.string()),
  lifestyle: z.array(z.string()),
});

export const IMAGE_STYLES = ["premium", "minimal", "luxury", "modern", "infographic", "lifestyle"] as const;
export const ASPECT_RATIOS = ["1:1", "3:2", "2:3"] as const;
export type ImageStyle = (typeof IMAGE_STYLES)[number];
export type AspectRatio = (typeof ASPECT_RATIOS)[number];

export const imageVersionSchema = z.object({
  url: z.string(),
  style: z.string(),
  aspectRatio: z.string(),
  prompt: z.string().optional(),
  isEdit: z.boolean(),
  generatedAt: z.string(),
});

export const imageRecordSchema = z.object({
  id: z.string(),
  type: z.enum(["main", "infographic", "lifestyle"]),
  index: z.number(),
  style: z.string(),
  aspectRatio: z.string(),
  currentUrl: z.string(),
  versions: z.array(imageVersionSchema),
});

export const imageRecordsSchema = z.array(imageRecordSchema);

export type AuditResult = z.infer<typeof auditResultSchema>;
export type GeneratedImages = z.infer<typeof generatedImagesSchema>;
export type ImageVersion = z.infer<typeof imageVersionSchema>;
export type ImageRecord = z.infer<typeof imageRecordSchema>;
export type ImageRecords = z.infer<typeof imageRecordsSchema>;
export const auditsTable = pgTable("audits", {
  id: serial("id").primaryKey(),
  userId: text("user_id").notNull().default(""),
  /** Clerk user id of the member who created this audit (workspace members; null for owner-created). */
  createdByUserId: text("created_by_user_id"),
  workspaceId: integer("workspace_id"),
  projectName: text("project_name"),
  productName: text("product_name").notNull(),
  /** Seller-provided product description from Build Your Brand upload step. */
  productDescription: text("product_description"),
  asin: text("asin"),
  brandName: text("brand_name"),
  category: text("category"),
  title: text("title").notNull(),
  bulletPoints: jsonb("bullet_points").notNull().$type<string[]>(),
  imageUrls: jsonb("image_urls").notNull().$type<string[]>(),
  targetKeywords: jsonb("target_keywords").notNull().$type<string[]>(),
  /** Raw HTML description synced from WooCommerce/Shopify store API (not AI-generated). */
  storeDescriptionHtml: text("store_description_html"),
  overallScore: integer("overall_score").notNull().default(0),
  status: text("status").notNull().default("pending"),
  result: jsonb("result").$type<AuditResult>(),
  generatedContent: jsonb("generated_content").$type<GeneratedContent>(),
  /** Snapshot of listing fields before first AI content generation (for before/after comparison). */
  sourceListingContent: jsonb("source_listing_content").$type<GeneratedContent>(),
  generatedImages: jsonb("generated_images").$type<GeneratedImages>(),
  imageRecords: jsonb("image_records").$type<ImageRecords>(),
  currentStep: integer("current_step").default(1),
  /** Product Explorer reference listings + intelligence (research only). */
  referenceResearch: jsonb("reference_research").$type<ReferenceResearchData>(),
  /** Optional child-listing variations captured on the create-listing upload step. */
  variations: jsonb("variations").$type<ListingVariationsData>(),
  /** Marketplace used for AI listing content generation (content_marketplaces.id). */
  contentMarketplaceId: integer("content_marketplace_id"),
  /** How the audit was started (Product Explorer type / workflow routing). */
  projectOrigin: text("project_origin"),
  /** When projectOrigin is build_brand_import: amazon | shopify | woocommerce | ebay | walmart */
  importMarketplace: text("import_marketplace"),
  isDeleted: integer("is_deleted").notNull().default(0),
  deletedAt: timestamp("deleted_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const insertAuditSchema = createInsertSchema(auditsTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertAudit = z.infer<typeof insertAuditSchema>;
export type Audit = typeof auditsTable.$inferSelect;
