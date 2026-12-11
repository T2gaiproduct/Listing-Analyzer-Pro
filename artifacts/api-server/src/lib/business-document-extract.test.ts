import assert from "node:assert/strict";
import AdmZip from "adm-zip";
import { extractAnyDocumentText, methodLabel } from "./business-document-extract.js";
import { formatAnalysisForIndex, type GeneralDocumentAnalysis } from "./business-document-analyze.js";

async function main() {
  const txt = await extractAnyDocumentText(
    Buffer.from("Q1 revenue grew 12% for brand Acme on Amazon US."),
    "notes.txt",
  );
  assert.equal(txt.method, "plain_text");
  assert.ok(txt.text.includes("Acme"));

  const md = await extractAnyDocumentText(
    Buffer.from("# Plan\n\n- Cut TACOS\n- Raise CVR"),
    "plan.md",
  );
  assert.equal(md.method, "plain_text");
  assert.ok(md.text.includes("TACOS"));

  const json = await extractAnyDocumentText(
    Buffer.from(JSON.stringify({ asin: "B0TEST", sales: 100 }, null, 2)),
    "metrics.json",
  );
  assert.equal(json.method, "json");
  assert.ok(json.text.includes("B0TEST"));

  const html = await extractAnyDocumentText(
    Buffer.from("<html><body><h1>Report</h1><p>Ad spend $25</p></body></html>"),
    "page.html",
  );
  assert.equal(html.method, "html");
  assert.ok(html.text.includes("Ad spend"));
  assert.ok(!html.text.includes("<h1>"));

  const zip = new AdmZip();
  zip.addFile(
    "word/document.xml",
    Buffer.from(
      `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">`
        + `<w:body><w:p><w:r><w:t>Hello DOCX seller brief</w:t></w:r></w:p></w:body></w:document>`,
    ),
  );
  const docx = await extractAnyDocumentText(zip.toBuffer(), "brief.docx");
  assert.equal(docx.method, "docx");
  assert.ok(docx.text.includes("Hello DOCX seller brief"));

  const tsv = await extractAnyDocumentText(
    Buffer.from("date\tasin\tspend\n2024-01-01\tB0TEST\t25\n"),
    "ads.tsv",
  );
  assert.equal(tsv.method, "csv");
  assert.equal(tsv.looksTabular, true);
  assert.ok(tsv.text.toLowerCase().includes("asin"));

  assert.equal(methodLabel("docx"), "Word document extract");

  const analysis: GeneralDocumentAnalysis = {
    documentKind: "strategy_memo",
    summary: "A short plan.",
    keyPoints: ["Cut TACOS"],
    metricsMentioned: ["TACOS"],
    entities: ["Acme"],
    suggestedQuestions: ["What next?"],
  };
  const indexed = formatAnalysisForIndex("plan.md", analysis);
  assert.ok(indexed.includes("strategy_memo"));
  assert.ok(indexed.includes("Cut TACOS"));

  console.log("business-document-extract.test.ts: ok");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
