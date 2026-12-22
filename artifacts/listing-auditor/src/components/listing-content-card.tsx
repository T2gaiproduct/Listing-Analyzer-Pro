import { useMemo, useState, type ReactNode } from "react";
import { Check, CheckCircle2, Code2, Copy, Eye, FileText, Pencil, RefreshCw, Sparkles, X } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import type {
  ListingContentFieldKey,
  ListingContentFieldSource,
  ListingContentFieldSources,
} from "@/lib/listing-content-field-merge";
import { cn } from "@/lib/utils";
import { useToast } from "@/hooks/use-toast";
import { sanitizeHtmlDescription } from "@/lib/sanitize-html";
import {
  formatHtmlDescriptionForPreview,
  normalizeBulletPoints,
} from "@/lib/listing-content-format";
import type { GeneratedContent } from "@workspace/api-client-react";
import { SpecificationsFeaturesSection } from "@/components/specifications-features-section";

export type ListingContentAttribute = {
  attribute: string;
  value: string;
};

export type ListingContentView = {
  title: string;
  bulletPoints: string[];
  keywords: string[];
  htmlDescription: string;
  category?: string | null;
  attributes?: ListingContentAttribute[];
};

export function generatedContentToListingView(
  gc: GeneratedContent | null | undefined,
): ListingContentView | null {
  if (!gc?.title?.trim()) return null;
  const attributes = (gc.attributes ?? [])
    .filter((row) => row.attribute?.trim() && row.value?.trim())
    .map((row) => ({ attribute: row.attribute.trim(), value: row.value.trim() }));
  return {
    title: gc.title,
    bulletPoints: gc.bulletPoints?.filter(Boolean) ?? [],
    keywords: gc.keywords?.filter(Boolean) ?? [],
    htmlDescription: gc.htmlDescription?.trim() ?? "",
    category: (gc as { category?: string | null }).category?.trim() ?? null,
    attributes: attributes.length > 0 ? attributes : undefined,
  };
}

export function ListingContentCard({
  content,
  emptyMessage,
  accent = "slate",
  hideBulletPoints = false,
  embedded = false,
}: {
  content: ListingContentView | null | undefined;
  emptyMessage: string;
  accent?: "slate" | "orange";
  hideBulletPoints?: boolean;
  /** Render inside a parent card (no outer border or shadow). */
  embedded?: boolean;
}) {
  const { toast } = useToast();
  const [descViewMode, setDescViewMode] = useState<"preview" | "code">("preview");
  const contentBullets = hideBulletPoints
    ? []
    : normalizeBulletPoints(content?.bulletPoints?.filter(Boolean) ?? []);
  const keywords = content?.keywords?.filter(Boolean) ?? [];
  const htmlDescription = content?.htmlDescription?.trim() ?? "";
  const descriptionPreviewHtml = useMemo(
    () => (htmlDescription
      ? sanitizeHtmlDescription(formatHtmlDescriptionForPreview(htmlDescription))
      : ""),
    [htmlDescription],
  );
  const category = content?.category?.trim() ?? "";
  const attributeRows = (content?.attributes ?? []).filter(
    (row) => row.attribute?.trim() && row.value?.trim(),
  );
  const hasContent = Boolean(content?.title?.trim())
    || contentBullets.length > 0
    || keywords.length > 0
    || htmlDescription
    || category
    || attributeRows.length > 0;

  function copyText(text: string, label: string) {
    void navigator.clipboard.writeText(text).then(() => {
      toast({ title: "Copied", description: `${label} copied to clipboard.` });
    });
  }

  if (!hasContent) {
    return (
      <p className="text-[11px] text-slate-500 px-1 py-6 text-center">
        {emptyMessage}
      </p>
    );
  }

  const borderClass = accent === "orange"
    ? "border-orange-200/80"
    : "border-slate-200";
  const headerClass = accent === "orange"
    ? "bg-orange-50 border-orange-100"
    : "bg-slate-50 border-slate-100";
  const headerTextClass = accent === "orange" ? "text-orange-900" : "text-slate-700";
  const bulletBadgeClass = accent === "orange"
    ? "bg-orange-100 text-orange-600"
    : "bg-slate-100 text-slate-600";
  const keywordClass = accent === "orange"
    ? "bg-orange-50 text-orange-700 border-orange-100"
    : "bg-slate-50 text-slate-700 border-slate-200";

  const header = (
    <div className={cn("border-b px-4 py-2.5 flex items-center gap-2", headerClass)}>
      {accent === "orange" ? (
        <Sparkles className="w-3.5 h-3.5 text-orange-500" />
      ) : (
        <FileText className="w-3.5 h-3.5 text-slate-500" />
      )}
      <p className={cn("text-[10px] font-semibold", headerTextClass)}>
        {accent === "orange" ? "Generated Content" : "Current Listing"}
      </p>
    </div>
  );

  const body = (
      <div className="px-4 py-4 space-y-4">
        {content?.title?.trim() && (
          <div>
            <div className="flex items-center justify-between mb-1">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Product Title</p>
              <button
                type="button"
                onClick={() => copyText(content.title, "Title")}
                className="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium text-slate-500 hover:text-slate-700 hover:bg-slate-100"
              >
                <Copy className="w-3 h-3" />
                Copy
              </button>
            </div>
            <p className="text-[11px] font-medium text-slate-900 leading-snug whitespace-pre-wrap break-words">
              {content.title}
            </p>
          </div>
        )}

        {category && (
          <div>
            <div className="flex items-center justify-between mb-1">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Category</p>
              <button
                type="button"
                onClick={() => copyText(category, "Category")}
                className="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium text-slate-500 hover:text-slate-700 hover:bg-slate-100"
              >
                <Copy className="w-3 h-3" />
                Copy
              </button>
            </div>
            <p className="text-[11px] text-slate-700 leading-relaxed">{category}</p>
          </div>
        )}

        {contentBullets.length > 0 && (
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Bullet Points</p>
              <button
                type="button"
                onClick={() => copyText(contentBullets.join("\n"), "Bullet points")}
                className="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium text-slate-500 hover:text-slate-700 hover:bg-slate-100"
              >
                <Copy className="w-3 h-3" />
                Copy
              </button>
            </div>
            <ul className="space-y-2">
              {contentBullets.map((bullet, index) => (
                <li key={`${index}-${bullet.slice(0, 24)}`} className="flex items-start gap-2">
                  <span
                    className={cn(
                      "w-5 h-5 rounded-full text-[10px] font-bold flex items-center justify-center shrink-0 mt-0.5",
                      bulletBadgeClass,
                    )}
                    aria-hidden
                  >
                    {index + 1}
                  </span>
                  <span className="text-[11px] text-slate-700 leading-relaxed whitespace-pre-wrap break-words">
                    {bullet}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {keywords.length > 0 && (
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Tags</p>
              <button
                type="button"
                onClick={() => copyText(keywords.join(", "), "Tags")}
                className="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium text-slate-500 hover:text-slate-700 hover:bg-slate-100"
              >
                <Copy className="w-3 h-3" />
                Copy
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {keywords.map((keyword) => (
                <span
                  key={keyword}
                  className={cn(
                    "px-2 py-0.5 rounded-full text-[10px] font-medium border",
                    keywordClass,
                  )}
                >
                  {keyword}
                </span>
              ))}
            </div>
          </div>
        )}

        {htmlDescription && (
          <div>
            <div className="flex items-center justify-between mb-1.5 gap-2 flex-wrap">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Description</p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => copyText(htmlDescription, "HTML description")}
                  className="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium text-slate-500 hover:text-slate-700 hover:bg-slate-100"
                >
                  <Copy className="w-3 h-3" />
                  Copy
                </button>
                <div className="flex items-center bg-slate-100 rounded-md p-0.5">
                  <button
                    type="button"
                    onClick={() => setDescViewMode("preview")}
                    className={cn(
                      "flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium transition-all",
                      descViewMode === "preview"
                        ? "bg-white text-slate-700 shadow-sm"
                        : "text-slate-400 hover:text-slate-500",
                    )}
                  >
                    <Eye className="w-3 h-3" />
                    Preview
                  </button>
                  <button
                    type="button"
                    onClick={() => setDescViewMode("code")}
                    className={cn(
                      "flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium transition-all",
                      descViewMode === "code"
                        ? "bg-white text-slate-700 shadow-sm"
                        : "text-slate-400 hover:text-slate-500",
                    )}
                  >
                    <Code2 className="w-3 h-3" />
                    Code
                  </button>
                </div>
              </div>
            </div>
            {descViewMode === "preview" ? (
              <div
                className="amazon-listing-description prose prose-sm max-w-none text-slate-800 border border-slate-200 rounded-md p-3 bg-slate-50/50"
                dangerouslySetInnerHTML={{ __html: descriptionPreviewHtml }}
              />
            ) : (
              <pre className="text-[10px] text-slate-100 leading-relaxed border border-slate-700 rounded-md p-3 bg-slate-900 whitespace-pre-wrap break-words font-mono">
                {htmlDescription}
              </pre>
            )}
          </div>
        )}

        {attributeRows.length > 0 && (
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Attributes</p>
              <button
                type="button"
                onClick={() => copyText(
                  attributeRows.map((row) => `${row.attribute}: ${row.value}`).join("\n"),
                  "Attributes",
                )}
                className="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium text-slate-500 hover:text-slate-700 hover:bg-slate-100"
              >
                <Copy className="w-3 h-3" />
                Copy
              </button>
            </div>
            <SpecificationsFeaturesSection
              rows={attributeRows}
              showHeading={false}
              compact
              variant="panel"
              className="mt-0 pt-0 border-0"
            />
          </div>
        )}
      </div>
  );

  if (embedded) {
    return <div className="min-w-0">{body}</div>;
  }

  return (
    <div className={cn("rounded-lg border bg-white overflow-hidden", borderClass)}>
      {header}
      {body}
    </div>
  );
}

/** Adjust imported store copy per content marketplace tab (same product, channel-specific emphasis). */
export function resolveExistingContentForMarketplaceSlug(
  base: ListingContentView | null | undefined,
  slug: string | undefined,
  storeDescriptionHtml?: string | null,
): ListingContentView | null {
  if (!base?.title?.trim()
    && !(base?.bulletPoints?.length)
    && !(base?.htmlDescription?.trim())
    && !storeDescriptionHtml?.trim()) {
    return null;
  }
  const normalizedSlug = slug?.trim().toLowerCase();
  if (normalizedSlug === "shopify" || normalizedSlug === "woocommerce") {
    const title = base?.title?.trim() ?? "";
    const bulletPoints = normalizedSlug === "woocommerce"
      ? []
      : normalizeBulletPoints(base?.bulletPoints ?? []);
    return {
      title,
      bulletPoints,
      keywords: base?.keywords?.filter(Boolean) ?? [],
      htmlDescription: storeDescriptionHtml?.trim() || base?.htmlDescription?.trim() || "",
      category: base?.category ?? null,
      attributes: base?.attributes,
    };
  }
  return base ?? null;
}

function CollapsibleTextBlock({
  text,
  className,
  collapsedLines = 6,
}: {
  text: string;
  className?: string;
  collapsedLines?: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const lines = text.split("\n");
  const needsToggle = lines.length > collapsedLines;
  const visible = expanded || !needsToggle ? text : lines.slice(0, collapsedLines).join("\n");

  return (
    <div className={className}>
      <p className="text-[11px] leading-relaxed whitespace-pre-wrap break-words">{visible}</p>
      {needsToggle && (
        <button
          type="button"
          className="text-[10px] font-medium text-blue-600 hover:text-blue-800 mt-1"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}

function CompareFieldShell({
  label,
  showAiBadge,
  fieldSource,
  onPickSource,
  pickDisabled,
  onEditAi,
  editDisabled,
  onRegenerate,
  regenerateDisabled,
  regenerating,
  children,
}: {
  label: string;
  showAiBadge?: boolean;
  fieldSource?: ListingContentFieldSource;
  onPickSource?: (source: ListingContentFieldSource) => void;
  pickDisabled?: boolean;
  /** Edit AI-applied copy (pencil), same as Product Explorer optimize tab. */
  onEditAi?: () => void;
  editDisabled?: boolean;
  onRegenerate?: () => void;
  regenerateDisabled?: boolean;
  regenerating?: boolean;
  children: ReactNode;
}) {
  const showPickers = Boolean(showAiBadge && onPickSource);
  const hideSuggestionBadge = showAiBadge && fieldSource === "ai";
  return (
    <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-slate-100 bg-slate-50/80">
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-600">{label}</p>
          {showAiBadge && !hideSuggestionBadge && (
            <span className="text-[9px] font-semibold text-amber-900 bg-amber-100 px-2 py-0.5 rounded-full inline-flex items-center gap-1">
              <Sparkles className="w-3 h-3 text-amber-600" />
              AI suggestions
            </span>
          )}
          {onRegenerate && (
            <button
              type="button"
              title={`Regenerate ${label.toLowerCase()}`}
              disabled={regenerateDisabled || regenerating}
              onClick={onRegenerate}
              className={cn(
                "h-7 px-2 rounded-md border border-slate-200 bg-white inline-flex items-center gap-1 text-[10px] font-medium text-slate-600 hover:text-slate-900 hover:border-slate-300",
                (regenerateDisabled || regenerating) && "opacity-50 cursor-not-allowed",
              )}
            >
              <RefreshCw className={cn("w-3 h-3", regenerating && "animate-spin")} />
              Regenerate
            </button>
          )}
          {onEditAi && (
            <button
              type="button"
              title="Edit AI content"
              disabled={editDisabled}
              onMouseDown={(e) => e.preventDefault()}
              onClick={onEditAi}
              className={cn(
                "h-7 w-7 rounded-md border border-slate-200 bg-white flex items-center justify-center text-slate-500 hover:text-slate-800 hover:border-slate-300",
                editDisabled && "opacity-50 cursor-not-allowed",
              )}
            >
              <Pencil className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        {showPickers && (
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              title="Keep current listing"
              disabled={pickDisabled}
              onClick={() => onPickSource?.("current")}
              className={cn(
                "h-7 w-7 rounded-md border flex items-center justify-center transition-colors",
                fieldSource === "current"
                  ? "border-slate-400 bg-white text-slate-800 shadow-sm"
                  : "border-slate-200 bg-white text-slate-400 hover:text-slate-600",
                pickDisabled && "opacity-50 cursor-not-allowed",
              )}
            >
              <X className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              title="Use AI suggestion"
              disabled={pickDisabled}
              onClick={() => onPickSource?.("ai")}
              className={cn(
                "h-7 w-7 rounded-md border flex items-center justify-center transition-colors",
                fieldSource === "ai"
                  ? "border-emerald-500 bg-emerald-50 text-emerald-700 shadow-sm"
                  : "border-slate-200 bg-white text-slate-400 hover:text-emerald-600",
                pickDisabled && "opacity-50 cursor-not-allowed",
              )}
            >
              <Check className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
      <div className="px-3 py-3 space-y-3">{children}</div>
    </div>
  );
}

function compareBlockClass(selected: boolean): string {
  return cn(
    "rounded-md px-2 py-2 -mx-0.5 transition-colors",
    selected && "ring-1 ring-emerald-200 bg-emerald-50/40",
  );
}

function AiEditableAttributesPanel({
  rows,
  editDisabled,
  editingIndex,
  onEditingIndexChange,
  onRowsChange,
}: {
  rows: ListingContentAttribute[];
  editDisabled?: boolean;
  editingIndex: number | null;
  onEditingIndexChange: (index: number | null) => void;
  onRowsChange: (rows: ListingContentAttribute[]) => void;
}) {
  const displayEntries = rows
    .map((row, globalIndex) => ({ row, globalIndex }))
    .filter(
      ({ row, globalIndex }) =>
        editingIndex === globalIndex
        || (row.attribute?.trim() && row.value?.trim()),
    );

  if (displayEntries.length === 0 && editDisabled) {
    return null;
  }

  const splitAt = Math.ceil(displayEntries.length / 2);
  const columns = [
    displayEntries.slice(0, splitAt),
    displayEntries.slice(splitAt),
  ];

  const labelClass = "text-[10px] font-bold text-slate-900 shrink-0 leading-snug";
  const valueClass = "text-[10px] text-slate-700 leading-snug break-words min-w-0 flex-1 text-right";

  const renderRow = ({ row, globalIndex }: { row: ListingContentAttribute; globalIndex: number }) => {
    const isEditing = editingIndex === globalIndex;
    return (
      <div
        key={`attr-${globalIndex}-${row.attribute}`}
        className={cn(
          "flex items-start gap-2 px-2.5 py-1.5 sm:px-3 sm:py-2 border-b border-slate-100 last:border-b-0",
          isEditing && "bg-orange-50/40",
        )}
      >
        {isEditing ? (
          <div className="flex-1 min-w-0 space-y-1.5">
            <Input
              className="h-8 text-[10px]"
              placeholder="Attribute name"
              value={row.attribute}
              onChange={(e) => {
                const next = rows.map((r, i) =>
                  i === globalIndex ? { ...r, attribute: e.target.value } : r,
                );
                onRowsChange(next);
              }}
              autoFocus
            />
            <Input
              className="h-8 text-[10px]"
              placeholder="Value"
              value={row.value}
              onChange={(e) => {
                const next = rows.map((r, i) =>
                  i === globalIndex ? { ...r, value: e.target.value } : r,
                );
                onRowsChange(next);
              }}
            />
          </div>
        ) : (
          <>
            <div className="flex-1 min-w-0 flex items-start justify-between gap-3">
              <span className={labelClass}>{row.attribute}</span>
              <span className={valueClass}>{row.value}</span>
            </div>
            {!editDisabled && (
              <button
                type="button"
                title="Edit this attribute"
                className="h-7 w-7 shrink-0 rounded-md border border-slate-200 bg-white flex items-center justify-center text-slate-500 hover:text-slate-800 hover:border-slate-300"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onEditingIndexChange(globalIndex)}
              >
                <Pencil className="w-3.5 h-3.5" />
              </button>
            )}
          </>
        )}
        {isEditing && (
          <button
            type="button"
            title="Done editing"
            className="h-7 w-7 shrink-0 rounded-md border border-emerald-200 bg-emerald-50 flex items-center justify-center text-emerald-700 hover:bg-emerald-100"
            onClick={() => {
              const cleaned = rows.filter(
                (r) => r.attribute?.trim() && r.value?.trim(),
              );
              if (cleaned.length !== rows.length) onRowsChange(cleaned);
              onEditingIndexChange(null);
            }}
          >
            <Check className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-2">
      <div className="rounded-md border border-slate-200 bg-white overflow-hidden">
        <div className="grid grid-cols-1 sm:grid-cols-2 sm:divide-x divide-slate-100">
          {columns.map((columnRows, colIndex) =>
            columnRows.length > 0 ? (
              <div
                key={colIndex}
                className={cn(colIndex > 0 && "border-t sm:border-t-0 border-slate-100")}
              >
                {columnRows.map((entry) => renderRow(entry))}
              </div>
            ) : null,
          )}
        </div>
      </div>
      {!editDisabled && (
        <button
          type="button"
          className="text-[10px] font-medium text-orange-600 hover:text-orange-800"
          onClick={() => {
            const next = [...rows, { attribute: "", value: "" }];
            onRowsChange(next);
            onEditingIndexChange(next.length - 1);
          }}
        >
          + Add attribute
        </button>
      )}
    </div>
  );
}

export function listingViewToGenerated(view: ListingContentView | null): GeneratedContent {
  return {
    title: view?.title ?? "",
    bulletPoints: view?.bulletPoints ?? [],
    keywords: view?.keywords ?? [],
    htmlDescription: view?.htmlDescription ?? "",
    attributes: view?.attributes,
  };
}

export function cloneListingContentView(view: ListingContentView): ListingContentView {
  return {
    ...view,
    bulletPoints: [...view.bulletPoints],
    keywords: [...view.keywords],
    attributes: view.attributes?.map((row) => ({ ...row })),
  };
}

export function ListingMarketplaceContentCompare({
  existing,
  optimized,
  marketplaceName,
  fieldSources,
  onFieldSourceChange,
  fieldPickDisabled,
  editDisabled,
  editingField,
  onEditingFieldChange,
  editingAttributeIndex,
  onEditingAttributeIndexChange,
  onOptimizedFieldChange,
  onRegenerateSection,
  regeneratingSection,
  regeneratingBulletIndex,
  keptBulletIndexes,
  onKeptBulletIndexesChange,
  keptKeywordIndexes,
  onKeptKeywordIndexesChange,
}: {
  existing: ListingContentView | null;
  optimized: ListingContentView | null;
  marketplaceName?: string;
  fieldSources?: ListingContentFieldSources;
  onFieldSourceChange?: (field: ListingContentFieldKey, source: ListingContentFieldSource) => void;
  fieldPickDisabled?: boolean;
  /** Pencil edit only — not tied to generate/optimize permissions. */
  editDisabled?: boolean;
  editingField?: ListingContentFieldKey | null;
  onEditingFieldChange?: (field: ListingContentFieldKey | null) => void;
  editingAttributeIndex?: number | null;
  onEditingAttributeIndexChange?: (index: number | null) => void;
  onOptimizedFieldChange?: (
    field: ListingContentFieldKey,
    value: string | string[] | ListingContentAttribute[],
  ) => void;
  onRegenerateSection?: (
    section: "title" | "bulletPoints" | "keywords" | "htmlDescription",
    options?: { bulletIndex?: number },
  ) => void;
  regeneratingSection?: "title" | "bulletPoints" | "keywords" | "htmlDescription" | null;
  regeneratingBulletIndex?: number | null;
  keptBulletIndexes?: number[];
  onKeptBulletIndexesChange?: (indexes: number[]) => void;
  keptKeywordIndexes?: number[];
  onKeptKeywordIndexesChange?: (indexes: number[]) => void;
}) {
  const [editingBulletIndex, setEditingBulletIndex] = useState<number | null>(null);
  const [editingKeywordIndex, setEditingKeywordIndex] = useState<number | null>(null);
  const sourceFor = (field: ListingContentFieldKey): ListingContentFieldSource =>
    fieldSources?.[field] ?? "ai";
  const pick = (field: ListingContentFieldKey) => (source: ListingContentFieldSource) => {
    onFieldSourceChange?.(field, source);
  };
  const existingBullets = normalizeBulletPoints(existing?.bulletPoints ?? []);
  const optimizedBullets = normalizeBulletPoints(optimized?.bulletPoints ?? []);
  const existingKeywords = existing?.keywords?.filter(Boolean) ?? [];
  // Keep original indexes while editing so clearing one chip does not drop the others.
  const optimizedKeywordList = optimized?.keywords ?? [];
  const optimizedKeywords = optimizedKeywordList.map((keyword) => keyword.trim()).filter(Boolean);
  const existingDesc = existing?.htmlDescription?.trim() ?? "";
  const optimizedDesc = optimized?.htmlDescription?.trim() ?? "";
  const optimizedPreview = useMemo(
    () => (optimizedDesc
      ? sanitizeHtmlDescription(formatHtmlDescriptionForPreview(optimizedDesc))
      : ""),
    [optimizedDesc],
  );
  const existingPreview = useMemo(
    () => (existingDesc
      ? sanitizeHtmlDescription(formatHtmlDescriptionForPreview(existingDesc))
      : ""),
    [existingDesc],
  );

  const hasExisting = Boolean(existing?.title?.trim())
    || existingBullets.length > 0
    || existingKeywords.length > 0
    || existingDesc
    || (existing?.attributes?.length ?? 0) > 0;
  const hasOptimized = Boolean(optimized?.title?.trim())
    || optimizedBullets.length > 0
    || optimizedKeywords.length > 0
    || optimizedDesc
    || (optimized?.attributes?.length ?? 0) > 0;

  if (!hasExisting && !hasOptimized) {
    return (
      <p className="text-[11px] text-slate-500 px-4 py-6 text-center">
        No listing content to compare yet.
      </p>
    );
  }

  return (
    <div className="px-4 py-4 space-y-4 min-w-0">
      {(existing?.title?.trim() || optimized?.title?.trim()) && (() => {
        const titleDiff = Boolean(optimized?.title?.trim() && optimized.title.trim() !== (existing?.title?.trim() ?? ""));
        const titleSource = sourceFor("title");
        return (
        <CompareFieldShell
          label="Product title"
          showAiBadge={titleDiff}
          fieldSource={titleSource}
          onPickSource={titleDiff ? pick("title") : undefined}
          pickDisabled={fieldPickDisabled}
          onEditAi={
            optimized?.title?.trim() && onOptimizedFieldChange
              ? () => onEditingFieldChange?.("title")
              : undefined
          }
          editDisabled={editDisabled ?? fieldPickDisabled}
          onRegenerate={onRegenerateSection ? () => onRegenerateSection("title") : undefined}
          regenerateDisabled={fieldPickDisabled || Boolean(regeneratingSection)}
          regenerating={regeneratingSection === "title"}
        >
          {hasExisting && existing?.title?.trim() && (
            <div className={compareBlockClass(titleSource === "current")}>
              <p className="text-[9px] font-semibold uppercase tracking-wide text-slate-400 mb-1">Current</p>
              <p className="text-[11px] text-slate-500 leading-snug">{existing.title}</p>
            </div>
          )}
          {optimized?.title?.trim() && (
            <div className={compareBlockClass(titleSource === "ai")}>
              <p className="text-[9px] font-semibold uppercase tracking-wide text-orange-600 mb-1">AI suggests</p>
              {editingField === "title" ? (
                <Textarea
                  className="text-[11px] min-h-[4.5rem]"
                  value={optimized.title}
                  onChange={(e) => onOptimizedFieldChange?.("title", e.target.value)}
                  onBlur={() => onEditingFieldChange?.(null)}
                  autoFocus
                />
              ) : (
                <p className="text-[11px] font-medium text-slate-900 leading-snug">{optimized.title}</p>
              )}
            </div>
          )}
        </CompareFieldShell>
        );
      })()}

      {(existingBullets.length > 0 || optimizedBullets.length > 0) && (() => {
        const bulletsDiff = optimizedBullets.length > 0
          && JSON.stringify(existingBullets) !== JSON.stringify(optimizedBullets);
        const bulletSource = sourceFor("bulletPoints");
        return (
        <CompareFieldShell
          label="Bullet points"
          showAiBadge={bulletsDiff}
          fieldSource={bulletSource}
          onPickSource={bulletsDiff ? pick("bulletPoints") : undefined}
          pickDisabled={fieldPickDisabled}
          editDisabled={editDisabled ?? fieldPickDisabled}
          onRegenerate={onRegenerateSection ? () => onRegenerateSection("bulletPoints") : undefined}
          regenerateDisabled={fieldPickDisabled || Boolean(regeneratingSection) || regeneratingBulletIndex != null}
          regenerating={regeneratingSection === "bulletPoints" && regeneratingBulletIndex == null}
        >
          {existingBullets.length > 0 && (
            <div className={compareBlockClass(bulletSource === "current")}>
              <p className="text-[9px] font-semibold uppercase tracking-wide text-slate-400 mb-1.5">Current</p>
              <CollapsibleTextBlock
                className="text-slate-500"
                text={existingBullets.map((b, i) => `${i + 1}. ${b}`).join("\n")}
              />
            </div>
          )}
          {optimizedBullets.length > 0 && (
            <div className={compareBlockClass(bulletSource === "ai")}>
              <p className="text-[9px] font-semibold uppercase tracking-wide text-orange-600 mb-1.5">AI suggests</p>
              {onRegenerateSection && (
                <p className="text-[10px] text-slate-500 mb-1.5">
                  Use the refresh icon to regenerate one bullet. Checked bullets stay when you regenerate the whole section. Use the pencil to edit a bullet.
                </p>
              )}
              <ul className="space-y-2">
                {optimizedBullets.map((bullet, index) => {
                  const kept = (keptBulletIndexes ?? optimizedBullets.map((_, i) => i)).includes(index);
                  return (
                    <li key={`${index}-${bullet.slice(0, 20)}`} className="flex gap-2 text-[11px] text-slate-800 leading-relaxed">
                      <Checkbox
                        checked={kept}
                        disabled={fieldPickDisabled}
                        onCheckedChange={(checked) => {
                          const current = keptBulletIndexes ?? optimizedBullets.map((_, i) => i);
                          const next = checked
                            ? Array.from(new Set([...current, index])).sort((a, b) => a - b)
                            : current.filter((i) => i !== index);
                          onKeptBulletIndexesChange?.(next);
                        }}
                        aria-label={`Keep bullet ${index + 1}`}
                        className="mt-0.5"
                      />
                      {editingBulletIndex === index ? (
                        <Textarea
                          className="text-[11px] min-h-[3.5rem] flex-1"
                          value={bullet}
                          onChange={(e) => {
                            const next = [...optimizedBullets];
                            next[index] = e.target.value;
                            onOptimizedFieldChange?.("bulletPoints", next);
                          }}
                          onBlur={() => setEditingBulletIndex(null)}
                          autoFocus
                        />
                      ) : (
                        <span className="whitespace-pre-wrap break-words flex-1">{bullet}</span>
                      )}
                      {onRegenerateSection && (
                        <button
                          type="button"
                          title={`Regenerate bullet ${index + 1}`}
                          disabled={
                            fieldPickDisabled
                            || Boolean(regeneratingSection)
                            || regeneratingBulletIndex != null
                            || editingBulletIndex === index
                          }
                          onClick={() => onRegenerateSection("bulletPoints", { bulletIndex: index })}
                          className="h-6 w-6 shrink-0 rounded-md border border-slate-200 bg-white flex items-center justify-center text-slate-500 hover:text-slate-800 disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          <RefreshCw className={cn("w-3 h-3", regeneratingBulletIndex === index && "animate-spin")} />
                        </button>
                      )}
                      <button
                        type="button"
                        title={`Edit bullet ${index + 1}`}
                        disabled={editDisabled ?? fieldPickDisabled}
                        onClick={() => setEditingBulletIndex(index)}
                        className="h-6 w-6 shrink-0 rounded-md border border-slate-200 bg-white flex items-center justify-center text-slate-500 hover:text-slate-800"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </CompareFieldShell>
        );
      })()}

      {(existingKeywords.length > 0 || optimizedKeywords.length > 0) && (() => {
        const kwDiff = optimizedKeywords.length > 0
          && JSON.stringify(existingKeywords) !== JSON.stringify(optimizedKeywords);
        const kwSource = sourceFor("keywords");
        return (
        <CompareFieldShell
          label="Tags / keywords"
          showAiBadge={kwDiff}
          fieldSource={kwSource}
          onPickSource={kwDiff ? pick("keywords") : undefined}
          pickDisabled={fieldPickDisabled}
          editDisabled={editDisabled ?? fieldPickDisabled}
          onRegenerate={onRegenerateSection ? () => onRegenerateSection("keywords") : undefined}
          regenerateDisabled={fieldPickDisabled || Boolean(regeneratingSection)}
          regenerating={regeneratingSection === "keywords"}
        >
          {existingKeywords.length > 0 && (
            <div className={compareBlockClass(kwSource === "current")}>
              <p className="text-[9px] font-semibold uppercase tracking-wide text-slate-400 mb-1.5">Current</p>
              <p className="text-[11px] text-slate-500 leading-relaxed">{existingKeywords.join(", ")}</p>
            </div>
          )}
          {optimizedKeywordList.length > 0 && (
            <div className={compareBlockClass(kwSource === "ai")}>
              <p className="text-[9px] font-semibold uppercase tracking-wide text-orange-600 mb-1.5">AI suggests</p>
              {onRegenerateSection && (
                <p className="text-[10px] text-slate-500 mb-1.5">
                  Checked keywords stay. Uncheck any you want replaced. Click a keyword to edit it.
                </p>
              )}
              <div className="flex flex-wrap gap-1.5">
                {optimizedKeywordList.map((keyword, index) => {
                  const editing = editingKeywordIndex === index;
                  if (!keyword.trim() && !editing) return null;
                  const kept = (keptKeywordIndexes ?? optimizedKeywordList.map((_, i) => i)).includes(index);
                  return (
                    <div
                      key={`keyword-${index}`}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-md border px-1.5 py-1",
                        kept ? "border-orange-200 bg-orange-50/70" : "border-slate-200 bg-slate-50 opacity-70",
                      )}
                    >
                      <Checkbox
                        checked={kept}
                        disabled={fieldPickDisabled}
                        onCheckedChange={(checked) => {
                          const current = keptKeywordIndexes ?? optimizedKeywordList.map((_, i) => i);
                          const next = checked
                            ? Array.from(new Set([...current, index])).sort((a, b) => a - b)
                            : current.filter((i) => i !== index);
                          onKeptKeywordIndexesChange?.(next);
                        }}
                        aria-label={`Keep keyword ${keyword || index + 1}`}
                      />
                      {editing ? (
                        <Input
                          className="h-6 min-w-[8rem] w-40 text-[11px]"
                          value={keyword}
                          onChange={(e) => {
                            const next = [...optimizedKeywordList];
                            next[index] = e.target.value;
                            onOptimizedFieldChange?.("keywords", next);
                          }}
                          onBlur={() => {
                            const trimmed = keyword.trim();
                            if (!trimmed) {
                              const next = optimizedKeywordList.filter((_, i) => i !== index);
                              onOptimizedFieldChange?.("keywords", next);
                              if (keptKeywordIndexes) {
                                onKeptKeywordIndexesChange?.(
                                  keptKeywordIndexes
                                    .filter((i) => i !== index)
                                    .map((i) => (i > index ? i - 1 : i)),
                                );
                              }
                            } else if (trimmed !== keyword) {
                              const next = [...optimizedKeywordList];
                              next[index] = trimmed;
                              onOptimizedFieldChange?.("keywords", next);
                            }
                            setEditingKeywordIndex(null);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              (e.target as HTMLInputElement).blur();
                            }
                          }}
                          autoFocus
                        />
                      ) : (
                        <button
                          type="button"
                          className="text-[11px] text-slate-800"
                          onClick={() => setEditingKeywordIndex(index)}
                        >
                          {keyword}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </CompareFieldShell>
        );
      })()}

      {(existingDesc || optimizedDesc) && (() => {
        const descDiff = Boolean(optimizedDesc && optimizedDesc !== existingDesc);
        const descSource = sourceFor("htmlDescription");
        return (
        <CompareFieldShell
          label="Description"
          showAiBadge={descDiff}
          fieldSource={descSource}
          onPickSource={descDiff ? pick("htmlDescription") : undefined}
          pickDisabled={fieldPickDisabled}
          onEditAi={
            optimizedDesc && onOptimizedFieldChange
              ? () => onEditingFieldChange?.("htmlDescription")
              : undefined
          }
          editDisabled={editDisabled ?? fieldPickDisabled}
          onRegenerate={onRegenerateSection ? () => onRegenerateSection("htmlDescription") : undefined}
          regenerateDisabled={fieldPickDisabled || Boolean(regeneratingSection)}
          regenerating={regeneratingSection === "htmlDescription"}
        >
          {existingDesc && (
            <div className={compareBlockClass(descSource === "current")}>
              <p className="text-[9px] font-semibold uppercase tracking-wide text-slate-400 mb-1.5">Current</p>
              <div
                className="text-[11px] text-slate-500 prose prose-sm max-w-none amazon-listing-description border border-slate-100 rounded-md p-2 bg-slate-50/50"
                dangerouslySetInnerHTML={{ __html: existingPreview }}
              />
            </div>
          )}
          {optimizedDesc && (
            <div className={compareBlockClass(descSource === "ai")}>
              <p className="text-[9px] font-semibold uppercase tracking-wide text-orange-600 mb-1.5">AI suggests</p>
              {editingField === "htmlDescription" ? (
                <Textarea
                  className="text-[11px] min-h-[8rem] font-mono"
                  value={optimizedDesc}
                  onChange={(e) => onOptimizedFieldChange?.("htmlDescription", e.target.value)}
                  onBlur={() => onEditingFieldChange?.(null)}
                  autoFocus
                />
              ) : (
                <div
                  className="text-[11px] text-slate-800 prose prose-sm max-w-none amazon-listing-description border border-orange-100 rounded-md p-2 bg-orange-50/30"
                  dangerouslySetInnerHTML={{ __html: optimizedPreview }}
                />
              )}
            </div>
          )}
        </CompareFieldShell>
        );
      })()}

      {((existing?.attributes?.length ?? 0) > 0 || (optimized?.attributes?.length ?? 0) > 0) && (() => {
        const attrDiff = (optimized?.attributes?.length ?? 0) > 0
          && JSON.stringify(existing?.attributes ?? []) !== JSON.stringify(optimized?.attributes ?? []);
        const attrSource = sourceFor("attributes");
        return (
        <CompareFieldShell
          label="Attributes"
          showAiBadge={attrDiff}
          fieldSource={attrSource}
          onPickSource={attrDiff ? pick("attributes") : undefined}
          pickDisabled={fieldPickDisabled}
        >
          {(existing?.attributes?.length ?? 0) > 0 && (
            <div className={compareBlockClass(attrSource === "current")}>
              <p className="text-[9px] font-semibold uppercase tracking-wide text-slate-400 mb-1.5">Current</p>
              <SpecificationsFeaturesSection
                rows={existing?.attributes ?? []}
                showHeading={false}
                compact
                variant="panel"
                className="mt-0 pt-0 border-0"
              />
            </div>
          )}
          {(optimized?.attributes?.length ?? 0) > 0 && (
            <div className={compareBlockClass(attrSource === "ai")}>
              <p className="text-[9px] font-semibold uppercase tracking-wide text-orange-600 mb-1.5">AI suggests</p>
              <AiEditableAttributesPanel
                rows={optimized?.attributes ?? []}
                editDisabled={editDisabled ?? fieldPickDisabled}
                editingIndex={editingAttributeIndex ?? null}
                onEditingIndexChange={(index) => {
                  onEditingAttributeIndexChange?.(index);
                  if (index != null) onEditingFieldChange?.(null);
                }}
                onRowsChange={(nextRows) => onOptimizedFieldChange?.("attributes", nextRows)}
              />
            </div>
          )}
        </CompareFieldShell>
        );
      })()}

      {!hasOptimized && hasExisting && (
        <p className="text-[10px] text-slate-500 text-center pt-1">
          Click Generate to create optimized copy for this marketplace tab.
        </p>
      )}
    </div>
  );
}

export function ListingSuggestionsCard({ suggestions }: { suggestions: string[] }) {
  if (suggestions.length === 0) return null;
  return (
    <div className="rounded-lg border border-orange-200/80 bg-orange-50/40 p-4 space-y-2.5">
      <p className="text-[11px] font-semibold text-orange-900 flex items-center gap-1.5">
        <Sparkles className="w-3.5 h-3.5 text-orange-500" />
        Improvement suggestions
      </p>
      <ul className="space-y-1.5">
        {suggestions.map((suggestion) => (
          <li key={suggestion} className="text-[11px] text-slate-700 leading-relaxed flex gap-1.5">
            <CheckCircle2 className="w-3 h-3 text-orange-500/80 shrink-0 mt-0.5" />
            <span>{suggestion}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
