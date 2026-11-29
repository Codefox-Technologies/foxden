/**
 * The Confluence importer (design §18 phase 5): a space's export, read offline from the file a person
 * downloaded (no call to Confluence), into one Library space through the shared writer
 * (`lib/import/tree.ts`), which says how pages, versions, files, images and links are written and why
 * a second run writes nothing new. This file only reads.
 *
 * Confluence exports a space two ways, and both are read (an `entities.xml` anywhere in it means XML):
 *
 * - **The HTML export** (Space settings, Export, HTML) holds each page's latest version as a rendered
 *   page, the tree as breadcrumbs and `index.html`'s list, who made the page and who last changed it
 *   (names, no addresses) and the day, and the attachments. It holds no history. Each page becomes one
 *   version, by the person who last changed it (shown by name, marked imported), dated that day.
 * - **The XML export** (Space settings, Export, XML) holds every version of every page in its storage
 *   format, with who made each version and when to the second, its comment, the tree and its order,
 *   each attachment's versions, pages in the trash and drafts. Each page's versions become Library
 *   versions with their authors (a person here when the export has their address) and times; the
 *   space's trash arrives in Library's trash; drafts, blog posts and comments are counted and left out.
 *
 * In both: a page's key is `confluence:<space key>:<page id>` and an attachment's
 * `confluence:<space key>:<page id>:<attachment id>`, so either export of one space finds the same pages.
 * An attachment a page shows as an image (PNG, JPEG, GIF, WebP or AVIF) is that page's image; any other
 * is a file page inside its page. Links between pages become Library links; a macro Library cannot draw
 * is kept as its text with a note (`confluence-markdown.ts`).
 */
import path from "node:path";
import { parse, type DefaultTreeAdapterTypes as T } from "parse5";
import type { Viewer } from "@/lib/spaces/access";
import type { ExportFiles } from "./export-files";
import { findAll, htmlToMarkdown, plainText, storageToMarkdown, type MarkdownContext } from "./confluence-markdown";
import { writeExport, type ExportPlan, type ExportWriteDeps, type ExportWriteReport, type PlannedPage, type PlannedVersion } from "./tree";
import { readRecords, type XmlRecord } from "./xml";

type Element = T.Element;

export interface ConfluenceRead {
  ok: true;
  format: "html" | "xml";
  spaceKey: string;
  spaceName: string;
  plan: ExportPlan;
  identity: "time" | "content";
  /** Macros Library cannot draw, kept as their text with a note, by name. */
  macrosKeptAsText: Record<string, number>;
  /** What the export holds that does not come in. */
  left: { blogPosts: number; comments: number; drafts: number };
}

export type ConfluenceReadResult = ConfluenceRead | { ok: false; reason: "invalid"; message: string };

const SHOWN = /\.(png|jpe?g|gif|webp|avif)$/i;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "Oct 05, 2026" (or "October 5, 2026") as that day, midnight UTC; null when it is not a date. */
export function readDay(text: string): Date | null {
  const m = /([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})/.exec(text);
  const month = m ? MONTHS.indexOf(m[1]!.slice(0, 3).toLowerCase()) : -1;
  if (!m || month < 0) return null;
  const day = Number(m[2]);
  const at = new Date(Date.UTC(Number(m[3]), month, day));
  return at.getUTCDate() === day ? at : null;
}

/** "2026-10-05 14:00:00.000", the XML export's time, read as UTC; null when it is not one. */
export function readTime(text: string | null): Date | null {
  const m = text && /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?/.exec(text.trim());
  if (!m) return null;
  const at = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]), Number((m[7] ?? "0").padEnd(3, "0"))));
  return Number.isNaN(at.getTime()) ? null : at;
}

/** Pages ordered so a parent comes before its children, siblings by `order` then title. */
function treeOrder(pages: PlannedPage[], order: (p: PlannedPage) => number): PlannedPage[] {
  const byKey = new Map(pages.map((p) => [p.key, p]));
  const children = new Map<string | null, PlannedPage[]>();
  for (const p of pages) {
    const parent = p.parent && byKey.has(p.parent) ? p.parent : null;
    p.parent = parent;
    children.set(parent, [...(children.get(parent) ?? []), p]);
  }
  const out: PlannedPage[] = [];
  const seen = new Set<string>();
  const visit = (parent: string | null) => {
    const list = (children.get(parent) ?? []).sort((a, b) => order(a) - order(b) || a.title.localeCompare(b.title));
    for (const p of list) {
      if (seen.has(p.key)) continue;
      seen.add(p.key);
      out.push(p);
      visit(p.key);
    }
  };
  visit(null);
  // A loop of parents (never in a sound export) comes in at the top rather than not at all.
  for (const p of pages) if (!seen.has(p.key)) {
    p.parent = null;
    seen.add(p.key);
    out.push(p);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// The HTML export

const byId = (root: T.ParentNode, id: string) => findAll(root as T.Node, (e) => e.attrs.some((a) => a.name === "id" && a.value === id))[0] ?? null;
const byClass = (root: T.Node, c: string) => findAll(root, (e) => e.attrs.some((a) => a.name === "class" && a.value.split(/\s+/).includes(c)));
const hrefOf = (el: Element) => el.attrs.find((a) => a.name === "href")?.value ?? null;

/** A page file's Confluence id: `Title_123.html` or `123.html`; else its name. */
const pageIdOf = (file: string) => /(?:^|_)(\d+)\.html$/.exec(path.posix.basename(file))?.[1] ?? path.posix.basename(file, ".html");

async function readHtmlExport(files: ExportFiles, index: string): Promise<ConfluenceReadResult> {
  const root = path.posix.dirname(index) === "." ? "" : path.posix.dirname(index);
  const inRoot = (p: string) => (root ? `${root}/${p}` : p);
  const doc = parse((await files.read(index)).toString("utf8"));
  const crumbs = byId(doc, "breadcrumbs");
  const titleText = byId(doc, "title-text");
  const title = findAll(doc, (e) => e.tagName === "title")[0];
  const spaceName = (crumbs ? findAll(crumbs, (e) => e.tagName === "a").map(plainText)[0] : null) || (titleText && plainText(titleText)) || (title && plainText(title)) || root || "Confluence";
  // The space's key: Space Details' "Key" row, else the folder the export is in.
  const keyCell = findAll(doc, (e) => e.tagName === "th" && /^key:?$/i.test(plainText(e)))[0];
  const keyFrom = keyCell && findAll(keyCell.parentNode as T.Node, (e) => e.tagName === "td")[0];
  const spaceKey = ((keyFrom && plainText(keyFrom)) || path.posix.basename(root) || "SPACE").replace(/[^A-Za-z0-9_-]/g, "") || "SPACE";

  // The order "Available Pages" lists them in.
  const order = new Map<string, number>();
  for (const a of findAll(doc, (e) => e.tagName === "a")) {
    const href = hrefOf(a);
    if (href && /\.html$/.test(href) && href !== "index.html" && !order.has(href)) order.set(href, order.size);
  }

  const pageFiles = files.paths.filter((p) => path.posix.dirname(p) === (root || ".") && p.endsWith(".html") && p !== index);
  const fileOfId = new Map(pageFiles.map((p) => [pageIdOf(p), path.posix.basename(p)]));
  const macros: Record<string, number> = {};
  const shown = new Set<string>();
  const pages: PlannedPage[] = [];
  const attachments: Array<{ page: PlannedPage; at: string; name: string }> = [];
  const keyOf = (id: string) => `confluence:${spaceKey}:${id}`;

  for (const file of pageFiles) {
    const page = parse((await files.read(file)).toString("utf8"));
    const id = pageIdOf(file);
    const heading = byId(page, "title-text");
    let title = heading ? plainText(heading) : path.posix.basename(file, ".html");
    if (title.startsWith(`${spaceName} : `)) title = title.slice(spaceName.length + 3);
    else if (title.includes(" : ")) title = title.slice(title.indexOf(" : ") + 3);
    title = title.trim() || "Untitled";
    // Its parent: the last breadcrumb that is a page here.
    const trail = byId(page, "breadcrumbs");
    const parentFile = trail ? findAll(trail, (e) => e.tagName === "a").map(hrefOf).filter((h): h is string => !!h && h !== "index.html" && /\.html$/.test(h) && h !== path.posix.basename(file)).at(-1) : undefined;
    // Who made it, who changed it last, and when.
    const meta = byClass(page, "page-metadata")[0];
    const metaText = meta ? plainText(meta) : "";
    const author = meta ? byClass(meta, "author").map(plainText)[0] : undefined;
    const editor = meta ? byClass(meta, "editor").map(plainText)[0] : undefined;
    const named = /Created by\s+(.+?)(?:,\s*last modified(?:\s+by\s+(.+?))?\s+on\s+(.+)|\s+on\s+(.+))?$/.exec(metaText);
    const by = editor || named?.[2] || author || named?.[1] || null;
    const day = readDay(named?.[3] ?? named?.[4] ?? metaText);
    const neverChanged = !!named?.[4];

    const main = byId(page, "main-content");
    const ctx: MarkdownContext = {
      macros,
      images: shown,
      href: (href) => {
        // A page of this export by its address on the site (`…/pages/<id>/…`, `pageId=<id>`): its file here.
        const id = /\/pages\/(\d+)(?:[/?#]|$)/.exec(href)?.[1] ?? /[?&]pageId=(\d+)/.exec(href)?.[1];
        if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(href) && id && fileOfId.has(id)) return fileOfId.get(id)! + (/#(.+)$/.exec(href)?.[0] ?? "");
        return null;
      },
    };
    const markdown = main ? htmlToMarkdown(main, ctx) : "";
    const p: PlannedPage = {
      key: keyOf(id),
      parent: parentFile ? keyOf(pageIdOf(parentFile)) : null,
      title,
      kind: "doc",
      createdAt: neverChanged ? day : null,
      paths: [file],
      versions: [{ at: day, author: by ? { name: by } : null, note: "From Confluence's HTML export", markdown, from: file }],
    };
    pages.push(p);

    // Its attachments: the Attachments section names each (its link's text is the file's real name), and any file in its folder.
    const listed = new Map<string, string>();
    const section = byId(page, "attachments");
    const box = (section?.parentNode as Element | null)?.parentNode ?? null;
    if (box) for (const a of findAll(box as T.Node, (e) => e.tagName === "a")) {
      const href = hrefOf(a);
      if (href?.startsWith("attachments/")) listed.set(inRoot(decodeURIComponent(href)), plainText(a));
    }
    for (const f of files.paths) if (f.startsWith(inRoot(`attachments/${id}/`)) && !listed.has(f)) listed.set(f, path.posix.basename(f));
    for (const [at, name] of listed) if (files.has(at)) attachments.push({ page: p, at, name: name || path.posix.basename(at) });
  }

  const images = new Map<string, string>();
  const resolvedShown = new Set([...shown].map((src) => inRoot(decodeURIComponent(src.split("#")[0]!))));
  for (const a of attachments) {
    if (resolvedShown.has(a.at) && (SHOWN.test(a.at) || SHOWN.test(a.name))) {
      images.set(a.at, a.at);
      continue;
    }
    pages.push({
      key: `${a.page.key}:${path.posix.basename(a.at).replace(/\.[^.]*$/, "")}`,
      parent: a.page.key,
      title: a.name,
      kind: "file",
      createdAt: null,
      paths: [a.at],
      versions: [{ at: null, author: null, note: "From Confluence's HTML export", file: a.at }],
    });
  }
  const at = (p: PlannedPage) => order.get(path.posix.basename(p.paths[0] ?? "")) ?? Number.MAX_SAFE_INTEGER;
  return {
    ok: true,
    format: "html",
    spaceKey,
    spaceName,
    identity: "content",
    plan: { pages: treeOrder(pages, at), images },
    macrosKeptAsText: macros,
    left: { blogPosts: 0, comments: 0, drafts: 0 },
  };
}

// ---------------------------------------------------------------------------------------------
// The XML export

async function readXmlExport(files: ExportFiles, entities: string): Promise<ConfluenceReadResult> {
  const root = path.posix.dirname(entities) === "." ? "" : `${path.posix.dirname(entities)}/`;
  let records: XmlRecord[];
  try {
    records = readRecords((await files.read(entities)).toString("utf8"));
  } catch (e) {
    return { ok: false, reason: "invalid", message: `${entities} could not be read as XML: ${e instanceof Error ? e.message : String(e)}` };
  }
  const of = (cls: string) => records.filter((r) => r.class === cls);
  const pageRecords = of("Page");
  const current = pageRecords.filter((p) => !p.ref("originalVersion"));
  // The one space the export is of: the one its pages are in.
  const spaceIds = new Set(current.map((p) => p.ref("space")?.id).filter((s): s is string => !!s));
  const space = of("Space").find((s) => spaceIds.has(s.id)) ?? (spaceIds.size === 0 ? of("Space")[0] : undefined);
  if (spaceIds.size > 1) return { ok: false, reason: "invalid", message: `The export holds ${spaceIds.size} spaces' pages: export one space, and import each on its own.` };
  if (!space) return { ok: false, reason: "invalid", message: "The export names no space." };
  const spaceKey = (space.text("key") ?? "SPACE").replace(/[^A-Za-z0-9_-]/g, "") || "SPACE";
  const spaceName = space.text("name") ?? spaceKey;
  const keyOf = (id: string) => `confluence:${spaceKey}:${id}`;

  // People: Confluence's user records by key, with a directory's name and address where it has one.
  const directory = new Map<string, { name: string | null; email: string | null }>();
  for (const u of [...of("InternalUser"), ...of("User")]) {
    const lower = (u.text("lowerName") ?? u.text("name") ?? "").toLowerCase();
    if (lower) directory.set(lower, { name: u.text("displayName"), email: u.text("emailAddress") ?? u.text("email") });
  }
  const people = new Map<string, { name: string | null; email: string | null }>();
  for (const u of of("ConfluenceUserImpl")) {
    const login = u.text("lowerName") ?? u.text("name");
    const known = login ? directory.get(login.toLowerCase()) : undefined;
    people.set(u.id, { name: known?.name ?? u.text("name"), email: u.text("email") ?? known?.email ?? null });
  }
  const person = (ref: { id: string } | null): PlannedVersion["author"] => {
    if (!ref) return null;
    const p = people.get(ref.id);
    // A login that is only an account's opaque id names nobody a reader would know.
    const name = p?.name && !/^[0-9a-f]{24,}$|^\d+:[0-9a-f-]+$/i.test(p.name) ? p.name : null;
    return p?.email || name ? { email: p?.email ?? null, name: name ?? p?.email ?? null } : { name: "A Confluence user" };
  };

  const bodies = new Map<string, string>();
  for (const b of of("BodyContent")) {
    const to = b.ref("content")?.id;
    if (to && !bodies.has(to)) bodies.set(to, b.text("body") ?? "");
  }
  const historyOf = new Map<string, XmlRecord[]>();
  for (const h of pageRecords) {
    const orig = h.ref("originalVersion")?.id;
    if (orig) historyOf.set(orig, [...(historyOf.get(orig) ?? []), h]);
  }

  const status = (r: XmlRecord) => (r.text("contentStatus") ?? "current").trim();
  const inSpace = current.filter((p) => p.ref("space")?.id === space.id);
  const live = inSpace.filter((p) => status(p) !== "draft");
  const titleToId = new Map<string, string>();
  for (const p of live) if (p.text("title") && !titleToId.has(p.text("title")!)) titleToId.set(p.text("title")!, p.id);
  for (const p of live) for (const h of historyOf.get(p.id) ?? []) if (h.text("title") && !titleToId.has(h.text("title")!)) titleToId.set(h.text("title")!, p.id);
  const lowerTitle = new Map([...titleToId].map(([t, id]) => [t.toLowerCase(), id]));
  const pageIdFor = (title: string) => titleToId.get(title) ?? lowerTitle.get(title.toLowerCase()) ?? null;

  // Attachments: each one's versions, under the current attachment's id, on its page.
  const pageOfVersion = new Map<string, string>();
  for (const p of pageRecords) pageOfVersion.set(p.id, p.ref("originalVersion")?.id ?? p.id);
  const attachmentRecords = of("Attachment").filter((a) => status(a) !== "deleted" && status(a) !== "draft");
  const attachmentGroups = new Map<string, XmlRecord[]>();
  for (const a of attachmentRecords) {
    const id = a.ref("originalVersion")?.id ?? a.id;
    attachmentGroups.set(id, [...(attachmentGroups.get(id) ?? []), a]);
  }
  interface Attachment {
    id: string;
    pageId: string;
    name: string;
    versions: Array<{ record: XmlRecord; file: string }>;
  }
  const attachments: Attachment[] = [];
  const byPageAndName = new Map<string, Attachment>();
  for (const [id, group] of attachmentGroups) {
    const head = group.find((a) => a.id === id) ?? group.at(-1)!;
    const container = head.ref("containerContent")?.id ?? group.map((g) => g.ref("containerContent")?.id).find(Boolean);
    const pageId = container ? (pageOfVersion.get(container) ?? container) : null;
    if (!pageId) continue;
    const name = head.text("title") ?? head.text("fileName") ?? `attachment-${id}`;
    const versions = group
      .sort((a, b) => Number(a.text("version") ?? 1) - Number(b.text("version") ?? 1))
      .map((record) => {
        const n = record.text("version") ?? "1";
        const candidates = [`${root}attachments/${pageId}/${id}/${n}`, `${root}attachments/${pageId}/${record.id}/${n}`, `${root}attachments/${container}/${id}/${n}`];
        return { record, file: candidates.find((c) => files.has(c)) ?? candidates[0]! };
      });
    const a: Attachment = { id, pageId, name, versions };
    attachments.push(a);
    byPageAndName.set(`${pageId}\n${name}`, a);
  }

  const macros: Record<string, number> = {};
  const shown = new Set<string>();
  const virtual = (a: Attachment) => `attachment/${a.pageId}/${a.name}`;
  const pages: PlannedPage[] = [];
  for (const p of live) {
    const from = `page/${p.id}`;
    const ctx: MarkdownContext = {
      macros,
      images: shown,
      pageLink: (title, key) => {
        if (key && key !== spaceKey) return null;
        const id = pageIdFor(title);
        return id ? id : null;
      },
      attachment: (filename, onPage) => {
        const pageId = onPage ? pageIdFor(onPage) : p.id;
        const a = pageId ? byPageAndName.get(`${pageId}\n${filename}`) : undefined;
        return a ? `../${virtual(a).split("/").map(encodeURIComponent).join("/")}` : null;
      },
      user: (ref) => {
        const hit = [...people].find(([key, u]) => key === ref.userKey || key === ref.accountId || (ref.username && u.name?.toLowerCase() === ref.username.toLowerCase()));
        return hit?.[1].name ?? null;
      },
    };
    const versions = [...(historyOf.get(p.id) ?? []), p].sort((a, b) => Number(a.text("version") ?? 0) - Number(b.text("version") ?? 0));
    const planned: PlannedVersion[] = versions.map((v, i) => {
      const n = Number(v.text("version") ?? i + 1);
      const first = i === 0;
      const at = first ? (readTime(v.text("creationDate")) ?? readTime(v.text("lastModificationDate"))) : (readTime(v.text("lastModificationDate")) ?? readTime(v.text("creationDate")));
      const comment = v.text("versionComment")?.trim();
      return {
        at,
        author: person(first ? (v.ref("creator") ?? v.ref("lastModifier")) : (v.ref("lastModifier") ?? v.ref("creator"))),
        note: `Confluence version ${n}${comment ? `: ${comment}` : ""}`,
        markdown: storageToMarkdown(bodies.get(v.id) ?? "", ctx),
        from,
      };
    });
    pages.push({
      key: keyOf(p.id),
      parent: p.ref("parent") ? keyOf(p.ref("parent")!.id) : null,
      title: p.text("title")?.trim() || "Untitled",
      kind: "doc",
      createdAt: readTime(p.text("creationDate")),
      trashed: status(p) === "deleted",
      paths: [from],
      versions: planned,
    });
  }

  const images = new Map<string, string>();
  const shownPaths = new Set([...shown].map((s) => decodeURIComponent(s.replace(/^\.\.\//, ""))));
  const pageKeys = new Set(pages.map((p) => p.key));
  for (const a of attachments) {
    if (!pageKeys.has(keyOf(a.pageId))) continue;
    if (shownPaths.has(virtual(a)) && SHOWN.test(a.name)) {
      images.set(virtual(a), a.versions.at(-1)!.file);
      continue;
    }
    pages.push({
      key: `${keyOf(a.pageId)}:${a.id}`,
      parent: keyOf(a.pageId),
      title: a.name,
      kind: "file",
      createdAt: readTime(a.versions[0]!.record.text("creationDate")),
      paths: [virtual(a)],
      versions: a.versions.map(({ record, file }) => ({
        at: readTime(record.text("lastModificationDate")) ?? readTime(record.text("creationDate")),
        author: person(record.ref("lastModifier") ?? record.ref("creator")),
        note: `Confluence attachment version ${record.text("version") ?? 1}${record.text("comment")?.trim() ? `: ${record.text("comment")!.trim()}` : ""}`,
        file,
      })),
    });
  }

  const position = new Map(live.map((p) => [keyOf(p.id), Number(p.text("position") ?? NaN)]));
  const at = (p: PlannedPage) => {
    const n = position.get(p.key);
    return n === undefined || Number.isNaN(n) ? Number.MAX_SAFE_INTEGER : n;
  };
  const counted = (cls: string) => of(cls).filter((r) => !r.ref("originalVersion") && status(r) !== "deleted").length;
  return {
    ok: true,
    format: "xml",
    spaceKey,
    spaceName,
    identity: "time",
    plan: { pages: treeOrder(pages, at), images },
    macrosKeptAsText: macros,
    left: { blogPosts: counted("BlogPost"), comments: counted("Comment"), drafts: inSpace.length - live.length },
  };
}

// ---------------------------------------------------------------------------------------------
// The import

/** What a Confluence export holds, read into the shared writer's plan. Reads the export only. */
export async function readConfluence(files: ExportFiles): Promise<ConfluenceReadResult> {
  const entities = files.paths.filter((p) => path.posix.basename(p) === "entities.xml").sort((a, b) => a.length - b.length)[0];
  if (entities) return readXmlExport(files, entities);
  const indexes = files.paths.filter((p) => path.posix.basename(p) === "index.html" && files.paths.some((q) => q !== p && q.endsWith(".html") && path.posix.dirname(q) === path.posix.dirname(p)));
  if (indexes.length > 1) return { ok: false, reason: "invalid", message: `The export holds ${indexes.length} spaces (${indexes.map((i) => path.posix.dirname(i)).join(", ")}): import each on its own.` };
  if (!indexes[0]) return { ok: false, reason: "invalid", message: "This is not a Confluence export: it holds neither an entities.xml (the XML export) nor an index.html beside its pages (the HTML export)." };
  return readHtmlExport(files, indexes[0]);
}

export interface ConfluenceImportInput {
  importer: Viewer;
  files: ExportFiles;
  space: { name: string; type?: string; visibility?: string };
  dryRun: boolean;
  /** What to leave out (lib/import/renditions.ts); absent, its `DEFAULT_SKIP`. */
  skip?: readonly string[];
}

export type ConfluenceReport = ExportWriteReport & {
  format: "html" | "xml";
  spaceKey: string;
  /** The space's name in Confluence. */
  from: string;
  macrosKeptAsText: Record<string, number>;
  notImported: { blogPosts: number; comments: number; drafts: number };
};

export type ConfluenceResult = ConfluenceReport | { ok: false; reason: "forbidden" | "invalid"; message: string };

export async function importConfluence(input: ConfluenceImportInput, d: ExportWriteDeps = {}): Promise<ConfluenceResult> {
  const read = await readConfluence(input.files);
  if (!read.ok) return read;
  const written = await writeExport(
    {
      importer: input.importer,
      files: input.files,
      space: input.space,
      plan: read.plan,
      keyPrefix: `confluence:${read.spaceKey}:`,
      identity: read.identity,
      audit: { action: "import.confluence", subjectId: `${read.format}:${read.spaceKey}`, detail: { format: read.format, spaceKey: read.spaceKey } },
      dryRun: input.dryRun,
      skip: input.skip,
    },
    d,
  );
  if (!written.ok) return written;
  return { ...written, format: read.format, spaceKey: read.spaceKey, from: read.spaceName, macrosKeptAsText: read.macrosKeptAsText, notImported: read.left };
}
