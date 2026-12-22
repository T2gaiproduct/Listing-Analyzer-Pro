import fs from "node:fs";
import path from "node:path";
import {
  EXTERNAL_PRODUCT_ID_TYPES,
  LISTING_VARIATION_TYPES,
  type ListingVariationRow,
  type ListingVariationType,
  type ListingVariationsData,
} from "@workspace/db";
import { ensureAuditImageDir, imageUrlPath, resolveAuditImagePath } from "./image-storage.js";

const TYPE_SET = new Set<string>(LISTING_VARIATION_TYPES);
const ID_TYPE_SET = new Set<string>(EXTERNAL_PRODUCT_ID_TYPES);

function asString(value: unknown, max = 500): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function asStringList(value: unknown, maxItems = 40): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const text = asString(item, 200);
    if (text && !out.includes(text)) out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
}

function parseRow(raw: unknown): ListingVariationRow | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const id = asString(row.id, 80);
  if (!id) return null;
  const values: Partial<Record<ListingVariationType, string>> = {};
  if (row.values && typeof row.values === "object") {
    for (const [key, value] of Object.entries(row.values as Record<string, unknown>)) {
      if (!TYPE_SET.has(key)) continue;
      const text = asString(value, 200);
      if (text) values[key as ListingVariationType] = text;
    }
  }
  const idType = asString(row.externalProductIdType, 8);
  const imageUrls = Array.isArray(row.imageUrls)
    ? row.imageUrls
        .filter((url): url is string => typeof url === "string" && url.trim().length > 0)
        .map((url) => url.trim())
        .slice(0, 12)
    : [];
  return {
    id,
    values,
    sku: asString(row.sku, 80),
    externalProductId: asString(row.externalProductId, 40),
    externalProductIdType: ID_TYPE_SET.has(idType) ? (idType as ListingVariationRow["externalProductIdType"]) : "",
    imageUrls,
    itemCondition: asString(row.itemCondition, 60),
    price: asString(row.price, 30),
    quantity: asString(row.quantity, 20),
    offerConditionNote: asString(row.offerConditionNote, 500),
    standaloneSku: asString(row.standaloneSku, 80) || undefined,
    standaloneName: asString(row.standaloneName, 200) || undefined,
  };
}

export function parseListingVariations(raw: unknown): ListingVariationsData | null {
  if (raw == null) return null;
  if (typeof raw !== "object") {
    throw new Error("Variations must be an object");
  }
  const body = raw as Record<string, unknown>;
  const enabled = body.enabled === true;
  const types = asStringList(body.types, LISTING_VARIATION_TYPES.length).filter(
    (type): type is ListingVariationType => TYPE_SET.has(type),
  );
  const values: ListingVariationsData["values"] = {};
  if (body.values && typeof body.values === "object") {
    const source = body.values as Record<string, unknown>;
    const keys = types.length > 0 ? types : [...LISTING_VARIATION_TYPES];
    for (const type of keys) {
      const list = asStringList(source[type]);
      if (types.includes(type) || list.length > 0) values[type] = list;
    }
  }
  const scopedValues: ListingVariationsData["scopedValues"] = {};
  if (body.scopedValues && typeof body.scopedValues === "object") {
    for (const type of types) {
      const byParent = (body.scopedValues as Record<string, unknown>)[type];
      if (!byParent || typeof byParent !== "object") continue;
      const parentMap: Record<string, string[]> = {};
      for (const [parent, list] of Object.entries(byParent as Record<string, unknown>)) {
        const cleaned = asStringList(list);
        if (cleaned.length > 0) parentMap[parent] = cleaned;
      }
      if (Object.keys(parentMap).length > 0) scopedValues[type] = parentMap;
    }
  }
  const rows = Array.isArray(body.rows)
    ? body.rows.map(parseRow).filter((row): row is ListingVariationRow => row != null).slice(0, 200)
    : [];
  return {
    enabled,
    types,
    values,
    scopedValues,
    standaloneSkus: asStringList(body.standaloneSkus, 50),
    rows,
    appliedAt: typeof body.appliedAt === "string" ? body.appliedAt : null,
  };
}

function extensionForDataUrl(dataUrl: string): string {
  if (dataUrl.startsWith("data:image/png")) return "png";
  if (dataUrl.startsWith("data:image/webp")) return "webp";
  if (dataUrl.startsWith("data:image/gif")) return "gif";
  return "jpg";
}

/** Save child-row data URLs into the audit image folder without touching the parent listing gallery. */
export async function materializeListingVariationImages(
  auditId: number,
  data: ListingVariationsData,
): Promise<ListingVariationsData> {
  const dir = ensureAuditImageDir(auditId);
  const rows: ListingVariationRow[] = [];
  for (const row of data.rows) {
    const imageUrls: string[] = [];
    const safeId = row.id.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) || "row";
    for (let index = 0; index < row.imageUrls.length; index += 1) {
      const raw = row.imageUrls[index]!.trim();
      if (!raw) continue;
      if (raw.includes(`/api/images/${auditId}/`) && resolveAuditImagePath(auditId, raw)) {
        imageUrls.push(raw.split("?")[0]!);
        continue;
      }
      if (raw.startsWith("data:image/")) {
        const base64 = raw.replace(/^data:image\/[\w+.-]+;base64,/, "");
        const buffer = Buffer.from(base64, "base64");
        // Audit image routes only serve files of at least 1 KB.
        if (buffer.length < 1024) {
          imageUrls.push(raw);
          continue;
        }
        const filename = `variation_${safeId}_${index}.${extensionForDataUrl(raw)}`;
        fs.writeFileSync(path.join(dir, filename), buffer);
        imageUrls.push(imageUrlPath(auditId, filename));
        continue;
      }
      if (/^https?:\/\//i.test(raw) || raw.startsWith("/")) {
        imageUrls.push(raw);
      }
    }
    rows.push({ ...row, imageUrls });
  }
  return { ...data, rows };
}
