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

/** Child-type option lists keyed by the first variation type’s value (e.g. vanilla → milk, sugar). */
export type ListingVariationScopedValues = Partial<
  Record<ListingVariationType, Partial<Record<string, string[]>>>
>;

export type ListingVariationsData = {
  enabled: boolean;
  types: ListingVariationType[];
  values: Partial<Record<ListingVariationType, string[]>>;
  /** When set for a child type, values apply only under the selected parent option — not all parents. */
  scopedValues?: ListingVariationScopedValues;
  standaloneSkus: string[];
  rows: ListingVariationRow[];
  appliedAt?: string | null;
};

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
