import { Unzip, UnzipInflate, unzipSync, zipSync } from "fflate";
import { readSheet } from "read-excel-file/node";
import writeXlsxFile, { type Row as XlsxRow } from "write-excel-file/node";
import { DomainError } from "@/lib/core/errors";
import { MAX_XLSX_UNPACKED_BYTES, tooBig, type Cell, type RawRow } from "./sheet";

/**
 * XLSX in and out (read-excel-file / write-excel-file, both MIT; see
 * docs/licences.md).
 *
 * Reading: the zip's declared unpacked size is summed first (without
 * inflating anything) and a file past 100 MB is refused. A zip can lie about
 * its sizes (or leave them out, with a data descriptor), and the parser's own
 * unzip trusts neither, so every entry is then inflated as a stream and
 * counted, and the file is refused the moment the count passes 100 MB; the
 * parser reads only what was counted (lane HD, HD-3: 400 KB inflated to
 * 400 MB and 935 MB of memory in the request). Only the first sheet is read.
 *
 * Writing: strings are written as typed string cells, never formulas, so a
 * value like "=HYPERLINK(…)" stays inert text; numbers and booleans keep their
 * cell types. The header row is bold and frozen.
 */
export function unpackedSize(bytes: Uint8Array): number {
  let total = 0;
  try {
    unzipSync(bytes, { filter: (f) => { total += f.originalSize; return false; } });
  } catch {
    throw new DomainError("validation", "That .xlsx file is damaged or isn't really an Excel file.");
  }
  return total;
}

/**
 * Streams every entry and refuses once more than `cap` bytes have come out, whatever sizes the archive
 * claims.
 */
export function inflateWithin(bytes: Uint8Array, cap: number): Record<string, Uint8Array> {
  const parts = new Map<string, Uint8Array[]>();
  let total = 0;
  let over = false;
  let broken = false;
  const uz = new Unzip((file) => {
    const chunks: Uint8Array[] = [];
    parts.set(file.name, chunks);
    file.ondata = (err, chunk) => {
      if (err) { broken = true; return; }
      total += chunk.length;
      if (total > cap) { if (!over) { over = true; file.terminate(); } return; }
      chunks.push(chunk);
    };
    if (!over) file.start();
  });
  uz.register(UnzipInflate);
  try {
    for (let i = 0; i < bytes.length && !over && !broken; i += 65_536) uz.push(bytes.subarray(i, i + 65_536), i + 65_536 >= bytes.length);
  } catch {
    broken = true;
  }
  if (over) throw tooBig("That .xlsx unpacks to more than 100 MB.");
  if (broken || !parts.size) throw new DomainError("validation", "That .xlsx file is damaged or isn't really an Excel file.");
  const out: Record<string, Uint8Array> = {};
  for (const [name, chunks] of parts) {
    const buf = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let at = 0;
    for (const c of chunks) { buf.set(c, at); at += c.length; }
    out[name] = buf;
  }
  return out;
}

export async function readXlsx(bytes: Uint8Array): Promise<RawRow[]> {
  if (unpackedSize(bytes) > MAX_XLSX_UNPACKED_BYTES) throw tooBig("That .xlsx unpacks to more than 100 MB.");
  // The parser reads an archive rebuilt from exactly what was counted, so nothing it inflates can differ
  // from what the cap measured.
  const honest = zipSync(inflateWithin(bytes, MAX_XLSX_UNPACKED_BYTES), { level: 0 });
  try {
    const data = await readSheet(Buffer.from(honest.buffer, honest.byteOffset, honest.byteLength), 1);
    return data.map((r, i) => ({ line: i + 1, cells: r.map((c) => (c === undefined ? null : (c as Cell))) }));
  } catch (e) {
    throw new DomainError("validation", `That .xlsx file can't be read: ${(e as Error).message}`);
  }
}

export async function writeXlsx(headers: string[], rows: Cell[][], sheetName = "Export"): Promise<Buffer> {
  const head: XlsxRow = headers.map((h) => ({ value: h, type: String, fontWeight: "bold" as const }));
  const body: XlsxRow[] = rows.map((r) => r.map((c) => {
    if (c === null || c === "") return null;
    if (typeof c === "number") return { value: c, type: Number };
    if (typeof c === "boolean") return { value: c, type: Boolean };
    return { value: c instanceof Date ? c.toISOString() : c.replace(/\0/g, ""), type: String };
  }));
  // Excel caps sheet names at 31 characters and forbids : \ / ? * [ ].
  const sheet = sheetName.replace(/[:\\/?*[\]]/g, " ").slice(0, 31) || "Export";
  return writeXlsxFile([head, ...body], { sheet, stickyRowsCount: 1 }).toBuffer();
}
