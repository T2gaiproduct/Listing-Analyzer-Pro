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
import {
  businessDocumentExtension,
  isBusinessImageExtension,
  readBusinessDocumentFile,
} from "./business-document-storage.js";
import { loadTabularSheets } from "./business-report-tabular.js";

const runningJobs = new Set<number>();

export function enqueueBusinessDocumentProcessing(documentId: number): void {
  setImmediate(() => {
    void processBusinessDocument(documentId).catch((err) => {
      console.error(`[business-advisor] process document ${documentId} failed`, err);
    });
  });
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
      const ext = businessDocumentExtension(doc.fileName);
      if (isBusinessImageExtension(ext)) {
        await db
          .delete(businessDataQualityIssuesTable)
          .where(eq(businessDataQualityIssuesTable.documentId, doc.id));
        await db.insert(businessDataQualityIssuesTable).values({
          documentId: doc.id,
          workspaceId: doc.workspaceId,
          issueType: "image_context_only",
          details: "Image stored for Business Advisor context. KPI extraction supports CSV/XLSX reports.",
        });
        await db
          .update(businessDocumentsTable)
          .set({
            reportType: "unknown",
            classificationConfidence: 1,
            status: "completed",
            errorCode: null,
            errorMessage: "Image attached for context (no KPI extract in P0).",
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
            })
            .where(eq(businessProcessingJobsTable.id, job.id));
        }
        return;
      }

      const { sheets, error } = await loadTabularSheets(buffer, doc.fileName);
      if (error) {
        await failDocument(doc.id, job?.id, "PARSE_ERROR", error);
        return;
      }
      if (!sheets.some((s) => s.headers.length > 0)) {
        await failDocument(doc.id, job?.id, "EMPTY_FILE", "No tabular data found in file");
        return;
      }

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
        if (job) {
          await db
            .update(businessProcessingJobsTable)
            .set({
              status: "completed",
              completedAt: new Date(),
              updatedAt: new Date(),
              errorCode: "NEEDS_CONFIRMATION",
              errorMessage: classificationReason,
            })
            .where(eq(businessProcessingJobsTable.id, job.id));
        }
        return;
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
      await db
        .delete(businessDataQualityIssuesTable)
        .where(eq(businessDataQualityIssuesTable.documentId, doc.id));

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

      if (extracted.facts.length === 0) {
        await failDocument(
          doc.id,
          job?.id,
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

      if (job) {
        await db
          .update(businessProcessingJobsTable)
          .set({
            status: "completed",
            completedAt: new Date(),
            updatedAt: new Date(),
            errorCode: null,
            errorMessage: null,
          })
          .where(eq(businessProcessingJobsTable.id, job.id));
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Processing failed";
      await failDocument(doc.id, job?.id, "PROCESS_ERROR", message);
    }
  } finally {
    runningJobs.delete(documentId);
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
