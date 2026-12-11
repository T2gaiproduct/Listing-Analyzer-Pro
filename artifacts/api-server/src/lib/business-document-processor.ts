import { and, eq } from "drizzle-orm";
import {
  db,
  businessDataQualityIssuesTable,
  businessDocumentsTable,
  businessMetricFactsTable,
  businessProcessingJobsTable,
  businessProfilesTable,
  type BusinessReportType,
} from "@workspace/db";
import {
  CLASSIFICATION_CONFIRM_THRESHOLD,
  classifyBusinessReportSheets,
} from "./business-report-classify.js";
import { extractBusinessReportFacts } from "./business-report-extract.js";
import { readBusinessDocumentFile } from "./business-document-storage.js";
import {
  loadTabularSheets,
  loadTabularSheetsFromText,
  type TabularSheet,
} from "./business-report-tabular.js";
import {
  ocrTableToCsvLike,
  ocrTextLooksTabular,
} from "./business-document-ocr.js";
import {
  extractAnyDocumentText,
  methodLabel,
} from "./business-document-extract.js";
import {
  analyzeGeneralDocumentText,
  formatAnalysisForIndex,
} from "./business-document-analyze.js";
import {
  buildMetricsSummaryText,
  indexDocumentChunks,
} from "./business-advisor-embeddings.js";

const runningJobs = new Set<number>();

export function enqueueBusinessDocumentProcessing(documentId: number): void {
  setImmediate(() => {
    void processBusinessDocument(documentId).catch((err) => {
      console.error(`[business-advisor] process document ${documentId} failed`, err);
    });
  });
}

/**
 * After API restart, in-memory jobs are gone but DB rows may still say processing/running.
 * Re-queue those so uploads are not left stuck forever.
 */
export async function recoverOrphanedBusinessDocumentJobs(): Promise<number> {
  const stuckDocs = await db
    .select({ id: businessDocumentsTable.id })
    .from(businessDocumentsTable)
    .where(eq(businessDocumentsTable.status, "processing"));

  const stuckJobs = await db
    .select({ id: businessProcessingJobsTable.id, documentId: businessProcessingJobsTable.documentId })
    .from(businessProcessingJobsTable)
    .where(eq(businessProcessingJobsTable.status, "running"));

  for (const job of stuckJobs) {
    await db
      .update(businessProcessingJobsTable)
      .set({
        status: "failed",
        errorCode: "ORPHANED",
        errorMessage: "Interrupted by server restart; will re-queue",
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(businessProcessingJobsTable.id, job.id));
  }

  const ids = new Set<number>([
    ...stuckDocs.map((d) => d.id),
    ...stuckJobs.map((j) => j.documentId),
  ]);
  for (const id of ids) {
    await db
      .update(businessDocumentsTable)
      .set({
        status: "pending",
        errorCode: null,
        errorMessage: null,
        updatedAt: new Date(),
      })
      .where(eq(businessDocumentsTable.id, id));
    enqueueBusinessDocumentProcessing(id);
  }
  return ids.size;
}

export async function processBusinessDocument(
  documentId: number,
  opts?: { forcedReportType?: BusinessReportType },
): Promise<void> {
  if (runningJobs.has(documentId)) return;
  runningJobs.add(documentId);
  try {
    const [doc] = await db
      .select()
      .from(businessDocumentsTable)
      .where(eq(businessDocumentsTable.id, documentId))
      .limit(1);
    if (!doc) return;

    const [job] = await db
      .insert(businessProcessingJobsTable)
      .values({
        documentId: doc.id,
        workspaceId: doc.workspaceId,
        jobType: "validate_classify_extract",
        status: "running",
        attemptCount: 1,
        startedAt: new Date(),
      })
      .returning();

    await db
      .update(businessDocumentsTable)
      .set({ status: "processing", updatedAt: new Date(), errorCode: null, errorMessage: null })
      .where(eq(businessDocumentsTable.id, doc.id));

    try {
      const buffer = readBusinessDocumentFile(doc.storageKey);

      let extracted;
      try {
        extracted = await extractAnyDocumentText(buffer, doc.fileName);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Failed to read document";
        await failDocument(doc.id, job?.id, "PARSE_ERROR", message);
        return;
      }

      if (!extracted.text.trim()) {
        await db
          .delete(businessDataQualityIssuesTable)
          .where(eq(businessDataQualityIssuesTable.documentId, doc.id));
        await db.insert(businessDataQualityIssuesTable).values({
          documentId: doc.id,
          workspaceId: doc.workspaceId,
          issueType: "empty_extract",
          details: "No readable text could be extracted from this file.",
        });
        await failDocument(
          doc.id,
          job?.id,
          "EMPTY_FILE",
          "No readable text found. Try CSV/Excel, a text-based PDF, DOCX, or a clearer image.",
        );
        return;
      }

      const extractNote = methodLabel(extracted.method);
      await db
        .delete(businessDataQualityIssuesTable)
        .where(eq(businessDataQualityIssuesTable.documentId, doc.id));
      await db.insert(businessDataQualityIssuesTable).values({
        documentId: doc.id,
        workspaceId: doc.workspaceId,
        issueType: "text_extracted",
        details:
          `${extractNote}: ${extracted.text.length} chars`
          + (extracted.pageCount != null ? `, ${extracted.pageCount} pages` : "")
          + (extracted.truncated ? " (truncated)" : ""),
      });

      // Build optional tabular sheets for Amazon KPI path.
      let sheets: TabularSheet[] = [];
      if (extracted.looksTabular) {
        const tabular = await loadTabularSheets(buffer, doc.fileName);
        if (!tabular.error) sheets = tabular.sheets;
      }
      if (!sheets.some((s) => s.headers.length > 0) && ocrTextLooksTabular(extracted.text)) {
        sheets = [loadTabularSheetsFromText(ocrTableToCsvLike(extracted.text), "Extracted")];
      }

      const forced = opts?.forcedReportType;
      if (forced && (forced === "amazon_advertising" || forced === "amazon_business_sales")) {
        if (!sheets.some((s) => s.headers.length > 0)) {
          await failDocument(
            doc.id,
            job?.id,
            "NO_TABULAR",
            "Confirmed report type needs tabular columns; none were found.",
          );
          return;
        }
        await classifyExtractAndIndex(doc, job?.id, sheets, { forcedReportType: forced }, {
          sourceText: extracted.text,
          extractionNote: extractNote,
          skipGeneralIfFacts: false,
        });
        return;
      }

      // Prefer KPI extract when classification is confident; otherwise general analysis.
      if (sheets.some((s) => s.headers.length > 0)) {
        const classification = classifyBusinessReportSheets(sheets);
        if (
          classification.reportType !== "unknown"
          && classification.confidence >= CLASSIFICATION_CONFIRM_THRESHOLD
        ) {
          await classifyExtractAndIndex(doc, job?.id, sheets, {
            forcedReportType: classification.reportType,
          }, {
            sourceText: extracted.text,
            extractionNote: extractNote,
            skipGeneralIfFacts: false,
          });
          return;
        }

        // Ambiguous Amazon-looking sheet → ask confirmation, but still index general analysis.
        if (
          classification.reportType !== "unknown"
          || classification.confidence >= 0.35
        ) {
          const analysis = await analyzeGeneralDocumentText({
            filename: doc.fileName,
            text: extracted.text,
            extractMethod: extractNote,
          });
          await indexDocumentChunks({
            workspaceId: doc.workspaceId,
            documentId: doc.id,
            ocrText: extracted.text,
            documentSummary: formatAnalysisForIndex(doc.fileName, analysis),
          }).catch((err) => console.warn("[business-advisor] index chunks failed", err));

          await db
            .update(businessDocumentsTable)
            .set({
              reportType: classification.reportType,
              classificationConfidence: classification.confidence,
              status: "needs_confirmation",
              errorCode: "NEEDS_CONFIRMATION",
              errorMessage: classification.reason,
              updatedAt: new Date(),
            })
            .where(eq(businessDocumentsTable.id, doc.id));
          if (job) {
            await db
              .update(businessProcessingJobsTable)
              .set({
                status: "completed",
                completedAt: new Date(),
                updatedAt: new Date(),
                errorCode: "NEEDS_CONFIRMATION",
                errorMessage: classification.reason,
              })
              .where(eq(businessProcessingJobsTable.id, job.id));
          }
          return;
        }
      }

      // General document path — any kind of readable file.
      await completeAsGeneralDocument(doc, job?.id, extracted.text, extractNote);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Processing failed";
      await failDocument(doc.id, job?.id, "PROCESS_ERROR", message);
    }
  } finally {
    runningJobs.delete(documentId);
  }
}

async function completeAsGeneralDocument(
  doc: typeof businessDocumentsTable.$inferSelect,
  jobId: number | undefined,
  sourceText: string,
  extractNote: string,
): Promise<void> {
  const analysis = await analyzeGeneralDocumentText({
    filename: doc.fileName,
    text: sourceText,
    extractMethod: extractNote,
  });
  const summary = formatAnalysisForIndex(doc.fileName, analysis);

  await indexDocumentChunks({
    workspaceId: doc.workspaceId,
    documentId: doc.id,
    ocrText: sourceText,
    documentSummary: summary,
  }).catch((err) => console.warn("[business-advisor] index general chunks failed", err));

  await db.insert(businessDataQualityIssuesTable).values({
    documentId: doc.id,
    workspaceId: doc.workspaceId,
    issueType: "general_analysis",
    details: `kind=${analysis.documentKind}; points=${analysis.keyPoints.length}; metrics=${analysis.metricsMentioned.length}`,
  });

  await db
    .update(businessDocumentsTable)
    .set({
      reportType: "unknown",
      classificationConfidence: 1,
      status: "completed",
      errorCode: null,
      errorMessage: `Analyzed as ${analysis.documentKind} via ${extractNote}.`,
      updatedAt: new Date(),
    })
    .where(eq(businessDocumentsTable.id, doc.id));

  if (jobId) {
    await db
      .update(businessProcessingJobsTable)
      .set({
        status: "completed",
        completedAt: new Date(),
        updatedAt: new Date(),
        errorCode: null,
        errorMessage: null,
      })
      .where(eq(businessProcessingJobsTable.id, jobId));
  }
}

async function classifyExtractAndIndex(
  doc: typeof businessDocumentsTable.$inferSelect,
  jobId: number | undefined,
  sheets: TabularSheet[],
  opts: { forcedReportType?: BusinessReportType } | undefined,
  extra: {
    sourceText: string | null;
    extractionNote: string | null;
    skipGeneralIfFacts: boolean;
  },
): Promise<void> {
  let reportType: BusinessReportType = (opts?.forcedReportType
    ?? doc.reportType
    ?? "unknown") as BusinessReportType;
  let confidence = doc.classificationConfidence ?? null;
  let classificationReason = "Using provided report type";

  if (!opts?.forcedReportType || reportType === "unknown") {
    const classification = classifyBusinessReportSheets(sheets);
    reportType = classification.reportType;
    confidence = classification.confidence;
    classificationReason = classification.reason;
  } else {
    confidence = 1;
  }

  if (
    !opts?.forcedReportType
    && (reportType === "unknown" || (confidence ?? 0) < CLASSIFICATION_CONFIRM_THRESHOLD)
  ) {
    if (extra.sourceText) {
      await completeAsGeneralDocument(
        doc,
        jobId,
        extra.sourceText,
        extra.extractionNote || "document extract",
      );
      await db
        .update(businessDocumentsTable)
        .set({
          reportType,
          classificationConfidence: confidence,
          status: "needs_confirmation",
          errorCode: "NEEDS_CONFIRMATION",
          errorMessage: classificationReason,
          updatedAt: new Date(),
        })
        .where(eq(businessDocumentsTable.id, doc.id));
      if (jobId) {
        await db
          .update(businessProcessingJobsTable)
          .set({
            status: "completed",
            completedAt: new Date(),
            updatedAt: new Date(),
            errorCode: "NEEDS_CONFIRMATION",
            errorMessage: classificationReason,
          })
          .where(eq(businessProcessingJobsTable.id, jobId));
      }
      return;
    }
  }

  const [profile] = await db
    .select()
    .from(businessProfilesTable)
    .where(eq(businessProfilesTable.workspaceId, doc.workspaceId))
    .limit(1);
  const currency = profile?.reportingCurrency || "USD";

  const extracted = extractBusinessReportFacts(reportType, sheets, currency);

  await db
    .delete(businessMetricFactsTable)
    .where(eq(businessMetricFactsTable.documentId, doc.id));

  if (extra.extractionNote) {
    await db.insert(businessDataQualityIssuesTable).values({
      documentId: doc.id,
      workspaceId: doc.workspaceId,
      issueType: "text_extracted",
      details: `Source: ${extra.extractionNote}`,
    });
  }

  if (extracted.facts.length > 0) {
    const chunkSize = 500;
    for (let i = 0; i < extracted.facts.length; i += chunkSize) {
      const chunk = extracted.facts.slice(i, i + chunkSize);
      await db.insert(businessMetricFactsTable).values(
        chunk.map((f) => ({
          workspaceId: doc.workspaceId,
          documentId: doc.id,
          marketplace: f.marketplace ?? null,
          asin: f.asin ?? null,
          sku: f.sku ?? null,
          metricName: f.metricName,
          metricValue: f.metricValue,
          currency: f.currency ?? currency,
          metricDate: f.metricDate ?? null,
          sourceRow: f.sourceRow ?? null,
          sourceSheet: f.sourceSheet ?? null,
        })),
      );
    }
  }

  if (extracted.issues.length > 0) {
    await db.insert(businessDataQualityIssuesTable).values(
      extracted.issues.map((issue) => ({
        documentId: doc.id,
        workspaceId: doc.workspaceId,
        sheetName: issue.sheetName ?? null,
        rowNumber: issue.rowNumber ?? null,
        fieldName: issue.fieldName ?? null,
        issueType: issue.issueType,
        details: issue.details,
      })),
    );
  }

  const metricsSummary = buildMetricsSummaryText({
    filename: doc.fileName,
    reportType,
    periodStart: extracted.periodStart,
    periodEnd: extracted.periodEnd,
    facts: extracted.facts,
  });

  let documentSummary =
    extracted.facts.length > 0
      ? `Document ${doc.fileName} classified as ${reportType} with ${extracted.facts.length} metric facts.`
      : null;

  if (extra.sourceText && !(extra.skipGeneralIfFacts && extracted.facts.length > 0)) {
    const analysis = await analyzeGeneralDocumentText({
      filename: doc.fileName,
      text: extra.sourceText,
      extractMethod: extra.extractionNote || "document extract",
    });
    documentSummary = formatAnalysisForIndex(doc.fileName, analysis)
      + (metricsSummary ? `\n\n${metricsSummary}` : "");
  }

  await indexDocumentChunks({
    workspaceId: doc.workspaceId,
    documentId: doc.id,
    ocrText: extra.sourceText,
    metricsSummary: metricsSummary || null,
    documentSummary,
  }).catch((err) => {
    console.warn("[business-advisor] index document chunks failed", err);
  });

  if (extracted.facts.length === 0) {
    if (extra.sourceText?.trim()) {
      await completeAsGeneralDocument(
        doc,
        jobId,
        extra.sourceText,
        extra.extractionNote || "document extract",
      );
      return;
    }
    await failDocument(
      doc.id,
      jobId,
      "NO_FACTS",
      "File classified but no metric facts were extracted",
    );
    await db
      .update(businessDocumentsTable)
      .set({
        reportType,
        classificationConfidence: confidence,
        updatedAt: new Date(),
      })
      .where(eq(businessDocumentsTable.id, doc.id));
    return;
  }

  await db
    .update(businessDocumentsTable)
    .set({
      reportType,
      classificationConfidence: confidence,
      periodStart: extracted.periodStart,
      periodEnd: extracted.periodEnd,
      status: "completed",
      errorCode: null,
      errorMessage: null,
      updatedAt: new Date(),
    })
    .where(eq(businessDocumentsTable.id, doc.id));

  if (jobId) {
    await db
      .update(businessProcessingJobsTable)
      .set({
        status: "completed",
        completedAt: new Date(),
        updatedAt: new Date(),
        errorCode: null,
        errorMessage: null,
      })
      .where(eq(businessProcessingJobsTable.id, jobId));
  }
}

async function failDocument(
  documentId: number,
  jobId: number | undefined,
  errorCode: string,
  errorMessage: string,
): Promise<void> {
  await db
    .update(businessDocumentsTable)
    .set({
      status: "failed",
      errorCode,
      errorMessage,
      updatedAt: new Date(),
    })
    .where(eq(businessDocumentsTable.id, documentId));
  if (jobId) {
    await db
      .update(businessProcessingJobsTable)
      .set({
        status: "failed",
        errorCode,
        errorMessage,
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(businessProcessingJobsTable.id, jobId));
  }
}

export async function confirmBusinessDocumentReportType(
  documentId: number,
  workspaceId: number,
  reportType: BusinessReportType,
): Promise<void> {
  if (reportType !== "amazon_advertising" && reportType !== "amazon_business_sales") {
    throw new Error("Unsupported report type");
  }
  const [doc] = await db
    .select()
    .from(businessDocumentsTable)
    .where(and(
      eq(businessDocumentsTable.id, documentId),
      eq(businessDocumentsTable.workspaceId, workspaceId),
    ))
    .limit(1);
  if (!doc) throw new Error("Document not found");

  await db
    .update(businessDocumentsTable)
    .set({
      reportType,
      classificationConfidence: 1,
      status: "pending",
      errorCode: null,
      errorMessage: null,
      updatedAt: new Date(),
    })
    .where(eq(businessDocumentsTable.id, documentId));

  await processBusinessDocument(documentId, { forcedReportType: reportType });
}
