import assert from "node:assert/strict";
import { splitIntoChunks, buildMetricsSummaryText } from "./business-advisor-embeddings.js";
import {
  ocrTableToCsvLike,
  ocrTextLooksTabular,
} from "./business-document-ocr.js";
import { loadTabularSheetsFromText } from "./business-report-tabular.js";

const short = "Hello workspace memory.";
assert.deepEqual(splitIntoChunks(short), [short]);

const long = Array.from({ length: 40 }, (_, i) => `Paragraph ${i}. KPI sales rose ${i * 10} dollars.\n`).join("\n");
const chunks = splitIntoChunks(long, 200, 40);
assert.ok(chunks.length > 1, "long text should split");
assert.ok(chunks.every((c) => c.length <= 240), "chunks stay near max size");
assert.ok(chunks.join(" ").includes("Paragraph 0"), "first content retained");
assert.ok(chunks.some((c) => c.includes("Paragraph 20")), "middle content retained");

const table = [
  "Date | ASIN | Spend | Sales",
  "2024-01-01 | B0TEST | 25 | 100",
  "2024-01-02 | B0TEST | 30 | 120",
].join("\n");
assert.equal(ocrTextLooksTabular(table), true);
const csv = ocrTableToCsvLike(table);
assert.ok(csv.includes("Date,ASIN,Spend,Sales"));
const sheet = loadTabularSheetsFromText(csv);
assert.ok(sheet.headers.includes("date") || sheet.headers.includes("asin"));
assert.ok(sheet.rows.length >= 2);

const summary = buildMetricsSummaryText({
  filename: "ads.csv",
  reportType: "amazon_advertising",
  periodStart: new Date("2024-01-01"),
  periodEnd: new Date("2024-01-31"),
  facts: [
    { metricName: "ad_spend", metricValue: 25, currency: "USD", asin: "B0TEST" },
    { metricName: "ad_sales", metricValue: 100, currency: "USD", asin: "B0TEST" },
  ],
});
assert.ok(summary.includes("ad_spend: 25 USD"));
assert.ok(summary.includes("ASIN B0TEST"));

console.log("business-advisor-chunking.test.ts: ok");
