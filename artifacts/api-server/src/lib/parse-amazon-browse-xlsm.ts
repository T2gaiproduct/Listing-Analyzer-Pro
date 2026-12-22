import AdmZip from "adm-zip";
import * as cheerio from "cheerio";

export type AmazonBrowseCategoryRecord = {
  browseNodeId: string;
  browsePath: string;
  label: string;
};

function xmlText($el: cheerio.Cheerio<any>): string {
  return $el.text().replace(/\u00a0/g, " ").trim();
}

function columnIndexFromRef(ref: string): number {
  const letters = ref.replace(/[0-9]/g, "");
  let col = 0;
  for (const ch of letters) col = col * 26 + (ch.toUpperCase().charCodeAt(0) - 64);
  return col;
}

function readSharedStrings(xml: string): string[] {
  const $ = cheerio.load(xml, { xmlMode: true });
  const values: string[] = [];
  $("si").each((_, si) => {
    const node = $(si);
    const direct = node.children("t").first();
    if (direct.length && node.children("r").length === 0) {
      values.push(xmlText(direct));
      return;
    }
    const parts: string[] = [];
    node.find("t").each((__, t) => {
      parts.push($(t).text());
    });
    values.push(parts.join("").replace(/\u00a0/g, " ").trim());
  });
  return values;
}

function sheetTargetForBrowseData(workbookXml: string, relsXml: string): string {
  const workbook = cheerio.load(workbookXml, { xmlMode: true });
  let relId = "";
  workbook("sheet").each((_, sheet) => {
    const name = String(workbook(sheet).attr("name") ?? "").toLowerCase();
    if (name === "browse data") {
      relId = String(workbook(sheet).attr("r:id") ?? workbook(sheet).attr("id") ?? "");
    }
  });
  if (!relId) {
    throw new Error('This file has no "Browse Data" sheet. Upload an Amazon listing template (.xlsm).');
  }

  const rels = cheerio.load(relsXml, { xmlMode: true });
  let target = "";
  rels("Relationship").each((_, rel) => {
    if (String(rels(rel).attr("Id") ?? "") === relId) {
      target = String(rels(rel).attr("Target") ?? "");
    }
  });
  if (!target) {
    throw new Error("Browse Data sheet target was not found in the template.");
  }
  const normalized = target.replace(/^\.\//, "");
  return normalized.startsWith("xl/") ? normalized : `xl/${normalized}`;
}

function cellText(
  $: cheerio.CheerioAPI,
  cell: any,
  sharedStrings: string[],
): string {
  const node = $(cell);
  const type = String(node.attr("t") ?? "");
  if (type === "s") {
    const idx = Number(node.children("v").first().text());
    return Number.isFinite(idx) ? (sharedStrings[idx] ?? "") : "";
  }
  if (type === "inlineStr") {
    return xmlText(node.find("t").first().length ? node.find("t").first() : node);
  }
  const value = node.children("v").first().text();
  return value != null ? String(value) : "";
}

export function parseAmazonBrowseXlsm(buffer: Buffer): AmazonBrowseCategoryRecord[] {
  if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    throw new Error("Upload an Amazon listing template (.xlsm or .xlsx).");
  }

  let zip: AdmZip;
  try {
    zip = new AdmZip(buffer);
  } catch {
    throw new Error("Could not read the uploaded spreadsheet.");
  }

  const workbookXml = zip.readAsText("xl/workbook.xml");
  const relsXml = zip.readAsText("xl/_rels/workbook.xml.rels");
  if (!workbookXml || !relsXml) {
    throw new Error("Upload an Amazon listing template (.xlsm or .xlsx).");
  }

  const sheetPath = sheetTargetForBrowseData(workbookXml, relsXml);
  const sheetXml = zip.readAsText(sheetPath);
  if (!sheetXml) {
    throw new Error("Browse Data sheet is empty.");
  }

  const sharedXml = zip.readAsText("xl/sharedStrings.xml");
  const sharedStrings = sharedXml ? readSharedStrings(sharedXml) : [];
  const $ = cheerio.load(sheetXml, { xmlMode: true });
  const out: AmazonBrowseCategoryRecord[] = [];
  const seen = new Set<string>();

  $("sheetData row").each((_, row) => {
    const rowNum = Number($(row).attr("r") ?? 0);
    if (rowNum < 2) return;
    let browseNodeId = "";
    let browsePath = "";
    $(row)
      .children("c")
      .each((__, cell) => {
        const col = columnIndexFromRef(String($(cell).attr("r") ?? ""));
        const text = cellText($, cell, sharedStrings).trim();
        if (col === 1) browseNodeId = text;
        if (col === 2) browsePath = text;
      });
    if (!browseNodeId || !browsePath || seen.has(browseNodeId)) return;
    seen.add(browseNodeId);
    const label = browsePath.split(">").pop()?.trim() || browsePath;
    out.push({ browseNodeId, browsePath, label });
  });

  if (out.length === 0) {
    throw new Error("No browse categories were found in the Browse Data sheet.");
  }
  return out;
}

export function decodeSpreadsheetDataUrl(dataUrl: string): Buffer {
  const trimmed = dataUrl.trim();
  const match = trimmed.match(/^data:([^;,]+)?(?:;[^,]*)?;base64,([\s\S]+)$/i);
  const base64 = match ? match[2] : trimmed;
  const buffer = Buffer.from(base64.replace(/\s/g, ""), "base64");
  if (buffer.length === 0) {
    throw new Error("The uploaded file was empty.");
  }
  if (buffer.length > 15 * 1024 * 1024) {
    throw new Error("Template files must be 15 MB or smaller.");
  }
  return buffer;
}
