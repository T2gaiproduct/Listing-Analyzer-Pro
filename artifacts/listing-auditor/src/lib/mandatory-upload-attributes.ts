import type { SellerProductDetail } from "@/lib/reference-research";

export type MandatoryUploadAttributeDef = {
  name: string;
  /** Shown beside the input and appended to bare numeric values on save. */
  unit?: string;
  placeholder?: string;
  inputMode?: "text" | "numeric" | "decimal";
};

/** Fixed required Amazon-style attributes on Build Your Brand → Upload. */
export const MANDATORY_UPLOAD_ATTRIBUTES: MandatoryUploadAttributeDef[] = [
  { name: "SKU", placeholder: "e.g. SKU-001" },
  { name: "Item Name", placeholder: "Product title / item name" },
  { name: "Brand Name", placeholder: "Brand" },
  { name: "Model Number", placeholder: "Model number" },
  { name: "Model Name", placeholder: "Model name" },
  { name: "Manufacturer", placeholder: "Manufacturer" },
  { name: "Style", placeholder: "Style" },
  { name: "Material", placeholder: "e.g. ABS plastic" },
  { name: "Number of Items", placeholder: "e.g. 1", inputMode: "numeric" },
  { name: "Item Package Quantity", placeholder: "e.g. 1", inputMode: "numeric" },
  { name: "Color", placeholder: "Color" },
  { name: "Part Number", placeholder: "Part number" },
  { name: "Warranty Type", placeholder: "e.g. Manufacturer" },
  { name: "Item Length", unit: "cm", placeholder: "e.g. 24", inputMode: "decimal" },
  { name: "Item Width", unit: "cm", placeholder: "e.g. 18", inputMode: "decimal" },
  { name: "Item Height", unit: "cm", placeholder: "e.g. 5", inputMode: "decimal" },
  { name: "Item Weight", unit: "kg", placeholder: "e.g. 0.45", inputMode: "decimal" },
  { name: "Package Item Length", unit: "cm", placeholder: "e.g. 26", inputMode: "decimal" },
  { name: "Package Item Width", unit: "cm", placeholder: "e.g. 20", inputMode: "decimal" },
  { name: "Package Item Height", unit: "cm", placeholder: "e.g. 8", inputMode: "decimal" },
  { name: "Package Item Weight", unit: "kg", placeholder: "e.g. 0.6", inputMode: "decimal" },
  { name: "Number of Boxes", placeholder: "e.g. 1", inputMode: "numeric" },
  { name: "Handling Time (AE)", placeholder: "e.g. 2", inputMode: "numeric" },
  { name: "Country of Origin", placeholder: "e.g. India" },
];

export const MANDATORY_UPLOAD_ATTRIBUTE_NAMES = MANDATORY_UPLOAD_ATTRIBUTES.map((d) => d.name);

const mandatoryNameSet = new Set(
  MANDATORY_UPLOAD_ATTRIBUTE_NAMES.map((name) => name.toLowerCase()),
);

export function isMandatoryUploadAttributeName(name: string): boolean {
  return mandatoryNameSet.has(name.trim().toLowerCase());
}

export function formatAttributeValueWithUnit(value: string, unit?: string): string {
  const trimmed = value.trim();
  if (!trimmed || !unit) return trimmed;
  if (new RegExp(`\\b${unit.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(trimmed)) {
    return trimmed;
  }
  // Bare number (optionally with decimal) → append unit
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return `${trimmed} ${unit}`;
  }
  return trimmed;
}

/** Seed mandatory rows first, then keep any custom extras. */
export function normalizeMandatoryUploadAttributes(
  rows: SellerProductDetail[] | undefined,
): SellerProductDetail[] {
  const byKey = new Map<string, string>();
  const custom: SellerProductDetail[] = [];

  for (const row of rows ?? []) {
    const attribute = row.attribute?.trim() ?? "";
    const value = row.value?.trim() ?? "";
    if (!attribute && !value) continue;
    if (attribute && isMandatoryUploadAttributeName(attribute)) {
      byKey.set(attribute.toLowerCase(), value);
      continue;
    }
    custom.push({ attribute, value });
  }

  const mandatory = MANDATORY_UPLOAD_ATTRIBUTES.map((def) => ({
    attribute: def.name,
    value: byKey.get(def.name.toLowerCase()) ?? "",
  }));

  return [...mandatory, ...custom];
}

export function applyUnitsToUploadAttributes(rows: SellerProductDetail[]): SellerProductDetail[] {
  const unitByName = new Map(
    MANDATORY_UPLOAD_ATTRIBUTES.filter((d) => d.unit).map((d) => [d.name.toLowerCase(), d.unit!]),
  );
  return rows.map((row) => {
    const unit = unitByName.get(row.attribute.trim().toLowerCase());
    return {
      attribute: row.attribute.trim(),
      value: formatAttributeValueWithUnit(row.value, unit),
    };
  });
}

export function missingMandatoryUploadAttributes(
  rows: SellerProductDetail[] | undefined,
): string[] {
  const byKey = new Map<string, string>();
  for (const row of rows ?? []) {
    const attribute = row.attribute?.trim() ?? "";
    if (!attribute) continue;
    byKey.set(attribute.toLowerCase(), (row.value ?? "").trim());
  }
  return MANDATORY_UPLOAD_ATTRIBUTES.filter((def) => {
    const value = byKey.get(def.name.toLowerCase()) ?? "";
    return !value;
  }).map((def) => (def.unit ? `${def.name} (${def.unit})` : def.name));
}

export function areMandatoryUploadAttributesComplete(
  rows: SellerProductDetail[] | undefined,
): boolean {
  return missingMandatoryUploadAttributes(rows).length === 0;
}
