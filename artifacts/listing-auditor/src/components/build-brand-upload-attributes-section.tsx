import {
  forwardRef,
  useCallback,
  useImperativeHandle,
  useMemo,
  useState,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link2, Loader2, Plus, Sparkles, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { ApiFetchError, fetchJson } from "@/lib/api-fetch";
import {
  applyUnitsToUploadAttributes,
  areMandatoryUploadAttributesComplete,
  MANDATORY_UPLOAD_ATTRIBUTES,
  normalizeMandatoryUploadAttributes,
  validateMandatoryUploadAttributes,
} from "@/lib/mandatory-upload-attributes";
import {
  REFERENCE_RESEARCH_SLOT_COUNT,
  SELLER_PRODUCT_DETAIL_MAX,
  type ReferenceResearchData,
  type ReferenceResearchSlot,
  type SellerProductDetail,
} from "@/lib/reference-research";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

/** Flat inputs on Build Your Brand Upload — no shadow, full width, orange focus ring. */
export const UPLOAD_TAB_FIELD_CLASS =
  "w-full max-w-none border-border rounded-xl shadow-none focus-visible:shadow-none focus-visible:ring-2 focus-visible:ring-orange-200/80 focus-visible:border-orange-400";

function activeReferenceSlots(slots: ReferenceResearchSlot[] | undefined): ReferenceResearchSlot[] {
  return (slots ?? []).filter((s) => s.url.trim() || s.notes.trim());
}

function trimProductDetailsForSave(rows: SellerProductDetail[]): SellerProductDetail[] | undefined {
  const withUnits = applyUnitsToUploadAttributes(rows);
  const trimmed = withUnits
    .map((row) => ({
      attribute: row.attribute.trim(),
      value: row.value.trim(),
    }))
    .filter((row) => row.attribute || row.value);
  return trimmed.length > 0 ? trimmed : undefined;
}

function slotsForApi(dynamicSlots: ReferenceResearchSlot[]): ReferenceResearchSlot[] {
  return dynamicSlots.slice(0, REFERENCE_RESEARCH_SLOT_COUNT);
}

export type BuildBrandUploadAttributesHandle = {
  getProductDetails: () => SellerProductDetail[];
  validateMandatory: () =>
    | { ok: true }
    | { ok: false; missing: string[]; errors: Array<{ field: string; message: string }> };
  flushPersist: (opts?: { enforceMandatory?: boolean }) => Promise<ReferenceResearchData | null>;
};

export const BuildBrandUploadAttributesSection = forwardRef<
  BuildBrandUploadAttributesHandle,
  {
    auditId: number | null;
    initialData?: ReferenceResearchData | null;
    creditLabel?: string;
    onEnsureAudit: () => Promise<number | null>;
    onResearchUpdated?: (data: ReferenceResearchData) => void;
  }
>(function BuildBrandUploadAttributesSection(
  {
    auditId,
    initialData,
    creditLabel = "1 AI credit",
    onEnsureAudit,
    onResearchUpdated,
  },
  ref,
) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [productDetails, setProductDetails] = useState<SellerProductDetail[]>(() =>
    normalizeMandatoryUploadAttributes(initialData?.productDetails),
  );
  const [referenceSlots, setReferenceSlots] = useState<ReferenceResearchSlot[]>(() =>
    activeReferenceSlots(initialData?.slots),
  );
  const [analyzedAt, setAnalyzedAt] = useState(initialData?.analyzedAt);
  const [fetchErrors, setFetchErrors] = useState(initialData?.fetchErrors);
  const [saving, setSaving] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [showValidation, setShowValidation] = useState(false);

  const hasAnalyzeInput = useMemo(
    () => referenceSlots.some((s) => s.url.trim() || s.notes.trim()),
    [referenceSlots],
  );

  const validation = useMemo(
    () => validateMandatoryUploadAttributes(productDetails),
    [productDetails],
  );

  const resolveAuditId = useCallback(async (): Promise<number | null> => {
    if (auditId && auditId > 0) return auditId;
    return onEnsureAudit();
  }, [auditId, onEnsureAudit]);

  const persist = useCallback(
    async (overrides?: {
      productDetails?: SellerProductDetail[];
      slots?: ReferenceResearchSlot[];
      enforceMandatory?: boolean;
    }) => {
      const nextDetails = applyUnitsToUploadAttributes(
        overrides?.productDetails ?? productDetails,
      );
      if (overrides?.enforceMandatory) {
        const check = validateMandatoryUploadAttributes(nextDetails);
        if (!check.ok) {
          setShowValidation(true);
          setProductDetails(normalizeMandatoryUploadAttributes(nextDetails));
          toast({
            title: "Required attributes invalid",
            description: check.errors[0]?.message
              ?? `Fix ${check.errors.length} attribute field(s) before continuing.`,
            variant: "destructive",
          });
          return null;
        }
      }
      const id = await resolveAuditId();
      if (!id) return null;
      setSaving(true);
      try {
        setProductDetails(normalizeMandatoryUploadAttributes(nextDetails));
        const payload: ReferenceResearchData & { enforceMandatoryAttributes?: boolean } = {
          slots: slotsForApi(overrides?.slots ?? referenceSlots),
          productDetails: trimProductDetailsForSave(nextDetails),
          analyzedAt,
          fetchErrors,
          ...(overrides?.enforceMandatory ? { enforceMandatoryAttributes: true } : {}),
        };
        const saved = await fetchJson<ReferenceResearchData>(
          `${basePath}/api/audits/${id}/reference-research`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          },
        );
        onResearchUpdated?.(saved);
        return saved;
      } catch (err) {
        toast({
          title: "Could not save attributes",
          description: err instanceof ApiFetchError ? err.message : "Please try again.",
          variant: "destructive",
        });
        return null;
      } finally {
        setSaving(false);
      }
    },
    [analyzedAt, fetchErrors, onResearchUpdated, productDetails, referenceSlots, resolveAuditId, toast],
  );

  useImperativeHandle(
    ref,
    () => ({
      getProductDetails: () => applyUnitsToUploadAttributes(productDetails),
      validateMandatory: () => {
        const check = validateMandatoryUploadAttributes(productDetails);
        setShowValidation(true);
        if (!check.ok) {
          return { ok: false as const, missing: check.missing, errors: check.errors };
        }
        return { ok: true as const };
      },
      flushPersist: (opts) => persist({ enforceMandatory: opts?.enforceMandatory === true }),
    }),
    [persist, productDetails],
  );

  async function handleAnalyze() {
    if (!hasAnalyzeInput) return;
    const id = await resolveAuditId();
    if (!id) return;
    setAnalyzing(true);
    try {
      await persist();
      const slots = slotsForApi(referenceSlots);
      const result = await fetchJson<ReferenceResearchData>(
        `${basePath}/api/audits/${id}/reference-research/analyze`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ slots }),
        },
      );
      setReferenceSlots(activeReferenceSlots(result.slots));
      setAnalyzedAt(result.analyzedAt);
      setFetchErrors(result.fetchErrors);
      if (result.productDetails?.length) {
        // Prefer already-filled seller values; fill blanks from research suggestions.
        const merged = normalizeMandatoryUploadAttributes([
          ...result.productDetails,
          ...productDetails,
        ]);
        setProductDetails(merged);
        void persist({ productDetails: merged });
      }
      onResearchUpdated?.(result);
      void refreshCredits();
      toast({
        title: "Reference analysis complete",
        description: `Attribute suggestions updated. ${creditLabel} was used.`,
      });
    } catch (err) {
      toast({
        title: "Analyze failed",
        description: err instanceof ApiFetchError ? err.message : "Analysis failed.",
        variant: "destructive",
      });
    } finally {
      setAnalyzing(false);
    }
  }

  async function refreshCredits() {
    try {
      const { refreshCreditBalances } = await import("@/lib/credit-queries");
      await refreshCreditBalances(queryClient);
    } catch {
      /* non-fatal */
    }
  }

  const updateReference = (index: number, patch: Partial<ReferenceResearchSlot>) => {
    setReferenceSlots((prev) => prev.map((slot, i) => (i === index ? { ...slot, ...patch } : slot)));
  };

  const removeReference = (index: number) => {
    const next = referenceSlots.filter((_, i) => i !== index);
    setReferenceSlots(next);
    void persist({ slots: next });
  };

  const addReference = () => {
    if (referenceSlots.length >= REFERENCE_RESEARCH_SLOT_COUNT) return;
    setReferenceSlots((prev) => [...prev, { url: "", notes: "" }]);
  };

  const updateRowValue = (index: number, value: string) => {
    setProductDetails((prev) => prev.map((r, i) => (i === index ? { ...r, value } : r)));
  };

  const updateCustomAttributeName = (index: number, attribute: string) => {
    setProductDetails((prev) => prev.map((r, i) => (i === index ? { ...r, attribute } : r)));
  };

  const mandatoryCount = MANDATORY_UPLOAD_ATTRIBUTES.length;
  const customRows = productDetails.slice(mandatoryCount);

  return (
    <div className="w-full max-w-none space-y-4 pt-2 border-t border-border">
      <div className="flex items-center gap-2">
        <div className="w-8 h-8 rounded-lg bg-orange-100 flex items-center justify-center">
          <Link2 className="w-4 h-4 text-orange-500" />
        </div>
        <div>
          <p className="text-xs font-semibold text-foreground">Attributes</p>
          <p className="text-xs text-muted-foreground">
            All listed fields are required. Length uses cm; weight uses kg. Add extra attributes if needed.
          </p>
        </div>
      </div>

      <div className="w-full grid grid-cols-1 md:grid-cols-2 gap-3">
        {MANDATORY_UPLOAD_ATTRIBUTES.map((def, index) => {
          const row = productDetails[index] ?? { attribute: def.name, value: "" };
          const fieldError = showValidation ? validation.errorByField[def.name] : undefined;
          return (
            <label
              key={def.name}
              className={`block space-y-1 min-w-0 rounded-xl border p-3 sm:p-4 ${
                fieldError ? "border-red-300 bg-red-50/40" : "border-border bg-muted/20"
              }`}
            >
              <span className="text-xs font-medium text-foreground">
                {def.name}
                <span className="text-red-500"> *</span>
                {def.unit ? (
                  <span className="ml-1 text-[10px] font-normal text-muted-foreground">({def.unit})</span>
                ) : null}
              </span>
              <div className="relative">
                <Input
                  value={row.value}
                  placeholder={def.placeholder}
                  inputMode={def.inputMode}
                  required
                  aria-required
                  aria-invalid={Boolean(fieldError)}
                  className={`${UPLOAD_TAB_FIELD_CLASS} h-10 sm:h-11 text-sm ${def.unit ? "pr-12" : ""} ${
                    fieldError ? "border-red-400 focus-visible:ring-red-200" : ""
                  }`}
                  onChange={(e) => updateRowValue(index, e.target.value)}
                  onBlur={() => void persist()}
                />
                {def.unit ? (
                  <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-muted-foreground">
                    {def.unit}
                  </span>
                ) : null}
              </div>
              {fieldError ? (
                <p className="text-[11px] text-red-600">{fieldError}</p>
              ) : null}
            </label>
          );
        })}
      </div>

      {customRows.length > 0 && (
        <div className="w-full space-y-3">
          <p className="text-xs font-semibold text-foreground">Additional attributes</p>
          {customRows.map((row, customIndex) => {
            const index = mandatoryCount + customIndex;
            return (
              <div
                key={`custom-attr-${index}`}
                className="grid w-full grid-cols-1 md:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.75fr)_auto] gap-3 items-start rounded-xl border border-border bg-muted/20 p-3 sm:p-4"
              >
                <label className="block space-y-1 min-w-0">
                  <span className="text-xs font-medium text-foreground">Attribute name</span>
                  <Input
                    value={row.attribute}
                    placeholder="Custom attribute"
                    className={`${UPLOAD_TAB_FIELD_CLASS} h-10 sm:h-11 text-sm`}
                    onChange={(e) => updateCustomAttributeName(index, e.target.value)}
                    onBlur={() => void persist()}
                  />
                </label>
                <label className="block space-y-1 min-w-0 md:col-span-2 xl:col-span-1">
                  <span className="text-xs font-medium text-foreground">Value</span>
                  <Input
                    value={row.value}
                    placeholder="Value"
                    className={`${UPLOAD_TAB_FIELD_CLASS} h-10 sm:h-11 text-sm`}
                    onChange={(e) => updateRowValue(index, e.target.value)}
                    onBlur={() => void persist()}
                  />
                </label>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-10 w-10 shrink-0 text-muted-foreground hover:text-red-600 md:col-span-2 xl:col-span-1 md:justify-self-end xl:justify-self-auto sm:mt-6"
                  onClick={() => {
                    const next = productDetails.filter((_, i) => i !== index);
                    const normalized = normalizeMandatoryUploadAttributes(next);
                    setProductDetails(normalized);
                    void persist({ productDetails: normalized });
                  }}
                  aria-label="Remove attribute"
                >
                  <Trash2 className="w-4 h-4" />
                </Button>
              </div>
            );
          })}
        </div>
      )}

      <Button
        type="button"
        variant="outline"
        size="sm"
        className="rounded-xl text-xs"
        disabled={productDetails.length >= SELLER_PRODUCT_DETAIL_MAX || saving}
        onClick={() =>
          setProductDetails((prev) => [
            ...normalizeMandatoryUploadAttributes(prev),
            { attribute: "", value: "" },
          ])
        }
      >
        <Plus className="w-3.5 h-3.5 mr-1.5" />
        Add attribute
      </Button>

      {showValidation && !validation.ok && (
        <p className="text-xs text-red-600">
          Fix {validation.errors.length} required attribute
          {validation.errors.length === 1 ? "" : "s"} before Save & Continue
          {validation.errors[0] ? `: ${validation.errors[0].message}` : ""}.
        </p>
      )}

      <div className="rounded-xl border border-amber-200/80 bg-amber-50/60 px-3 py-2 text-[11px] text-amber-900 leading-relaxed">
        Add competitor or marketplace URLs to analyze common attributes. Research signals do not copy into your listing.
        <span className="font-semibold"> Analyze uses {creditLabel}.</span>
      </div>

      <div className="w-full space-y-3">
        {referenceSlots.length === 0 ? (
          <p className="text-xs text-muted-foreground px-1">No reference listings yet.</p>
        ) : (
          referenceSlots.map((slot, index) => (
            <div
              key={`ref-${index}`}
              className="w-full rounded-xl border border-border bg-muted/10 p-3 sm:p-4 space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Reference {index + 1}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 text-muted-foreground hover:text-red-600"
                  onClick={() => removeReference(index)}
                  aria-label="Remove reference"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </Button>
              </div>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-foreground">Product URL</span>
                <Input
                  value={slot.url}
                  placeholder="Product page URL or Amazon ASIN…"
                  className={`${UPLOAD_TAB_FIELD_CLASS} h-10 sm:h-11 text-sm`}
                  onChange={(e) => updateReference(index, { url: e.target.value })}
                  onBlur={() => void persist()}
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-foreground">Notes (optional)</span>
                <Textarea
                  value={slot.notes}
                  placeholder="Observed attributes or keywords — not copied verbatim."
                  className={`${UPLOAD_TAB_FIELD_CLASS} min-h-[80px] sm:min-h-[96px] text-sm resize-y`}
                  onChange={(e) => updateReference(index, { notes: e.target.value })}
                  onBlur={() => void persist()}
                />
              </label>
              {fetchErrors?.some((err) => err.index === index) && (
                <p className="text-[11px] text-red-600">
                  {fetchErrors.find((err) => err.index === index)?.message}
                </p>
              )}
            </div>
          ))
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="rounded-xl text-xs"
            disabled={referenceSlots.length >= REFERENCE_RESEARCH_SLOT_COUNT || saving}
            onClick={addReference}
          >
            <Plus className="w-3.5 h-3.5 mr-1.5" />
            Add reference
          </Button>
          {referenceSlots.length >= REFERENCE_RESEARCH_SLOT_COUNT && (
            <span className="text-[11px] text-muted-foreground">Maximum {REFERENCE_RESEARCH_SLOT_COUNT} references.</span>
          )}
        </div>
      </div>

      {hasAnalyzeInput && (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            size="sm"
            className="rounded-xl bg-orange-500 hover:bg-orange-600 text-xs font-semibold"
            disabled={analyzing || saving}
            onClick={() => void handleAnalyze()}
          >
            {analyzing ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
                Analyzing…
              </>
            ) : (
              <>
                <Sparkles className="w-3.5 h-3.5 mr-1.5" />
                Analyze references
              </>
            )}
          </Button>
          {analyzedAt && (
            <p className="text-[11px] text-muted-foreground">
              Last analyzed {new Date(analyzedAt).toLocaleString()}
            </p>
          )}
        </div>
      )}

      <p className="text-[11px] text-muted-foreground">
        {areMandatoryUploadAttributesComplete(productDetails)
          ? "Required attributes complete. Tab out of a field to save."
          : `${validation.errors.length} required attribute${validation.errors.length === 1 ? "" : "s"} still need valid values.`}
      </p>
    </div>
  );
});
