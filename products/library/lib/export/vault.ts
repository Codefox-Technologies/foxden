/**
 * A space as an Obsidian vault (build-phase §10 item 6): the latest version of every page in it the
 * reader can open, as markdown notes in folders as the space's tree is, each doc's properties as its
 * frontmatter with Library's own beside them, files beside the notes, and links in Obsidian's grammar
 * (`vault-links.ts`). On screen it is a zip (`vaultZip`, `GET /api/export/vault`); over MCP the same
 * entries come as files (`export_vault`, lib/mcp/vault.ts).
 *
 * - **A read, not an archive.** Anyone who may read the space exports it, as anyone may read each of
 *   its pages: a vault holds only the latest versions, never the history, shares or rooms an archive
 *   carries (`export.ts`, the managers'). It is read in one repeatable-read snapshot.
 * - **Links resolve, or say nothing.** A link to a page in this space is a link to its note. A link to
 *   a page in another space the reader can open brings that page along, in a folder for its space, so
 *   every link the reader may follow resolves in Obsidian; that page's own links to pages not in the
 *   vault lead to them in Library. A link to a page the reader cannot open, one in the trash and one
 *   to nothing at all are the same words with no link: no title or path of an unreadable page is in a
 *   vault, and nothing in it tells the three apart (§7.5).
 * - **What may not leave does not** (§16.4), as in an archive: a version that may hold a credential, or
 *   a file not scanned for one, stays in Library, and so does every image a doc holds (Library reads no
 *   text from an image); each is listed in the vault's own note, and a link to it leads to Library.
 *   An interactive page is a note that links to it in Library.
 * - **The same layout every time.** A page's path depends only on its space's tree, so the same page
 *   lands at the same path whichever space's vault brings it, and two vaults unzipped into one folder
 *   agree.
 */
import { PassThrough, Readable } from "node:stream";
import JSZip from "jszip";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { formatDate } from "@codefox/shared/format";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { links, pages, spaces, type PageKind } from "@/lib/db/schema";
import { isFolder } from "@/lib/pages/folder";
import { getSpace, readableSpace, type SpaceView, type Viewer } from "@/lib/spaces/access";
import { blobStore, type BlobStore } from "@/lib/files/store";
import { key, resolveTitles } from "@/lib/links/write";
import { rewriteForVault, vaultLinksOf, type VaultLink, type VaultLinkAnswer } from "./vault-links";

export interface VaultNote {
  kind: "note";
  /** From the vault's root, `/`-separated: `Team/Plans/Q3.md`. */
  path: string;
  /** The page it is; null for the note about the vault. */
  pageId: string | null;
  text: string;
}
export interface VaultFile {
  kind: "file";
  path: string;
  pageId: string;
  version: number;
  hash: string;
  size: number;
  contentType: string;
}
export type VaultEntry = VaultNote | VaultFile;

export type LeftOutWhy = "credential" | "not-scanned" | "purged" | "nothing-yet";
export interface LeftOut {
  pageId: string;
  title: string;
  /** Where it would have been. */
  path: string;
  why: LeftOutWhy;
}

export interface Vault {
  /** The zip's name and its one top folder, without `.zip`. */
  name: string;
  space: { id: string; slug: string; name: string };
  /** The note about the vault first, then each space's entries in tree order. */
  entries: VaultEntry[];
  leftOut: LeftOut[];
  /** The other spaces it brought pages from, by the folder they sit in. */
  otherSpaces: Array<{ name: string; folder: string; pages: number }>;
  /** How many of the space's own pages are in it. */
  pages: number;
}

/** The note at the vault's root that says what it is. */
export const ABOUT_NOTE = "About this vault.md";

const LEFT_OUT_WORDS: Record<LeftOutWhy, string> = {
  credential: "its latest version may hold a password or key, so it stays in Library until the value is removed or a manager releases it",
  "not-scanned": "it has not been checked for passwords or keys (Library cannot read its text), so it stays in Library",
  purged: "its latest version was purged",
  "nothing-yet": "nothing has been saved to it yet",
};

interface Row {
  id: string;
  spaceId: string;
  parentId: string | null;
  title: string;
  kind: PageKind;
  sortKey: string;
  aliases: string[];
  madeAsFolder: boolean;
  holdsPages: boolean;
  number: number | null;
  markdown: string | null;
  blobHash: string | null;
  fileName: string | null;
  flagged: boolean;
  purged: boolean;
  savedAt: Date | null;
  scan: string | null;
  size: number | null;
  contentType: string | null;
}

/** Every live page of these spaces (each already found readable), with its latest version's facts. */
async function spaceRows(tx: DbOrTx, organisationId: string, spaceIds: string[]): Promise<Row[]> {
  if (!spaceIds.length) return [];
  const rows = (await tx.execute(sql`
    SELECT p.id, p.space_id, p.parent_id, p.title, p.kind, p.sort_key, p.aliases, p.made_as_folder,
           EXISTS (SELECT 1 FROM pages c WHERE c.parent_id = p.id AND c.trashed_at IS NULL) AS holds_pages,
           v.number, v.markdown, v.blob_hash, v.file_name, v.credential_flagged, v.purged_at IS NOT NULL AS purged, v.created_at AS saved_at,
           ft.status AS scan, b.size, b.content_type
      FROM pages p
      LEFT JOIN LATERAL (SELECT * FROM versions WHERE page_id = p.id ORDER BY number DESC LIMIT 1) v ON true
      LEFT JOIN file_texts ft ON ft.version_id = v.id
      LEFT JOIN blobs b ON b.hash = v.blob_hash
     WHERE p.organisation_id = ${organisationId} AND p.space_id = ANY(${sql.param(spaceIds)}::text[]) AND p.trashed_at IS NULL
     ORDER BY p.space_id, p.sort_key COLLATE "C", p.id`)) as unknown as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: r.id as string,
    spaceId: r.space_id as string,
    parentId: (r.parent_id as string | null) ?? null,
    title: r.title as string,
    kind: r.kind as PageKind,
    sortKey: r.sort_key as string,
    aliases: (r.aliases as string[] | null) ?? [],
    madeAsFolder: r.made_as_folder as boolean,
    holdsPages: r.holds_pages as boolean,
    number: (r.number as number | null) ?? null,
    markdown: (r.markdown as string | null) ?? null,
    blobHash: (r.blob_hash as string | null) ?? null,
    fileName: (r.file_name as string | null) ?? null,
    flagged: (r.credential_flagged as boolean | null) ?? false,
    purged: (r.purged as boolean | null) ?? false,
    savedAt: r.saved_at ? new Date(r.saved_at as string) : null,
    scan: (r.scan as string | null) ?? null,
    size: r.size === null || r.size === undefined ? null : Number(r.size),
    contentType: (r.content_type as string | null) ?? null,
  }));
}

/** A title as a file or folder name every system and Obsidian's links take: none of `\ / : * ? " < > | # ^ [ ]`. */
export function vaultName(title: string): string {
  const s = title
    .replace(/[\\/:*?"<>|#^[\]\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .slice(0, 120)
    .trim();
  return s || "Untitled";
}

const extensionOf = (fileName: string | null) => /(\.[A-Za-z0-9]{1,10})$/.exec(fileName ?? "")?.[1] ?? "";

/**
 * Where each page of one space sits under `folder`: its ancestors' names as folders, its own as the
 * note (`.md`) or the file (its extension). Siblings whose names would clash (ignoring case, as
 * macOS and Windows do) are told apart in tree order: `Plan`, `Plan (2)`.
 */
function layout(folder: string, rows: Row[]): Map<string, { dir: string; base: string; file: string }> {
  const byParent = new Map<string | null, Row[]>();
  const ids = new Set(rows.map((r) => r.id));
  for (const r of rows) {
    const parent = r.parentId && ids.has(r.parentId) ? r.parentId : null;
    byParent.set(parent, [...(byParent.get(parent) ?? []), r]);
  }
  const out = new Map<string, { dir: string; base: string; file: string }>();
  const place = (parent: string | null, dir: string) => {
    const used = new Set<string>();
    for (const r of byParent.get(parent) ?? []) {
      const ext = r.kind === "file" ? extensionOf(r.fileName) : "";
      let stem = r.kind === "doc" ? r.title.replace(/\.md$/i, "") : r.title;
      if (ext && stem.toLowerCase().endsWith(ext.toLowerCase())) stem = stem.slice(0, -ext.length);
      const name = vaultName(stem);
      let base = name;
      for (let n = 2; used.has(base.toLowerCase()); n++) base = `${name} (${n})`;
      used.add(base.toLowerCase());
      out.set(r.id, { dir, base, file: `${dir}/${base}${r.kind === "file" ? ext : ".md"}` });
      place(r.id, `${dir}/${base}`);
    }
  };
  place(null, folder);
  return out;
}

/** Among `ids`, the live pages the viewer can read. */
async function readableLive(tx: DbOrTx, viewer: Viewer, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await tx
    .select({ id: pages.id, spaceId: pages.spaceId })
    .from(pages)
    .innerJoin(spaces, eq(pages.spaceId, spaces.id))
    .where(and(inArray(pages.id, [...new Set(ids)]), readableSpace(viewer), isNull(pages.trashedAt)));
  return new Map(rows.map((r) => [r.id, r.spaceId]));
}

const linkKey = (pageId: string, l: VaultLink) => `${pageId}\n${JSON.stringify(l)}`;

/**
 * The page each link of these docs names, when it is a live page the viewer can read; a link that
 * names nothing is absent. A title is found as following it finds it (lib/links/follow.ts), in the
 * space its prefix names when the viewer can read that space; a file's link by path as its mirror
 * resolved it (lib/links/paths.ts).
 */
async function resolve(tx: DbOrTx, viewer: Viewer, docs: Array<{ page: Row; links: VaultLink[] }>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const slugs = new Map<string, string | null>();
  for (const d of docs) for (const l of d.links) if (l.kind === "title" && l.space && !slugs.has(l.space)) slugs.set(l.space, (await getSpace(tx, viewer, { slug: l.space }))?.id ?? null);
  const wanted: Array<{ spaceId: string; title: string }> = [];
  for (const d of docs) for (const l of d.links) if (l.kind === "title") {
    const spaceId = l.space ? slugs.get(l.space) : d.page.spaceId;
    if (spaceId) wanted.push({ spaceId, title: l.title });
  }
  const titles = await resolveTitles(tx, viewer.organisationId, wanted);
  const pathRows = docs.some((d) => d.links.some((l) => l.kind === "path"))
    ? await tx
        .select({ from: links.fromPageId, path: links.targetPath, to: links.toPageId })
        .from(links)
        .where(and(eq(links.organisationId, viewer.organisationId), inArray(links.fromPageId, docs.map((d) => d.page.id))))
    : [];
  const named = new Map<string, string>();
  for (const d of docs) {
    for (const l of d.links) {
      let id: string | null | undefined = null;
      if (l.kind === "title") {
        const spaceId = l.space ? slugs.get(l.space) : d.page.spaceId;
        id = spaceId ? titles.get(key(spaceId, l.title)) : null;
      } else if (l.kind === "url") id = l.pageId;
      else id = pathRows.find((r) => r.from === d.page.id && r.path === l.path && r.to)?.to;
      if (id) named.set(linkKey(d.page.id, l), id);
    }
  }
  const readable = await readableLive(tx, viewer, [...named.values()]);
  for (const [k, id] of named) if (readable.has(id)) out.set(k, id);
  return out;
}

const yaml = (v: string) => JSON.stringify(v);

/** Builds the vault of one space the viewer can read; null when it is missing or they cannot. */
export async function buildVault(db: Db, viewer: Viewer, spaceId: string): Promise<Vault | null> {
  return db.transaction(
    async (tx) => {
      const space = await getSpace(tx, viewer, { id: spaceId });
      if (!space) return null;
      const base = env().BASE_URL.replace(/\/+$/, "");
      const pageUrl = (id: string) => `${base}/p/${id}`;

      const own = await spaceRows(tx, viewer.organisationId, [space.id]);
      const folders = new Map<string, string>([[space.id, vaultName(space.name)]]);
      const placed = layout(folders.get(space.id)!, own);

      // What may go: a doc's text, a file's bytes once scanned clean, an artifact as a note pointing at it.
      const leftOut: LeftOut[] = [];
      const why = (r: Row): LeftOutWhy | null =>
        r.number === null ? (r.kind === "doc" ? null : "nothing-yet") : r.purged ? "purged" : r.flagged ? (r.kind === "file" && r.scan !== "scanned" ? "not-scanned" : "credential") : null;

      const docsOf = (rows: Row[]) => rows.filter((r) => r.kind === "doc" && !why(r)).map((page) => ({ page, links: vaultLinksOf(page.markdown ?? "") }));
      const ownDocs = docsOf(own);
      const firstPass = await resolve(tx, viewer, ownDocs);

      // Pages elsewhere this space links to, each brought along with its own space's layout.
      const ownIds = new Set(own.map((r) => r.id));
      const elsewhere = new Set([...firstPass.values()].filter((id) => !ownIds.has(id)));
      const otherSpaceIds = [...new Set((await readableLive(tx, viewer, [...elsewhere])).values())];
      const otherSpaces: SpaceView[] = [];
      for (const id of otherSpaceIds) {
        const s = await getSpace(tx, viewer, { id });
        if (s) otherSpaces.push(s);
      }
      otherSpaces.sort((a, b) => a.name.localeCompare(b.name));
      const taken = new Set([folders.get(space.id)!.toLowerCase(), ABOUT_NOTE.replace(/\.md$/, "").toLowerCase()]);
      for (const s of otherSpaces) {
        let name = vaultName(s.name);
        if (taken.has(name.toLowerCase())) name = vaultName(`${s.name} (${s.slug})`);
        taken.add(name.toLowerCase());
        folders.set(s.id, name);
      }
      const otherRows = await spaceRows(tx, viewer.organisationId, otherSpaces.map((s) => s.id));
      for (const s of otherSpaces) for (const [id, at] of layout(folders.get(s.id)!, otherRows.filter((r) => r.spaceId === s.id))) placed.set(id, at);
      const brought = otherRows.filter((r) => elsewhere.has(r.id));

      // The vault's entries: what is in it decides how every link is written.
      const rows = [...own, ...brought];
      const linked = new Set(firstPass.values());
      const inVault = new Map<string, string>();
      for (const r of rows) {
        const reason = why(r);
        const at = placed.get(r.id)!;
        if (reason) {
          leftOut.push({ pageId: r.id, title: r.title, path: at.file, why: reason });
          continue;
        }
        const folderOnly = isFolder({ kind: r.kind, empty: !(r.markdown ?? "").trim(), live: false, holdsPages: r.holdsPages, madeAsFolder: r.madeAsFolder });
        if (folderOnly && !linked.has(r.id)) continue;
        inVault.set(r.id, r.kind === "file" ? at.file : at.file.replace(/\.md$/, ""));
      }
      const secondPass = await resolve(tx, viewer, docsOf(brought));

      const entries: VaultEntry[] = [];
      for (const r of rows) {
        const wiki = inVault.get(r.id);
        if (!wiki) continue;
        const at = placed.get(r.id)!;
        if (r.kind === "file") {
          entries.push({ kind: "file", path: at.file, pageId: r.id, version: r.number!, hash: r.blobHash!, size: r.size ?? 0, contentType: r.contentType ?? "application/octet-stream" });
          continue;
        }
        const resolved = r.spaceId === space.id ? firstPass : secondPass;
        const answer = (l: VaultLink): VaultLinkAnswer => {
          const id = resolved.get(linkKey(r.id, l));
          if (!id) return { text: true };
          const target = inVault.get(id);
          return target ? { wiki: target, anchor: l.anchor } : { href: pageUrl(id) };
        };
        // Its title, where its file's name could not keep it (`Plan: Q3` is `Plan Q3.md`), so Obsidian finds it by either.
        const aliases = [...(at.base !== r.title.replace(/\.md$/i, "") ? [r.title] : []), ...r.aliases];
        const properties: Array<[string, string]> = [
          ...(aliases.length ? ([["aliases", `[${aliases.map(yaml).join(", ")}]`]] as Array<[string, string]>) : []),
          ["library_id", yaml(r.id)],
          ["library_url", yaml(pageUrl(r.id))],
          ...(r.number !== null ? ([["library_version", String(r.number)]] as Array<[string, string]>) : []),
          ...(r.savedAt ? ([["updated", yaml(r.savedAt.toISOString())]] as Array<[string, string]>) : []),
          ...(r.kind === "artifact" ? ([["library_kind", yaml("interactive page")]] as Array<[string, string]>) : []),
        ];
        const source = r.kind === "artifact" ? `This is an interactive page: [open it in Library](${pageUrl(r.id)}).\n` : (r.markdown ?? "");
        entries.push({ kind: "note", path: at.file, pageId: r.id, text: rewriteForVault(source, answer, (p) => `${base}${p}`, properties) });
      }

      const name = `${folders.get(space.id)!} vault`;
      const spaceOf = new Map(rows.map((r) => [r.id, r.spaceId]));
      const count = (id: string) => entries.filter((e) => e.pageId && spaceOf.get(e.pageId) === id).length;
      const ownCount = count(space.id);
      const others = otherSpaces.map((s) => ({ name: s.name, folder: folders.get(s.id)!, pages: count(s.id) }));
      const about: VaultNote = { kind: "note", path: ABOUT_NOTE, pageId: null, text: aboutNote({ space, folder: folders.get(space.id)!, pages: ownCount, others, leftOut, url: `${base}/s/${space.slug}` }) };
      return { name, space: { id: space.id, slug: space.slug, name: space.name }, entries: [about, ...entries], leftOut, otherSpaces: others, pages: ownCount };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

function aboutNote(v: { space: SpaceView; folder: string; pages: number; others: Vault["otherSpaces"]; leftOut: LeftOut[]; url: string }): string {
  const now = new Date();
  const lines = [
    "---",
    `library_space: ${yaml(v.space.name)}`,
    `library_url: ${yaml(v.url)}`,
    `exported: ${yaml(now.toISOString())}`,
    "---",
    "",
    `# ${v.space.name}, from Library`,
    "",
    v.pages
      ? `The latest version of ${v.pages === 1 ? "the one page" : `the ${v.pages} pages`} in [${v.space.name}](${v.url}) you can open, as they stood on ${formatDate(now)}, in the folder ${v.folder}. Open this folder in Obsidian as a vault.`
      : `[${v.space.name}](${v.url}) had no page you can open on ${formatDate(now)}. Open this folder in Obsidian as a vault.`,
    "",
    "- Each page is a note in the folders its space has, with its properties as frontmatter and files beside the notes.",
    "- A link between pages is an Obsidian link. A page in another space that this one links to, and that you can open, is in that space's folder; a link to a page you can open that is not here leads to it in Library; a link to anything else keeps only its words.",
    "- Images in pages stay in Library, since Library cannot check an image for passwords or keys: each is a link to it there.",
    "- Changes made here do not go back to Library.",
  ];
  if (v.others.length) lines.push("", "## From other spaces", "", ...v.others.map((o) => `- ${o.name}: ${o.pages === 1 ? "1 page" : `${o.pages} pages`}, in the folder ${o.folder}`));
  if (v.leftOut.length) lines.push("", "## Left in Library", "", ...v.leftOut.map((l) => `- ${l.path}: ${LEFT_OUT_WORDS[l.why]}.`));
  return `${lines.join("\n")}\n`;
}

/** A stream that opens its source only when the zip reaches it, so a vault of many files never holds more than one open. */
function lazy(open: () => Promise<Readable>): Readable {
  const out = new PassThrough();
  let started = false;
  const start = () => {
    if (started) return;
    started = true;
    open().then((src) => src.on("error", (e) => out.destroy(e)).pipe(out), (e: Error) => out.destroy(e));
  };
  const read = out._read.bind(out);
  out._read = (n) => {
    start();
    read(n);
  };
  return out;
}

/** The vault as a zip, under one top folder named as the vault is, streamed as the zip is written. */
export function vaultZip(vault: Vault, store: BlobStore = blobStore()): Readable {
  const zip = new JSZip();
  const root = zip.folder(vault.name)!;
  for (const e of vault.entries) {
    if (e.kind === "note") root.file(e.path, e.text);
    else root.file(e.path, lazy(() => store.read(e.hash)) as unknown as NodeJS.ReadableStream, { binary: true });
  }
  return zip.generateNodeStream({ type: "nodebuffer", streamFiles: true, compression: "DEFLATE" }) as unknown as Readable;
}

export type VaultRefusal = { ok: false; reason: "not-found" | "busy"; message: string };

/** The people with a vault downloading in this process: one each at a time, as an archive. */
const running = new Set<string>();

/** Checks the reader's right, builds the vault and starts its zip streaming (`GET /api/export/vault`). */
export async function startVault(db: Db, viewer: Viewer, spaceId: string, store: BlobStore = blobStore()): Promise<{ ok: true; fileName: string; stream: Readable } | VaultRefusal> {
  if (running.has(viewer.id)) return { ok: false, reason: "busy", message: "You have a vault downloading already. Let it finish, then start the next." };
  running.add(viewer.id);
  try {
    const vault = await buildVault(db, viewer, spaceId);
    if (!vault) {
      running.delete(viewer.id);
      return { ok: false, reason: "not-found", message: "That space does not exist, or you cannot open it." };
    }
    const stream = vaultZip(vault, store);
    stream.once("close", () => running.delete(viewer.id));
    stream.once("end", () => running.delete(viewer.id));
    stream.once("error", () => running.delete(viewer.id));
    return { ok: true, fileName: vaultFileName(vault), stream };
  } catch (e) {
    running.delete(viewer.id);
    throw e;
  }
}

/** The download's file name: the vault's, with the date. */
export const vaultFileName = (vault: Vault) => `${vault.name.replace(/[^A-Za-z0-9 ._()-]/g, "").replace(/\s+/g, "-") || "library-vault"}-${new Date().toISOString().slice(0, 10)}.zip`;
