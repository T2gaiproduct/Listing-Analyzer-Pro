import { useMemo, useRef, useState } from "react";
import { Pencil, Plus, Trash2, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
const FIELD_CLASS =
  "h-10 w-full rounded-xl border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-orange-200";
const CELL_CLASS =
  "h-8 w-full rounded-lg border border-input bg-background px-2 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { fetchJson } from "@/lib/api-fetch";
import {
  EXTERNAL_PRODUCT_ID_TYPES,
  LISTING_ITEM_CONDITIONS,
  LISTING_VARIATION_TYPES,
  emptyListingVariations,
  rebuildVariationRows,
  syncVariationValueLists,
  usesScopedChildValues,
  variationRowKey,
  type ListingVariationRow,
  type ListingVariationType,
  type ListingVariationsData,
} from "@/lib/listing-variations";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

type ProductListItem = {
  id: number;
  name: string;
  sku: string;
  imageUrl?: string | null;
};

type Props = {
  value: ListingVariationsData;
  disabled?: boolean;
  applying?: boolean;
  onChange: (next: ListingVariationsData) => void;
  onApply: () => void;
};

function withRebuiltRows(next: ListingVariationsData): ListingVariationsData {
  return { ...next, rows: rebuildVariationRows(next) };
}

export function ListingVariationsSection({ value, disabled, applying, onChange, onApply }: Props) {
  const [drafts, setDrafts] = useState<Partial<Record<ListingVariationType, string>>>({});
  const [standaloneDraft, setStandaloneDraft] = useState("");
  const [standaloneError, setStandaloneError] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [lookingUp, setLookingUp] = useState(false);
  const [editDraft, setEditDraft] = useState<ListingVariationRow | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [scopeParents, setScopeParents] = useState<Partial<Record<ListingVariationType, string>>>({});
  const fileRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const editFileRef = useRef<HTMLInputElement | null>(null);
  const editImageReplaceIndex = useRef<number | null>(null);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const allSelected = value.rows.length > 0 && value.rows.every((row) => selectedSet.has(row.id));

  const update = (patch: Partial<ListingVariationsData>, rebuild = false) => {
    const next = { ...value, ...patch };
    onChange(rebuild ? withRebuiltRows(next) : next);
  };

  const toggleType = (type: ListingVariationType, checked: boolean) => {
    const types = checked
      ? LISTING_VARIATION_TYPES.filter((item) => item === type || value.types.includes(item))
      : value.types.filter((item) => item !== type);
    const values = { ...value.values };
    const scopedValues = { ...(value.scopedValues ?? {}) };
    if (!checked) {
      delete values[type];
      if (scopedValues[type]) delete scopedValues[type];
      if (type === value.types[0]) {
        for (const key of Object.keys(scopedValues)) {
          delete scopedValues[key as ListingVariationType];
        }
      }
    }
    update({ types: [...types], values, scopedValues }, true);
  };

  const addValue = (type: ListingVariationType) => {
    const text = (drafts[type] ?? "").trim();
    if (!text) return;
    const primary = value.types[0];
    const isChild = Boolean(primary && value.types.length > 1 && type !== primary);

    if (isChild && primary) {
      const parentOptions = value.values[primary] ?? [];
      const parent = (scopeParents[type] ?? parentOptions[0] ?? "").trim();
      if (!parent) return;
      const scoped = { ...(value.scopedValues ?? {}) };
      const byParent = { ...(scoped[type] ?? {}) };
      const current = byParent[parent] ?? [];
      if (current.some((item) => item.toLowerCase() === text.toLowerCase())) {
        setDrafts((prev) => ({ ...prev, [type]: "" }));
        return;
      }
      byParent[parent] = [...current, text];
      scoped[type] = byParent;
      const values = { ...value.values };
      delete values[type];
      update({ scopedValues: scoped, values }, true);
    } else {
      const current = value.values[type] ?? [];
      if (current.some((item) => item.toLowerCase() === text.toLowerCase())) {
        setDrafts((prev) => ({ ...prev, [type]: "" }));
        return;
      }
      update({ values: { ...value.values, [type]: [...current, text] } }, true);
    }
    setDrafts((prev) => ({ ...prev, [type]: "" }));
  };

  const removeValue = (type: ListingVariationType, text: string) => {
    update({
      values: { ...value.values, [type]: (value.values[type] ?? []).filter((item) => item !== text) },
    }, true);
  };

  const removeScopedValue = (type: ListingVariationType, parent: string, text: string) => {
    const byParent = { ...(value.scopedValues?.[type] ?? {}) };
    const nextList = (byParent[parent] ?? []).filter((item) => item !== text);
    if (nextList.length > 0) byParent[parent] = nextList;
    else delete byParent[parent];
    const scopedValues = { ...(value.scopedValues ?? {}), [type]: byParent };
    if (Object.keys(byParent).length === 0) delete scopedValues[type];
    update({ scopedValues }, true);
  };

  const addStandalone = async () => {
    const sku = standaloneDraft.trim();
    if (!sku) return;
    if (value.standaloneSkus.some((item) => item.toLowerCase() === sku.toLowerCase())) {
      setStandaloneError("That SKU is already added.");
      return;
    }
    setLookingUp(true);
    setStandaloneError(null);
    let standaloneName: string | undefined;
    let imageUrls: string[] = [];
    try {
      const data = await fetchJson<{ products?: ProductListItem[] }>(`${basePath}/api/products`);
      const match = (data.products ?? []).find((product) => product.sku?.trim().toLowerCase() === sku.toLowerCase());
      if (match) {
        standaloneName = match.name;
        if (match.imageUrl) imageUrls = [match.imageUrl];
      }
    } catch {
      // Keep the SKU even if the product list cannot be loaded.
    } finally {
      setLookingUp(false);
    }
    const standaloneSkus = [...value.standaloneSkus, sku];
    const rows = rebuildVariationRows({ ...value, standaloneSkus }).map((row) =>
      row.standaloneSku?.toLowerCase() === sku.toLowerCase()
        ? { ...row, standaloneName, imageUrls: row.imageUrls.length ? row.imageUrls : imageUrls, sku: row.sku || sku }
        : row,
    );
    onChange({ ...value, standaloneSkus, rows });
    setStandaloneDraft("");
  };

  const patchRow = (id: string, patch: Partial<ListingVariationRow>) => {
    onChange({
      ...value,
      rows: value.rows.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    });
  };

  const openEdit = (row: ListingVariationRow) => {
    setEditError(null);
    setEditDraft({
      ...row,
      values: { ...row.values },
      imageUrls: [...row.imageUrls],
    });
  };

  const saveEdit = () => {
    if (!editDraft) return;
    const nextValues: ListingVariationRow["values"] = {};
    if (!editDraft.standaloneSku) {
      const primary = value.types[0];
      for (const type of value.types) {
        const text = (editDraft.values[type] ?? "").trim();
        if (text) nextValues[type] = text;
      }
      if (primary && !nextValues[primary]) {
        setEditError(`Enter a ${primary} value.`);
        return;
      }
      const nextKey = variationRowKey({
        values: Object.fromEntries(
          Object.entries(nextValues).map(([type, text]) => [type, text?.toLowerCase()]),
        ),
      });
      const duplicate = value.rows.find((row) => {
        if (row.id === editDraft.id || row.standaloneSku) return false;
        const existingKey = variationRowKey({
          values: Object.fromEntries(
            Object.entries(row.values).map(([type, text]) => [type, typeof text === "string" ? text.toLowerCase() : text]),
          ),
        });
        return existingKey === nextKey;
      });
      if (duplicate) {
        setEditError("Another variation already uses that combination.");
        return;
      }
    }

    const sku = editDraft.sku.trim();
    if (!sku) {
      setEditError("Each variation needs a SKU.");
      return;
    }

    const rows = value.rows.map((row) =>
      row.id === editDraft.id
        ? {
            ...row,
            ...editDraft,
            sku,
            values: editDraft.standaloneSku ? row.values : nextValues,
            standaloneName: editDraft.standaloneSku
              ? editDraft.standaloneName?.trim() || row.standaloneName
              : row.standaloneName,
          }
        : row,
    );
    onChange({
      ...value,
      rows,
      ...syncVariationValueLists(value.types, rows),
    });
    setEditDraft(null);
    setEditError(null);
  };

  const deleteSelected = () => {
    if (selectedIds.length === 0) return;
    const removing = new Set(selectedIds);
    const rows = value.rows.filter((row) => !removing.has(row.id));
    const standaloneSkus = value.standaloneSkus.filter((sku) =>
      rows.some((row) => row.standaloneSku?.toLowerCase() === sku.toLowerCase()),
    );
    onChange({
      ...value,
      rows,
      standaloneSkus,
      ...syncVariationValueLists(value.types, rows),
    });
    setSelectedIds([]);
  };

  const readImageFileUrls = (files: FileList | null, limit = 8): Promise<string[]> => {
    if (!files?.length) return Promise.resolve([]);
    const images = Array.from(files).filter((file) => file.type.startsWith("image/")).slice(0, limit);
    if (images.length === 0) return Promise.resolve([]);
    return Promise.all(
      images.map(
        (file) =>
          new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result ?? ""));
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(file);
          }),
      ),
    ).then((urls) => urls.filter(Boolean));
  };

  const addImages = (row: ListingVariationRow, files: FileList | null) => {
    void readImageFileUrls(files).then((urls) => {
      if (urls.length === 0) return;
      patchRow(row.id, { imageUrls: [...row.imageUrls, ...urls].slice(0, 12) });
    });
  };

  const removeEditDraftImage = (index: number) => {
    setEditDraft((draft) =>
      draft ? { ...draft, imageUrls: draft.imageUrls.filter((_, i) => i !== index) } : draft,
    );
  };

  const handleEditDialogImages = (files: FileList | null) => {
    const replaceAt = editImageReplaceIndex.current;
    editImageReplaceIndex.current = null;
    if (!files?.length) return;
    void readImageFileUrls(files, replaceAt == null ? 8 : 1).then((urls) => {
      if (urls.length === 0) return;
      setEditDraft((draft) => {
        if (!draft) return draft;
        if (replaceAt != null && replaceAt >= 0 && replaceAt < draft.imageUrls.length) {
          const imageUrls = [...draft.imageUrls];
          imageUrls[replaceAt] = urls[0];
          return { ...draft, imageUrls };
        }
        return { ...draft, imageUrls: [...draft.imageUrls, ...urls].slice(0, 12) };
      });
    });
  };

  return (
    <section className="min-w-0 max-w-full rounded-2xl border border-border bg-card p-4 sm:p-5 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-foreground">Variations</h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            Optional. Turn this on only when the product is sold in more than one version.
          </p>
        </div>
      </div>

      <label className="flex items-center gap-3 cursor-pointer">
        <Switch
          checked={value.enabled}
          disabled={disabled}
          onCheckedChange={(checked) => {
            if (!checked) {
              onChange({ ...value, enabled: false });
              return;
            }
            onChange(value.rows.length || value.types.length ? { ...value, enabled: true } : { ...emptyListingVariations(), enabled: true });
          }}
          aria-label="This product has variations"
        />
        <span className="text-sm font-medium text-foreground">This product has variations</span>
      </label>

      {value.enabled && (
        <div className="space-y-5">
          <div className="space-y-2">
            <p className="text-xs font-semibold text-foreground">Choose Variation Type</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {LISTING_VARIATION_TYPES.map((type) => {
                const checked = value.types.includes(type);
                return (
                  <label
                    key={type}
                    className={cn(
                      "flex items-center gap-2 rounded-xl border px-3 py-2 text-xs cursor-pointer",
                      checked ? "border-orange-400 bg-orange-500/10 text-foreground" : "border-border bg-background text-foreground",
                    )}
                  >
                    <Checkbox
                      checked={checked}
                      disabled={disabled}
                      onCheckedChange={(next) => toggleType(type, next === true)}
                    />
                    <span>{type}</span>
                  </label>
                );
              })}
            </div>
          </div>

          {value.types.length > 1 && (
            <p className="text-[11px] text-muted-foreground">
              For each attribute below, use &quot;Add this value only for …&quot; when needed. A new{" "}
              {value.types[0]} appears in the table as soon as you add it; other attributes are optional until you
              add them.
            </p>
          )}

          {value.types.map((type) => {
            const primary = value.types[0];
            const isChild = Boolean(primary && value.types.length > 1 && type !== primary);
            const parentOptions = primary ? (value.values[primary] ?? []) : [];
            const scopedMode = isChild && usesScopedChildValues(type, value);
            const selectedParent = scopeParents[type] ?? parentOptions[0] ?? "";

            return (
              <div key={type} className="space-y-2">
                <p className="text-xs font-medium text-foreground">{type}</p>
                {isChild && primary ? (
                  <label className="block space-y-1">
                    <span className="text-[11px] text-muted-foreground">
                      Add this value only for {primary}
                    </span>
                    <select
                      value={selectedParent}
                      disabled={disabled || parentOptions.length === 0}
                      className={FIELD_CLASS}
                      onChange={(event) =>
                        setScopeParents((prev) => ({ ...prev, [type]: event.target.value }))
                      }
                    >
                      {parentOptions.length === 0 ? (
                        <option value="">Add {primary} values first</option>
                      ) : (
                        parentOptions.map((parent) => (
                          <option key={parent} value={parent}>
                            {parent}
                          </option>
                        ))
                      )}
                    </select>
                  </label>
                ) : null}
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    value={drafts[type] ?? ""}
                    disabled={disabled || (isChild && parentOptions.length === 0)}
                    placeholder={`Enter ${type}`}
                    className={FIELD_CLASS}
                    onChange={(event) => setDrafts((prev) => ({ ...prev, [type]: event.target.value }))}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    disabled={disabled || (isChild && parentOptions.length === 0)}
                    onClick={() => addValue(type)}
                    className="shrink-0"
                  >
                    <Plus className="w-4 h-4" />
                    Add
                  </Button>
                </div>
                {isChild && scopedMode ? (
                  <div className="space-y-2">
                    {parentOptions.map((parent) => {
                      const chips = value.scopedValues?.[type]?.[parent] ?? [];
                      if (chips.length === 0) return null;
                      return (
                        <div key={`${type}-${parent}`} className="space-y-1">
                          <p className="text-[11px] font-medium text-muted-foreground">{parent}</p>
                          <div className="flex flex-wrap gap-2">
                            {chips.map((item) => (
                              <span
                                key={`${parent}-${item}`}
                                className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2.5 py-1 text-xs text-foreground"
                              >
                                {item}
                                <button
                                  type="button"
                                  className="text-muted-foreground hover:text-foreground"
                                  aria-label={`Remove ${item} for ${parent}`}
                                  disabled={disabled}
                                  onClick={() => removeScopedValue(type, parent, item)}
                                >
                                  ×
                                </button>
                              </span>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (value.values[type] ?? []).length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {(value.values[type] ?? []).map((item) => (
                      <span
                        key={item}
                        className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2.5 py-1 text-xs text-foreground"
                      >
                        {item}
                        <button
                          type="button"
                          className="text-muted-foreground hover:text-foreground"
                          aria-label={`Remove ${item}`}
                          disabled={disabled}
                          onClick={() => removeValue(type, item)}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                ) : null}
                {isChild && !scopedMode && (value.values[type] ?? []).length > 0 && primary ? (
                  <p className="text-[11px] text-muted-foreground">
                    These {type} values currently apply to every {primary}. Use the dropdown above to add
                    values for one {primary} at a time.
                  </p>
                ) : null}
              </div>
            );
          })}

          <div className="space-y-2">
            <p className="text-xs font-semibold text-foreground">Add an existing stand-alone listing</p>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                value={standaloneDraft}
                disabled={disabled || lookingUp}
                placeholder="Enter SKU"
                className={FIELD_CLASS}
                onChange={(event) => setStandaloneDraft(event.target.value)}
              />
              <Button type="button" variant="outline" disabled={disabled || lookingUp} onClick={() => void addStandalone()} className="shrink-0">
                <Plus className="w-4 h-4" />
                Add
              </Button>
            </div>
            {standaloneError && <p className="text-xs text-destructive">{standaloneError}</p>}
            {value.standaloneSkus.length > 0 && (
              <p className="text-xs text-muted-foreground">Added SKUs: {value.standaloneSkus.join(", ")}</p>
            )}
          </div>

          {value.rows.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-foreground">
                  Variation listings ({value.rows.length})
                </p>
                <Button type="button" variant="outline" size="sm" disabled={disabled || selectedIds.length === 0} onClick={deleteSelected}>
                  <Trash2 className="w-3.5 h-3.5" />
                  Delete selected
                </Button>
              </div>
              <div
                className="variation-table-scroll w-full min-w-0 max-w-full overflow-x-auto overscroll-x-contain rounded-xl border border-border"
                role="region"
                aria-label="Variation listings table"
                tabIndex={0}
              >
                <table className="w-max min-w-full text-xs">
                  <thead className="bg-muted/60 text-foreground">
                    <tr>
                      <th className="p-2 text-left w-8">
                        <Checkbox
                          checked={allSelected}
                          disabled={disabled}
                          onCheckedChange={(next) => setSelectedIds(next === true ? value.rows.map((row) => row.id) : [])}
                          aria-label="Select all variation rows"
                        />
                      </th>
                      <th className="p-2 text-left font-medium whitespace-nowrap">Edit</th>
                      {value.types.map((type) => (
                        <th key={type} className="p-2 text-left font-medium whitespace-nowrap">{type}</th>
                      ))}
                      <th className="p-2 text-left font-medium whitespace-nowrap min-w-[8rem]">SKU</th>
                      <th className="p-2 text-left font-medium whitespace-nowrap min-w-[8rem]">External Product ID</th>
                      <th className="p-2 text-left font-medium whitespace-nowrap min-w-[9rem]">External Product ID Type</th>
                      <th className="p-2 text-left font-medium whitespace-nowrap min-w-[8rem]">Images</th>
                      <th className="p-2 text-left font-medium whitespace-nowrap min-w-[9rem]">Item Condition</th>
                      <th className="p-2 text-left font-medium whitespace-nowrap min-w-[6rem]">Your Price</th>
                      <th className="p-2 text-left font-medium whitespace-nowrap min-w-[5rem]">Quantity</th>
                      <th className="p-2 text-left font-medium whitespace-nowrap min-w-[10rem]">Offer Condition Note</th>
                    </tr>
                  </thead>
                  <tbody>
                    {value.rows.map((row) => (
                      <tr key={row.id} className="border-t border-border align-top bg-background">
                        <td className="p-2">
                          <Checkbox
                            checked={selectedSet.has(row.id)}
                            disabled={disabled}
                            onCheckedChange={(next) => {
                              setSelectedIds((prev) =>
                                next === true ? [...prev, row.id] : prev.filter((id) => id !== row.id),
                              );
                            }}
                            aria-label={`Select ${row.sku || "variation row"}`}
                          />
                        </td>
                        <td className="p-2">
                          <button
                            type="button"
                            disabled={disabled}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border text-foreground hover:bg-orange-50"
                            aria-label={`Edit ${row.sku || "variation"}`}
                            onClick={() => openEdit(row)}
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                        </td>
                        {value.types.map((type) => (
                          <td key={type} className="p-2 text-foreground whitespace-nowrap">
                            <span className="inline-flex rounded-md bg-muted px-2 py-1 text-xs text-foreground">
                              {row.standaloneSku ? (row.standaloneName || "Stand-alone") : (row.values[type] || "—")}
                            </span>
                          </td>
                        ))}
                        <td className="p-2 min-w-[8rem]">
                          <input
                            value={row.sku}
                            disabled={disabled}
                            placeholder="SKU"
                            className={CELL_CLASS}
                            onChange={(event) => patchRow(row.id, { sku: event.target.value })}
                          />
                        </td>
                        <td className="p-2 min-w-[8rem]">
                          <input
                            value={row.externalProductId}
                            disabled={disabled}
                            placeholder="ID"
                            className={CELL_CLASS}
                            onChange={(event) => patchRow(row.id, { externalProductId: event.target.value })}
                          />
                        </td>
                        <td className="p-2 min-w-[7rem]">
                          <select
                            value={row.externalProductIdType}
                            disabled={disabled}
                            className="h-8 w-full rounded-lg border border-input bg-background px-2 text-xs text-foreground"
                            onChange={(event) =>
                              patchRow(row.id, {
                                externalProductIdType: event.target.value as ListingVariationRow["externalProductIdType"],
                              })
                            }
                          >
                            <option value="">Select</option>
                            {EXTERNAL_PRODUCT_ID_TYPES.map((type) => (
                              <option key={type} value={type}>{type}</option>
                            ))}
                          </select>
                        </td>
                        <td className="p-2 min-w-[8rem]">
                          <div className="flex flex-wrap items-center gap-1">
                            {row.imageUrls.map((url, index) => (
                              <div key={`${row.id}-${index}`} className="relative h-8 w-8 shrink-0">
                                <img src={url} alt="" className="h-8 w-8 rounded object-cover border border-border" />
                                <button
                                  type="button"
                                  disabled={disabled}
                                  className="absolute -right-1.5 -top-1.5 inline-flex h-4 w-4 items-center justify-center rounded-full border border-border bg-background text-foreground shadow-sm hover:bg-destructive hover:text-white"
                                  aria-label="Remove image"
                                  title="Remove image"
                                  onClick={() =>
                                    patchRow(row.id, { imageUrls: row.imageUrls.filter((_, i) => i !== index) })
                                  }
                                >
                                  <X className="w-2.5 h-2.5" />
                                </button>
                              </div>
                            ))}
                            <button
                              type="button"
                              disabled={disabled}
                              className="h-8 w-8 rounded border border-border bg-background text-foreground inline-flex items-center justify-center"
                              aria-label="Upload variation images"
                              onClick={() => fileRefs.current[row.id]?.click()}
                            >
                              <Upload className="w-3.5 h-3.5" />
                            </button>
                            <input
                              ref={(node) => { fileRefs.current[row.id] = node; }}
                              type="file"
                              accept="image/*"
                              multiple
                              className="hidden"
                              onChange={(event) => {
                                addImages(row, event.target.files);
                                event.target.value = "";
                              }}
                            />
                          </div>
                        </td>
                        <td className="p-2 min-w-[9rem]">
                          <select
                            value={row.itemCondition || "New"}
                            disabled={disabled}
                            className="h-8 w-full rounded-lg border border-input bg-background px-2 text-xs text-foreground"
                            onChange={(event) => patchRow(row.id, { itemCondition: event.target.value })}
                          >
                            {LISTING_ITEM_CONDITIONS.map((condition) => (
                              <option key={condition} value={condition}>{condition}</option>
                            ))}
                          </select>
                        </td>
                        <td className="p-2 min-w-[6rem]">
                          <input
                            value={row.price}
                            disabled={disabled}
                            inputMode="decimal"
                            placeholder="0.00"
                            className={CELL_CLASS}
                            onChange={(event) => patchRow(row.id, { price: event.target.value })}
                          />
                        </td>
                        <td className="p-2 min-w-[5rem]">
                          <input
                            value={row.quantity}
                            disabled={disabled}
                            inputMode="numeric"
                            placeholder="0"
                            className={CELL_CLASS}
                            onChange={(event) => patchRow(row.id, { quantity: event.target.value })}
                          />
                        </td>
                        <td className="p-2 min-w-[10rem]">
                          <input
                            value={row.offerConditionNote}
                            disabled={disabled}
                            placeholder="Optional note"
                            className={CELL_CLASS}
                            onChange={(event) => patchRow(row.id, { offerConditionNote: event.target.value })}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="flex justify-end">
            <Button type="button" disabled={disabled || applying} onClick={onApply} className="bg-orange-500 hover:bg-orange-600 text-white">
              {applying ? "Saving…" : "Apply Changes"}
            </Button>
          </div>
        </div>
      )}

      <Dialog open={editDraft != null} onOpenChange={(open) => { if (!open) { setEditDraft(null); setEditError(null); } }}>
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Edit variation</DialogTitle>
          </DialogHeader>
          {editDraft && (
            <div className="space-y-3">
              {editDraft.standaloneSku ? (
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-foreground">Stand-alone listing</span>
                  <input
                    value={editDraft.standaloneName ?? ""}
                    disabled={disabled}
                    placeholder="Listing name"
                    className={FIELD_CLASS}
                    onChange={(event) => setEditDraft({ ...editDraft, standaloneName: event.target.value })}
                  />
                </label>
              ) : (
                value.types.map((type) => (
                  <label key={type} className="block space-y-1">
                    <span className="text-xs font-medium text-foreground">{type}</span>
                    <input
                      value={editDraft.values[type] ?? ""}
                      disabled={disabled}
                      placeholder={type}
                      className={FIELD_CLASS}
                      onChange={(event) =>
                        setEditDraft({
                          ...editDraft,
                          values: { ...editDraft.values, [type]: event.target.value },
                        })
                      }
                    />
                  </label>
                ))
              )}
              <label className="block space-y-1">
                <span className="text-xs font-medium text-foreground">SKU</span>
                <input
                  value={editDraft.sku}
                  disabled={disabled}
                  className={FIELD_CLASS}
                  onChange={(event) => setEditDraft({ ...editDraft, sku: event.target.value })}
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-foreground">External Product ID</span>
                <input
                  value={editDraft.externalProductId}
                  disabled={disabled}
                  className={FIELD_CLASS}
                  onChange={(event) => setEditDraft({ ...editDraft, externalProductId: event.target.value })}
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-foreground">External Product ID Type</span>
                <select
                  value={editDraft.externalProductIdType}
                  disabled={disabled}
                  className={FIELD_CLASS}
                  onChange={(event) =>
                    setEditDraft({
                      ...editDraft,
                      externalProductIdType: event.target.value as ListingVariationRow["externalProductIdType"],
                    })
                  }
                >
                  <option value="">Select</option>
                  {EXTERNAL_PRODUCT_ID_TYPES.map((type) => (
                    <option key={type} value={type}>{type}</option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-foreground">Item Condition</span>
                <select
                  value={editDraft.itemCondition || "New"}
                  disabled={disabled}
                  className={FIELD_CLASS}
                  onChange={(event) => setEditDraft({ ...editDraft, itemCondition: event.target.value })}
                >
                  {LISTING_ITEM_CONDITIONS.map((condition) => (
                    <option key={condition} value={condition}>{condition}</option>
                  ))}
                </select>
              </label>
              <div className="block space-y-2">
                <span className="text-xs font-medium text-foreground">Images</span>
                <div className="flex flex-wrap items-center gap-2">
                  {editDraft.imageUrls.map((url, index) => (
                    <div key={`${editDraft.id}-dialog-image-${index}`} className="relative shrink-0">
                      <img src={url} alt="" className="h-16 w-16 rounded-lg object-cover border border-border" />
                      <div className="absolute inset-0 flex items-center justify-center gap-1 rounded-lg bg-black/45 opacity-0 hover:opacity-100 focus-within:opacity-100 transition-opacity">
                        <button
                          type="button"
                          disabled={disabled}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-background text-foreground"
                          aria-label="Replace image"
                          onClick={() => {
                            editImageReplaceIndex.current = index;
                            const input = editFileRef.current;
                            if (!input) return;
                            input.multiple = false;
                            input.click();
                          }}
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={disabled}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-background text-destructive"
                          aria-label="Delete image"
                          onClick={() => removeEditDraftImage(index)}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                  <button
                    type="button"
                    disabled={disabled || editDraft.imageUrls.length >= 12}
                    className="inline-flex h-16 w-16 flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-border bg-background text-xs text-muted-foreground hover:border-orange-300 hover:text-foreground"
                    aria-label="Upload variation images"
                    onClick={() => {
                      editImageReplaceIndex.current = null;
                      const input = editFileRef.current;
                      if (!input) return;
                      input.multiple = true;
                      input.click();
                    }}
                  >
                    <Upload className="w-4 h-4" />
                    <span>Add</span>
                  </button>
                  <input
                    ref={editFileRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(event) => {
                      handleEditDialogImages(event.target.files);
                      event.target.value = "";
                    }}
                  />
                </div>
                <p className="text-[11px] text-muted-foreground">
                  Add new images, replace one with the pencil, or delete with the trash icon.
                </p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-foreground">Your Price</span>
                  <input
                    value={editDraft.price}
                    disabled={disabled}
                    inputMode="decimal"
                    className={FIELD_CLASS}
                    onChange={(event) => setEditDraft({ ...editDraft, price: event.target.value })}
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-foreground">Quantity</span>
                  <input
                    value={editDraft.quantity}
                    disabled={disabled}
                    inputMode="numeric"
                    className={FIELD_CLASS}
                    onChange={(event) => setEditDraft({ ...editDraft, quantity: event.target.value })}
                  />
                </label>
              </div>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-foreground">Offer Condition Note</span>
                <input
                  value={editDraft.offerConditionNote}
                  disabled={disabled}
                  className={FIELD_CLASS}
                  onChange={(event) => setEditDraft({ ...editDraft, offerConditionNote: event.target.value })}
                />
              </label>
              {editError ? <p className="text-xs text-destructive">{editError}</p> : null}
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => { setEditDraft(null); setEditError(null); }}>
              Cancel
            </Button>
            <Button type="button" disabled={disabled} className="bg-orange-500 hover:bg-orange-600 text-white" onClick={saveEdit}>
              Save variation
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
