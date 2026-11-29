/**
 * Plan 03 P6: CSV and TSV, read as a stream (the worker never holds a whole file). RFC 4180 and what spreadsheets
 * really write:
 *  - the encoding: a byte-order mark says it (UTF-8, or the UTF-16 Excel's "Unicode text" writes); with none, UTF-8
 *    when the whole file is valid UTF-8, else Windows-1252 (Excel's "CSV" on a Windows PC) — decided by `sniffEncoding`
 *    before anything is parsed, so a bad byte at row 40 000 can't change how row 1 was read;
 *  - the separator: `,`, `;` (a European Excel), tab or `|`, read from the first lines (outside quotes), or an
 *    Excel `sep=;` first line, which is then not a row;
 *  - quoted fields holding separators, doubled quotes and line breaks; CRLF, LF or a lone CR between rows.
 *
 * A row is `{ row, cells }`: `row` counts records from 1 the way a spreadsheet numbers them (a blank line is a row),
 * and blank rows are not yielded.
 */
import { createReadStream } from "node:fs";

export type Encoding = "utf-8" | "utf-16le" | "utf-16be" | "windows-1252";
export interface TableRow { row: number; cells: string[]; /** xlsx only: the cells Excel stored as numbers. */ numeric?: boolean[] }

/** The encoding a file is read in, and how many BOM bytes to skip. Reads the whole file once (fast: no parsing). */
export async function sniffEncoding(path: string): Promise<{ encoding: Encoding; skip: number }> {
  const head = await readHead(path, 4);
  if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) return { encoding: "utf-8", skip: 3 };
  if (head[0] === 0xff && head[1] === 0xfe) return { encoding: "utf-16le", skip: 2 };
  if (head[0] === 0xfe && head[1] === 0xff) return { encoding: "utf-16be", skip: 2 };
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    for await (const chunk of createReadStream(path, { highWaterMark: 1 << 20 })) decoder.decode(chunk as Buffer, { stream: true });
    decoder.decode();
    return { encoding: "utf-8", skip: 0 };
  } catch { return { encoding: "windows-1252", skip: 0 }; }
}

async function readHead(path: string, n: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let got = 0;
  for await (const chunk of createReadStream(path, { start: 0, end: n - 1 })) { chunks.push(chunk as Buffer); got += (chunk as Buffer).length; if (got >= n) break; }
  return Buffer.concat(chunks);
}

/** The file as text, chunk by chunk. UTF-16BE is swapped to LE (TextDecoder has no streaming BE in every runtime). */
export async function* decodeFile(path: string, enc: { encoding: Encoding; skip: number }): AsyncGenerator<string> {
  const decoder = new TextDecoder(enc.encoding === "utf-16be" ? "utf-16le" : enc.encoding);
  let odd: Buffer | null = null;
  for await (const raw of createReadStream(path, { start: enc.skip, highWaterMark: 1 << 18 })) {
    let chunk = raw as Buffer;
    if (enc.encoding === "utf-16be") {
      if (odd) { chunk = Buffer.concat([odd, chunk]); odd = null; }
      if (chunk.length % 2) { odd = chunk.subarray(chunk.length - 1); chunk = chunk.subarray(0, chunk.length - 1); }
      chunk = Buffer.from(chunk); chunk.swap16();
    }
    const text = decoder.decode(chunk, { stream: true });
    if (text) yield text;
  }
  const rest = decoder.decode();
  if (rest) yield rest;
}

const CANDIDATES = [",", ";", "\t", "|"] as const;

/**
 * The separator, from the first lines of text: the candidate that splits every one of the first lines the same number
 * of times (at least once), most often; on a tie the earlier of `preferred` and then `, ; tab |`. A file with no
 * candidate at all is one column (`,`).
 */
export function sniffDelimiter(head: string, preferred?: string): string {
  const lines = splitLogicalLines(head).filter(l => l.trim()).slice(0, 20);
  // A last line cut by the sample's end may be short: judge it only if it's the only one.
  if (lines.length > 1 && !/[\r\n]$/.test(head)) lines.pop();
  let best: { d: string; score: number; consistent: boolean } | null = null;
  const order = preferred ? [preferred, ...CANDIDATES.filter(c => c !== preferred)] : [...CANDIDATES];
  for (const d of order) {
    const counts = lines.map(l => countOutsideQuotes(l, d));
    if (!counts.length || counts[0] === 0) continue;
    const consistent = counts.every(c => c === counts[0]);
    const score = counts[0];
    if (!best || (consistent && !best.consistent) || (consistent === best.consistent && score > best.score)) best = { d, score, consistent };
  }
  return best?.d ?? ",";
}

function countOutsideQuotes(line: string, d: string): number {
  let n = 0, quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') quoted = !quoted;
    else if (c === d && !quoted) n++;
  }
  return n;
}
/** Lines, keeping a quoted line break inside its line. */
function splitLogicalLines(text: string): string[] {
  const out: string[] = [];
  let quoted = false, start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === "\n" || c === "\r")) {
      out.push(text.slice(start, i));
      if (c === "\r" && text[i + 1] === "\n") i++;
      start = i + 1;
    }
  }
  if (start < text.length) out.push(text.slice(start));
  return out;
}

/**
 * The records of a delimited text, streamed. `delimiter` null: sniffed from the first 64 KB (and an Excel `sep=X`
 * first line is honoured and dropped). Blank records are counted but not yielded.
 */
export async function* parseDelimited(chunks: AsyncIterable<string>, opts: { delimiter?: string | null; preferred?: string } = {}): AsyncGenerator<TableRow> {
  const it = chunks[Symbol.asyncIterator]();
  let text = "";
  let d = opts.delimiter ?? null;
  const parser = new Records();
  if (!d) {
    while (text.length < 65536) {
      const next = await it.next();
      if (next.done) break;
      text += next.value;
    }
    const hint = /^sep=(.)\r?\n/.exec(text);
    if (hint) { d = hint[1]; text = text.slice(hint[0].length); parser.row = 2; }
    else d = sniffDelimiter(text, opts.preferred);
  }
  parser.delim = d;
  for (;;) {
    if (text) { yield* parser.push(text, false); text = ""; }
    const next = await it.next();
    if (next.done) break;
    text = next.value;
  }
  yield* parser.push("", true);
}

/** The record state machine. `push` takes text in any pieces; a quote or CR at a piece's end waits for the next. */
class Records {
  delim = ",";
  row = 1;
  private cells: string[] = [];
  private field = "";
  private quoted = false;
  /** Inside this record something was seen (a separator or a quote): a record of one empty quoted field is not blank. */
  private any = false;
  private held = "";
  *push(piece: string, final: boolean): Generator<TableRow> {
    const text = this.held + piece;
    this.held = "";
    const n = text.length;
    let i = 0;
    for (; i < n; i++) {
      const c = text[i];
      if (this.quoted) {
        if (c === '"') {
          if (i + 1 === n && !final) { this.held = '"'; return; }
          if (text[i + 1] === '"') { this.field += '"'; i++; } else this.quoted = false;
        } else this.field += c;
        continue;
      }
      if (c === '"' && this.field === "") { this.quoted = true; this.any = true; continue; }
      if (c === this.delim) { this.cells.push(this.field); this.field = ""; this.any = true; continue; }
      if (c === "\r" || c === "\n") {
        if (c === "\r") {
          if (i + 1 === n && !final) { this.held = "\r"; return; }
          if (text[i + 1] === "\n") i++;
        }
        const out = this.end();
        if (out) yield out;
        continue;
      }
      this.field += c;
    }
    if (final && (this.field !== "" || this.cells.length || this.any)) {
      const out = this.end();
      if (out) yield out;
    }
  }
  private end(): TableRow | null {
    this.cells.push(this.field);
    const cells = this.cells, row = this.row;
    this.cells = []; this.field = ""; this.any = false; this.row++;
    return cells.some(x => x.trim() !== "") ? { row, cells } : null;
  }
}
