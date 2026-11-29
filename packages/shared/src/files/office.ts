import { inflateRawSync } from "node:zlib";

/**
 * A PowerPoint deck's and an Excel workbook's text (Library's "files agents can read").
 *
 * Both are zips of XML parts. This reads the zip itself with `node:zlib`, part by part, and never
 * inflates more than `OFFICE_XML_BUDGET` bytes in all: a zip's sizes are whatever its writer claimed,
 * and a DOCX of 491 KB once expanded to 203 million characters (`read-document.ts`), so a part that
 * would take the total past the budget is refused as too large rather than read. The text it builds
 * stops at `maxChars`, which also bounds a sheet whose few cells sit thousands of columns apart.
 *
 * What it reads, in order (what a person sees, and the places a credential could be written):
 * - a deck: each slide in the deck's own order, its SmartArt and chart text, then its speaker notes
 *   and comments; the slide number and date fields are left out.
 * - a workbook: each sheet in the workbook's order, hidden ones too (marked), one row per line with
 *   its cells tab-separated in their columns, so a column headed "password" reads as one to the
 *   credential scanner (`credentials.ts`). A cell is its value as last calculated (a formula's
 *   result, never the formula); a date is the serial number Excel stores.
 *
 * Images, embedded files and macros are not read. Plain Node runs this from source in the reader's
 * process (`read-document.worker.ts`), so it uses no syntax that needs a compiler.
 */

export type OfficeKind = "pptx" | "xlsx";

export const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** The office types read here, by the type `file-type` sniffs from the bytes. */
export const OFFICE_KINDS: Readonly<Record<string, OfficeKind>> = { [PPTX_MIME]: "pptx", [XLSX_MIME]: "xlsx" };

/** The most XML one file may inflate to, all parts together. */
export const OFFICE_XML_BUDGET = 128 * 1024 * 1024;

/** Thrown when a file would inflate past the budget: the caller answers "too large". */
export class OfficeTooLarge extends Error {}

interface Entry {
  method: number;
  compressed: number;
  offset: number;
  /**
   * Another zip reader may call this part by another name: its name is not valid UTF-8, or it carries a
   * Unicode path extra field (0x7075), which JSZip (Mammoth's reader) takes over the name itself.
   */
  ambiguous: boolean;
}

const MAGIC16 = 0xffff;
const MAGIC32 = 0xffffffff;
/** The ZIP64 end of central directory locator's signature, as bytes. */
const LOCATOR = Buffer.from([0x50, 0x4b, 0x06, 0x07]);

/** An eight-byte size or offset as a number; -1 past what a number holds exactly. */
function u64(zip: Buffer, at: number): number {
  const n = zip.readBigUInt64LE(at);
  return n > BigInt(Number.MAX_SAFE_INTEGER) ? -1 : Number(n);
}

/**
 * The zip's parts by name, from its central directory, ZIP64 included (a streaming writer may emit ZIP64
 * records for every file); null for bytes that are not a zip this reads. Every offset and length is checked
 * against the buffer before it is read. The directory must fill exactly the space before the record that
 * ends it, as many entries as that record counts: JSZip (Mammoth's reader) treats a gap as data prepended
 * to the zip and shifts every offset by it, and reads entries for as long as they follow, so a zip that
 * says anything else would be read from other bytes than the ones measured here.
 */
function directory(zip: Buffer): Map<string, Entry> | null {
  // The end of the central directory: 22 bytes, after a comment of at most 65,535.
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  let count = zip.readUInt16LE(end + 10);
  let size = zip.readUInt32LE(end + 12);
  let at = zip.readUInt32LE(end + 16);
  let limit = end;
  // ZIP64 exactly when JSZip reads it so: a field of the end record says its value did not fit.
  if ([4, 6, 8, 10].some((o) => zip.readUInt16LE(end + o) === MAGIC16) || size === MAGIC32 || at === MAGIC32) {
    // The locator sits just before the end record, and is the last one in the file (JSZip reads the last);
    // its archive has one disk.
    const locator = end - 20;
    if (locator < 0 || zip.lastIndexOf(LOCATOR) !== locator || zip.readUInt32LE(locator + 4) !== 0 || zip.readUInt32LE(locator + 16) > 1) return null;
    // It names the ZIP64 end record, which ends where the locator begins and holds the real counts.
    const record = u64(zip, locator + 8);
    if (record < 0 || record + 56 > locator || zip.readUInt32LE(record) !== 0x06064b50 || u64(zip, record + 4) !== locator - record - 12) return null;
    if (zip.readUInt32LE(record + 16) !== 0 || zip.readUInt32LE(record + 20) !== 0) return null;
    count = u64(zip, record + 32);
    size = u64(zip, record + 40);
    at = u64(zip, record + 48);
    if (count < 0 || size < 0 || at < 0 || u64(zip, record + 24) !== count) return null;
    limit = record;
  }
  if (at + size !== limit || count * 46 > size) return null;
  const parts = new Map<string, Entry>();
  for (let n = 0; n < count; n++) {
    if (at + 46 > limit || zip.readUInt32LE(at) !== 0x02014b50) return null;
    const nameEnd = at + 46 + zip.readUInt16LE(at + 28);
    const extraEnd = nameEnd + zip.readUInt16LE(at + 30);
    const next = extraEnd + zip.readUInt16LE(at + 32);
    if (next > limit) return null;
    // The extra fields, walked as JSZip walks them; the last of an id is the one it keeps.
    let zip64 = -1;
    let zip64End = -1;
    let unicodePath = false;
    for (let p = nameEnd; p + 4 < extraEnd; ) {
      const id = zip.readUInt16LE(p);
      const fieldEnd = p + 4 + zip.readUInt16LE(p + 2);
      if (fieldEnd > extraEnd) return null;
      if (id === 0x0001) [zip64, zip64End] = [p + 4, fieldEnd];
      if (id === 0x7075) unicodePath = true;
      p = fieldEnd;
    }
    // A size or offset too large for its four bytes is in the ZIP64 field, in this order, only those that are.
    const field = () => {
      if (zip64 < 0 || zip64 + 8 > zip64End) return -1;
      zip64 += 8;
      return u64(zip, zip64 - 8);
    };
    if (zip.readUInt32LE(at + 24) === MAGIC32 && field() < 0) return null;
    let compressed = zip.readUInt32LE(at + 20);
    if (compressed === MAGIC32 && (compressed = field()) < 0) return null;
    let offset = zip.readUInt32LE(at + 42);
    if (offset === MAGIC32 && (offset = field()) < 0) return null;
    const raw = zip.subarray(at + 46, nameEnd);
    const name = raw.toString("utf8");
    const utf8 = (zip.readUInt16LE(at + 8) & 0x0800) !== 0;
    parts.set(name, { method: zip.readUInt16LE(at + 10), compressed, offset, ambiguous: (!utf8 && unicodePath) || !Buffer.from(name, "utf8").equals(raw) });
    at = next;
  }
  return at === limit ? parts : null;
}

class Zip {
  bytes: Buffer;
  parts: Map<string, Entry>;
  left = OFFICE_XML_BUDGET;
  constructor(bytes: Buffer, parts: Map<string, Entry>) {
    this.bytes = bytes;
    this.parts = parts;
  }

  /** A part as text, or null when there is no such part. */
  text(name: string): string | null {
    return this.raw(name)?.toString("utf8") ?? null;
  }

  /** A part's bytes, inflated under what is left of the budget, or null when there is no such part. */
  raw(name: string): Buffer | null {
    const e = this.parts.get(name);
    if (!e) return null;
    const at = e.offset;
    if (at + 30 > this.bytes.length || this.bytes.readUInt32LE(at) !== 0x04034b50) throw new Error(`${name}: not a zip entry`);
    const start = at + 30 + this.bytes.readUInt16LE(at + 26) + this.bytes.readUInt16LE(at + 28);
    if (start + e.compressed > this.bytes.length) throw new Error(`${name}: runs past the end of the zip`);
    const data = this.bytes.subarray(start, start + e.compressed);
    if (this.left < 1) throw new OfficeTooLarge();
    let out: Buffer;
    if (e.method === 0) out = data;
    else if (e.method === 8) {
      try {
        out = inflateRawSync(data, { maxOutputLength: this.left });
      } catch (err) {
        if ((err as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") throw new OfficeTooLarge();
        throw err;
      }
    } else throw new Error(`${name}: compressed in a way this does not read (${e.method})`);
    if (out.length > this.left) throw new OfficeTooLarge();
    this.left -= out.length;
    return out;
  }
}

/** Text that stops growing at `cap` characters; `truncated` says it did. */
class Text {
  parts: string[] = [];
  length = 0;
  truncated = false;
  cap: number;
  constructor(cap: number) {
    this.cap = cap;
  }
  get full(): boolean {
    return this.length > this.cap;
  }
  add(s: string): void {
    if (this.full || !s) return;
    this.parts.push(s);
    this.length += s.length;
  }
  done(): string {
    const all = this.parts.join("");
    this.truncated = all.length > this.cap;
    return this.truncated ? all.slice(0, this.cap) : all;
  }
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function decode(s: string): string {
  return s.replace(/&(?:#(\d{1,7})|#x([0-9a-fA-F]{1,6})|(amp|lt|gt|quot|apos));/g, (_, dec: string, hex: string, name: string) => {
    if (name) return NAMED[name]!;
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : "�";
  });
}

const attr = (attrs: string, name: string): string | null => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs)?.[1] ?? null;

/** A path inside the zip from a relationship's target, which is relative to its part's folder or absolute. */
function resolve(folder: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const out = folder.split("/").filter(Boolean);
  for (const seg of target.split("/")) {
    if (seg === "..") out.pop();
    else if (seg && seg !== ".") out.push(seg);
  }
  return out.join("/");
}

/** A part's relationships, by id: each one's type (the last word of its URI) and the part it names. */
function relationships(zip: Zip, part: string): Map<string, { type: string; target: string }> {
  const slash = part.lastIndexOf("/");
  const folder = part.slice(0, slash + 1);
  const xml = zip.text(`${folder}_rels/${part.slice(slash + 1)}.rels`) ?? "";
  const rels = new Map<string, { type: string; target: string }>();
  for (const m of xml.matchAll(/<Relationship\b([^>]*)>/g)) {
    const id = attr(m[1]!, "Id");
    const target = attr(m[1]!, "Target");
    if (!id || !target || attr(m[1]!, "TargetMode") === "External") continue;
    rels.set(id, { type: (attr(m[1]!, "Type") ?? "").split("/").pop()!, target: resolve(folder, decode(target)) });
  }
  return rels;
}

const byNumber = (a: string, b: string) => Number(/(\d+)\.xml$/.exec(a)?.[1] ?? 0) - Number(/(\d+)\.xml$/.exec(b)?.[1] ?? 0);

/** DrawingML's paragraphs (a slide, its notes, SmartArt, a chart), each line once; fields such as the slide number left out. */
function paragraphs(xml: string): string[] {
  const lines: string[] = [];
  for (const p of xml.replace(/<a:fld\b[\s\S]*?<\/a:fld>/g, "").split(/<\/a:p>|<\/p:text>/)) {
    let line = "";
    for (const m of p.matchAll(/<(?:a:t|p:text)(?:\s[^>]*)?>([^<]*)<|<a:br\b/g)) line += m[1] === undefined ? "\n" : decode(m[1]);
    if (line.trim()) lines.push(line.trim());
  }
  return lines;
}

function deck(zip: Zip, text: Text): void {
  const rels = relationships(zip, "ppt/presentation.xml");
  const order = [...(zip.text("ppt/presentation.xml") ?? "").matchAll(/<p:sldId\b([^>]*)>/g)]
    .map((m) => rels.get(attr(m[1]!, "r:id") ?? "")?.target)
    .filter((t): t is string => !!t && zip.parts.has(t));
  const slides = order.length ? order : [...zip.parts.keys()].filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort(byNumber);
  slides.forEach((slide, i) => {
    if (text.full) return;
    const own = relationships(zip, slide);
    const of = (...types: string[]) => [...own.values()].filter((r) => types.includes(r.type)).flatMap((r) => paragraphs(zip.text(r.target) ?? ""));
    const body = [...paragraphs(zip.text(slide) ?? ""), ...of("diagramData", "chart")];
    const notes = of("notesSlide");
    const comments = of("comments", "modernComment");
    text.add(`${i ? "\n" : ""}## Slide ${i + 1}\n`);
    if (body.length) text.add(`${body.join("\n")}\n`);
    if (notes.length) text.add(`\nNotes:\n${notes.join("\n")}\n`);
    if (comments.length) text.add(`\nComments:\n${comments.join("\n")}\n`);
  });
}

/** A column's index from a cell reference ("C7" is 2). */
function column(ref: string): number {
  let n = 0;
  for (const ch of /^[A-Z]+/.exec(ref)?.[0] ?? "") n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** The texts of a shared string or an inline one: its runs together, its phonetic guides left out. */
const runs = (xml: string) => [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => decode(m[1]!)).join("");

function workbook(zip: Zip, text: Text): void {
  const shared = [...(zip.text("xl/sharedStrings.xml") ?? "").matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)].map((m) => runs(m[1] ?? ""));
  const rels = relationships(zip, "xl/workbook.xml");
  const sheets = [...(zip.text("xl/workbook.xml") ?? "").matchAll(/<sheet\b([^>]*)>/g)].map((m) => ({
    name: decode(attr(m[1]!, "name") ?? "Sheet"),
    hidden: (attr(m[1]!, "state") ?? "visible") !== "visible",
    part: rels.get(attr(m[1]!, "r:id") ?? "")?.target,
  }));
  sheets.forEach((sheet, i) => {
    if (text.full || !sheet.part) return;
    text.add(`${i ? "\n" : ""}## Sheet: ${sheet.name}${sheet.hidden ? " (hidden)" : ""}\n`);
    for (const row of (zip.text(sheet.part) ?? "").matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      if (text.full) return;
      let line = "";
      // The column of the cell written last: each value goes after one tab per column between them.
      let prev = -1;
      for (const c of (row[1] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = attr(c[1]!, "r");
        const at = ref ? Math.max(column(ref), prev + 1) : prev + 1;
        const inner = c[2] ?? "";
        const raw = /<v>([^<]*)<\/v>/.exec(inner)?.[1];
        const type = attr(c[1]!, "t");
        const value = type === "s" ? (shared[Number(raw)] ?? "") : type === "inlineStr" ? runs(inner) : type === "b" ? (raw === "1" ? "TRUE" : raw === "0" ? "FALSE" : "") : decode(raw ?? "");
        if (!value) continue;
        line += "\t".repeat(prev < 0 ? at : at - prev) + value.replace(/[\t\r\n]+/g, " ");
        prev = at;
      }
      if (line) text.add(`${line}\n`);
    }
  });
}

/**
 * The most XML a DOCX may inflate to, all parts together, before Mammoth reads it; every part
 * at all, this plus the archive's size (`docxInflation`). 491 KB of one once expanded to 203 million
 * characters and took a server down; Mammoth has no budget of its own.
 */
export const DOCX_XML_BUDGET = 32 * 1024 * 1024;

/** Relationship types whose target Mammoth reads as a picture or media (the last word of the type), never as XML. */
const MEDIA_TYPES = new Set(["image", "media", "video", "audio"]);

/** A part name as it is compared: `.`, `..` and empty segments resolved, and in lower case, so that two names one reader could take for the same part always match. */
const canon = (path: string): string => resolve("", path.replace(/^\/+/, "")).toLowerCase();

/** The forms a part name or a target is matched by: as written and percent-decoded (the comparison errs towards matching). */
function keys(path: string): string[] {
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    // Not percent-encoding: the name as written is the only form.
  }
  return [canon(path), canon(decoded)];
}

/** The attribute strings of every `<Relationship>` element (any prefix), each element walked once, quotes and all, so this is linear in the XML. */
function relationshipTags(xml: string): string[] {
  const tags: string[] = [];
  const open = /<(?:[\w.-]+:)?Relationship\b/g;
  while (open.exec(xml)) {
    let i = open.lastIndex;
    let quote = "";
    for (; i < xml.length; i++) {
      const c = xml[i];
      if (quote) {
        if (c === quote) quote = "";
      } else if (c === '"' || c === "'") quote = c;
      else if (c === ">") break;
    }
    // An element never closed: no XML parser reads past it, so neither does this.
    if (i >= xml.length) break;
    tags.push(xml.slice(open.lastIndex, i));
    open.lastIndex = i + 1;
  }
  return tags;
}

/**
 * The keys of every part a relationships part names as anything but a picture or media: Mammoth reads such a
 * target as XML whatever it is called. A target is resolved against the folder of the part the relationships
 * describe (`word/_rels/document.xml.rels` describes `word/document.xml`), or from the root when it starts
 * with `/`. Mammoth never looks at `TargetMode`, so an "External" target that names a part counts too.
 */
function xmlTargets(relsName: string, xml: string): string[] {
  let folder = relsName.slice(0, relsName.lastIndexOf("/") + 1);
  if (/(?:^|\/)_rels\/$/i.test(folder)) folder = folder.slice(0, -"_rels/".length);
  const out: string[] = [];
  for (const tag of relationshipTags(xml)) {
    const values = { Target: [] as string[], Type: [] as string[] };
    // One attribute after another, so text inside one value is never read as another attribute. A value is
    // read both as written and with its tabs and line breaks made spaces, as an XML parser normalises it.
    for (const m of tag.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const raw = m[2] ?? m[3]!;
      if (m[1] === "Target" || m[1] === "Type") values[m[1]].push(decode(raw), decode(raw.replace(/[\t\n\r]/g, " ")));
    }
    if (values.Type.length && values.Type.every((t) => MEDIA_TYPES.has(t.trim().split("/").pop()!))) continue;
    for (const target of values.Target) out.push(...keys(target.startsWith("/") ? target : folder + target));
  }
  return out;
}

/**
 * What a DOCX inflates to, measured by inflating every part under a budget, never by trusting the sizes
 * the zip claims. Every part counts, whatever its name. All parts together may inflate to
 * `budget` plus the archive's own size, since an image is already compressed and inflates about 1:1, so a
 * picture-heavy file is not refused for its pictures. Every part Mammoth may parse as XML keeps `budget`
 * itself, together: each `.xml` and `.rels` part, and each part a `.rels` part names with a relationship that
 * is not a picture's or media's. Mammoth opens the main document wherever `_rels/.rels` points, so a bomb
 * named `word/body.bin` is XML as surely as `word/document.xml`. The relationships are read first, under
 * that budget, since they say which parts those are.
 *
 * "unreadable" for bytes this cannot read as a zip (a compression method it does not read, a damaged or
 * inconsistent directory) and for a part another zip reader may call by another name (`Entry.ambiguous`):
 * nothing was measured, or not what Mammoth would open, so the caller refuses them rather than hand them to
 * a parser, but not as too large.
 */
export function docxInflation(bytes: Buffer, budget: number): "within" | "too_large" | "unreadable" {
  try {
    const parts = directory(bytes);
    if (!parts || [...parts.values()].some((e) => e.ambiguous)) return "unreadable";
    const zip = new Zip(bytes, parts);
    zip.left = budget + bytes.length;
    const names = [...parts.keys()].map((name) => ({ name, key: canon(name) }));
    let xml = 0;
    const asXml = new Set<string>();
    for (const { name, key } of names) {
      if (!key.endsWith(".rels")) continue;
      const rels = zip.raw(name)!;
      if ((xml += rels.length) > budget) return "too_large";
      for (const target of xmlTargets(name, rels.toString("utf8"))) asXml.add(target);
    }
    for (const { name, key } of names) {
      if (key.endsWith(".rels")) continue;
      const size = zip.raw(name)!.length;
      if ((key.endsWith(".xml") || keys(name).some((k) => asXml.has(k))) && (xml += size) > budget) return "too_large";
    }
    return "within";
  } catch (err) {
    return err instanceof OfficeTooLarge ? "too_large" : "unreadable";
  }
}

/** The text of a deck or a workbook, capped at `maxChars`; throws `OfficeTooLarge`, or an error for bytes it cannot read. */
export function officeText(bytes: Buffer, kind: OfficeKind, maxChars: number = OFFICE_XML_BUDGET): { text: string; truncated: boolean } {
  const parts = directory(bytes);
  if (!parts) throw new Error("not a zip this reads");
  const zip = new Zip(bytes, parts);
  const text = new Text(maxChars);
  if (kind === "pptx") deck(zip, text);
  else workbook(zip, text);
  const out = text.done();
  return { text: out, truncated: text.truncated };
}
