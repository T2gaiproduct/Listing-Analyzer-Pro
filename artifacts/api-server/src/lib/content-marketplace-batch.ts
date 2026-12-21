import pLimit from "p-limit";

/** Cap concurrent marketplace copy calls so a multi-select batch finishes sooner without flooding the provider. */
export const CONTENT_MARKETPLACE_GENERATE_CONCURRENCY = 4;

export type MarketplaceContentBatchItem<T> =
  | { contentMarketplaceId: number; ok: true; value: T }
  | { contentMarketplaceId: number; ok: false; error: string };

/**
 * Generate listing copy for each marketplace at the same time.
 * Results stay in the original marketplace id order, including failures.
 */
export async function generateMarketplaceContentInParallel<T>(
  marketplaceIds: number[],
  generateOne: (marketplaceId: number) => Promise<T>,
  concurrency = CONTENT_MARKETPLACE_GENERATE_CONCURRENCY,
): Promise<Array<MarketplaceContentBatchItem<T>>> {
  const limit = pLimit(Math.max(1, concurrency));
  return Promise.all(
    marketplaceIds.map((contentMarketplaceId) =>
      limit(async (): Promise<MarketplaceContentBatchItem<T>> => {
        try {
          const value = await generateOne(contentMarketplaceId);
          return { contentMarketplaceId, ok: true, value };
        } catch (err) {
          return {
            contentMarketplaceId,
            ok: false,
            error: err instanceof Error ? err.message : "Generation failed",
          };
        }
      }),
    ),
  );
}
