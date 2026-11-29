import { open } from "node:fs/promises";
import type { FileFormat } from "@/lib/lists/types";
import { decodeFile, parseDelimited, sniffEncoding, type TableRow } from "./delimited";
import { readXlsx, XlsxError, zipMagic } from "./xlsx";

export type { TableRow } from "./delimited";
export { XlsxError } from "./xlsx";

/**
 * Plan 03 P6: what an uploaded file is, from its name and its first bytes — never from the browser's content type
 * alone. A zip is an .xlsx whatever it is called; the old binary .xls (and an encrypted workbook, which Excel also
 * saves in that container) is refused with its own reason; anything else is text, tab-separated when its name says so.
 */
export function detectFormat(fileName: string, head: Buffer): FileFormat | "old_excel" | "unsupported" {
  const magic = zipMagic(head);
  if (magic === "zip") return "xlsx";
  if (magic === "ole") return "old_excel";
  const ext = /\.([A-Za-z0-9]+)$/.exec(fileName)?.[1]?.toLowerCase() ?? "";
  if (ext === "xlsx" || ext === "xls" || ext === "xlsm") return ext === "xls" ? "old_excel" : "unsupported";
  if (ext === "tsv" || ext === "tab") return "tsv";
  if (ext === "csv" || ext === "txt" || ext === "") return "csv";
  return "unsupported";
}

/** A file's rows, streamed, whatever it is (`TableRow.row` is the row a spreadsheet would show it on). */
export async function* readTable(path: string, format: FileFormat): AsyncGenerator<TableRow> {
  if (format === "xlsx") { yield* readXlsx(path); return; }
  const encoding = await sniffEncoding(path);
  yield* parseDelimited(decodeFile(path, encoding), { preferred: format === "tsv" ? "\t" : undefined });
}

/** The first bytes of a file. */
export async function fileHead(path: string, n = 8): Promise<Buffer> {
  const fh = await open(path, "r");
  try { const b = Buffer.alloc(n); const { bytesRead } = await fh.read(b, 0, n, 0); return b.subarray(0, bytesRead); }
  finally { await fh.close(); }
}

/** A parse failure in words an admin can act on (the list's `error`). */
export function parseFailure(error: unknown): string {
  if (error instanceof XlsxError) {
    if (error.message === "encrypted") return "This workbook is password-protected. Save it without a password and upload it again.";
    if (error.message === "too_large") return "This workbook is too large once unpacked.";
    if (error.message === "zip64_unsupported") return "This workbook is too large (over 4 GB unpacked).";
    return "This doesn’t read as an Excel workbook. Save it again as .xlsx or CSV and upload it again.";
  }
  return "The file couldn’t be read.";
}
