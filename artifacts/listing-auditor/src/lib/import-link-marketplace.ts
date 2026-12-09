export type ImportLinkMarketplace =
  | "amazon"
  | "shopify"
  | "woocommerce"
  | "ebay"
  | "etsy"
  | "walmart";

export const IMPORT_LINK_MARKETPLACES: {
  id: ImportLinkMarketplace;
  label: string;
  placeholder: string;
  hint: string;
}[] = [
  {
    id: "amazon",
    label: "Import from Amazon",
    placeholder: "https://www.amazon.in/dp/B0…",
    hint: "Paste the full Amazon product URL. Entering a product ASIN in this field does not work.",
  },
  {
    id: "shopify",
    label: "Import from Shopify",
    placeholder: "https://yourstore.com/products/…",
    hint: "Public Shopify product page URL",
  },
  {
    id: "woocommerce",
    label: "Import from WooCommerce",
    placeholder: "https://yourstore.com/product/…",
    hint: "Public WooCommerce product page URL",
  },
  {
    id: "ebay",
    label: "Import from eBay",
    placeholder: "https://www.ebay.com/itm/…",
    hint: "eBay listing URL",
  },
  {
    id: "etsy",
    label: "Import from Etsy",
    placeholder: "https://www.etsy.com/listing/…",
    hint: "Etsy listing URL",
  },
  {
    id: "walmart",
    label: "Import from Walmart",
    placeholder: "https://www.walmart.com/ip/…",
    hint: "Walmart product page URL",
  },
];

/** Infer marketplace from a pasted ASIN or product URL. */
export function detectImportMarketplaceFromUrl(rawUrl: string): ImportLinkMarketplace | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  const asinCandidate = trimmed.replace(/^(asin:?\s*)/i, "").trim();
  if (/^[a-z0-9]{10}$/i.test(asinCandidate) && !trimmed.includes("/")) {
    return "amazon";
  }

  const lower = trimmed.toLowerCase();
  let host = "";
  let path = "";
  try {
    const parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    host = parsed.hostname.toLowerCase();
    path = parsed.pathname.toLowerCase();
  } catch {
    // fall through with lower-string heuristics
  }

  if (host.includes("amazon.") || lower.includes("amazon.")) return "amazon";
  if (host.includes("walmart.") || lower.includes("walmart.")) return "walmart";
  if (host.includes("ebay.") || lower.includes("ebay.")) return "ebay";
  if (host.includes("etsy.com") || lower.includes("etsy.com")) return "etsy";
  if (host.includes("myshopify.com") || host.includes("shopify.com") || path.includes("/products/") || lower.includes("/products/")) {
    return "shopify";
  }
  if (
    path.includes("/product/")
    || lower.includes("/product/")
    || host.includes("woocommerce")
    || lower.includes("woocommerce")
    || lower.includes("/shop/")
  ) {
    return "woocommerce";
  }

  return null;
}

export function marketplaceMatchesUrl(marketplace: ImportLinkMarketplace, rawUrl: string): boolean {
  const detected = detectImportMarketplaceFromUrl(rawUrl);
  if (detected) return detected === marketplace;

  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();

  // Custom storefront domains: allow when the user explicitly picked Shopify/WooCommerce.
  if (marketplace === "shopify" || marketplace === "woocommerce") {
    return /^https?:\/\//i.test(trimmed) || /[./]/.test(trimmed);
  }
  if (marketplace === "amazon") {
    return /^[a-z0-9]{10}$/i.test(lower.replace(/^(asin:?\s*)/i, "")) || lower.includes("amazon.");
  }
  if (marketplace === "ebay") return lower.includes("ebay.");
  if (marketplace === "etsy") return lower.includes("etsy.com");
  if (marketplace === "walmart") return lower.includes("walmart.");
  return true;
}
