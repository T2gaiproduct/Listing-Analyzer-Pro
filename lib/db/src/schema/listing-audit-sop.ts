export const SOP_AUDIT_PARAMETER_KEYS = [
  "title",
  "bullets",
  "description",
  "attributes",
  "images",
  "aplus",
  "video",
  "backend_seo",
  "variations",
  "compliance",
] as const;

export type SopAuditParameterKey = (typeof SOP_AUDIT_PARAMETER_KEYS)[number];

export type SopAuditParameterDef = {
  key: SopAuditParameterKey;
  label: string;
  defaultMaxPoints: number;
  /** Legacy 4-bucket field used for backward-compatible exports. */
  legacyBucket?: "title" | "bullet" | "image" | "keyword";
};

export const SOP_AUDIT_PARAMETERS: SopAuditParameterDef[] = [
  { key: "title", label: "Product Title", defaultMaxPoints: 10, legacyBucket: "title" },
  { key: "bullets", label: "Bullet Points", defaultMaxPoints: 10, legacyBucket: "bullet" },
  { key: "description", label: "Product Description", defaultMaxPoints: 5 },
  { key: "attributes", label: "Product Attributes", defaultMaxPoints: 15 },
  { key: "images", label: "Product Images", defaultMaxPoints: 20, legacyBucket: "image" },
  { key: "aplus", label: "A+ Content", defaultMaxPoints: 10 },
  { key: "video", label: "Product Video", defaultMaxPoints: 5 },
  { key: "backend_seo", label: "Backend SEO", defaultMaxPoints: 10, legacyBucket: "keyword" },
  { key: "variations", label: "Variation Accuracy", defaultMaxPoints: 5 },
  { key: "compliance", label: "Policy & Listing Compliance", defaultMaxPoints: 10 },
];

export function sopInternalClassification(overallScore: number): string {
  if (overallScore >= 90) return "Excellent";
  if (overallScore >= 80) return "Very Good";
  if (overallScore >= 70) return "Good";
  if (overallScore >= 60) return "Needs Improvement";
  return "Poor";
}

export function computeSopOverallScore(
  rows: Array<{ applicable: boolean; pointsEarned: number; pointsMax: number }>,
): { overallScore: number; pointsEarned: number; pointsApplicable: number } {
  let earned = 0;
  let applicable = 0;
  for (const row of rows) {
    if (!row.applicable || row.pointsMax <= 0) continue;
    applicable += row.pointsMax;
    earned += Math.max(0, Math.min(row.pointsEarned, row.pointsMax));
  }
  const overallScore =
    applicable > 0 ? Math.round((earned / applicable) * 1000) / 10 : 0;
  return { overallScore, pointsEarned: earned, pointsApplicable: applicable };
}