import { parse } from "csv-parse/sync";
import { DomainError } from "@/lib/core/errors";
import { MAX_CSV_RECORD_BYTES, MAX_DATA_ROWS, tooBig, type Cell, type RawRow } from "./sheet";

/**
 * Reading: UTF-8, falling back to Windows-1252 when the bytes aren't valid UTF-8 (Excel's "CSV" on
 * Windows); UTF-16 when it says so. The delimiter is sniffed from the first line.
 * Writing: every cell quoted, UTF-8 with a BOM and CRLF, so Excel opens it as-is. A text cell starting
 * with = + - @ or a tab gets a leading ' so a spreadsheet never runs it as a formula; plain numbers are
 * left alone.
 */
export function decodeText(bytes: Uint8Array): string {
  let text: string;
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : null;
  if (utf16) return new TextDecoder(utf16).decode(bytes).replaceAll("\0", "");
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder("windows-1252").decode(bytes);
  }
  // No column holds a NUL: one stray byte would refuse the whole file.
  return (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).replaceAll("\0", "");
}

export function sniffDelimiter(text: string): string {
  // The first non-blank line, ignoring quoted sections.
  const line = (text.split(/\r?\n/).find((l) => l.trim()) ?? "").replace(/"[^"]*"/g, "");
  const counts = [",", ";", "\t"].map((d) => [d, line.split(d).length - 1] as const);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0]![1] > 0 ? counts[0]![0] : ",";
}

export function readCsv(bytes: Uint8Array): RawRow[] {
  const text = decodeText(bytes);
  try {
    const out = parse(text, {
      delimiter: sniffDelimiter(text),
      // Hand-edited files mix line endings.
      record_delimiter: ["\r\n", "\n", "\r"],
      relax_column_count: true,
      relax_quotes: true,
      skip_empty_lines: true,
      skip_records_with_empty_values: true,
      max_record_size: MAX_CSV_RECORD_BYTES,
      // One past the cap is enough to know it's too big.
      to: MAX_DATA_ROWS + 2,
      info: true,
    }) as unknown as Array<{ record: string[]; info: { lines: number } }>;
    return out.map((r) => ({ line: r.info.lines, cells: r.record }));
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === "CSV_MAX_RECORD_SIZE") throw tooBig("A row in that file is larger than 1 MB.");
    throw new DomainError("validation", `That CSV can't be read: ${(e as Error).message}`);
  }
}

// Escape an existing run of apostrophes before a formula starter too, so
// removing exactly one guard cannot eat a literal apostrophe.
const FORMULA_START = /^'*[=+\-@\t]/;
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

export function csvCell(v: Cell): string {
  let s = v === null ? "" : v instanceof Date ? v.toISOString() : typeof v === "boolean" ? (v ? "TRUE" : "FALSE") : String(v);
  s = s.replace(/[\0\r]/g, "");
  if (FORMULA_START.test(s) && !(typeof v === "number" || PLAIN_NUMBER.test(s))) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export function writeCsv(headers: string[], rows: Cell[][]): Buffer {
  const lines = [headers, ...rows].map((r) => r.map(csvCell).join(","));
  return Buffer.from(`﻿${lines.join("\r\n")}\r\n`, "utf8");
}

/** Undoes the writer's formula guard on the way back in: "'=x" → "=x". */
export function unguard(s: string): string {
  return s.startsWith("'") && FORMULA_START.test(s.slice(1)) ? s.slice(1) : s;
}
