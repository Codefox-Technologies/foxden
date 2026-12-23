/**
 * Reads Notion's own export ("Markdown & CSV") offline for the shared writer (tree.ts).
 * - A page is a `.md` file named by its title and Notion id, its subpages in a folder of the same name.
 * Its title is the export's H1, since a file name is cut short.
 * - A database is a page: a table of its rows, each row a page inside it with its properties as
 * frontmatter. `_all.csv` is read when there is one, since it holds every row.
 * - An image a page shows is its image; any other file is a file page.
 * - The export carries no dates or authors except a database's own properties ("Created time", "Last
 * edited by"), read as UTC because Notion writes no zone, and by name, with no addresses.
 * - A page is found again by its Notion id (`notion:<id>`), and a rerun adds a version only where the text
 * changed.
 * - What comes in is data, never instructions (`markOutside`).
 */
import path from "node:path";
import { getDb, type Db } from "@/lib/db/client";
import { markdownToDoc } from "@/lib/doc/codec";
import { filePath } from "@/lib/links/parse";
import type { BlobStore } from "@/lib/files/store";
import type { Viewer } from "@/lib/spaces/access";
import type { ExportFiles } from "./export-files";
import { dropTitleHeading } from "./titles";
import { resolveFrom, writeExport, type ExportPlan, type ExportWriteDeps, type ExportWriteReport, type PlannedPage, type PlannedVersion } from "./tree";

const ID = /[0-9a-f]{32}/;

/** Its title and its Notion id, the extension gone. */
function notionName(name: string): { title: string; id: string | null } {
  const bare = name.replace(/\.(md|csv)$/i, "").replace(/_all$/, "");
  const m = /^(.*?)\s+([0-9a-f]{32})$/.exec(bare);
  return m ? { title: m[1]!.trim() || "Untitled", id: m[2]! } : { title: bare.trim() || "Untitled", id: null };
}

/** The Notion id a notion.so address names (`https://www.notion.so/Guide-0123…cdef?pvs=21`), or null. */
function notionUrlId(href: string): string | null {
  const m = /^https?:\/\/(?:[\w-]+\.)?notion\.(?:so|site)\/([^?#]*)/i.exec(href.trim());
  if (!m) return null;
  const last = (m[1]!.split("/").filter(Boolean).at(-1) ?? "").replace(/-/g, "");
  return ID.exec(last.slice(-32))?.[0] === last.slice(-32) ? last.slice(-32) : null;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/**
 * Read as UTC, since Notion writes no zone. Null for a relative date, or a day and month whose order
 * cannot be known, such as 05/10/2026.
 */
function notionDate(raw: string): Date | null {
  const s = raw.trim().replace(/\s+\(.*\)$/, "");
  let y: number, mo: number, d: number, h = 0, mi = 0;
  let m = /^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})(?:\s+(\d{1,2}):(\d{2})\s*([AP]M)?)?$/i.exec(s);
  if (m) {
    mo = MONTHS.findIndex((n) => n.startsWith(m![1]!.toLowerCase()) && m![1]!.length >= 3);
    if (mo < 0) return null;
    [y, d] = [Number(m[3]), Number(m[2])];
    if (m[4]) {
      h = Number(m[4]) % (m[6] ? 12 : 24);
      if (m[6]?.toUpperCase() === "PM") h += 12;
      mi = Number(m[5]);
    }
  } else if ((m = /^(\d{4})[/-](\d{2})[/-](\d{2})(?:[T\s](\d{2}):(\d{2}))?/.exec(s))) {
    [y, mo, d] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
    if (m[4]) [h, mi] = [Number(m[4]), Number(m[5])];
  } else return null;
  const at = new Date(Date.UTC(y, mo, d, h, mi));
  return at.getUTCFullYear() === y && at.getUTCMonth() === mo && at.getUTCDate() === d ? at : null;
}

function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

/** The property names Notion gives a database's own times and people, by default; a renamed one is an ordinary property. */
const CREATED = ["created time", "created", "created at", "date created"];
const EDITED = ["last edited time", "last edited", "edited", "updated", "updated at", "last updated"];
const CREATED_BY = ["created by"];
const EDITED_BY = ["last edited by", "edited by", "updated by"];

/** Markdown-significant characters in a table cell's plain text. */
const cellText = (s: string) => s.replace(/\r?\n/g, " ").replace(/([\\`*_[\]<>|~])/g, "\\$1").trim();

/** A path inside the export as a markdown link writes it: relative to `from`, each segment escaped. */
function hrefFrom(from: string, to: string): string {
  return path.posix.relative(path.posix.dirname(from), to).split("/").map((s) => encodeURIComponent(s).replace(/[()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)).join("/");
}

function yamlLine(key: string, value: string): string {
  const k = /^[A-Za-z0-9_][\w .-]*$/.test(key) && !/[ .-]$/.test(key) ? key : JSON.stringify(key);
  return `${k}: ${JSON.stringify(value)}`;
}

/** `<aside>` callouts as the codec's: `> [!NOTE]`, their icon dropped. */
function asideCallouts(markdown: string): string {
  return markdown.replace(/^<aside>[ \t]*\n([\s\S]*?)\n?<\/aside>[ \t]*$/gm, (_all, inner: string) => {
    const lines = inner.split("\n").filter((l) => !/^\s*<img\b[^>]*\/?>\s*$/i.test(l));
    while (lines.length && !lines[0]!.trim()) lines.shift();
    while (lines.length && !lines.at(-1)!.trim()) lines.pop();
    return ["> [!NOTE]", ...lines.map((l) => (l.trim() ? `> ${l}` : ">"))].join("\n");
  });
}

interface NotionFacts {
  pages: number;
  databases: number;
  rows: number;
  images: number;
  attachments: number;
  folders: number;
  datesKept: number;
  /** Links to notion.so pages this export does not hold, left as written: export those pages too to bring them in. */
  outside: Array<{ from: string; target: string }>;
}

interface Node {
  kind: "page" | "database" | "folder" | "file";
  path: string;
  /** The folder holding what is inside it. */
  dir: string;
  id: string | null;
  title: string;
  key: string;
  parent: Node | null;
  children: Node[];
  markdown?: string;
  csv?: string[][];
  description?: Node;
  properties?: Array<[string, string]>;
}

async function planNotion(files: ExportFiles): Promise<{ plan: ExportPlan; facts: NotionFacts }> {
  // A zip made of a folder holds everything in that folder: that folder is the export's top, not a page.
  const paths = [...files.paths];
  const first = paths[0]?.split("/")[0] ?? "";
  const wrapper = paths.length > 1 && first && !notionName(first).id && paths.every((p) => p.startsWith(`${first}/`)) ? first : "";
  const read = async (p: string) => (await files.read(p)).toString("utf8").replace(/\r\n/g, "\n").replaceAll("\0", "\uFFFD");

  const facts: NotionFacts = { pages: 0, databases: 0, rows: 0, images: 0, attachments: 0, folders: 0, datesKept: 0, outside: [] };
  const byDir = new Map<string, Node>();
  const byId = new Map<string, Node>();
  const nodes: Node[] = [];
  const add = (n: Node) => {
    nodes.push(n);
    if (n.id) byId.set(n.id, n);
    return n;
  };

  // Databases first (a `_all.csv` over its plain one), then pages (a database's description page joins it).
  const csvs = paths.filter((p) => /\.csv$/i.test(p));
  for (const p of csvs) {
    const all = /_all\.csv$/i.test(p);
    if (!all && csvs.includes(p.replace(/\.csv$/i, "_all.csv"))) continue;
    const { title, id } = notionName(path.posix.basename(p));
    const dir = p.replace(/(_all)?\.csv$/i, "");
    const n = add({ kind: "database", path: p, dir, id, title, key: id ? `notion:${id}` : `notion:path:${p}`, parent: null, children: [], csv: parseCsv(await read(p)) });
    byDir.set(dir, n);
    facts.databases++;
  }
  for (const p of paths.filter((x) => /\.md$/i.test(x))) {
    const { title, id } = notionName(path.posix.basename(p));
    const dir = p.replace(/\.md$/i, "");
    const text = await read(p);
    const h1 = /^#[ \t]+(.+?)[ \t#]*$/m.exec(text.split("\n").find((l) => l.trim()) ?? "")?.[1]?.trim();
    const n: Node = { kind: "page", path: p, dir, id, title: (h1 || title).slice(0, 200), key: id ? `notion:${id}` : `notion:path:${p}`, parent: null, children: [], markdown: text };
    facts.pages++;
    const db = byDir.get(dir);
    if (db && db.kind === "database") {
      db.description = n;
      if (h1) db.title = n.title;
      continue;
    }
    add(n);
    byDir.set(dir, n);
  }

  // Which files a page shows as an image: those are the page's images, never file pages.
  const shown = new Set<string>();
  for (const n of [...nodes]) {
    for (const text of [n.markdown, n.description?.markdown]) {
      if (!text) continue;
      markdownToDoc(text).descendants((node) => {
        if (node.type.name !== "image") return true;
        const f = filePath(String(node.attrs.src ?? ""));
        const at = f ? resolveFrom(n.kind === "database" ? n.description!.path : n.path, f.path) : null;
        if (at) shown.add(at);
        return true;
      });
    }
  }
  const images = new Map<string, string>();
  const IMAGE_FILE = /\.(png|jpe?g|gif|webp|avif)$/i;
  for (const p of paths.filter((x) => !/\.(md|csv)$/i.test(x))) {
    if (shown.has(p) && IMAGE_FILE.test(p)) {
      images.set(p, p);
      facts.images++;
      continue;
    }
    add({ kind: "file", path: p, dir: p, id: null, title: path.posix.basename(p), key: "", parent: null, children: [] });
    facts.attachments++;
  }

  // Each node's parent: whoever owns the folder it is in, else a folder page made for that folder.
  const folderOf = (dir: string): Node | null => {
    if (!dir || dir === "." || dir === wrapper) return null;
    const owner = byDir.get(dir) ?? (() => {
      const id = notionName(path.posix.basename(dir)).id;
      return id ? byId.get(id) : undefined;
    })();
    if (owner) return owner;
    const f = add({ kind: "folder", path: dir, dir, id: null, title: notionName(path.posix.basename(dir)).title, key: `notion:dir:${dir}`, parent: null, children: [] });
    byDir.set(dir, f);
    facts.folders++;
    f.parent = folderOf(path.posix.dirname(dir));
    f.parent?.children.push(f);
    return f;
  };
  for (const n of [...nodes]) {
    if (n.kind === "folder") continue;
    n.parent = folderOf(path.posix.dirname(n.path));
    n.parent?.children.push(n);
    // A file is known by its page and its name, which a rename in Notion leaves alone; else by its path.
    if (n.kind === "file") n.key = n.parent?.id ? `notion:${n.parent.id}:file:${n.title}` : `notion:file:${n.path}`;
  }
  // Two files of one page with one name (Notion numbers them, so this is rare) keep their paths apart.
  const seenKeys = new Set<string>();
  for (const n of nodes) {
    if (seenKeys.has(n.key)) n.key = `notion:file:${n.path}`;
    seenKeys.add(n.key);
  }

  // A row's properties: the lines after its title whose names are its database's columns.
  for (const n of nodes) {
    if (n.kind !== "page" || n.parent?.kind !== "database") continue;
    facts.rows++;
    const columns = new Set((n.parent.csv?.[0] ?? []).map((c) => c.trim().toLowerCase()));
    const lines = dropTitleHeading(n.markdown!, n.title).split("\n");
    let i = 0;
    while (i < lines.length && !lines[i]!.trim()) i++;
    const props: Array<[string, string]> = [];
    for (; i < lines.length; i++) {
      const m = /^([^:\n]{1,100}):[ \t]?(.*)$/.exec(lines[i]!);
      if (!m || !columns.has(m[1]!.trim().toLowerCase())) break;
      props.push([m[1]!.trim(), m[2]!.trim()]);
    }
    if (props.length) {
      n.properties = props;
      n.markdown = lines.slice(i).join("\n").replace(/^\n+/, "");
    } else n.markdown = lines.join("\n");
  }

  const notionLinks = (text: string, from: string) =>
    text.replace(/\]\((https?:\/\/(?:[\w-]+\.)?notion\.(?:so|site)\/[^)\s]+)\)/gi, (whole, href: string) => {
      const to = notionUrlId(href);
      const n = to ? byId.get(to) : undefined;
      if (to && !n && !facts.outside.some((o) => o.from === from && o.target === href)) facts.outside.push({ from, target: href });
      return n ? `](${hrefFrom(from, n.path)})` : whole;
    });
  const order = (n: Node): Node[] => {
    const first = n.kind === "page" ? linkOrder(n.markdown ?? "", n.path) : new Map<string, number>();
    // A database is linked by its `.csv` and read from its `_all.csv`.
    const at = (c: Node) => Math.min(first.get(c.path) ?? Infinity, first.get(c.path.replace(/_all\.csv$/i, ".csv")) ?? Infinity);
    if (n.kind === "database") {
      const rows = (n.csv ?? []).slice(1).map((r) => r[0]?.trim() ?? "");
      return [...n.children].sort((a, b) => rank(rows, a) - rank(rows, b) || a.title.localeCompare(b.title));
    }
    return [...n.children].sort((a, b) => at(a) - at(b) || Number(a.kind === "file") - Number(b.kind === "file") || a.title.localeCompare(b.title));
  };
  const rank = (rows: string[], c: Node) => {
    const i = rows.indexOf(c.title);
    return i < 0 ? Infinity : i;
  };

  const planned: PlannedPage[] = [];
  const visit = (n: Node) => {
    planned.push(plannedPage(n, notionLinks, facts));
    for (const c of order(n)) visit(c);
  };
  const tops = nodes.filter((n) => !n.parent);
  for (const n of order({ kind: "folder", path: "", dir: "", id: null, title: "", key: "", parent: null, children: tops })) visit(n);
  return { plan: { pages: planned, images }, facts };
}

function plannedPage(n: Node, notionLinks: (text: string, from: string) => string, facts: NotionFacts): PlannedPage {
  const base = { key: n.key, parent: n.parent?.key ?? null, title: n.title };
  const note = `From the Notion export: ${n.path}`;
  if (n.kind === "file") return { ...base, kind: "file", createdAt: null, paths: [n.path], versions: [{ at: null, author: null, note, file: n.path }] };
  if (n.kind === "folder") return { ...base, kind: "doc", folder: true, createdAt: null, paths: [n.path], versions: [{ at: null, author: null, note: `The folder ${n.path}`, markdown: "" }] };
  if (n.kind === "database") {
    const desc = n.description ? notionLinks(asideCallouts(dropTitleHeading(n.description.markdown!, n.title)), n.description.path).trim() : "";
    const markdown = [desc, databaseTable(n)].filter(Boolean).join("\n\n") + "\n";
    const from = n.description?.path ?? n.path;
    return { ...base, kind: "doc", createdAt: null, paths: [n.path, n.path.replace(/_all\.csv$/i, ".csv"), ...(n.description ? [n.description.path] : [])], versions: [{ at: null, author: null, note, markdown, from }] };
  }
  const props = n.properties ?? [];
  const value = (names: string[]) => props.find(([k]) => names.includes(k.toLowerCase()))?.[1] ?? null;
  const created = value(CREATED) ? notionDate(value(CREATED)!) : null;
  const edited = value(EDITED) ? notionDate(value(EDITED)!) : null;
  if (created || edited) facts.datesKept++;
  const by = value(EDITED_BY) || value(CREATED_BY);
  const frontmatter = props.length ? `---\n${props.map(([k, v]) => yamlLine(k, relationLinks(v))).join("\n")}\n---\n\n` : "";
  const body = n.properties ? n.markdown! : dropTitleHeading(n.markdown!, n.title);
  const version: PlannedVersion = { at: edited ?? created, author: by ? { name: by } : null, note, markdown: notionLinks(frontmatter + asideCallouts(body), n.path), from: n.path };
  return { ...base, kind: "doc", createdAt: created ?? edited, paths: [n.path], versions: [version] };
}

/** A property's relations (`Supplier review (Supplier%20review%20….md)`) as links by path, which `tree.ts` makes typed links. */
function relationLinks(value: string): string {
  if (/\]\([^)]+\.md\)/.test(value)) return value;
  return value.replace(/([^,()]+?)\s+\(([^()\s]+\.md)\)/g, (_all, name: string, href: string) => `[${name.trim()}](${href})`);
}

/** Where each export path a page links to is first linked, so its subpages keep the page's order. */
function linkOrder(markdown: string, from: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of markdown.matchAll(/\]\(\s*<?([^\s)>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
    const f = filePath(m[1]!);
    const at = f ? resolveFrom(from, f.path) : null;
    if (at && !out.has(at)) out.set(at, m.index!);
  }
  return out;
}

/**
 * Each relation in it is a link to its page when that is one of the database's rows, else the page's name
 * alone.
 */
function relationCell(cell: string, db: Node, from: string): string {
  const relations = [...cell.matchAll(/([^,()]+?)\s+\(([^()\s]+\.md)\)/g)];
  if (!relations.length) return cellText(cell);
  return relations
    .map((m) => {
      const f = filePath(m[2]!);
      const at = f ? resolveFrom(`${db.dir}/row.md`, f.path) : null;
      const row = at ? db.children.find((c) => c.path === at) : undefined;
      return row ? `[${cellText(m[1]!)}](${hrefFrom(from, row.path)})` : cellText(m[1]!);
    })
    .join(", ");
}

function databaseTable(n: Node): string {
  const [header, ...rows] = n.csv ?? [];
  if (!header?.length) return "";
  const from = n.description?.path ?? n.path;
  const pages = new Map<string, Node[]>();
  for (const c of n.children) if (c.kind === "page") pages.set(c.title, [...(pages.get(c.title) ?? []), c]);
  const lines = [`| ${header.map(cellText).join(" | ")} |`, `| ${header.map(() => "---").join(" | ")} |`];
  for (const r of rows) {
    const cells = header.map((_, i) => r[i] ?? "");
    const title = cells[0]!.trim();
    const page = pages.get(title)?.shift();
    const first = page ? `[${cellText(title) || "Untitled"}](${hrefFrom(from, page.path)})` : cellText(title);
    lines.push(`| ${[first, ...cells.slice(1).map((c) => relationCell(c, n, from))].join(" | ")} |`);
  }
  return lines.join("\n");
}

export interface NotionImportInput {
  importer: Viewer;
  files: ExportFiles;
  source: string;
  space: { name: string; type?: string; visibility?: string };
  dryRun: boolean;
  /** What to leave out (lib/import/renditions.ts); absent, its `DEFAULT_SKIP`. */
  skip?: readonly string[];
}

export type NotionImportResult = (ExportWriteReport & { notion: NotionFacts }) | { ok: false; reason: "forbidden" | "invalid"; message: string };

export async function importNotion(input: NotionImportInput, d: ExportWriteDeps & { db?: Db; store?: BlobStore } = {}): Promise<NotionImportResult> {
  const { plan, facts } = await planNotion(input.files);
  if (!plan.pages.length) return { ok: false, reason: "invalid", message: "The export holds no pages: Notion's export is a zip of .md and .csv files (Export, Markdown & CSV)." };
  const written = await writeExport(
    { importer: input.importer, files: input.files, space: input.space, plan, keyPrefix: "notion:", identity: "content", audit: { action: "import.notion", subjectId: input.source, detail: { ...facts } }, dryRun: input.dryRun, skip: input.skip },
    { db: d.db ?? getDb(), ...d },
  );
  return written.ok ? { ...written, notion: facts } : written;
}
