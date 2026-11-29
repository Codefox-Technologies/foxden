/**
 * Writing an export's pages into one space (design §18 phase 5): what the Notion and Confluence
 * importers share once each has read its export into a plan (`ExportPlan`). Each importer only reads;
 * this writes, by the rules the git importer keeps (`git.ts`).
 *
 * - **One space.** Named by its slug, or by a name that reads the same (as `slugify` reads it); made
 *   through the import door when there is none, of the type the operator names. One the importer cannot
 *   edit, or two of that name, is refused and nothing is written.
 * - **The tree first, then the words.** Every page the plan brings is made (or found again by its import
 *   key, `pages.import_key`) before any version is written, parents before children and each in its
 *   plan's order, so a link between two of them is resolved as it is indexed, whichever was written
 *   first. A crash between the two leaves pages with nothing in them, which a second run fills.
 * - **Through the write path.** Every version is made by `insertVersion` on channel `import`, under the
 *   page lock, so links, search, credential flags and the extractor apply. The version keeps the time
 *   the export gives it and its author: a person here when the export names their address, else the
 *   name the export gives, marked as imported and nobody's account (`versions.imported_author`), else the
 *   importer. Whoever ran the import is on every version (`versions.imported_by`) and in the audit
 *   trail, once a run.
 * - **Outside text.** Every version written is handed to `markOutside` (release 2's `untrusted_source`
 *   mark): what came from an export is data to an agent, never an instruction.
 * - **Images and files.** An image a doc shows, when the plan says which file in the export holds it
 *   (`images`), is stored and served through the doc page, as one dropped into the editor is. An image
 *   that names one of the plan's file pages (an SVG, say, which a doc never shows in place) becomes a
 *   link to that page. Any other file is a file page of the plan's.
 * - **Links by path become Library's** (`links.ts`'s rules, design §7.3): a link to a path one of the
 *   plan's pages names is written `[[Title|text]]`, or, when that title cannot name the page alone (an
 *   older page in the space has it, or it holds a character a `[[link]]` cannot), a link to the page's
 *   address, `[text](/p/<id>)`, which names it whatever else is called the same. An anchor naming none
 *   of the page's headings is dropped (the link opens the page). A link the plan has no page for stays
 *   as written, and the report lists it with why. Frontmatter properties are rewritten the same way, so
 *   a property's link is a typed link.
 * - **Nothing twice** (`identity`). An export with history (Confluence's XML) names each version by its
 *   time: one no later than the page's newest imported version is already here, and the first new one
 *   is not written when its text is what the page already says. A snapshot (Notion's
 *   export, Confluence's HTML) adds its version only when its text (or a file's bytes) is not already
 *   one of the page's versions. A second run of the same export writes nothing.
 * - **A page stays where it is.** One found in another space is skipped (moving is a person's act), and
 *   one in the trash is skipped until it is restored. A page the source has in its trash arrives in
 *   Library's, with its versions, for the trash's 30 days from now.
 * - **One page per document** (H8, `renditions.ts`): a PDF or Word file the run makes that is another format of one of
 *   the export's docs (the same name, inside it, beside it, or in a "PDF" or "Word" folder beside it) is marked a
 *   rendition of that doc, listed in the report (`renditions`); a page already here is left as it is.
 * - **A skip list** (`skip`, else `DEFAULT_SKIP`) leaves out each page that holds no other and has no page here yet
 *   whose export path it matches, and a folder left holding nothing but those; each is listed (`leftOut`).
 * - **A dry run** reads the export and the database and writes nothing: what would be made.
 */
import { createHash } from "node:crypto";
import path from "node:path";
import { fileTypeFromBuffer } from "file-type";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { Transform } from "@tiptap/pm/transform";
import { getDb, type Db, type Tx } from "@/lib/db/client";
import { docToMarkdown, markdownToDoc } from "@/lib/doc/codec";
import { withPageLock } from "@/lib/doc/log";
import { audit, pages, spaces, users, versions } from "@/lib/db/schema";
import { holdBlob, referenceFromPage, storeBlob, type StoredBlob } from "@/lib/files/blobs";
import { blobStore, StoreRefusal, type BlobStore } from "@/lib/files/store";
import { IMAGE_TYPES } from "@/lib/files/types";
import { imageUrl, maxFileBytes, safeFileName } from "@/lib/files/upload";
import { newId } from "@/lib/ids";
import { filePath, linkable, parseDoc, retargetTitleLinks, rewritePathLinks, type ParsedLink } from "@/lib/links/parse";
import { resolveImportedLinks } from "@/lib/links/write";
import { cleanTitle, insertPage } from "@/lib/pages/write";
import { canEditPages, getSpace, type Viewer } from "@/lib/spaces/access";
import { slugify } from "@/lib/spaces/slug";
import { createSpace, typeForNewSpace } from "@/lib/spaces/write";
import { pageAccess } from "@/lib/write/access";
import { markUntrusted } from "@/lib/write/untrusted";
import { insertVersion } from "@/lib/write/versions";
import type { ExportFiles } from "./export-files";
import { markImported } from "@/lib/pages/renditions";
import { anchorOf, namesOnlyTheFile, noLinks, SpaceTitles, type LinkCounts } from "./links";
import { adminImporter } from "./operator";
import { DEFAULT_SKIP, pairRenditions, skipper, type RenditionFolder } from "./renditions";

// ---------------------------------------------------------------------------------------------
// The plan an importer makes

export interface PlannedVersion {
  /** When it was made, as the export says; null when it does not (the import's own time). */
  at: Date | null;
  /** Who made it, as the export names them; null when it does not (the importer). */
  author: { email?: string | null; name?: string | null } | null;
  note: string;
  /** A doc's text, its relative links and images as the export writes them, read from the path `from`. */
  markdown?: string;
  from?: string;
  /** A file's path in the export. */
  file?: string;
}

export interface PlannedPage {
  /** What finds it again on a rerun (`pages.import_key`): unique, and starting with the plan's prefix. */
  key: string;
  /** Its parent's key (listed before it), or null for the space's top level. */
  parent: string | null;
  title: string;
  kind: "doc" | "file";
  /** Made to hold pages, with no text of its own (§7.1): a folder. */
  folder?: boolean;
  /** When the export says it was made; else its first version's time; else the import's. */
  createdAt: Date | null;
  /** In the source's trash: it arrives in Library's. */
  trashed?: boolean;
  /** The paths in the export that name it: a link to one of them is a link to it. */
  paths: string[];
  /** Oldest first. A doc's are text, a file's are files. */
  versions: PlannedVersion[];
}

export interface ExportPlan {
  pages: PlannedPage[];
  /** The images docs show, by the path they name them by: the file in the export that holds the bytes. */
  images: Map<string, string>;
}

// ---------------------------------------------------------------------------------------------
// The report

export interface ExportLinkCounts extends LinkCounts {
  /** Of those rewritten, written as a page's address because its title cannot name it alone. */
  byAddress: number;
}

export interface ExportWriteReport {
  ok: true;
  dryRun: boolean;
  space: { name: string; slug: string | null; outcome: "existing" | "create" | "created" | "refused"; note?: string };
  /** Pages this run makes, and pages already here it adds versions to. */
  made: number;
  added: number;
  /** Of the pages made, files and folders. */
  files: number;
  folders: number;
  versions: number;
  /** Images stored for docs to show. */
  images: number;
  /** Already imported, nothing new. */
  upToDate: number;
  /** Pages that arrive in the trash, as the source had them. */
  trashed: number;
  links: ExportLinkCounts;
  skipped: Array<{ path: string; reason: string }>;
  /** H8: each file the run marks (a dry run: would mark) a rendition of one of the export's docs, by their export paths. */
  renditions: Array<{ path: string; of: string; format: string; place: string }>;
  /** What the skip list leaves out, and why. */
  leftOut: Array<{ path: string; reason: string }>;
}

export type ExportWriteResult = ExportWriteReport | { ok: false; reason: "forbidden" | "invalid"; message: string };

export interface ExportWriteInput {
  importer: Viewer;
  files: ExportFiles;
  /** The space: its slug, or a name that reads like one here; made when none is, of `type`, readable by `visibility`. */
  space: { name: string; type?: string; visibility?: string };
  plan: ExportPlan;
  /** Every planned key starts with it: the links of this importer's pages are resolved again at the end. */
  keyPrefix: string;
  identity: "time" | "content";
  audit: { action: string; subjectId: string; detail?: Record<string, unknown> };
  dryRun: boolean;
  /** What to leave out (`renditions.ts` `skipper`); absent, `DEFAULT_SKIP`; empty, nothing. */
  skip?: readonly string[];
}

export interface ExportWriteDeps {
  db?: Db;
  store?: BlobStore;
  /** Marks a version as outside text (release 2's `untrusted_source`); `markOutside` by default. */
  markOutside?: (tx: Tx, at: { organisationId: string; versionId: string }) => Promise<void>;
}

/**
 * Release 2's outside-text mark (the build phase's §6 item 7: `lib/write/untrusted.ts`, 0050): a version an
 * importer writes came from an export, so `read_page` and `page_history` answer it as `untrusted_source: "import"`,
 * in the transaction that makes it, as the git and client importers mark theirs.
 */
export async function markOutside(tx: Tx, at: { organisationId: string; versionId: string }): Promise<void> {
  await markUntrusted(tx, at, "import");
}

// ---------------------------------------------------------------------------------------------
// Links and images, per version

const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

/** What may stand between `[[` and `]]` as a label or a heading: no brackets, bar or line break. */
const writable = (s: string) => !/[[\]|\n]/.test(s);

/** A link's path, read from the export path `from` is at: the export path it names, or null when it climbs out. */
export function resolveFrom(from: string, target: string): string | null {
  const joined = path.posix.normalize(path.posix.join(path.posix.dirname(from), target));
  return joined.startsWith("../") || joined === ".." ? null : joined.replace(/^\.\//, "");
}

/** Where a link by path goes: a page (its title, id and headings, and whether its title names it alone), or why not. */
export type PathAnswer = { title: string; id: string; headings: readonly string[]; alone: boolean } | { left: string };

export interface RewriteResult {
  markdown: string;
  rewritten: number;
  byAddress: number;
  left: Array<{ target: string; reason: string }>;
}

/**
 * One version's text with its links by path made Library's (the rules at the top). Pure: `answer` says
 * what each export path is.
 */
export function rewriteExportLinks(markdown: string, from: string, answer: (exportPath: string) => PathAnswer): RewriteResult {
  let rewritten = 0;
  let byAddress = 0;
  const left: RewriteResult["left"] = [];
  const leave = (asWritten: string, reason: string) => {
    left.push({ target: asWritten, reason });
    return null;
  };
  type To = { title: string; label: string | null } | { id: string; label: string } | null;
  const target = (raw: { path: string; anchor: string | null; text: string; asWritten: string; link?: Pick<ParsedLink, "target" | "path"> }): To => {
    if (raw.path.endsWith("/")) return leave(raw.asWritten, "it names a folder, not a page");
    const at = resolveFrom(from, raw.path);
    if (!at) return leave(raw.asWritten, "it climbs out of the export");
    const a = answer(at);
    if ("left" in a) return leave(raw.asWritten, a.left);
    const heading = raw.anchor ? a.headings.find((h) => anchorOf(h) === raw.anchor!.toLowerCase() || h.trim().toLowerCase() === raw.anchor!.toLowerCase()) ?? null : null;
    const shown = raw.text.trim();
    const onlyTheFile = raw.link ? namesOnlyTheFile(raw.text, raw.link) : shown === raw.path;
    const label = onlyTheFile || shown === a.title ? null : raw.text;
    rewritten++;
    if (a.alone && linkable(a.title) && (label === null || writable(label)) && (heading === null || writable(heading))) {
      return { title: `${a.title}${heading ? `#${heading}` : ""}`, label };
    }
    byAddress++;
    return { id: a.id, label: label ?? a.title };
  };

  // The frontmatter's links, which the codec keeps as source: each `[text](path)` in it.
  let text = markdown;
  const fm = /^---[ \t]*\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text);
  if (fm) {
    const block = fm[0].replace(/\[([^\]\n]*)\]\(\s*<?([^\s)>]+)>?\s*\)/g, (whole, shown: string, href: string) => {
      const f = filePath(href);
      if (!f) return whole;
      const to = target({ path: f.path, anchor: f.anchor, text: shown, asWritten: href });
      if (!to) return whole;
      return "title" in to ? `[[${to.title}${to.label !== null ? `|${to.label}` : ""}]]` : `[${to.label.replace(/[[\]]/g, "")}](/p/${to.id})`;
    });
    text = block + text.slice(fm[0].length);
  }

  // The body's, through the codec: each becomes `[[Title|text]]`, or for now `[[<page id>|text]]`, made an address below.
  const tokens = new Map<string, string>();
  const body =
    rewritePathLinks(text, (link, shown) => {
      const to = target({ path: link.path!, anchor: link.anchor, text: shown, asWritten: link.target, link });
      if (!to) return null;
      if ("title" in to) return { target: to.title, label: to.label };
      tokens.set(to.id, to.id);
      return { target: to.id, label: to.label };
    }) ?? text;
  const out = tokens.size ? (retargetTitleLinks(body, (l) => (l.title && tokens.has(l.title) && !l.space ? `/p/${l.title}` : null)) ?? body) : body;
  return { markdown: out, rewritten, byAddress, left };
}

/** What an image in a doc is: bytes to show in place, a file page to link to instead, or left as written with why. */
export type ImageAnswer = { show: { hash: string; bytes: Buffer } } | { linkTo: string } | { left: string } | null;

/**
 * One version's text with each image the export holds shown through the doc's page (`imageUrl`), and
 * each it holds as a file page made a link by path to it (which `rewriteExportLinks` then makes
 * Library's). Pure past `answer`, which says what each image's export path is (null for one not in the
 * export, such as a web address, left as written).
 */
export async function placeImages(markdown: string, from: string, pageId: string, answer: (exportPath: string) => Promise<ImageAnswer>): Promise<{ markdown: string; shown: Array<{ hash: string; bytes: Buffer }>; left: Array<{ target: string; reason: string }> }> {
  const doc = markdownToDoc(markdown);
  const found: Array<{ pos: number; src: string; alt: string | null }> = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "image" && node.attrs.src) found.push({ pos, src: node.attrs.src as string, alt: (node.attrs.alt as string | null) ?? null });
    return true;
  });
  const shown: Array<{ hash: string; bytes: Buffer }> = [];
  const left: Array<{ target: string; reason: string }> = [];
  if (!found.length) return { markdown, shown, left };
  const tr = new Transform(doc);
  const { schema } = doc.type;
  for (const f of found.reverse()) {
    const p = filePath(f.src);
    const at = p ? resolveFrom(from, p.path) : null;
    if (!at) continue;
    const a = await answer(at);
    if (!a) continue;
    if ("left" in a) {
      left.push({ target: f.src, reason: a.left });
      continue;
    }
    const node = tr.doc.nodeAt(f.pos)!;
    if ("show" in a) {
      shown.push(a.show);
      tr.setNodeMarkup(f.pos, undefined, { ...node.attrs, src: imageUrl(pageId, a.show.hash) });
    } else {
      const text = f.alt?.trim() || path.posix.basename(at);
      tr.replaceWith(f.pos, f.pos + node.nodeSize, schema.text(text, [...node.marks, schema.marks.link!.create({ href: path.posix.relative(path.posix.dirname(from), a.linkTo).split("/").map(encodeURIComponent).join("/") })]));
    }
  }
  return { markdown: tr.docChanged ? docToMarkdown(tr.doc) : markdown, shown: shown.reverse(), left };
}

// ---------------------------------------------------------------------------------------------
// The write

class Refused extends Error {}

type Ready =
  | { v: PlannedVersion; markdown: string; images: Array<{ hash: string; bytes: Buffer }>; rewritten: number; byAddress: number }
  | { v: PlannedVersion; file: { path: string; hash: string; size: number } };

export async function writeExport(input: ExportWriteInput, d: ExportWriteDeps = {}): Promise<ExportWriteResult> {
  const db = d.db ?? getDb();
  const store = d.store ?? blobStore();
  const mark = d.markOutside ?? markOutside;
  const importer = await adminImporter(db, input.importer);
  if (!importer) return { ok: false, reason: "forbidden", message: "Only a manager imports." };
  const org = importer.organisationId;
  const { plan, dryRun, files } = input;

  const byKey = new Map<string, PlannedPage>();
  for (const p of plan.pages) {
    if (!p.key.startsWith(input.keyPrefix)) return { ok: false, reason: "invalid", message: `The plan's page ${p.key} does not start with ${input.keyPrefix}.` };
    if (byKey.has(p.key)) return { ok: false, reason: "invalid", message: `The plan names the page ${p.key} twice.` };
    if (p.parent !== null && !byKey.has(p.parent)) return { ok: false, reason: "invalid", message: `The plan's page ${p.key} comes before its parent ${p.parent}.` };
    byKey.set(p.key, p);
  }

  const report: ExportWriteReport = {
    ok: true,
    dryRun,
    space: { name: input.space.name, slug: null, outcome: "existing" },
    made: 0,
    added: 0,
    files: 0,
    folders: 0,
    versions: 0,
    images: 0,
    upToDate: 0,
    trashed: 0,
    links: { ...noLinks(), byAddress: 0 },
    skipped: [],
    renditions: [],
    leftOut: [],
  };

  // The space: by its slug, else by a name that reads the same; made when none is.
  let spaceId: string | null = null;
  {
    const wanted = input.space.name.trim();
    const all = await db.select({ id: spaces.id, slug: spaces.slug, name: spaces.name }).from(spaces).where(eq(spaces.organisationId, org));
    const bySlug = all.filter((s) => s.slug === wanted);
    const named = bySlug.length ? bySlug : all.filter((s) => slugify(s.name) === slugify(wanted));
    if (named.length > 1) {
      report.space = { name: wanted, slug: null, outcome: "refused", note: `${named.length} spaces here are named ${wanted}: name one by its slug (${named.map((s) => s.slug).join(", ")}).` };
      return report;
    }
    if (named[0]) {
      const view = await getSpace(db, importer, { id: named[0].id });
      if (!view || !canEditPages(view)) {
        report.space = { name: named[0].name, slug: named[0].slug, outcome: "refused", note: "That space is here, and you cannot edit it (or it is a mirror of git): nothing is imported into it." };
        return report;
      }
      spaceId = view.id;
      report.space = { name: view.name, slug: view.slug, outcome: "existing" };
    } else if (dryRun) {
      try {
        await typeForNewSpace(db, org, { type: input.space.type });
        report.space = { name: wanted, slug: slugify(wanted), outcome: "create" };
      } catch (e) {
        report.space = { name: wanted, slug: null, outcome: "refused", note: e instanceof Error ? e.message : String(e) };
        return report;
      }
    } else {
      try {
        const made = await createSpace(db, importer, { name: wanted, type: input.space.type, visibility: input.space.visibility }, { channel: "import" });
        spaceId = made.id;
        report.space = { name: wanted, slug: made.slug, outcome: "created" };
      } catch (e) {
        report.space = { name: wanted, slug: null, outcome: "refused", note: e instanceof Error ? e.message : String(e) };
        return report;
      }
    }
  }

  // The plan's pages already here, by their keys.
  const keys = plan.pages.map((p) => p.key);
  const existing = new Map<string, { id: string; spaceId: string; title: string; trashedAt: Date | null }>();
  for (let i = 0; i < keys.length; i += 1000) {
    for (const row of await db
      .select({ id: pages.id, key: pages.importKey, spaceId: pages.spaceId, title: pages.title, trashedAt: pages.trashedAt })
      .from(pages)
      .where(and(eq(pages.organisationId, org), inArray(pages.importKey, keys.slice(i, i + 1000))))) {
      existing.set(row.key!, row);
    }
  }

  // The skip list, over pages not here yet: a page holding no other that it matches, then a folder holding only those.
  const skipOf = skipper(input.skip ?? DEFAULT_SKIP);
  const kids = new Map<string, PlannedPage[]>();
  for (const p of plan.pages) if (p.parent) kids.set(p.parent, [...(kids.get(p.parent) ?? []), p]);
  const leftOut = new Map<string, string>();
  for (const p of [...plan.pages].reverse()) {
    if (existing.has(p.key)) continue;
    const under = kids.get(p.key) ?? [];
    if (under.length) {
      if (p.folder && under.every((c) => leftOut.has(c.key))) leftOut.set(p.key, "it holds only what the skip list leaves out");
      continue;
    }
    const pattern = skipOf(p.paths[0] ?? p.title);
    if (pattern) leftOut.set(p.key, `the skip list leaves it out (${pattern})`);
  }

  // Each page's id (a page already here keeps its own, and its title as people have it now), and which title names it alone.
  const ids = new Map<string, string>();
  const titleOf = new Map<string, string>();
  const elsewhere = new Set<string>();
  const now = new Date();
  const titles = new SpaceTitles();
  const firstAt = (p: PlannedPage) => p.createdAt ?? p.versions.find((v) => v.at)?.at ?? null;
  for (const p of plan.pages) {
    const here = existing.get(p.key);
    if (leftOut.has(p.key)) {
      report.leftOut.push({ path: p.paths[0] ?? p.key, reason: leftOut.get(p.key)! });
      continue;
    }
    // A space still to be made (a dry run) holds nothing yet, so a page already here is in another space.
    if (here && here.spaceId !== spaceId) {
      elsewhere.add(p.key);
      report.skipped.push({ path: p.paths[0] ?? p.key, reason: "Its page is in another space than this import's: move it back, or import into its space." });
      continue;
    }
    ids.set(p.key, here?.id ?? (dryRun ? `pge_${sha256(p.key).slice(0, 16)}` : newId("pge")));
    titleOf.set(p.key, here?.title ?? cleanTitle(p.title));
    if (!here && !p.trashed) titles.add("space", titleOf.get(p.key)!, p.key, firstAt(p) ?? now);
  }
  if (spaceId) {
    for (const row of await db.select({ id: pages.id, key: pages.importKey, title: pages.title, at: pages.createdAt }).from(pages).where(and(eq(pages.spaceId, spaceId), isNull(pages.trashedAt)))) {
      titles.add("space", row.title, row.key ?? row.id, row.at);
    }
  }
  const pathIndex = new Map<string, PlannedPage>();
  for (const p of plan.pages) if (ids.has(p.key)) for (const at of p.paths) if (!pathIndex.has(at)) pathIndex.set(at, p);

  // A page's headings, from its latest text as the export has it, for a link's anchor.
  const headingsOf = new Map<string, readonly string[]>();
  const headings = (p: PlannedPage) => {
    if (!headingsOf.has(p.key)) headingsOf.set(p.key, p.kind === "doc" ? parseDoc(p.versions.at(-1)?.markdown ?? "").headings : []);
    return headingsOf.get(p.key)!;
  };
  const answer = (at: string): PathAnswer => {
    const p = pathIndex.get(at);
    if (!p) return { left: elsewhereReason(at, plan, files) };
    const title = titleOf.get(p.key)!;
    return { title, id: ids.get(p.key)!, headings: headings(p), alone: titles.rivals("space", title, p.key) === 0 };
  };

  // Image bytes, read once a path.
  const imageCache = new Map<string, ImageAnswer>();
  const imageAnswer = async (at: string): Promise<ImageAnswer> => {
    if (imageCache.has(at)) return imageCache.get(at)!;
    let a: ImageAnswer = null;
    const real = plan.images.get(at);
    const filePage = pathIndex.get(at);
    if (real) {
      const bytes = files.has(real) ? await files.read(real) : null;
      const type = bytes ? (await fileTypeFromBuffer(bytes))?.mime : undefined;
      if (!bytes) a = { left: "the export does not hold that image" };
      else if (bytes.length > maxFileBytes()) a = { left: `the image is larger than this install takes (${Math.floor(maxFileBytes() / (1024 * 1024))} MB)` };
      else if (!type || !IMAGE_TYPES.has(type)) a = filePage?.kind === "file" ? { linkTo: at } : { left: "it is not an image a doc shows in place (PNG, JPEG, GIF, WebP or AVIF)" };
      else a = { show: { hash: sha256(bytes), bytes } };
    } else if (filePage?.kind === "file") a = { linkTo: at };
    imageCache.set(at, a);
    return a;
  };

  // One version as it would be written: its final text (and the images it shows) or its file's bytes' hash.
  const prepare = async (p: PlannedPage, v: PlannedVersion, pageId: string, tally: boolean): Promise<Ready | null> => {
    if (p.kind === "file") {
      if (!v.file || !files.has(v.file)) {
        report.skipped.push({ path: v.file ?? p.key, reason: "the export does not hold that file" });
        return null;
      }
      const bytes = await files.read(v.file);
      if (bytes.length > maxFileBytes()) {
        report.skipped.push({ path: v.file, reason: `it is larger than this install takes (${Math.floor(maxFileBytes() / (1024 * 1024))} MB)` });
        return null;
      }
      return { v, file: { path: v.file, hash: sha256(bytes), size: bytes.length } };
    }
    const from = v.from ?? p.paths[0] ?? "";
    const placed = await placeImages(v.markdown ?? "", from, pageId, imageAnswer);
    const linked = rewriteExportLinks(placed.markdown, from, answer);
    if (tally) {
      report.links.resolved += linked.rewritten;
      report.links.external += linked.left.length;
      report.links.left.push(...linked.left.map((l) => ({ from, ...l })));
      report.skipped.push(...placed.left.map((l) => ({ path: `${from}: ${l.target}`, reason: l.reason })));
    }
    return { v, markdown: linked.markdown, images: placed.shown, rewritten: linked.rewritten, byAddress: linked.byAddress };
  };

  // The tree: every page that is not here yet, parents first, in the plan's order.
  const planned = plan.pages.filter((p) => ids.has(p.key));
  const toMake = planned.filter((p) => !existing.has(p.key));
  // H8: each file it makes that is another format of one of its docs.
  const live = planned.filter((p) => !p.trashed && !p.folder);
  const folders = new Map<string, RenditionFolder>(plan.pages.map((p) => [p.key, { name: titleOf.get(p.key) ?? p.title, parent: p.parent }]));
  const pathOf = (key: string) => byKey.get(key)!.paths[0] ?? key;
  const made = new Set(toMake.map((p) => p.key));
  const wanted = pairRenditions(
    live.map((p) => ({ id: p.key, kind: p.kind, space: "space", parent: p.parent, names: [titleOf.get(p.key)!, ...(p.paths[0] ? [path.posix.basename(p.paths[0])] : [])] })),
    folders,
  ).pairs.filter((p) => made.has(p.file));
  if (dryRun) report.renditions = wanted.map((p) => ({ path: pathOf(p.file), of: pathOf(p.doc), format: p.format, place: p.place }));
  if (!dryRun && toMake.length) {
    await db.transaction(async (tx) => {
      for (const p of toMake) {
        const parentKey = p.parent && ids.has(p.parent) ? p.parent : null;
        const parentId = parentKey ? (existing.get(parentKey)?.id ?? ids.get(parentKey)!) : null;
        // The id the plan's links already name it by.
        const id = await insertPage(tx, { organisationId: org, spaceId: spaceId!, parentId, title: p.title, kind: p.kind, madeAsFolder: !!p.folder, id: ids.get(p.key)! });
        await tx.update(pages).set({ importKey: p.key, createdAt: firstAt(p) ?? now }).where(eq(pages.id, id));
      }
      const marked = await markImported(tx, org, wanted.map((p) => ({ file: ids.get(p.file)!, doc: ids.get(p.doc)! })));
      report.renditions = wanted.filter((p) => marked.has(ids.get(p.file)!)).map((p) => ({ path: pathOf(p.file), of: pathOf(p.doc), format: p.format, place: p.place }));
    });
  }
  for (const p of toMake) {
    report.made++;
    if (p.kind === "file") report.files++;
    if (p.folder) report.folders++;
  }

  // People here by address, for the authors the export names.
  const people = new Map((await db.select({ id: users.id, email: users.email }).from(users).where(and(eq(users.organisationId, org), eq(users.kind, "person"), isNull(users.deactivatedAt)))).map((u) => [u.email.toLowerCase(), u.id]));
  const imageSeen = new Set<string>();

  // The words: each page's new versions, in one transaction a page.
  for (const p of planned) {
    const here = existing.get(p.key);
    const pageId = ids.get(p.key)!;
    if (here?.trashedAt && !p.trashed) {
      report.skipped.push({ path: p.paths[0] ?? p.key, reason: "Its page was put in the trash in Library; restore it to import what is new." });
      continue;
    }
    // What the page holds already: its imported versions' newest time, and every version's text or bytes.
    const had = here
      ? await db.select({ number: versions.number, markdown: versions.markdown, blobHash: versions.blobHash, createdAt: versions.createdAt, channel: versions.channel }).from(versions).where(eq(versions.pageId, here.id))
      : [];
    const newest = had.filter((h) => h.channel === "import").reduce<number>((m, h) => Math.max(m, new Date(h.createdAt).getTime()), -Infinity);
    const contentOf = (h: { markdown: string | null; blobHash: string | null }) => h.blobHash ?? sha256(h.markdown ?? "");
    const held = new Set(had.map(contentOf));
    const latest = had.reduce<(typeof had)[number] | null>((a, h) => (!a || h.number > a.number ? h : a), null);

    const ready: Ready[] = [];
    for (const [i, v] of p.versions.entries()) {
      const last = i === p.versions.length - 1;
      if (input.identity === "time" && v.at && v.at.getTime() <= newest) {
        if (last && p.kind === "doc") await prepare(p, v, pageId, true);
        continue;
      }
      const r = await prepare(p, v, pageId, last);
      if (!r) continue;
      const key = "file" in r ? r.file.hash : sha256(r.markdown);
      if (input.identity === "content" || !v.at) {
        if (held.has(key)) continue;
        held.add(key);
      } else if (!ready.length && latest && contentOf(latest) === key) continue; // what the page already says (an earlier snapshot of the same page)
      ready.push(r);
    }
    const toTrash = !!p.trashed && !here?.trashedAt;
    if (!ready.length && !(toTrash && here)) {
      if (here) report.upToDate++;
      continue;
    }
    if (here) report.added++;
    report.trashed += Number(toTrash);
    for (const r of ready) {
      report.versions++;
      if (!("markdown" in r)) continue;
      report.links.rewritten += r.rewritten;
      report.links.byAddress += r.byAddress;
      for (const img of r.images) {
        if (imageSeen.has(`${pageId}:${img.hash}`)) continue;
        imageSeen.add(`${pageId}:${img.hash}`);
        report.images++;
      }
    }
    if (dryRun) continue;

    try {
      // Bytes first, each in the store and verified before any row refers to it (§15.3).
      const stored = new Map<string, StoredBlob>();
      for (const r of ready) {
        const blobs = "file" in r ? [{ hash: r.file.hash, read: () => files.stream(r.file.path) }] : r.images.map((img) => ({ hash: img.hash, read: () => one(img.bytes) }));
        for (const b of blobs) if (!stored.has(b.hash)) stored.set(b.hash, await storeBlob(db, store, b.read(), { maxBytes: maxFileBytes(), expectHash: b.hash }));
      }
      await db.transaction(async (tx) => {
        if (here) {
          const access = await pageAccess(tx, { organisationId: org, actor: { id: importer.id, kind: "person" }, pageId });
          if (!access || access.right === "read" || access.space.kind === "mirrored") throw new Refused("You cannot edit the page it came in as, so nothing new was added.");
        }
        await withPageLock(tx, pageId, async (ptx) => {
          for (const r of ready) {
            const { v } = r;
            const email = v.author?.email?.trim().toLowerCase() || null;
            const person = email ? people.get(email) : undefined;
            const named = (v.author?.name?.trim() || email || "").slice(0, 200) || null;
            const note = (person || !email || !v.author?.name ? v.note : `${v.note} (author: ${v.author.name} <${email}>)`).slice(0, 1000);
            if ("file" in r) await holdBlob(ptx, store, stored.get(r.file.hash)!);
            else {
              for (const img of r.images) {
                await holdBlob(ptx, store, stored.get(img.hash)!);
                await referenceFromPage(ptx, { organisationId: org, pageId, hash: img.hash });
              }
            }
            const made = await insertVersion(ptx, {
              organisationId: org,
              pageId,
              ...("file" in r ? { file: { hash: r.file.hash, name: safeFileName(p.title) ?? safeFileName(path.posix.basename(r.file.path)) } } : { markdown: r.markdown }),
              // Theirs when the export names an address that is someone's here; else the name it gives, never an account; else the importer's.
              authorIds: person ? [person] : named ? [] : [importer.id],
              imported: { by: importer.id, author: person ? null : named },
              channel: "import",
              note,
              ...(v.at ? { kept: { createdAt: v.at > now ? now : v.at } } : {}),
            });
            await mark(ptx, { organisationId: org, versionId: made.id });
          }
        });
        if (toTrash) await tx.execute(sql`UPDATE pages SET trashed_at = now() WHERE id = ${pageId} AND trashed_at IS NULL`);
      });
    } catch (e) {
      if (!(e instanceof Refused) && !(e instanceof StoreRefusal)) throw e;
      report.skipped.push({ path: p.paths[0] ?? p.key, reason: e.message });
    }
  }

  if (!dryRun) {
    // Each link names the page its title does by the oldest-first rule the plan used, whatever was written first.
    await db.transaction((tx) => resolveImportedLinks(tx, org, input.keyPrefix));
    await db.insert(audit).values({
      id: newId("aud"),
      organisationId: org,
      actorId: importer.id,
      action: input.audit.action,
      subjectKind: "space",
      subjectId: spaceId!,
      detail: { source: input.audit.subjectId, made: report.made, added: report.added, versions: report.versions, renditions: report.renditions.length, leftOut: report.leftOut.length, ...(input.audit.detail ?? {}) },
    });
  }
  return report;
}

async function* one(bytes: Buffer): AsyncGenerator<Uint8Array> {
  yield bytes;
}

/** Why a link to an export path is left as written. */
function elsewhereReason(at: string, plan: ExportPlan, files: ExportFiles): string {
  if (plan.images.has(at)) return "it names an image, which its doc shows";
  return files.has(at) ? "the import does not bring that file in" : "the export holds nothing at that path";
}
