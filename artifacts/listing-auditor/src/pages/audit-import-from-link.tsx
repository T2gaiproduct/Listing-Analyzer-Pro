import { useState } from "react";
import { Link2, Loader2, ArrowLeft } from "lucide-react";
import { cn } from "@/lib/utils";
import { UPLOAD_TAB_FIELD_CLASS } from "@/components/build-brand-upload-attributes-section";
import { useLocation, useSearch } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import type { FetchedListing } from "@workspace/api-client-react";
import { useCreateAudit, useCreateAuditDraft, useFetchListing } from "@workspace/api-client-react";
import { ApiFetchError } from "@/lib/api-fetch";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { BuildBrandFetchedListingPreview } from "@/components/build-brand-fetched-listing-preview";
import {
  IMPORT_LINK_MARKETPLACES,
  detectImportMarketplaceFromUrl,
  marketplaceMatchesUrl,
  type ImportLinkMarketplace,
} from "@/lib/import-link-marketplace";
import { amazonUrlToAsinIfPresent, parseListingFetchInput } from "@/lib/listing-input";
import { useToast } from "@/hooks/use-toast";
import { getGetAuditQueryKey } from "@workspace/api-client-react";
import {
  PROJECT_ORIGIN_AUDIT_LISTING,
  PROJECT_ORIGIN_BUILD_BRAND_IMPORT,
} from "@/lib/audit-project-origin";
import { isImportFromLinkForAuditListings } from "@/lib/import-from-link-return";
import {
  auditListingDetailViewPath,
  AUDIT_LISTING_HISTORY_FROM,
} from "@/lib/audit-in-detail-nav";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

export default function AuditImportFromLinkPage() {
  const [, nav] = useLocation();
  const search = useSearch();
  const fromAuditListing = isImportFromLinkForAuditListings(search);
  const returnPath = fromAuditListing ? "/audit-listings" : "/audits/new";
  const returnLabel = fromAuditListing ? "Back to Audit Listing" : "Back to Build Your Brand";
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const fetchListing = useFetchListing();
  const createAuditDraft = useCreateAuditDraft();
  const createAudit = useCreateAudit();

  const [marketplace, setMarketplace] = useState<ImportLinkMarketplace>("amazon");
  const [url, setUrl] = useState("");
  /** Original Amazon product URL when the field was converted to ASIN. */
  const [convertedFromUrl, setConvertedFromUrl] = useState<string | null>(null);
  const [sourceUrl, setSourceUrl] = useState("");
  const [listing, setListing] = useState<FetchedListing | null>(null);
  const [saving, setSaving] = useState(false);

  const marketplaceMeta = IMPORT_LINK_MARKETPLACES.find((m) => m.id === marketplace)!;

  /**
   * Convert Amazon URL → ASIN in the field without racing the Fetch click.
   * Keep the original URL in convertedFromUrl for marketplace-aware fetch + save.
   */
  function applyAmazonAsinConversion(raw: string): { asin: string; sourceUrl: string } | null {
    const asin = amazonUrlToAsinIfPresent(raw);
    if (!asin) return null;
    const source = raw.trim();
    setConvertedFromUrl(source);
    setUrl(asin);
    return { asin, sourceUrl: source };
  }

  function handleFetch() {
    const fieldValue = url.trim();
    if (!fieldValue || fetchListing.isPending) return;

    // Convert synchronously from the current field value (or prior paste conversion).
    // Do not rely on blur — blur + setState often eats the first Fetch click.
    const extractedAsin = amazonUrlToAsinIfPresent(fieldValue);
    let asinForFetch = fieldValue;
    let originalAmazonUrl = convertedFromUrl;
    if (extractedAsin) {
      originalAmazonUrl = fieldValue;
      setConvertedFromUrl(fieldValue);
      setUrl(extractedAsin);
      asinForFetch = extractedAsin;
    } else if (convertedFromUrl && /^[A-Z0-9]{10}$/i.test(fieldValue)) {
      asinForFetch = fieldValue.toUpperCase();
    }

    const matchSource = originalAmazonUrl ?? fieldValue;
    const detected = detectImportMarketplaceFromUrl(matchSource);
    const effectiveMarketplace = detected ?? marketplace;
    if (detected && detected !== marketplace) {
      setMarketplace(detected);
    }

    if (!marketplaceMatchesUrl(effectiveMarketplace, matchSource)
      && !marketplaceMatchesUrl(effectiveMarketplace, asinForFetch)) {
      const label = IMPORT_LINK_MARKETPLACES.find((m) => m.id === effectiveMarketplace)?.label
        ?? marketplaceMeta.label;
      toast({
        title: "Link does not match marketplace",
        description: `Choose ${label} or paste a matching product URL.`,
        variant: "destructive",
      });
      return;
    }

    let fetchPayload: { asin?: string; url?: string };
    try {
      if (effectiveMarketplace === "amazon") {
        // Prefer parse on the original URL (keeps marketplace domain) when available.
        const parseSource = originalAmazonUrl ?? fieldValue;
        fetchPayload = parseListingFetchInput(
          originalAmazonUrl ? parseSource : asinForFetch,
        );
        // Always send ASIN + original product URL when we have both so the API
        // prefers amazon.in / marketplace from the paste (not default .com).
        if (fetchPayload.asin && originalAmazonUrl) {
          const absolute = /^https?:\/\//i.test(originalAmazonUrl)
            ? originalAmazonUrl
            : `https://${originalAmazonUrl}`;
          fetchPayload = { asin: fetchPayload.asin, url: absolute };
        } else if (fetchPayload.asin && fetchPayload.url) {
          fetchPayload = { asin: fetchPayload.asin, url: fetchPayload.url };
        }
      } else {
        fetchPayload = {
          url: /^https?:\/\//i.test(matchSource) ? matchSource : `https://${matchSource}`,
        };
      }
    } catch (err) {
      toast({
        title: "Invalid link",
        description: err instanceof Error ? err.message : "Enter a valid product URL.",
        variant: "destructive",
      });
      return;
    }

    const savedSourceUrl = originalAmazonUrl ?? fieldValue;
    fetchListing.mutate(
      { data: fetchPayload },
      {
        onSuccess: (data) => {
          setListing(data);
          setSourceUrl(savedSourceUrl);
          if (data.asin && effectiveMarketplace === "amazon") {
            setUrl(String(data.asin).toUpperCase());
          }
        },
        onError: (err) => {
          setListing(null);
          toast({
            title: "Could not import listing",
            description: err instanceof Error ? err.message : "Check the link and try again.",
            variant: "destructive",
          });
        },
      },
    );
  }

  async function handleSaveToProductExplorer() {
    if (!listing || saving) return;
    setSaving(true);
    try {
      const listingPayload = {
        productName: listing.productName,
        projectName: listing.productName,
        title: listing.title,
        bulletPoints: listing.bulletPoints ?? [],
        imageUrls: listing.imageUrls ?? [],
        targetKeywords: listing.targetKeywords ?? [],
        category: listing.category ?? undefined,
        asin: listing.asin || undefined,
        productDescription: listing.description ?? undefined,
        importAttributes: (listing.attributes ?? []).slice(0, 40),
        sourceListingUrl: sourceUrl.trim() || undefined,
        projectOrigin: fromAuditListing
          ? PROJECT_ORIGIN_AUDIT_LISTING
          : PROJECT_ORIGIN_BUILD_BRAND_IMPORT,
        importMarketplace: fromAuditListing ? undefined : marketplace,
      };

      const audit = fromAuditListing
        ? await createAudit.mutateAsync({
            data: listingPayload as Parameters<typeof createAudit.mutateAsync>[0]["data"],
          })
        : await createAuditDraft.mutateAsync({
            data: listingPayload as Parameters<typeof createAuditDraft.mutateAsync>[0]["data"],
          });

      void queryClient.invalidateQueries({ queryKey: ["products"] });
      void queryClient.invalidateQueries({ queryKey: getGetAuditQueryKey(audit.id) });

      if (fromAuditListing) {
        toast({
          title: "Audit complete",
          description: "Review the overview and audit results on the listing details page.",
        });
        nav(auditListingDetailViewPath(audit.id, AUDIT_LISTING_HISTORY_FROM, "overview"));
      } else {
        toast({
          title: "Saved to Product Explorer",
          description: "Your imported listing is ready in Product Explorer.",
        });
        nav(`/products/${audit.id}?source=listing`);
      }
    } catch (err) {
      const description = err instanceof ApiFetchError && err.status === 402
        ? err.message
        : err instanceof Error
          ? err.message
          : fromAuditListing
            ? "Could not run the listing audit."
            : "Could not save to Product Explorer.";
      toast({
        title: fromAuditListing ? "Audit failed" : "Save failed",
        description,
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="min-h-full bg-background">
      <div className="mx-auto w-full max-w-[min(96rem,calc(100vw-2rem))] space-y-6 px-4 py-6 sm:px-6 sm:py-8">
        <div className="space-y-4">
          <Button
            type="button"
            variant="link"
            className="h-auto p-0 text-sm font-semibold text-muted-foreground hover:text-foreground"
            onClick={() => nav(returnPath)}
          >
            <ArrowLeft className="mr-1.5 h-4 w-4" />
            {returnLabel}
          </Button>
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-orange-100">
              <Link2 className="h-5 w-5 text-orange-600" aria-hidden />
            </div>
            <div className="min-w-0">
              <h1 className="text-xl font-semibold text-foreground sm:text-2xl">Import from link</h1>
              <p className="mt-1 text-sm text-muted-foreground">
                {fromAuditListing
                  ? "Fetch a listing, preview it, then continue your audit"
                  : "Fetch a listing, preview it, then save to Product Explorer"}
              </p>
            </div>
          </div>
        </div>

        <div className="w-full space-y-4">
          <div className="grid w-full gap-4 md:grid-cols-[minmax(0,16rem)_1fr] md:items-end lg:grid-cols-[minmax(0,18rem)_1fr]">
            <div className="space-y-1.5 min-w-0">
              <Label htmlFor="import-marketplace" className="text-xs">
                Marketplace
              </Label>
              <Select value={marketplace} onValueChange={(v) => setMarketplace(v as ImportLinkMarketplace)}>
                <SelectTrigger
                  id="import-marketplace"
                  className={cn(UPLOAD_TAB_FIELD_CLASS, "h-11 sm:h-12 bg-card")}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {IMPORT_LINK_MARKETPLACES.map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5 min-w-0 md:col-span-1">
              <Label htmlFor="import-url" className="text-xs">
                Product link
              </Label>
              <p className="text-[11px] text-muted-foreground">{marketplaceMeta.hint}</p>
              <div className="flex w-full flex-col gap-2 sm:flex-row sm:items-stretch">
                <Input
                  id="import-url"
                  value={url}
                  onChange={(e) => {
                    const next = e.target.value;
                    setUrl(next);
                    setListing(null);
                    // Typing over a converted ASIN clears the remembered marketplace URL.
                    // Paste conversion sets convertedFromUrl itself (preventDefault path).
                    if (convertedFromUrl && next.trim() !== convertedFromUrl && !amazonUrlToAsinIfPresent(next)) {
                      const looksLikeSameAsin = /^[A-Z0-9]{10}$/i.test(next.trim())
                        && amazonUrlToAsinIfPresent(convertedFromUrl) === next.trim().toUpperCase();
                      if (!looksLikeSameAsin) setConvertedFromUrl(null);
                    }
                    const detected = detectImportMarketplaceFromUrl(next);
                    if (detected && detected !== marketplace) {
                      setMarketplace(detected);
                    }
                  }}
                  onPaste={(e) => {
                    const pasted = e.clipboardData.getData("text");
                    if (!pasted) return;
                    if (!(marketplace === "amazon" || detectImportMarketplaceFromUrl(pasted) === "amazon")) {
                      return;
                    }
                    const converted = applyAmazonAsinConversion(pasted);
                    if (!converted) return;
                    // Prevent default paste + delayed convert (avoids blur/click races).
                    e.preventDefault();
                    setListing(null);
                    const detected = detectImportMarketplaceFromUrl(converted.sourceUrl);
                    if (detected && detected !== marketplace) {
                      setMarketplace(detected);
                    }
                  }}
                  placeholder={marketplaceMeta.placeholder}
                  className={cn(UPLOAD_TAB_FIELD_CLASS, "h-11 sm:h-12 flex-1 text-sm")}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleFetch();
                  }}
                />
                <Button
                  type="button"
                  className="h-11 shrink-0 bg-gradient-to-r from-orange-500 to-amber-500 px-5 text-white hover:from-orange-600 hover:to-amber-600 sm:h-12"
                  disabled={!url.trim() || fetchListing.isPending}
                  // Keep focus in the input so blur/setState cannot cancel this click.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={handleFetch}
                >
                  {fetchListing.isPending ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      Fetching…
                    </>
                  ) : (
                    "Fetch listing"
                  )}
                </Button>
              </div>
            </div>
          </div>
        </div>

        {listing && (
          <>
            <BuildBrandFetchedListingPreview listing={listing} />
            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => nav(returnPath)}>
                Cancel
              </Button>
              <Button
                type="button"
                className="bg-gradient-to-r from-orange-500 to-amber-500 text-white hover:from-orange-600 hover:to-amber-600"
                disabled={
                  saving
                  || createAuditDraft.isPending
                  || createAudit.isPending
                }
                onClick={() => void handleSaveToProductExplorer()}
              >
                {saving || createAudit.isPending ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    {fromAuditListing ? "Running audit…" : "Saving…"}
                  </>
                ) : fromAuditListing ? (
                  "Continue to audit"
                ) : (
                  "Save to Product Explorer"
                )}
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
