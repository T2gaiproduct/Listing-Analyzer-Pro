import ExcelJS from "exceljs";

export type TabularSheet = {
  name: string;
  headers: string[];
  /** 1-based spreadsheet row numbers aligned with `rows`. */
  rowNumbers: number[];
  rows: string[][];
};

function normalizeHeader(value: unknown): string {
  return String(value ?? "")
    .replace(/\uFEFF/g, "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function cellToString(value: ExcelJS.CellValue): string {
  if (value == null) return "";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") {
    const rich = value as { text?: string; result?: unknown; richText?: Array<{ text?: string }> };
    if (typeof rich.text === "string") return rich.text;
    if (rich.result != null) return String(rich.result);
    if (Array.isArray(rich.richText)) return rich.richText.map((p) => p.text ?? "").join("");
  }
  return String(value);
}

function parseCsv(text: string): TabularSheet {
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").filter((l) => l.length > 0);
  if (lines.length === 0) {
    return { name: "Sheet1", headers: [], rowNumbers: [], rows: [] };
  }

  const parseLine = (line: string): string[] => {
    const out: string[] = [];
    let cur = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!;
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
        continue;
      }
      if (ch === "," && !inQuotes) {
        out.push(cur);
        cur = "";
        continue;
      }
      cur += ch;
    }
    out.push(cur);
    return out;
  };

  const headers = parseLine(lines[0]!).map(normalizeHeader);
  const rows: string[][] = [];
  const rowNumbers: number[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = parseLine(lines[i]!);
    if (cols.every((c) => !c.trim())) continue;
    rows.push(cols.map((c) => c.trim()));
    rowNumbers.push(i + 1);
  }
  return { name: "Sheet1", headers, rowNumbers, rows };
}

async function parseWorkbook(buffer: Buffer): Promise<TabularSheet[]> {
  const workbook = new ExcelJS.Workbook();
  // exceljs typings accept ArrayBuffer-like; Buffer is fine at runtime
  await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  const sheets: TabularSheet[] = [];
  for (const worksheet of workbook.worksheets) {
    const matrix: string[][] = [];
    worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      const values = Array.isArray(row.values) ? row.values.slice(1) : [];
      const cells = values.map((v) => cellToString(v as ExcelJS.CellValue).trim());
      while (matrix.length < rowNumber) matrix.push([]);
      matrix[rowNumber - 1] = cells;
    });
    const firstNonEmpty = matrix.findIndex((r) => r.some((c) => c.length > 0));
    if (firstNonEmpty < 0) {
      sheets.push({ name: worksheet.name, headers: [], rowNumbers: [], rows: [] });
      continue;
    }
    const headers = (matrix[firstNonEmpty] ?? []).map(normalizeHeader);
    const rows: string[][] = [];
    const rowNumbers: number[] = [];
    for (let i = firstNonEmpty + 1; i < matrix.length; i++) {
      const row = matrix[i] ?? [];
      if (row.every((c) => !c)) continue;
      rows.push(row);
      rowNumbers.push(i + 1);
    }
    sheets.push({ name: worksheet.name, headers, rowNumbers, rows });
  }
  return sheets;
}

/** Parse OCR/PDF-extracted pipe/tab/CSV text into tabular sheets. */
export function loadTabularSheetsFromText(
  text: string,
  sheetName = "OCR",
): TabularSheet {
  const sheet = parseCsv(text);
  return { ...sheet, name: sheetName };
}

export async function loadTabularSheets(
  buffer: Buffer,
  filename: string,
): Promise<{ sheets: TabularSheet[]; error?: string }> {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".pdf")) {
    return {
      sheets: [],
      error: "PDF binary parse is handled via text extraction / OCR upstream.",
    };
  }
  if (lower.endsWith(".tsv")) {
    const asCsv = buffer
      .toString("utf8")
      .split(/\r?\n/)
      .map((line) =>
        line
          .split("\t")
          .map((c) => (c.includes(",") || c.includes('"') ? `"${c.replace(/"/g, '""')}"` : c))
          .join(","),
      )
      .join("\n");
    return { sheets: [parseCsv(asCsv)] };
  }
  if (lower.endsWith(".csv") || lower.endsWith(".txt")) {
    return { sheets: [parseCsv(buffer.toString("utf8"))] };
  }
  if (lower.endsWith(".xlsx") || lower.endsWith(".xls")) {
    try {
      const sheets = await parseWorkbook(buffer);
      return { sheets };
    } catch (err) {
      return {
        sheets: [],
        error: err instanceof Error ? err.message : "Failed to parse spreadsheet",
      };
    }
  }
  return { sheets: [], error: "Unsupported file type" };
}

export function findColumnIndex(headers: string[], aliases: string[]): number {
  const normalizedAliases = aliases.map((a) => a.toLowerCase());
  for (let i = 0; i < headers.length; i++) {
    const h = headers[i] ?? "";
    if (normalizedAliases.includes(h)) return i;
  }
  for (let i = 0; i < headers.length; i++) {
    const h = headers[i] ?? "";
    if (normalizedAliases.some((a) => h.includes(a))) return i;
  }
  return -1;
}

export function parseNumber(raw: string | undefined): number | null {
  if (raw == null) return null;
  const cleaned = raw.replace(/[",]/g, "").replace(/[^0-9.eE+-]/g, "").trim();
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

export function parseLooseDate(raw: string | undefined): Date | null {
  if (!raw?.trim()) return null;
  const d = new Date(raw.trim());
  return Number.isNaN(d.getTime()) ? null : d;
}
