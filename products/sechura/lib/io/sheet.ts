import { DomainError } from "@/lib/core/errors";
import { readCsv } from "./csv";
import { readXlsx } from "./xlsx";

/** A cell keeps the type the file gave it (an XLSX number, a Date); CSV cells are always strings. */
export type Cell = string | number | boolean | Date | null;
export interface Sheet {
  headers: string[];
  rows: Cell[][];
  /** The spreadsheet row number of each data row (blank rows skipped). */
  lines: number[];
}
/** A parsed row and the file line it came from (1-based). */
export interface RawRow { line: number; cells: Cell[] }
export type SheetFormat = "csv" | "xlsx";

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
export const MAX_DATA_ROWS = 50_000;
export const MAX_COLUMNS = 200;
export const MAX_CSV_RECORD_BYTES = 1024 * 1024;
export const MAX_XLSX_UNPACKED_BYTES = 100 * 1024 * 1024;

export const tooBig = (message: string) => new DomainError("validation", message);

export function formatOf(fileName: string): SheetFormat {
  const ext = fileName.toLowerCase().split(".").pop();
  if (ext === "csv" || ext === "txt" || ext === "tsv") return "csv";
  if (ext === "xlsx") return "xlsx";
  if (ext === "xls") throw new DomainError("validation", "Old .xls files can't be read. Save it as .xlsx or .csv and try again.");
  throw new DomainError("validation", "Upload a .csv or .xlsx file.");
}

const isBlank = (c: Cell) => c === null || (typeof c === "string" && c.trim() === "");

/**
 * The header is the first row with any non-blank cell. Blank rows are dropped, trailing blank columns
 * trimmed, the caps enforced.
 */
export function toSheet(raw: RawRow[]): Sheet {
  const nonBlank = raw.filter((r) => r.cells.some((c) => !isBlank(c)));
  const [headRow, ...data] = nonBlank;
  if (!headRow) throw new DomainError("validation", "That file has no rows.");
  const head = headRow.cells;
  let width = head.length;
  while (width > 0 && isBlank(head[width - 1]!)) width--;
  if (width === 0) throw new DomainError("validation", "That file has no header row.");
  for (const { cells } of data) {
    let end = cells.length;
    while (end > width && isBlank(cells[end - 1]!)) end--;
    width = Math.max(width, end);
  }
  if (width > MAX_COLUMNS) throw tooBig(`That file has more than ${MAX_COLUMNS} columns.`);
  if (data.length > MAX_DATA_ROWS) throw tooBig(`That file has more than ${MAX_DATA_ROWS.toLocaleString("en-GB")} rows. Split it and import each part.`);
  const headers = Array.from({ length: width }, (_, i) => {
    const c = head[i] ?? null;
    return isBlank(c) ? `Column ${i + 1}` : cellText(c).trim();
  });
  const rows = data.map((r) => Array.from({ length: width }, (_, i) => r.cells[i] ?? null));
  return { headers, rows, lines: data.map((r) => r.line) };
}

export function cellText(c: Cell): string {
  if (c === null) return "";
  if (c instanceof Date) return c.toISOString();
  return String(c);
}

/** Runs before any transaction opens. */
export async function readUpload(fileName: string, bytes: Uint8Array): Promise<{ format: SheetFormat; sheet: Sheet }> {
  if (bytes.byteLength > MAX_UPLOAD_BYTES) throw tooBig("That file is larger than 20 MB.");
  const format = formatOf(fileName);
  const raw = format === "csv" ? readCsv(bytes) : await readXlsx(bytes);
  return { format, sheet: toSheet(raw) };
}
