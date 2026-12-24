import assert from "node:assert/strict";
import { resolveProductPreserveLayout } from "./product-preserve-graphics.js";

assert.equal(resolveProductPreserveLayout("hero", "1792x1024"), "studio");
assert.equal(resolveProductPreserveLayout("main", "1792x1024"), "studio");
assert.equal(resolveProductPreserveLayout("lifestyle", "1792x1024"), "banner_west");
assert.equal(resolveProductPreserveLayout("comparison", "1024x1792"), "lifestyle_scene");

console.log("product-preserve-graphics: hero layout on wide canvas ok");