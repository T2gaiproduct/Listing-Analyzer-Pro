import type { BusinessReportType } from "@workspace/db";
import {
  findColumnIndex,
  parseLooseDate,
  parseNumber,
  type TabularSheet,
} from "./business-report-tabular.js";

export type ExtractedMetricFact = {
  marketplace?: string | null;
  asin?: string | null;
  sku?: string | null;
  metricName: string;
  metricValue: number;
  currency?: string | null;
  metricDate?: Date | null;
  sourceRow?: number | null;
  sourceSheet?: string | null;
};

export type ExtractedQualityIssue = {
  sheetName?: string | null;
  rowNumber?: number | null;
  fieldName?: string | null;
  issueType: string;
  details: string;
};

export type ExtractResult = {
  facts: ExtractedMetricFact[];
  issues: ExtractedQualityIssue[];
  periodStart: Date | null;
  periodEnd: Date | null;
};

function pushMetric(
  facts: ExtractedMetricFact[],
  base: Omit<ExtractedMetricFact, "metricName" | "metricValue">,
  metricName: string,
  raw: string | undefined,
  issues: ExtractedQualityIssue[],
  fieldName: string,
): void {
  const value = parseNumber(raw);
  if (value == null) {
    if (raw?.trim()) {
      issues.push({
        sheetName: base.sourceSheet,
        rowNumber: base.sourceRow,
        fieldName,
        issueType: "unparseable_number",
        details: `Could not parse "${raw}" as a number`,
      });
    }
    return;
  }
  facts.push({ ...base, metricName, metricValue: value });
}

function extractAdvertisingSheet(sheet: TabularSheet, currencyDefault: string): ExtractResult {
  const facts: ExtractedMetricFact[] = [];
  const issues: ExtractedQualityIssue[] = [];
  const spendIdx = findColumnIndex(sheet.headers, ["spend", "cost", "total spend", "ad spend"]);
  const salesIdx = findColumnIndex(sheet.headers, [
    "7 day total sales",
    "14 day total sales",
    "attributed sales",
    "sales",
    "total sales",
  ]);
  const impressionsIdx = findColumnIndex(sheet.headers, ["impressions"]);
  const clicksIdx = findColumnIndex(sheet.headers, ["clicks"]);
  const ordersIdx = findColumnIndex(sheet.headers, [
    "7 day total orders (#)",
    "7 day total orders",
    "14 day total orders (#)",
    "orders",
    "purchases",
  ]);
  const dateIdx = findColumnIndex(sheet.headers, ["date", "start date", "report date"]);
  const asinIdx = findColumnIndex(sheet.headers, ["advertised asin", "asin"]);
  const skuIdx = findColumnIndex(sheet.headers, ["advertised sku", "sku"]);

  if (spendIdx < 0 && salesIdx < 0) {
    issues.push({
      sheetName: sheet.name,
      issueType: "missing_required_columns",
      details: "Advertising report needs Spend/Cost and/or attributed sales columns",
    });
    return { facts, issues, periodStart: null, periodEnd: null };
  }

  let periodStart: Date | null = null;
  let periodEnd: Date | null = null;

  for (let i = 0; i < sheet.rows.length; i++) {
    const row = sheet.rows[i] ?? [];
    const sourceRow = sheet.rowNumbers[i] ?? i + 2;
    const metricDate = dateIdx >= 0 ? parseLooseDate(row[dateIdx]) : null;
    if (metricDate) {
      if (!periodStart || metricDate < periodStart) periodStart = metricDate;
      if (!periodEnd || metricDate > periodEnd) periodEnd = metricDate;
    }
    const base = {
      marketplace: "amazon",
      asin: asinIdx >= 0 ? (row[asinIdx] || null) : null,
      sku: skuIdx >= 0 ? (row[skuIdx] || null) : null,
      currency: currencyDefault,
      metricDate,
      sourceRow,
      sourceSheet: sheet.name,
    };
    pushMetric(facts, base, "ad_spend", row[spendIdx], issues, "spend");
    pushMetric(facts, base, "ad_sales", row[salesIdx], issues, "sales");
    pushMetric(facts, base, "impressions", row[impressionsIdx], issues, "impressions");
    pushMetric(facts, base, "clicks", row[clicksIdx], issues, "clicks");
    pushMetric(facts, base, "orders", row[ordersIdx], issues, "orders");
  }

  return { facts, issues, periodStart, periodEnd };
}

function extractSalesSheet(sheet: TabularSheet, currencyDefault: string): ExtractResult {
  const facts: ExtractedMetricFact[] = [];
  const issues: ExtractedQualityIssue[] = [];
  const salesIdx = findColumnIndex(sheet.headers, [
    "ordered product sales",
    "ordered product sales - b2b",
    "item-price",
    "item-price-amount",
    "sales",
    "revenue",
  ]);
  const unitsIdx = findColumnIndex(sheet.headers, [
    "units ordered",
    "units ordered - b2b",
    "quantity",
    "units",
  ]);
  const sessionsIdx = findColumnIndex(sheet.headers, ["sessions - total", "sessions"]);
  const pageViewsIdx = findColumnIndex(sheet.headers, ["page views - total", "page views"]);
  const dateIdx = findColumnIndex(sheet.headers, ["date", "purchase-date", "order date"]);
  const asinIdx = findColumnIndex(sheet.headers, ["(parent) asin", "(child) asin", "asin"]);
  const skuIdx = findColumnIndex(sheet.headers, ["sku", "seller sku"]);

  if (salesIdx < 0 && unitsIdx < 0) {
    issues.push({
      sheetName: sheet.name,
      issueType: "missing_required_columns",
      details: "Business/sales report needs sales or units columns",
    });
    return { facts, issues, periodStart: null, periodEnd: null };
  }

  let periodStart: Date | null = null;
  let periodEnd: Date | null = null;

  for (let i = 0; i < sheet.rows.length; i++) {
    const row = sheet.rows[i] ?? [];
    const sourceRow = sheet.rowNumbers[i] ?? i + 2;
    const metricDate = dateIdx >= 0 ? parseLooseDate(row[dateIdx]) : null;
    if (metricDate) {
      if (!periodStart || metricDate < periodStart) periodStart = metricDate;
      if (!periodEnd || metricDate > periodEnd) periodEnd = metricDate;
    }
    const base = {
      marketplace: "amazon",
      asin: asinIdx >= 0 ? (row[asinIdx] || null) : null,
      sku: skuIdx >= 0 ? (row[skuIdx] || null) : null,
      currency: currencyDefault,
      metricDate,
      sourceRow,
      sourceSheet: sheet.name,
    };
    pushMetric(facts, base, "sales_revenue", row[salesIdx], issues, "sales");
    pushMetric(facts, base, "units_sold", row[unitsIdx], issues, "units");
    pushMetric(facts, base, "sessions", row[sessionsIdx], issues, "sessions");
    pushMetric(facts, base, "page_views", row[pageViewsIdx], issues, "page_views");
  }

  return { facts, issues, periodStart, periodEnd };
}

export function extractBusinessReportFacts(
  reportType: BusinessReportType,
  sheets: TabularSheet[],
  currencyDefault = "USD",
): ExtractResult {
  const facts: ExtractedMetricFact[] = [];
  const issues: ExtractedQualityIssue[] = [];
  let periodStart: Date | null = null;
  let periodEnd: Date | null = null;

  const mergePeriod = (start: Date | null, end: Date | null) => {
    if (start && (!periodStart || start < periodStart)) periodStart = start;
    if (end && (!periodEnd || end > periodEnd)) periodEnd = end;
  };

  for (const sheet of sheets) {
    if (!sheet.headers.length) {
      issues.push({
        sheetName: sheet.name,
        issueType: "empty_sheet",
        details: "Sheet has no header row",
      });
      continue;
    }
    const partial =
      reportType === "amazon_advertising"
        ? extractAdvertisingSheet(sheet, currencyDefault)
        : extractSalesSheet(sheet, currencyDefault);
    facts.push(...partial.facts);
    issues.push(...partial.issues);
    mergePeriod(partial.periodStart, partial.periodEnd);
  }

  if (facts.length === 0 && !issues.some((i) => i.issueType === "missing_required_columns")) {
    issues.push({
      issueType: "no_facts_extracted",
      details: "No numeric metric facts could be extracted from this file",
    });
  }

  return { facts, issues, periodStart, periodEnd };
}
