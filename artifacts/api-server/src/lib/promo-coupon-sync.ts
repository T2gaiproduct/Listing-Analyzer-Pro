import { eq, sql } from "drizzle-orm";
import { db, couponsTable, settingsTable } from "@workspace/db";
import { ANNOUNCEMENT_PROMO_DEFAULTS } from "./announcement-promo.js";
import { normalizeCouponCode } from "./coupon-validation.js";

export const DEFAULT_PROMO_COUPONS = [
  {
    code: ANNOUNCEMENT_PROMO_DEFAULTS.code,
    discountPercent: 20,
    description: "Launch offer — 20% off any plan",
    maxUses: 10_000,
  },
] as const;

/** Settings key: JSON string array of coupon codes admins deleted (do not auto-recreate). */
export const SUPPRESSED_PROMO_COUPON_CODES_KEY = "suppressed_promo_coupon_codes";
export const SUPPRESSED_PROMO_COUPON_CATEGORY = "coupons";

export function parseSuppressedPromoCouponCodes(raw: string | null | undefined): string[] {
  if (!raw?.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return [
      ...new Set(
        parsed
          .filter((c): c is string => typeof c === "string")
          .map((c) => normalizeCouponCode(c))
          .filter(Boolean),
      ),
    ];
  } catch {
    return [];
  }
}

export async function listSuppressedPromoCouponCodes(): Promise<string[]> {
  const [row] = await db
    .select({ value: settingsTable.value })
    .from(settingsTable)
    .where(eq(settingsTable.key, SUPPRESSED_PROMO_COUPON_CODES_KEY))
    .limit(1);
  return parseSuppressedPromoCouponCodes(row?.value);
}

async function writeSuppressedPromoCouponCodes(codes: string[]): Promise<void> {
  const normalized = [
    ...new Set(codes.map((c) => normalizeCouponCode(c)).filter(Boolean)),
  ];
  const value = JSON.stringify(normalized);
  const [existing] = await db
    .select({ key: settingsTable.key })
    .from(settingsTable)
    .where(eq(settingsTable.key, SUPPRESSED_PROMO_COUPON_CODES_KEY))
    .limit(1);
  if (existing) {
    await db
      .update(settingsTable)
      .set({ value, updatedAt: new Date() })
      .where(eq(settingsTable.key, SUPPRESSED_PROMO_COUPON_CODES_KEY));
  } else {
    await db.insert(settingsTable).values({
      key: SUPPRESSED_PROMO_COUPON_CODES_KEY,
      value,
      category: SUPPRESSED_PROMO_COUPON_CATEGORY,
      isSecret: false,
    });
  }
}

/** Remember that an admin deleted this code so boot/promo sync will not recreate it. */
export async function suppressPromoCouponCode(code: string): Promise<void> {
  const normalized = normalizeCouponCode(code);
  if (!normalized) return;
  const current = await listSuppressedPromoCouponCodes();
  if (current.includes(normalized)) return;
  await writeSuppressedPromoCouponCodes([...current, normalized]);
}

/** Allow auto-create again (e.g. admin manually re-adds the same code). */
export async function clearSuppressedPromoCouponCode(code: string): Promise<void> {
  const normalized = normalizeCouponCode(code);
  if (!normalized) return;
  const current = await listSuppressedPromoCouponCodes();
  if (!current.includes(normalized)) return;
  await writeSuppressedPromoCouponCodes(current.filter((c) => c !== normalized));
}

/** Create a billing coupon for a homepage promo code when one does not exist yet. */
export async function ensurePromoCoupon(
  code: string,
  discountPercent = 20,
  description?: string,
  maxUses = 10_000,
): Promise<void> {
  const normalized = normalizeCouponCode(code);
  if (!normalized) return;

  const suppressed = await listSuppressedPromoCouponCodes();
  if (suppressed.includes(normalized)) return;

  const [existing] = await db
    .select({ id: couponsTable.id })
    .from(couponsTable)
    .where(sql`upper(${couponsTable.code}) = ${normalized}`);

  if (existing) return;

  await db.insert(couponsTable).values({
    code: normalized,
    description: description ?? `Promo code — ${discountPercent}% off`,
    discountPercent,
    maxUses,
    isActive: true,
  });
}

export async function ensureDefaultPromoCoupons(): Promise<void> {
  for (const coupon of DEFAULT_PROMO_COUPONS) {
    await ensurePromoCoupon(coupon.code, coupon.discountPercent, coupon.description, coupon.maxUses);
  }
}
