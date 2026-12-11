import assert from "node:assert/strict";
import { classifyBusinessReportSheets } from "./business-report-classify.js";
import { extractBusinessReportFacts } from "./business-report-extract.js";
import type { TabularSheet } from "./business-report-tabular.js";

function sheet(headers: string[], rows: string[][]): TabularSheet {
  return {
    name: "Sheet1",
    headers: headers.map((h) => h.toLowerCase()),
    rowNumbers: rows.map((_, i) => i + 2),
    rows,
  };
}

const ads = sheet(
  ["Date", "Campaign Name", "Impressions", "Clicks", "Spend", "7 Day Total Sales", "7 Day Total Orders (#)"],
  [
    ["2026-01-01", "Campaign A", "1000", "50", "25.00", "100.00", "3"],
    ["2026-01-02", "Campaign A", "800", "40", "20.00", "80.00", "2"],
  ],
);

const sales = sheet(
  ["Date", "(Child) ASIN", "Ordered Product Sales", "Units Ordered", "Sessions - Total"],
  [
    ["2026-01-01", "B0TESTASIN1", "500.00", "10", "200"],
    ["2026-01-02", "B0TESTASIN1", "250.00", "5", "120"],
  ],
);

const adsClass = classifyBusinessReportSheets([ads]);
assert.equal(adsClass.reportType, "amazon_advertising");
assert.ok(adsClass.confidence >= 0.55);

const salesClass = classifyBusinessReportSheets([sales]);
assert.equal(salesClass.reportType, "amazon_business_sales");
assert.ok(salesClass.confidence >= 0.55);

const adsFacts = extractBusinessReportFacts("amazon_advertising", [ads], "USD");
assert.ok(adsFacts.facts.some((f) => f.metricName === "ad_spend" && f.metricValue === 25));
assert.ok(adsFacts.facts.some((f) => f.metricName === "ad_sales" && f.metricValue === 100));
assert.ok(adsFacts.facts.some((f) => f.metricName === "impressions" && f.metricValue === 1000));

const salesFacts = extractBusinessReportFacts("amazon_business_sales", [sales], "USD");
assert.ok(salesFacts.facts.some((f) => f.metricName === "sales_revenue" && f.metricValue === 500));
assert.ok(salesFacts.facts.some((f) => f.metricName === "units_sold" && f.metricValue === 10));
assert.equal(salesFacts.facts.find((f) => f.metricName === "sales_revenue")?.asin, "B0TESTASIN1");

console.log("business-report-classify.test.ts: ok");
