import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  PFA_BROWSE_CATEGORIES,
  setLiveBrowseCategories,
  type AmazonBrowseCategory,
} from "@/lib/amazon-browse-categories";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

export const BROWSE_CATEGORIES_QUERY_KEY = ["browse-categories"] as const;

function isBrowseCategory(value: unknown): value is AmazonBrowseCategory {
  if (!value || typeof value !== "object") return false;
  const row = value as AmazonBrowseCategory;
  return Boolean(row.browseNodeId && row.browsePath && row.label);
}

export function mergeBrowseCategories(
  bundled: readonly AmazonBrowseCategory[],
  live: readonly AmazonBrowseCategory[],
): AmazonBrowseCategory[] {
  const byId = new Map<string, AmazonBrowseCategory>();
  const paths = new Set<string>();
  for (const row of [...bundled, ...live]) {
    if (!row.browseNodeId || !row.browsePath) continue;
    if (byId.has(row.browseNodeId) || paths.has(row.browsePath)) continue;
    byId.set(row.browseNodeId, row);
    paths.add(row.browsePath);
  }
  return [...byId.values()].sort((a, b) =>
    a.browsePath.localeCompare(b.browsePath, undefined, { sensitivity: "base" }),
  );
}

async function fetchBrowseCategories(): Promise<AmazonBrowseCategory[]> {
  const res = await fetch(`${basePath}/api/browse-categories`, { credentials: "include" });
  if (!res.ok) throw new Error("Failed to load browse categories");
  const body = (await res.json()) as { categories?: unknown };
  const list = Array.isArray(body.categories) ? body.categories.filter(isBrowseCategory) : [];
  return mergeBrowseCategories(PFA_BROWSE_CATEGORIES, list);
}

export function useBrowseCategories() {
  const query = useQuery({
    queryKey: BROWSE_CATEGORIES_QUERY_KEY,
    queryFn: fetchBrowseCategories,
    staleTime: 60_000,
    placeholderData: PFA_BROWSE_CATEGORIES,
  });

  const categories = query.data?.length ? query.data : PFA_BROWSE_CATEGORIES;

  useEffect(() => {
    setLiveBrowseCategories(categories);
  }, [categories]);

  return { ...query, categories };
}
