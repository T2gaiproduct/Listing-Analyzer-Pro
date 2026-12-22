export const LISTING_VARIATION_TYPES = [
  "Flavor",
  "Size",
  "Color",
  "Container Type",
  "Primary Supplement Type",
  "Total Servings Per Container",
  "Package Size Name",
  "Active Ingredient Name",
  "Recommended Uses For Product",
  "Active Ingredient Strength",
  "Item Volume",
] as const;

export type ListingVariationType = (typeof LISTING_VARIATION_TYPES)[number];

export const EXTERNAL_PRODUCT_ID_TYPES = ["ASIN", "UPC", "EAN"] as const;
export type ExternalProductIdType = (typeof EXTERNAL_PRODUCT_ID_TYPES)[number];

export const LISTING_ITEM_CONDITIONS = [
  "New",
  "Used - Like New",
  "Used - Very Good",
  "Used - Good",
  "Used - Acceptable",
  "Collectible - Like New",
  "Refurbished",
] as const;

export type ListingVariationRow = {
  id: string;
  values: Partial<Record<ListingVariationType, string>>;
  sku: string;
  externalProductId: string;
  externalProductIdType: ExternalProductIdType | "";
  imageUrls: string[];
  itemCondition: string;
  price: string;
  quantity: string;
  offerConditionNote: string;
  standaloneSku?: string;
  standaloneName?: string;
};

export type ListingVariationScopedValues = Partial<
  Record<ListingVariationType, Partial<Record<string, string[]>>>
>;

export type ListingVariationsData = {
  enabled: boolean;
  types: ListingVariationType[];
  values: Partial<Record<ListingVariationType, string[]>>;
  scopedValues?: ListingVariationScopedValues;
  standaloneSkus: string[];
  rows: ListingVariationRow[];
  appliedAt?: string | null;
};

const TYPE_SET = new Set<string>(LISTING_VARIATION_TYPES);
const MAX_COMBINATIONS = 200;

export function emptyListingVariations(): ListingVariationsData {
  return {
    enabled: false,
    types: [],
    values: {},
    scopedValues: {},
    standaloneSkus: [],
    rows: [],
    appliedAt: null,
  };
}

function normalizeScopedValues(raw: unknown): ListingVariationScopedValues {
  const scoped: ListingVariationScopedValues = {};
  if (!raw || typeof raw !== "object") return scoped;
  for (const type of LISTING_VARIATION_TYPES) {
    const byParent = (raw as ListingVariationScopedValues)[type];
    if (!byParent || typeof byParent !== "object") continue;
    const parentMap: Record<string, string[]> = {};
    for (const [parent, list] of Object.entries(byParent)) {
      if (!Array.isArray(list)) continue;
      const cleaned = list.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
      if (cleaned.length > 0) parentMap[parent] = cleaned;
    }
    if (Object.keys(parentMap).length > 0) scoped[type] = parentMap;
  }
  return scoped;
}

export function normalizeListingVariations(raw: unknown): ListingVariationsData {
  if (!raw || typeof raw !== "object") return emptyListingVariations();
  const body = raw as Partial<ListingVariationsData>;
  const types = Array.isArray(body.types)
    ? body.types.filter((type): type is ListingVariationType => TYPE_SET.has(type))
    : [];
  const values: ListingVariationsData["values"] = {};
  if (body.values && typeof body.values === "object") {
    for (const type of LISTING_VARIATION_TYPES) {
      const list = body.values[type];
      if (Array.isArray(list)) {
        values[type] = list.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
      }
    }
  }
  return {
    enabled: body.enabled === true,
    types,
    values,
    scopedValues: normalizeScopedValues(body.scopedValues),
    standaloneSkus: Array.isArray(body.standaloneSkus)
      ? body.standaloneSkus.filter((sku): sku is string => typeof sku === "string" && sku.trim().length > 0)
      : [],
    rows: Array.isArray(body.rows) ? body.rows.filter((row) => row && typeof row.id === "string") : [],
    appliedAt: typeof body.appliedAt === "string" ? body.appliedAt : null,
  };
}

export function usesScopedChildValues(
  childType: ListingVariationType,
  data: Pick<ListingVariationsData, "scopedValues">,
): boolean {
  const scoped = data.scopedValues?.[childType];
  if (!scoped) return false;
  return Object.values(scoped).some((list) => (list?.length ?? 0) > 0);
}

export function childValuesForParent(
  data: Pick<ListingVariationsData, "values" | "scopedValues">,
  childType: ListingVariationType,
  parentOption: string,
): string[] {
  if (usesScopedChildValues(childType, data)) {
    const exact = data.scopedValues?.[childType]?.[parentOption];
    if (exact?.length) return exact;
    const parentKey = parentOption.toLowerCase();
    const scoped = data.scopedValues?.[childType] ?? {};
    for (const [key, list] of Object.entries(scoped)) {
      if (key.toLowerCase() === parentKey && list?.length) return list;
    }
    return [];
  }
  return data.values[childType] ?? [];
}

export function syncVariationValueLists(
  types: ListingVariationType[],
  rows: ListingVariationRow[],
): Pick<ListingVariationsData, "values" | "scopedValues"> {
  const primary = types[0];
  const values: ListingVariationsData["values"] = {};
  const scopedValues: ListingVariationScopedValues = {};
  if (!primary) return { values, scopedValues };

  const primarySeen = new Set<string>();
  const primaryList: string[] = [];
  for (const row of rows) {
    if (row.standaloneSku) continue;
    const text = row.values[primary]?.trim() ?? "";
    if (!text) continue;
    const key = text.toLowerCase();
    if (primarySeen.has(key)) continue;
    primarySeen.add(key);
    primaryList.push(text);
  }
  values[primary] = primaryList;

  for (const childType of types.slice(1)) {
    const byParent: Record<string, string[]> = {};
    for (const row of rows) {
      if (row.standaloneSku) continue;
      const parent = row.values[primary]?.trim() ?? "";
      const child = row.values[childType]?.trim() ?? "";
      if (!parent || !child) continue;
      const list = byParent[parent] ?? [];
      if (!list.some((item) => item.toLowerCase() === child.toLowerCase())) list.push(child);
      byParent[parent] = list;
    }
    if (Object.keys(byParent).length > 0) scopedValues[childType] = byParent;
  }

  return { values, scopedValues };
}

/** @deprecated Prefer syncVariationValueLists — kept for narrow imports. */
export function valuesFromVariationRows(
  types: ListingVariationType[],
  rows: ListingVariationRow[],
): ListingVariationsData["values"] {
  return syncVariationValueLists(types, rows).values;
}

export function variationRowKey(row: Pick<ListingVariationRow, "values" | "standaloneSku">): string {
  if (row.standaloneSku) return `sku:${row.standaloneSku.trim().toLowerCase()}`;
  return Object.entries(row.values)
    .filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].length > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([type, value]) => `${type}=${value}`)
    .join("|");
}

function newRowId(): string {
  return `var_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function blankRow(partial: Partial<ListingVariationRow> & { values: ListingVariationRow["values"] }): ListingVariationRow {
  return {
    id: partial.id ?? newRowId(),
    values: partial.values,
    sku: partial.sku ?? "",
    externalProductId: partial.externalProductId ?? "",
    externalProductIdType: partial.externalProductIdType ?? "",
    imageUrls: partial.imageUrls ?? [],
    itemCondition: partial.itemCondition ?? "New",
    price: partial.price ?? "",
    quantity: partial.quantity ?? "",
    offerConditionNote: partial.offerConditionNote ?? "",
    standaloneSku: partial.standaloneSku,
    standaloneName: partial.standaloneName,
  };
}

function rowsReadyForRebuild(data: ListingVariationsData): boolean {
  if (data.types.length === 0) return false;
  if (data.types.length === 1) {
    const only = data.types[0]!;
    return (data.values[only]?.length ?? 0) > 0;
  }
  const primary = data.types[0]!;
  const parents = data.values[primary] ?? [];
  if (parents.length === 0) return false;
  return parents.every((parent) =>
    data.types.slice(1).every((child) => childValuesForParent(data, child, parent).length > 0),
  );
}

export function rebuildVariationRows(data: ListingVariationsData): ListingVariationRow[] {
  const previous = new Map(data.rows.map((row) => [variationRowKey(row), row]));
  const next: ListingVariationRow[] = [];

  if (rowsReadyForRebuild(data)) {
    let combos: Array<Partial<Record<ListingVariationType, string>>> = [];

    if (data.types.length === 1) {
      const only = data.types[0]!;
      combos = (data.values[only] ?? []).map((value) => ({ [only]: value }));
    } else {
      const primary = data.types[0]!;
      for (const parentOption of data.values[primary] ?? []) {
        let branch: Array<Partial<Record<ListingVariationType, string>>> = [{ [primary]: parentOption }];
        for (const childType of data.types.slice(1)) {
          const childList = childValuesForParent(data, childType, parentOption);
          const expanded: Array<Partial<Record<ListingVariationType, string>>> = [];
          for (const combo of branch) {
            for (const childValue of childList) {
              expanded.push({ ...combo, [childType]: childValue });
              if (expanded.length >= MAX_COMBINATIONS) break;
            }
            if (expanded.length >= MAX_COMBINATIONS) break;
          }
          branch = expanded;
          if (branch.length === 0) break;
        }
        combos.push(...branch);
        if (combos.length >= MAX_COMBINATIONS) break;
      }
    }

    for (const values of combos.slice(0, MAX_COMBINATIONS)) {
      const key = variationRowKey({ values });
      const existing = previous.get(key);
      next.push(existing ? { ...existing, values } : blankRow({ values }));
    }
  }

  for (const sku of data.standaloneSkus) {
    const key = variationRowKey({ values: {}, standaloneSku: sku });
    const existing = previous.get(key) ?? data.rows.find((row) => row.standaloneSku?.toLowerCase() === sku.toLowerCase());
    if (next.some((row) => variationRowKey(row) === key)) continue;
    next.push(
      existing
        ? { ...existing, standaloneSku: sku, sku: existing.sku || sku }
        : blankRow({ values: {}, sku, standaloneSku: sku }),
    );
  }

  return next.slice(0, MAX_COMBINATIONS);
}

export function listingVariationsApplyError(data: ListingVariationsData): string | null {
  if (!data.enabled) return null;
  if (data.types.length === 0 && data.standaloneSkus.length === 0) {
    return "Choose at least one variation type or add a stand-alone listing SKU.";
  }
  if (data.types.length === 1) {
    const only = data.types[0]!;
    if (!(data.values[only]?.length)) {
      return `Add at least one ${only} value.`;
    }
  } else if (data.types.length > 1) {
    const primary = data.types[0]!;
    const parents = data.values[primary] ?? [];
    if (parents.length === 0) {
      return `Add at least one ${primary} value.`;
    }
    for (const parent of parents) {
      for (const child of data.types.slice(1)) {
        if (childValuesForParent(data, child, parent).length === 0) {
          return `Add at least one ${child} value for ${parent}.`;
        }
      }
    }
  }
  if (data.rows.length === 0) {
    return "Add variation values so child listings can be created.";
  }
  const missingSku = data.rows.find((row) => !row.sku.trim());
  if (missingSku) return "Each variation row needs a SKU.";
  return null;
}