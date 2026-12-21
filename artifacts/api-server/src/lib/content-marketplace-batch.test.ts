import assert from "node:assert/strict";
import { generateMarketplaceContentInParallel } from "./content-marketplace-batch.js";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function run(): Promise<void> {
  let inFlight = 0;
  let maxInFlight = 0;
  const started: number[] = [];

  const startedAt = Date.now();
  const results = await generateMarketplaceContentInParallel(
    [11, 22, 33],
    async (id) => {
      started.push(id);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await delay(80);
      inFlight -= 1;
      if (id === 22) throw new Error("marketplace 22 failed");
      return `copy-${id}`;
    },
    4,
  );
  const elapsed = Date.now() - startedAt;

  assert.equal(maxInFlight, 3, "all three marketplace generations should overlap");
  assert.ok(elapsed < 200, `parallel batch should finish near one delay, got ${elapsed}ms`);
  assert.deepEqual(
    results.map((row) => row.contentMarketplaceId),
    [11, 22, 33],
    "results keep request order",
  );
  assert.equal(results[0]?.ok, true);
  assert.equal(results[0] && results[0].ok ? results[0].value : null, "copy-11");
  assert.equal(results[1]?.ok, false);
  assert.equal(results[1] && !results[1].ok ? results[1].error : null, "marketplace 22 failed");
  assert.equal(results[2]?.ok, true);
  assert.equal(results[2] && results[2].ok ? results[2].value : null, "copy-33");
  assert.deepEqual(started.sort((a, b) => a - b), [11, 22, 33]);

  let limitedInFlight = 0;
  let limitedMax = 0;
  await generateMarketplaceContentInParallel(
    [1, 2, 3, 4, 5],
    async () => {
      limitedInFlight += 1;
      limitedMax = Math.max(limitedMax, limitedInFlight);
      await delay(40);
      limitedInFlight -= 1;
      return "ok";
    },
    2,
  );
  assert.equal(limitedMax, 2, "concurrency cap should limit overlapping generations");

  console.log("content-marketplace-batch.test.ts: ok");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
