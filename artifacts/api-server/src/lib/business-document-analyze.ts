/**
 * General-purpose LLM analysis for any Business Advisor document text.
 * Used when files are not (or not only) Amazon ads/sales KPI exports.
 */
import { getOpenAIClient } from "./openai-client.js";

const ANALYZE_MODEL = "gpt-4o-mini";
const MAX_INPUT_CHARS = 24_000;

export type GeneralDocumentAnalysis = {
  documentKind: string;
  summary: string;
  keyPoints: string[];
  metricsMentioned: string[];
  entities: string[];
  suggestedQuestions: string[];
};

function fallbackAnalysis(filename: string, text: string): GeneralDocumentAnalysis {
  const preview = text.replace(/\s+/g, " ").trim().slice(0, 400);
  return {
    documentKind: "general_document",
    summary: `Analyzed ${filename}. Extracted ${text.length} characters of content.${preview ? ` Preview: ${preview}${text.length > 400 ? "…" : ""}` : ""}`,
    keyPoints: preview ? [preview.slice(0, 180)] : [],
    metricsMentioned: [],
    entities: [],
    suggestedQuestions: [
      "What are the main takeaways from this document?",
      "Are there any numbers or KPIs I should track?",
    ],
  };
}

/**
 * Produce a compact analysis suitable for chat retrieval + user-facing summary.
 */
export async function analyzeGeneralDocumentText(params: {
  filename: string;
  text: string;
  extractMethod: string;
}): Promise<GeneralDocumentAnalysis> {
  const { filename, text, extractMethod } = params;
  const clipped = text.trim().slice(0, MAX_INPUT_CHARS);
  if (!clipped) {
    return {
      documentKind: "empty",
      summary: `No readable content found in ${filename}.`,
      keyPoints: [],
      metricsMentioned: [],
      entities: [],
      suggestedQuestions: [],
    };
  }

  try {
    const openai = await getOpenAIClient();
    const response = await openai.chat.completions.create({
      model: ANALYZE_MODEL,
      temperature: 0.1,
      max_tokens: 1200,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content:
            "You analyze business documents for an ecommerce advisor. "
            + "Return JSON with keys: documentKind (short snake_case), summary (2-4 sentences), "
            + "keyPoints (string array, max 8), metricsMentioned (string array of KPI names/values found), "
            + "entities (brands/ASINs/SKUs/marketplaces/people, max 12), "
            + "suggestedQuestions (2-4 short follow-ups). "
            + "Do not invent numbers that are not in the text. Be concise and factual.",
        },
        {
          role: "user",
          content:
            `Filename: ${filename}\nExtract method: ${extractMethod}\n\nDocument text:\n${clipped}`,
        },
      ],
    });

    const raw = response.choices[0]?.message?.content?.trim() || "{}";
    const parsed = JSON.parse(raw) as Partial<GeneralDocumentAnalysis>;
    return {
      documentKind: String(parsed.documentKind || "general_document").slice(0, 80),
      summary: String(parsed.summary || fallbackAnalysis(filename, clipped).summary).slice(0, 2000),
      keyPoints: Array.isArray(parsed.keyPoints)
        ? parsed.keyPoints.map((p) => String(p).slice(0, 300)).filter(Boolean).slice(0, 8)
        : [],
      metricsMentioned: Array.isArray(parsed.metricsMentioned)
        ? parsed.metricsMentioned.map((p) => String(p).slice(0, 200)).filter(Boolean).slice(0, 20)
        : [],
      entities: Array.isArray(parsed.entities)
        ? parsed.entities.map((p) => String(p).slice(0, 120)).filter(Boolean).slice(0, 12)
        : [],
      suggestedQuestions: Array.isArray(parsed.suggestedQuestions)
        ? parsed.suggestedQuestions.map((p) => String(p).slice(0, 160)).filter(Boolean).slice(0, 4)
        : [],
    };
  } catch (err) {
    console.warn(
      "[business-advisor] general document analysis fell back:",
      err instanceof Error ? err.message : err,
    );
    return fallbackAnalysis(filename, clipped);
  }
}

/** Flatten analysis into retrieval-friendly summary text. */
export function formatAnalysisForIndex(
  filename: string,
  analysis: GeneralDocumentAnalysis,
): string {
  const lines = [
    `Document analysis: ${filename}`,
    `Kind: ${analysis.documentKind}`,
    `Summary: ${analysis.summary}`,
  ];
  if (analysis.keyPoints.length) {
    lines.push("Key points:");
    for (const p of analysis.keyPoints) lines.push(`- ${p}`);
  }
  if (analysis.metricsMentioned.length) {
    lines.push(`Metrics mentioned: ${analysis.metricsMentioned.join("; ")}`);
  }
  if (analysis.entities.length) {
    lines.push(`Entities: ${analysis.entities.join(", ")}`);
  }
  return lines.join("\n");
}
