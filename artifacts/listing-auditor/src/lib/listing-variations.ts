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

export type ListingVariationsData = {
  enabled: boolean;
  types: ListingVariationType[];
  values: Partial<Record<ListingVariationType, string[]>>;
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
    standaloneSkus: [],
    rows: [],
    appliedAt: null,
  };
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
    standaloneSkus: Array.isArray(body.standaloneSkus)
      ? body.standaloneSkus.filter((sku): sku is string => typeof sku === "string" && sku.trim().length > 0)
      : [],
    rows: Array.isArray(body.rows) ? body.rows.filter((row) => row && typeof row.id === "string") : [],
    appliedAt: typeof body.appliedAt === "string" ? body.appliedAt : null,
  };
}

export function valuesFromVariationRows(
  types: ListingVariationType[],
  rows: ListingVariationRow[],
): ListingVariationsData["values"] {
  const values: ListingVariationsData["values"] = {};
  for (const type of types) {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const row of rows) {
      if (row.standaloneSku) continue;
      const text = row.values[type]?.trim() ?? "";
      if (!text) continue;
      const key = text.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(text);
    }
    values[type] = list;
  }
  return values;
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

export function rebuildVariationRows(data: ListingVariationsData): ListingVariationRow[] {
  const previous = new Map(data.rows.map((row) => [variationRowKey(row), row]));
  const next: ListingVariationRow[] = [];
  const typesReady = data.types.length > 0 && data.types.every((type) => (data.values[type]?.length ?? 0) > 0);

  if (typesReady) {
    let combos: Array<Partial<Record<ListingVariationType, string>>> = [{}];
    for (const type of data.types) {
      const values = data.values[type] ?? [];
      const expanded: Array<Partial<Record<ListingVariationType, string>>> = [];
      for (const combo of combos) {
        for (const value of values) {
          expanded.push({ ...combo, [type]: value });
          if (expanded.length >= MAX_COMBINATIONS) break;
        }
        if (expanded.length >= MAX_COMBINATIONS) break;
      }
      combos = expanded;
      if (combos.length >= MAX_COMBINATIONS) break;
    }
    for (const values of combos) {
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
  for (const type of data.types) {
    if (!(data.values[type]?.length)) {
      return `Add at least one ${type} value.`;
    }
  }
  if (data.rows.length === 0) {
    return "Add variation values so child listings can be created.";
  }
  const missingSku = data.rows.find((row) => !row.sku.trim());
  if (missingSku) return "Each variation row needs a SKU.";
  return null;
}
