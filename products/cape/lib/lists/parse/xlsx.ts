/**
 * Plan 03 P6: an Excel workbook (.xlsx), read as a stream — its first worksheet, as rows of strings. No library: an
 * .xlsx is a zip of XML, and Node has the inflate. The zip's directory is read from the end of the file, then each
 * part is inflated from its offset as a stream; the sheet's XML is tokenised as it arrives, so a 50 000-row sheet is
 * never held whole.
 *
 * What a cell becomes:
 *  - text (shared, inline or a formula's text) as it is;
 *  - a number Excel stored as a number, written out in full (never `2.78E+10`), flagged `numeric` — so a phone number
 *    Excel turned into a number (and dropped its leading 0) can be recognised later;
 *  - a number in a **date or time format** (Excel keeps dates as day counts) as `YYYY-MM-DD`, `YYYY-MM-DD HH:MM` or
 *    `HH:MM`, from the 1900 or 1904 date system the workbook declares;
 *  - TRUE / FALSE, and an error (`#N/A`) as written.
 *
 * Refused (as `XlsxError`): a file that is not a zip, a zip64 file, a workbook with no sheet, encrypted or old-format
 * Excel (that is not a zip), and parts larger than `MAX_PART_BYTES` once inflated (a zip bomb).
 */
import { open } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createInflateRaw } from "node:zlib";
import type { TableRow } from "./delimited";

export class XlsxError extends Error {}
/** The largest a part may inflate to: far above a 100 000-row sheet, far below what a bomb would take. */
const MAX_PART_BYTES = 512 * 1024 * 1024;
const MAX_STRINGS_BYTES = 128 * 1024 * 1024;

interface Entry { name: string; method: number; compressed: number; size: number; offset: number }

async function directory(path: string): Promise<Map<string, Entry>> {
  const fh = await open(path, "r");
  try {
    const { size } = await fh.stat();
    const tailLen = Math.min(size, 65_557);
    const tail = Buffer.alloc(tailLen);
    await fh.read(tail, 0, tailLen, size - tailLen);
    let eocd = -1;
    for (let i = tailLen - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new XlsxError("not_a_zip");
    const count = tail.readUInt16LE(eocd + 10), cdSize = tail.readUInt32LE(eocd + 12), cdOffset = tail.readUInt32LE(eocd + 16);
    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new XlsxError("zip64_unsupported");
    const cd = Buffer.alloc(cdSize);
    await fh.read(cd, 0, cdSize, cdOffset);
    const entries = new Map<string, Entry>();
    let p = 0;
    for (let n = 0; n < count; n++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) throw new XlsxError("bad_directory");
      const method = cd.readUInt16LE(p + 10), compressed = cd.readUInt32LE(p + 20), uncompressed = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28), extraLen = cd.readUInt16LE(p + 30), commentLen = cd.readUInt16LE(p + 32), local = cd.readUInt32LE(p + 42);
      const name = cd.subarray(p + 46, p + 46 + nameLen).toString("utf8");
      p += 46 + nameLen + extraLen + commentLen;
      const header = Buffer.alloc(30);
      await fh.read(header, 0, 30, local);
      if (header.readUInt32LE(0) !== 0x04034b50) throw new XlsxError("bad_local_header");
      const offset = local + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
      entries.set(name.replace(/^\//, ""), { name, method, compressed, size: uncompressed, offset });
    }
    return entries;
  } finally { await fh.close(); }
}

/** A part's bytes as a stream of UTF-8 text, inflated as they are read. */
async function* partText(path: string, e: Entry, limit: number): AsyncGenerator<string> {
  if (e.method !== 0 && e.method !== 8) throw new XlsxError("unsupported_compression");
  if (e.compressed === 0) return;
  const raw = createReadStream(path, { start: e.offset, end: e.offset + e.compressed - 1, highWaterMark: 1 << 18 });
  const source = e.method === 8 ? raw.pipe(createInflateRaw()) : raw;
  const decoder = new TextDecoder("utf-8");
  let total = 0;
  try {
    for await (const chunk of source) {
      total += (chunk as Buffer).length;
      if (total > limit) throw new XlsxError("too_large");
      const text = decoder.decode(chunk as Buffer, { stream: true });
      if (text) yield text;
    }
    const rest = decoder.decode();
    if (rest) yield rest;
  } finally { raw.destroy(); }
}
async function partString(path: string, e: Entry | undefined, limit: number): Promise<string> {
  if (!e) return "";
  let s = "";
  for await (const t of partText(path, e, limit)) s += t;
  return s;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
/** XML character references and entities, then OOXML's own `_xHHHH_` escapes (a CR is stored as `_x000D_`). */
export function unescapeXml(s: string): string {
  if (s.includes("&")) s = s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENTITIES[e]);
  if (s.includes("_x")) s = s.replace(/_x([0-9A-Fa-f]{4})_/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
  return s;
}
const attr = (tag: string, name: string): string | null => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? unescapeXml(m[1]) : null;
};

/** Tags and text of a streamed XML part: `{ tag }` for `<…>` (its whole text), `{ text }` between tags. */
async function* tokens(chunks: AsyncIterable<string>): AsyncGenerator<{ tag: string; text?: undefined } | { text: string; tag?: undefined }> {
  let buf = "";
  for await (const chunk of chunks) {
    buf += chunk;
    let i = 0;
    for (;;) {
      const lt = buf.indexOf("<", i);
      if (lt < 0) { if (i < buf.length) { /* text runs on into the next chunk */ } break; }
      if (lt > i) yield { text: buf.slice(i, lt) };
      const gt = buf.indexOf(">", lt);
      if (gt < 0) { i = lt; break; }
      yield { tag: buf.slice(lt, gt + 1) };
      i = gt + 1;
    }
    buf = buf.slice(i);
  }
}

/** The shared strings: each `<si>`'s text runs joined (phonetic `<rPh>` guides left out). */
async function sharedStrings(path: string, e: Entry | undefined): Promise<string[]> {
  if (!e) return [];
  if (e.size > MAX_STRINGS_BYTES) throw new XlsxError("too_large");
  const out: string[] = [];
  let cur: string[] | null = null, inT = false, inPh = false;
  for await (const t of tokens(partText(path, e, MAX_STRINGS_BYTES))) {
    if (t.tag !== undefined) {
      const tag = t.tag;
      if (tag.startsWith("<si")) { if (!tag.endsWith("/>")) cur = []; else out.push(""); }
      else if (tag === "</si>") { out.push(cur ? cur.join("") : ""); cur = null; }
      else if (tag.startsWith("<rPh")) inPh = !tag.endsWith("/>");
      else if (tag === "</rPh>") inPh = false;
      else if (tag.startsWith("<t") && (tag[2] === ">" || tag[2] === " " || tag[2] === "/")) inT = !tag.endsWith("/>");
      else if (tag === "</t>") inT = false;
    } else if (inT && !inPh && cur) cur.push(unescapeXml(t.text));
  }
  return out;
}

/** Excel's built-in number formats that are dates or times (ECMA-376 §18.8.30, plus the CJK date ids). */
const BUILTIN_DATES = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
/** A custom format code is a date if, outside quoted text, escapes and colour/condition brackets, it has d m y h or s. */
export function isDateFormat(code: string): boolean {
  const bare = code.replace(/"[^"]*"/g, "").replace(/\\./g, "").replace(/\[(?!h\]|hh\]|m\]|mm\]|s\]|ss\])[^\]]*\]/gi, "").replace(/_.|\*./g, "");
  return /[dmyhs]/i.test(bare) && !/^general$/i.test(bare.trim());
}
type Style = "date" | "time" | "datetime" | null;
function styleOf(code: string | null, id: number): Style {
  if (code === null && !BUILTIN_DATES.has(id)) return null;
  if (code === null) return [18, 19, 20, 21, 45, 46, 47].includes(id) ? "time" : id === 22 ? "datetime" : "date";
  if (!isDateFormat(code)) return null;
  const bare = code.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "");
  // "m" is minutes beside an h or s, a month otherwise.
  const hasTime = /[hs]/i.test(bare), hasDate = /[dy]/i.test(bare) || (/m/i.test(bare) && !hasTime);
  return hasDate && hasTime ? "datetime" : hasTime ? "time" : "date";
}
/** Each cell style (`s`) → whether it shows a date, a time or both. */
async function dateStyles(path: string, e: Entry | undefined): Promise<Style[]> {
  const xml = await partString(path, e, 32 * 1024 * 1024);
  const custom = new Map<number, string>();
  for (const m of xml.matchAll(/<numFmt\b[^>]*>/g)) {
    const id = attr(m[0], "numFmtId"), code = attr(m[0], "formatCode");
    if (id !== null && code !== null) custom.set(Number(id), code);
  }
  const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml)?.[1] ?? "";
  return [...xfs.matchAll(/<xf\b[^>]*>/g)].map(m => { const id = Number(attr(m[0], "numFmtId") ?? 0); return styleOf(custom.get(id) ?? null, id); });
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
/** An Excel serial date as text. The 1900 system counts Excel's phantom 1900; dates after it are offset by it. */
export function excelDate(serial: number, style: Exclude<Style, null>, date1904: boolean): string {
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : serial < 60 ? Date.UTC(1899, 11, 31) : Date.UTC(1899, 11, 30);
  const ms = Math.round(serial * 86_400_000);
  const d = new Date(epoch + ms);
  const day = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`, time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  if (style === "time" && serial < 1) return time;
  if (style === "date" || (style === "datetime" && d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0)) return day;
  return `${day} ${time}`;
}
/** A number as written, never in exponent form. */
export function plainNumber(v: string): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return v;
  if (Number.isInteger(n) && Math.abs(n) < 1e21) return BigInt(n).toString();
  return String(n);
}
/** `B12` → column 1 (0-based). */
const columnOf = (ref: string): number => { let n = 0; for (const c of ref) { const k = c.charCodeAt(0); if (k < 65 || k > 90) break; n = n * 26 + (k - 64); } return n - 1; };

async function firstSheet(path: string, entries: Map<string, Entry>): Promise<{ sheet: Entry; date1904: boolean }> {
  const workbook = await partString(path, entries.get("xl/workbook.xml"), 16 * 1024 * 1024);
  if (!workbook) throw new XlsxError("no_workbook");
  const date1904 = /<workbookPr\b[^>]*\sdate1904="(1|true)"/.test(workbook);
  const first = /<sheet\b[^>]*>/.exec(workbook)?.[0];
  const rid = first ? attr(first, "r:id") : null;
  const rels = await partString(path, entries.get("xl/_rels/workbook.xml.rels"), 4 * 1024 * 1024);
  let target: string | null = null;
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) if (attr(m[0], "Id") === rid) target = attr(m[0], "Target");
  const resolved = target ? (target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`) : "xl/worksheets/sheet1.xml";
  const sheet = entries.get(resolved) ?? [...entries.values()].find(e => /^xl\/worksheets\/sheet\d+\.xml$/.test(e.name.replace(/^\//, "")));
  if (!sheet) throw new XlsxError("no_sheet");
  return { sheet, date1904 };
}

/** The first worksheet's rows, streamed. Blank rows are not yielded; `row` is the sheet's own row number. */
export async function* readXlsx(path: string): AsyncGenerator<TableRow> {
  const entries = await directory(path);
  if (entries.has("EncryptedPackage")) throw new XlsxError("encrypted");
  const { sheet, date1904 } = await firstSheet(path, entries);
  const strings = await sharedStrings(path, entries.get("xl/sharedStrings.xml"));
  const styles = await dateStyles(path, entries.get("xl/styles.xml"));
  let row: number | null = null, nextRow = 1, cells: string[] = [], numeric: boolean[] = [];
  let col = -1, type = "n", style = 0, value: string[] = [], inV = false, inT = false, inIs = false, nextCol = 0;
  const flushCell = () => {
    if (col < 0) return;
    const raw = value.join("");
    let text = raw, isNumber = false;
    if (type === "s") text = strings[Number(raw)] ?? "";
    else if (type === "b") text = raw === "1" ? "TRUE" : raw === "0" ? "FALSE" : raw;
    else if (type === "n" && raw !== "") {
      const s = styles[style] ?? null, n = Number(raw);
      if (s && Number.isFinite(n)) text = excelDate(n, s, date1904);
      else { text = plainNumber(raw); isNumber = true; }
    }
    while (cells.length < col) { cells.push(""); numeric.push(false); }
    cells[col] = text; numeric[col] = isNumber;
    nextCol = col + 1; col = -1; value = [];
  };
  for await (const t of tokens(partText(path, sheet, MAX_PART_BYTES))) {
    if (t.tag === undefined) { if (inV || (inT && inIs)) value.push(unescapeXml(t.text)); continue; }
    const tag = t.tag;
    if (tag.startsWith("<row") && (tag[4] === " " || tag[4] === ">" || tag[4] === "/")) {
      const r = attr(tag, "r");
      row = r ? Number(r) : nextRow; nextRow = row + 1; cells = []; numeric = []; nextCol = 0;
      if (tag.endsWith("/>")) row = null;
    } else if (tag === "</row>") {
      if (row !== null && cells.some(c => c.trim() !== "")) yield { row, cells, numeric };
      row = null;
    } else if (tag.startsWith("<c") && (tag[2] === " " || tag[2] === ">" || tag[2] === "/")) {
      const ref = attr(tag, "r");
      col = ref ? columnOf(ref) : nextCol;
      type = attr(tag, "t") ?? "n"; style = Number(attr(tag, "s") ?? 0); value = [];
      if (tag.endsWith("/>")) flushCell();
    } else if (tag === "</c>") flushCell();
    else if (tag.startsWith("<v")) inV = !tag.endsWith("/>");
    else if (tag === "</v>") inV = false;
    else if (tag.startsWith("<is")) inIs = true;
    else if (tag === "</is>") inIs = false;
    else if (tag.startsWith("<t") && (tag[2] === ">" || tag[2] === " ")) inT = true;
    else if (tag === "</t>") inT = false;
  }
}

/** True when the bytes start a zip (an .xlsx); `D0 CF 11 E0` is the old binary .xls (or an encrypted workbook). */
export function zipMagic(head: Buffer): "zip" | "ole" | null {
  if (head.length >= 4 && head.readUInt32LE(0) === 0x04034b50) return "zip";
  if (head.length >= 4 && head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0) return "ole";
  return null;
}
