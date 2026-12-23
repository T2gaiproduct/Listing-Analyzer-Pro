import type { AuditResult as ApiAuditResult } from "@workspace/api-client-react";

type SopParameterScore = {
  key: string;
  label: string;
  pointsEarned: number;
  pointsMax: number;
  applicable: boolean;
  issues: string[];
  suggestions: string[];
};

export type AuditResult = ApiAuditResult & {
  scoringModel?: "legacy" | "sop_v1";
  sopScores?: SopParameterScore[];
  pointsEarned?: number;
  pointsApplicable?: number;
  internalClassification?: string;
  displaySop?: Partial<Record<string, boolean>>;
};
import {
  AlignLeft,
  FileText,
  Image,
  Layers,
  ListChecks,
  PlayCircle,
  Shield,
  Sparkles,
  Tag,
  Type,
} from "lucide-react";

export type AuditScoreSection = {
  id: string;
  icon: React.ElementType;
  title: string;
  score: number;
  pointsLabel?: string;
  issues: string[];
  suggestions: string[];
};

function legacySections(result: AuditResult): AuditScoreSection[] {
  const display = result.display;
  const all: AuditScoreSection[] = [
    { id: "title", icon: Type, title: "Title Analysis", ...result.titleScore },
    { id: "bullets", icon: AlignLeft, title: "Bullet Points", ...result.bulletScore },
    { id: "images", icon: Image, title: "Images", ...result.imageScore },
    { id: "keywords", icon: Tag, title: "Keywords", ...result.keywordScore },
  ];
  if (!display) return all;
  return all.filter((row) => {
    if (row.id === "title") return display.showTitle;
    if (row.id === "bullets") return display.showBullets;
    if (row.id === "images") return display.showImages;
    return display.showKeywords;
  });
}

const SOP_ICONS: Record<string, React.ElementType> = {
  title: Type,
  bullets: AlignLeft,
  description: FileText,
  attributes: ListChecks,
  images: Image,
  aplus: Sparkles,
  video: PlayCircle,
  backend_seo: Tag,
  variations: Layers,
  compliance: Shield,
};

function sopShowFlag(
  result: AuditResult,
  key: string,
): boolean {
  const d = result.displaySop;
  if (!d) return true;
  const map: Record<string, boolean | undefined> = {
    title: d.showTitle,
    bullets: d.showBullets,
    description: d.showDescription,
    attributes: d.showAttributes,
    images: d.showImages,
    aplus: d.showAplus,
    video: d.showVideo,
    backend_seo: d.showBackendSeo,
    variations: d.showVariations,
    compliance: d.showCompliance,
  };
  return map[key] !== false;
}

export function getAuditResultSections(result: AuditResult): AuditScoreSection[] {
  if (result.scoringModel === "sop_v1" && result.sopScores?.length) {
    return result.sopScores
      .filter((row) => row.applicable && sopShowFlag(result, row.key))
      .map((row) => ({
        id: row.key,
        icon: SOP_ICONS[row.key] ?? ListChecks,
        title: row.label,
        score: row.pointsMax > 0 ? Math.round((row.pointsEarned / row.pointsMax) * 100) : 0,
        pointsLabel: `${row.pointsEarned} / ${row.pointsMax} pts`,
        issues: row.issues,
        suggestions: row.suggestions,
      }));
  }
  return legacySections(result);
}