import assert from "node:assert/strict";
import type { Audit, ImageRecord } from "@workspace/db";
import { buildAuditExportBundleWithPublishUrls } from "./amazon-listing-export.js";
import { collectAplusImages } from "./listing-export-shared.js";

function testCollectAplusImages(): void {
  const audit = {
    id: 42,
    productName: "Solar Sign",
    title: "Solar Sign",
    generatedContent: {
      title: "Solar Powered House Sign",
      bulletPoints: ["LED"],
      keywords: ["solar"],
      htmlDescription: "<p>Bright</p>",
    },
    generatedImages: {
      main: [],
      lifestyle: ["/api/images/graphics/1/lifestyle_0_1.png"],
      aplus: {
        status: "completed",
        modules: [
          {
            id: "standard_image_text_overlay",
            imageUrl: "/api/images/42/aplus_standard_image_text_overlay.png",
          },
          { id: "empty_module", imageUrl: "  " },
        ],
      },
    },
  } as unknown as Audit;

  const aplus = collectAplusImages(audit);
  assert.equal(aplus.length, 1);
  assert.equal(aplus[0]!.moduleId, "standard_image_text_overlay");
}

function testExcelColumnsIncludeAplusAfterProduct(): void {
  const audit = {
    id: 42,
    productName: "Solar Sign",
    title: "Solar Sign",
    brandName: "HomeGlow",
    asin: null,
    category: "Home",
    projectName: "Solar Sign",
    generatedContent: {
      title: "Solar Powered House Sign",
      bulletPoints: ["LED", "Solar", "Custom", "Weather", "Bright"],
      keywords: ["solar", "address"],
      htmlDescription: "<p>Bright sign</p>",
    },
    generatedImages: {
      lifestyle: ["/api/images/graphics/1/lifestyle_0_1.png"],
      aplus: {
        status: "completed",
        modules: [
          {
            id: "standard_image_text_overlay",
            imageUrl: "/api/images/42/aplus_banner.png",
          },
        ],
      },
    },
    imageRecords: [] as ImageRecord[],
  } as unknown as Audit;

  const bundle = buildAuditExportBundleWithPublishUrls(
    { audit, publicBaseUrl: "https://example.com" },
    ["https://dl.dropboxusercontent.com/product-lifestyle.png"],
    [{
      url: "https://dl.dropboxusercontent.com/aplus-banner.png",
      moduleId: "standard_image_text_overlay",
    }],
  );

  assert.equal(bundle.row.main_image_url, "https://dl.dropboxusercontent.com/product-lifestyle.png");
  assert.equal(bundle.row.other_image_url1, "https://dl.dropboxusercontent.com/aplus-banner.png");
  assert.ok(bundle.images.some((img) => img.kind === "aplus"));
  assert.ok(bundle.images.some((img) => img.kind === "main" || img.kind === "other"));
}

testCollectAplusImages();
testExcelColumnsIncludeAplusAfterProduct();
console.log("amazon-listing-export-aplus: checks ok");
