import type { BusinessReportType } from "@workspace/db";
import { findColumnIndex, type TabularSheet } from "./business-report-tabular.js";

export type ClassificationResult = {
  reportType: BusinessReportType;
  confidence: number;
  reason: string;
};

const AD_MARKERS = [
  "spend",
  "cost",
  "7 day total sales",
  "14 day total sales",
  "attributed sales",
  "customer search term",
  "ad group name",
  "campaign name",
  "match type",
  "impressions",
  "clicks",
];

const SALES_MARKERS = [
  "ordered product sales",
  "units ordered",
  "sessions - total",
  "session percentage",
  "page views",
  "unit session percentage",
  "ordered product sales - b2b",
  "item-price",
  "item-price-amount",
  "quantity",
  "purchase-date",
];

function headerScore(headers: string[], markers: string[]): number {
  let hits = 0;
  for (const marker of markers) {
    if (findColumnIndex(headers, [marker]) >= 0) hits += 1;
  }
  return hits;
}

export function classifyBusinessReportSheets(sheets: TabularSheet[]): ClassificationResult {
  let bestHeaders: string[] = [];
  for (const sheet of sheets) {
    if (sheet.headers.length > bestHeaders.length) bestHeaders = sheet.headers;
  }
  if (bestHeaders.length === 0) {
    return {
      reportType: "unknown",
      confidence: 0,
      reason: "No header row detected",
    };
  }

  const adScore = headerScore(bestHeaders, AD_MARKERS);
  const salesScore = headerScore(bestHeaders, SALES_MARKERS);

  if (adScore >= 3 && adScore > salesScore) {
    const confidence = Math.min(0.95, 0.45 + adScore * 0.1);
    return {
      reportType: "amazon_advertising",
      confidence,
      reason: `Matched ${adScore} advertising columns`,
    };
  }
  if (salesScore >= 3 && salesScore >= adScore) {
    const confidence = Math.min(0.95, 0.45 + salesScore * 0.1);
    return {
      reportType: "amazon_business_sales",
      confidence,
      reason: `Matched ${salesScore} sales/business columns`,
    };
  }
  if (adScore >= 2 || salesScore >= 2) {
    return {
      reportType: adScore >= salesScore ? "amazon_advertising" : "amazon_business_sales",
      confidence: 0.4,
      reason: "Partial column match — confirm report type",
    };
  }
  return {
    reportType: "unknown",
    confidence: 0.1,
    reason: "Could not match a supported Amazon advertising or business/sales template",
  };
}

export const CLASSIFICATION_CONFIRM_THRESHOLD = 0.55;
