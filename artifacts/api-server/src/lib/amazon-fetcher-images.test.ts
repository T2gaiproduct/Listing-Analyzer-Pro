import assert from "node:assert/strict";
import { extractAmazonProductImageUrlsFromHtml } from "./amazon-fetcher.js";

function testGalleryOnlyNotRecommendations(): void {
  const mainA = "https://m.media-amazon.com/images/I/71MAINAAAA._AC_SL1500_.jpg";
  const mainB = "https://m.media-amazon.com/images/I/71MAINBBBB._AC_SL1500_.jpg";
  const sponsored = "https://m.media-amazon.com/images/I/81SPONSORED._AC_SL1500_.jpg";
  const html = `<!DOCTYPE html><html><head>
    <meta property="og:image" content="${mainA}" />
  </head><body>
    <motion.div id="imageBlock">
      <img id="landingImage" src="${mainA}" data-old-hires="${mainA}" />
      <motion.div id="altImages">
        <img src="${mainB}" data-old-hires="${mainB}" />
      </motion.div>
    </motion.div>
    <script>
      var data = { colorImages: { initial: [
        { hiRes: "${mainA}", large: "${mainA}" },
        { hiRes: "${mainB}", large: "${mainB}" }
      ]}};
    </script>
    <div id="sims-consolidated">
      <img src="${sponsored}" />
      <script>"hiRes":"${sponsored}"</script>
      ${sponsored}
    </div>
  </body></html>`;

  const urls = extractAmazonProductImageUrlsFromHtml(html);
  assert.ok(urls.includes(mainA), "main gallery image A");
  assert.ok(urls.includes(mainB), "main gallery image B");
  assert.equal(
    urls.some((u) => u.includes("81SPONSORED")),
    false,
    "sponsored / similar-item image must be excluded",
  );
}

function testFallbackBeforeSimsMarkerOnly(): void {
  const early = "https://m.media-amazon.com/images/I/71EARLYGAL._AC_SL1500_.jpg";
  const late = "https://m.media-amazon.com/images/I/71LATEREC._AC_SL1500_.jpg";
  const html = `<html><body>
    <div id="title">Widget</div>
    <script>"hiRes":"${early}"</script>
  ${"x".repeat(200)}
  <div id="purchase-sims-feature">${late}</div>
  <script>"hiRes":"${late}"</script>
  </body></html>`;
  const urls = extractAmazonProductImageUrlsFromHtml(html);
  assert.ok(urls.some((u) => u.includes("71EARLYGAL")), "early gallery url");
  assert.equal(urls.some((u) => u.includes("71LATEREC")), false, "post-sims url excluded");
}

testGalleryOnlyNotRecommendations();
testFallbackBeforeSimsMarkerOnly();
console.log("amazon-fetcher-images.test.ts: ok");