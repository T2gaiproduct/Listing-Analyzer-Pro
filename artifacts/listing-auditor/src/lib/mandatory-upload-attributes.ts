import type { SellerProductDetail } from "@/lib/reference-research";

export type MandatoryUploadAttributeDef = {
  name: string;
  /** Shown beside the input and appended to bare numeric values on save. */
  unit?: string;
  placeholder?: string;
  inputMode?: "text" | "numeric" | "decimal";
  kind: "text" | "integer" | "decimal";
};

/** Standard Amazon-style attributes on Build Your Brand → Upload (optional to fill). */
export const MANDATORY_UPLOAD_ATTRIBUTES: MandatoryUploadAttributeDef[] = [
  { name: "SKU", placeholder: "e.g. SKU-001", kind: "text" },
  { name: "Item Name", placeholder: "Product title / item name", kind: "text" },
  { name: "Brand Name", placeholder: "Brand", kind: "text" },
  { name: "Model Number", placeholder: "Model number", kind: "text" },
  { name: "Model Name", placeholder: "Model name", kind: "text" },
  { name: "Manufacturer", placeholder: "Manufacturer", kind: "text" },
  { name: "Style", placeholder: "Style", kind: "text" },
  { name: "Material", placeholder: "e.g. ABS plastic", kind: "text" },
  { name: "Number of Items", placeholder: "e.g. 1", inputMode: "numeric", kind: "integer" },
  { name: "Item Package Quantity", placeholder: "e.g. 1", inputMode: "numeric", kind: "integer" },
  { name: "Color", placeholder: "Color", kind: "text" },
  { name: "Part Number", placeholder: "Part number", kind: "text" },
  { name: "Warranty Type", placeholder: "e.g. Manufacturer", kind: "text" },
  { name: "Item Length", unit: "cm", placeholder: "e.g. 24", inputMode: "decimal", kind: "decimal" },
  { name: "Item Width", unit: "cm", placeholder: "e.g. 18", inputMode: "decimal", kind: "decimal" },
  { name: "Item Height", unit: "cm", placeholder: "e.g. 5", inputMode: "decimal", kind: "decimal" },
  { name: "Item Weight", unit: "kg", placeholder: "e.g. 0.45", inputMode: "decimal", kind: "decimal" },
  { name: "Package Item Length", unit: "cm", placeholder: "e.g. 26", inputMode: "decimal", kind: "decimal" },
  { name: "Package Item Width", unit: "cm", placeholder: "e.g. 20", inputMode: "decimal", kind: "decimal" },
  { name: "Package Item Height", unit: "cm", placeholder: "e.g. 8", inputMode: "decimal", kind: "decimal" },
  { name: "Package Item Weight", unit: "kg", placeholder: "e.g. 0.6", inputMode: "decimal", kind: "decimal" },
  { name: "Number of Boxes", placeholder: "e.g. 1", inputMode: "numeric", kind: "integer" },
  { name: "Handling Time (AE)", placeholder: "e.g. 2", inputMode: "numeric", kind: "integer" },
  { name: "Country of Origin", placeholder: "e.g. India", kind: "text" },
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

export type MandatoryAttributeValidationError = {
  field: string;
  message: string;
};

export type MandatoryAttributeValidationResult = {
  ok: boolean;
  missing: string[];
  errors: MandatoryAttributeValidationError[];
  errorByField: Record<string, string>;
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

export function validateMandatoryUploadAttributes(
  rows: SellerProductDetail[] | undefined,
): MandatoryAttributeValidationResult {
  const withUnits = applyUnitsToUploadAttributes(normalizeMandatoryUploadAttributes(rows));
  const byKey = new Map<string, string>();
  for (const row of withUnits) {
    byKey.set(row.attribute.toLowerCase(), row.value.trim());
  }

  const missing: string[] = [];
  const errors: MandatoryAttributeValidationError[] = [];
  const errorByField: Record<string, string> = {};

  for (const def of MANDATORY_UPLOAD_ATTRIBUTES) {
    const value = byKey.get(def.name.toLowerCase()) ?? "";
    const message = validateValue(def, value);
    if (!message) continue;
    const label = def.unit ? `${def.name} (${def.unit})` : def.name;
    if (!value) missing.push(label);
    errors.push({ field: def.name, message });
    errorByField[def.name] = message;
  }

  return {
    ok: errors.length === 0,
    missing,
    errors,
    errorByField,
  };
}

export function missingMandatoryUploadAttributes(
  rows: SellerProductDetail[] | undefined,
): string[] {
  return validateMandatoryUploadAttributes(rows).missing;
}

export function areMandatoryUploadAttributesComplete(
  rows: SellerProductDetail[] | undefined,
): boolean {
  return validateMandatoryUploadAttributes(rows).ok;
}
