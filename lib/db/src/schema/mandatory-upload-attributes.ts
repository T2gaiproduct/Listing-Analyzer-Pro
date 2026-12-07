/** Shared Upload attributes (Build Your Brand) — used by API validation. Fields are optional; filled values are type-checked. */

export type MandatoryUploadAttributeDef = {
  name: string;
  unit?: string;
  kind: "text" | "integer" | "decimal";
};

export const MANDATORY_UPLOAD_ATTRIBUTES: MandatoryUploadAttributeDef[] = [
  { name: "SKU", kind: "text" },
  { name: "Item Name", kind: "text" },
  { name: "Brand Name", kind: "text" },
  { name: "Model Number", kind: "text" },
  { name: "Model Name", kind: "text" },
  { name: "Manufacturer", kind: "text" },
  { name: "Style", kind: "text" },
  { name: "Material", kind: "text" },
  { name: "Number of Items", kind: "integer" },
  { name: "Item Package Quantity", kind: "integer" },
  { name: "Color", kind: "text" },
  { name: "Part Number", kind: "text" },
  { name: "Warranty Type", kind: "text" },
  { name: "Item Length", unit: "cm", kind: "decimal" },
  { name: "Item Width", unit: "cm", kind: "decimal" },
  { name: "Item Height", unit: "cm", kind: "decimal" },
  { name: "Item Weight", unit: "kg", kind: "decimal" },
  { name: "Package Item Length", unit: "cm", kind: "decimal" },
  { name: "Package Item Width", unit: "cm", kind: "decimal" },
  { name: "Package Item Height", unit: "cm", kind: "decimal" },
  { name: "Package Item Weight", unit: "kg", kind: "decimal" },
  { name: "Number of Boxes", kind: "integer" },
  { name: "Handling Time (AE)", kind: "integer" },
  { name: "Country of Origin", kind: "text" },
];

export type SellerProductDetailLike = {
  attribute?: string | null;
  value?: string | null;
};

export type MandatoryAttributeValidationError = {
  field: string;
  message: string;
};

export type MandatoryAttributeValidationResult = {
  ok: boolean;
  missing: string[];
  errors: MandatoryAttributeValidationError[];
};

function extractNumber(raw: string): number | null {
  const match = raw.trim().match(/-?\d+(\.\d+)?/);
  if (!match) return null;
  const n = Number(match[0]);
  return Number.isFinite(n) ? n : null;
}

function validateValue(def: MandatoryUploadAttributeDef, value: string): string | null {
  const trimmed = value.trim();
  // Empty is allowed — listed attributes are optional on Create from scratch.
  if (!trimmed) return null;
  if (trimmed.length > 200) {
    return `${def.name} must be 200 characters or fewer`;
  }
  if (def.kind === "integer") {
    const n = extractNumber(trimmed);
    if (n == null || !Number.isInteger(n) || n < 0) {
      return `${def.name} must be a whole number (0 or greater)`;
    }
    return null;
  }
  if (def.kind === "decimal") {
    const n = extractNumber(trimmed);
    if (n == null || n < 0) {
      return `${def.name} must be a number${def.unit ? ` in ${def.unit}` : ""} (0 or greater)`;
    }
    return null;
  }
  if (def.name === "Country of Origin" && !/^[a-zA-Z][a-zA-Z\s.'-]{1,80}$/.test(trimmed)) {
    return "Country of Origin must be a valid country name";
  }
  return null;
}

export function validateMandatoryUploadProductDetails(
  rows: SellerProductDetailLike[] | null | undefined,
): MandatoryAttributeValidationResult {
  const byKey = new Map<string, string>();
  for (const row of rows ?? []) {
    const attribute = row.attribute?.trim() ?? "";
    if (!attribute) continue;
    byKey.set(attribute.toLowerCase(), (row.value ?? "").trim());
  }

  const missing: string[] = [];
  const errors: MandatoryAttributeValidationError[] = [];

  for (const def of MANDATORY_UPLOAD_ATTRIBUTES) {
    const value = byKey.get(def.name.toLowerCase()) ?? "";
    const message = validateValue(def, value);
    if (!message) continue;
    const label = def.unit ? `${def.name} (${def.unit})` : def.name;
    if (!value) missing.push(label);
    errors.push({ field: def.name, message });
  }

  return {
    ok: errors.length === 0,
    missing,
    errors,
  };
}
