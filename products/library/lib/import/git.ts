/**
 * The markdown-folder importer, with git history (design §18 phase 1, Appendix A.3): a folder of a
 * repository, sorted into spaces by a destination map (a file the install keeps), each file a page and
 * each commit that touched it a version, with its author, time and commit id.
 *
 * - **Only the ref given (`main`) is read**, its whole history: every commit reachable from it, in
 *   order, renames followed. The state at the ref is the last word: a file a merge changed gets the
 *   merge as its last version.
 * - **History only for a file that always lived in one destination.** A file that moved between
 *   destinations (or into one from a path no rule covers) arrives with its current version only, so a
 *   team space never inherits a confidential past; its full history stays in git.
 * - **Deleted files arrive in the trash** with their history, trashed at the import (so they keep the
 *   trash's 30 days from now, not from when git lost them).
 * - **Through the write path.** Every version is made by `insertVersion` on channel `import`, under
 *   the page lock, so links, search and credential flags apply; a file that is not markdown becomes a
 *   file page through the store (`lib/files/`), and the extractor reads it like any upload.
 * - **Authors** are matched by address to people here, and the version is theirs. A commit by anyone
 *   else names its git author, marked as imported (`versions.imported_author`), and is nobody's
 *   account; its note keeps the address. Whoever ran the import is on every version it writes
 *   (`versions.imported_by`) and in the audit trail (one `import.git` row a run).
 * - **Idempotent.** A page is found again by its file's first path and commit (`pages.import_key`),
 *   and a commit already on it (`versions.source_commit`) is not imported twice: a second run adds
 *   only what is new.
 * - **Titles read as Notion's import makes them** (`titles.ts`): a doc's frontmatter title, its first H1
 *   or its file name made readable, a folder's name made readable, and a doc's opening H1 dropped
 *   when it only repeats the title.
 * - **Relative links become Library's** (`links.ts`): a link by path to a file this import brings in
 *   (`[openers](09-warm-openers.md)`, across spaces too) is written `[[Title|openers]]` in every
 *   version that holds it, naming the file that held the path at that commit; any other stays as
 *   written, and the report lists it with why. A mirror keeps git's paths.
 * - **A map names each space's type**: a `type` (a key of this organisation's space types, 0043) or a
 *   legacy `kind` (`team`, `company`, `client`, read through the type that answers to it). A space of a type
 *   whose spaces are each one party's (`forOneParty`: Clients by default) is named as that party is (its
 *   proper name, not a folder's): one already here in that type is reused when its name matches, the same
 *   words ignoring case, spacing and punctuation (as `slugify` reads them; the client-plan import names
 *   each space after its Fennec company, so "Lakeside University" finds that one), and refused
 *   when two do; else the import makes it, unlinked to Fennec until someone links it. A map names
 *   the party, so routing a file to one is configuration, never code. Any other space is found by its slug.
 * - **A page stays where it is.** A file whose page is in another space than the map now sends it to
 *   (the map changed since the last run) is skipped and reported: moving a page is a person's act.
 * - **Only an admin imports**, and only into a space they can edit or one the import makes.
 * - **One page per document** (H8, `renditions.ts`): a PDF or Word file this run brings in that is another format of a
 *   doc of the same import (the same name, in the same folder or in a "PDF" or "Word" folder beside it, in the same
 *   space) is marked a rendition of that doc instead of standing as a page of its own; the report lists each pair
 *   (`renditions`) and each file two docs answer to (`renditionsUnsure`). Only a file page the run makes is marked:
 *   one already here is left as it is (`suggest_renditions` and `mark_rendition` mark it on request).
 * - **A skip list** (the map's `skip`, else `DEFAULT_SKIP`: code, stylesheets, build leftovers, fixtures, system files)
 *   leaves out each file it matches that has no page here yet, listed in the report (`leftOut`); a file already here
 *   keeps arriving, since someone brought it in. `"skip": []` brings everything.
 * - **A dry run** reads git and the database and writes nothing: what would be made, per destination.
 *
 * A mirrored space (§5.7, `lib/mirror/run.ts`) is this importer run on every push: `readHistory`
 * reads from its last commit on and only the paths it follows, and `writeLineage` writes by its rules.
 */
import { execFile, spawn } from "node:child_process";
import { isUtf8 } from "node:buffer";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod/v3";
import { getDb, type Db, type Tx } from "@/lib/db/client";
import { withPageLock } from "@/lib/doc/log";
import { audit, pages, spaces, users, versions } from "@/lib/db/schema";
import { holdBlob, storeBlob } from "@/lib/files/blobs";
import { blobStore, StoreRefusal, type BlobStore } from "@/lib/files/store";
import { maxFileBytes, safeFileName } from "@/lib/files/upload";
import { newId } from "@/lib/ids";
import { parseDoc, type ParsedLink } from "@/lib/links/parse";
import { resolveFilePath } from "@/lib/links/paths";
import { resolveImportedLinks } from "@/lib/links/write";
import { insertPage } from "@/lib/pages/write";
import { canEditPages, getSpace, type Viewer } from "@/lib/spaces/access";
import { slugify } from "@/lib/spaces/slug";
import type { SpaceType } from "@/lib/spaces/types";
import { createSpace, typeForNewSpace } from "@/lib/spaces/write";
import { pageAccess } from "@/lib/write/access";
import { insertVersion } from "@/lib/write/versions";
import { markUntrusted } from "@/lib/write/untrusted";
import { markImported } from "@/lib/pages/renditions";
import { importLinks, noLinks, SpaceTitles, type LinkAnswer, type LinkCounts } from "./links";
import { adminImporter } from "./operator";
import { DEFAULT_SKIP, pairRenditions, SKIP_MAX, SKIP_PATTERN_MAX, skipper, type RenditionCandidate, type RenditionFolder } from "./renditions";
import { importedDocTitle, importTitles, sharedTitles, type ImportTitles } from "./titles";

// ---------------------------------------------------------------------------------------------
// The destination map

/** Where a path goes when it does not go to a space here. */
export const ELSEWHERE = ["git", "client", "fennec", "retire"] as const;
export type Elsewhere = (typeof ELSEWHERE)[number] | "unmapped";

const MapSchema = z.object({
  format: z.literal("library-destination-map.v1"),
  source: z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/),
  root: z.string().regex(/^[^/].*[^/]$|^[^/]$/),
  spaces: z.record(
    z
      .object({ name: z.string().min(1).max(80), kind: z.enum(["team", "company", "client"]).optional(), type: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/).optional(), visibility: z.enum(["org", "admins", "private"]) })
      .refine((s) => (s.kind === undefined) !== (s.type === undefined), { message: "A map's space names its type (`type`) or a legacy kind (`kind`), one of the two." }),
  ),
  rules: z.array(z.object({ path: z.string().min(1), to: z.string().min(1), why: z.string().optional() })),
  /** What the import leaves out (`renditions.ts` `skipper`): extensions, name globs, folders, path globs. Absent: `DEFAULT_SKIP`. */
  skip: z.array(z.string().trim().min(1).max(SKIP_PATTERN_MAX)).max(SKIP_MAX).optional(),
});
export type DestinationMap = z.infer<typeof MapSchema>;

export async function readMap(file: string): Promise<DestinationMap> {
  const map = MapSchema.parse(JSON.parse(await readFile(file, "utf8")));
  for (const [key, space] of Object.entries(map.spaces)) {
    if (slugify(space.name) !== key) throw new Error(`The map's space "${key}" must be named so its slug is its key (${slugify(space.name)} is not).`);
  }
  for (const r of map.rules) {
    if (!(r.to in map.spaces) && !(ELSEWHERE as readonly string[]).includes(r.to)) throw new Error(`The rule for ${r.path} goes to "${r.to}", which is neither a space in the map nor ${ELSEWHERE.join(", ")}.`);
  }
  return map;
}

/** The destination of a path under the root: the longest rule that matches it. */
export function destinationOf(map: DestinationMap, rel: string): string {
  let best: { length: number; to: string } | null = null;
  for (const r of map.rules) {
    const hit = r.path.endsWith("/") ? rel.startsWith(r.path) : rel === r.path;
    if (hit && (!best || r.path.length > best.length)) best = { length: r.path.length, to: r.to };
  }
  return best?.to ?? "unmapped";
}

// ---------------------------------------------------------------------------------------------
// Reading git (argv arrays, never a shell)

const run = promisify(execFile);

async function git(repo: string, args: string[]): Promise<string> {
  return (await run("git", ["-C", repo, ...args], { maxBuffer: 1 << 30, encoding: "utf8" })).stdout;
}

async function gitBytes(repo: string, sha: string): Promise<Buffer> {
  return (await run("git", ["-C", repo, "cat-file", "blob", sha], { maxBuffer: 1 << 30, encoding: "buffer" })).stdout;
}

/** A blob's bytes as they come out of git, for the store to hash and keep without holding them. */
async function* gitStream(repo: string, sha: string): AsyncGenerator<Uint8Array> {
  const child = spawn("git", ["-C", repo, "cat-file", "blob", sha], { stdio: ["ignore", "pipe", "pipe"] });
  const exited = new Promise<number | null>((resolve) => child.on("close", resolve));
  yield* child.stdout as AsyncIterable<Buffer>;
  if ((await exited) !== 0) throw new Error(`git could not read blob ${sha}`);
}

export interface Commit {
  sha: string;
  author: { name: string; email: string };
  at: Date;
  subject: string;
}

export interface Change {
  commit: Commit;
  /** The file's git blob id at that commit. */
  blob: string;
  /** Under the root. */
  path: string;
}

/** One file through its life: every path it had (renames followed), every commit that touched it. */
export interface Lineage {
  /** Its first commit and path: what finds its page again. */
  key: string;
  paths: string[];
  changes: Change[];
  deleted: boolean;
  /** The commit that deleted it (or added another file at its path), when the log says. */
  gone?: string;
  /** Read from a commit on (`since`): the path it had there, and its blob there, for a file already there. */
  from?: { path: string; blob: string };
}

export interface History {
  head: string;
  commits: number;
  lineages: Lineage[];
  /** Entries that are not regular files (links, submodules), never imported. */
  skipped: Array<{ path: string; reason: string }>;
  /** Every commit read, in the order it was read (oldest first): when each path held which file. */
  order: string[];
}

const FORMAT = "%x01%H%x00%an%x00%ae%x00%cI%x00%s%x00";
const REGULAR = /^100(644|755)$/;

function parseCommit(fields: string[]): Commit {
  const [sha, name, email, at, subject] = fields;
  return { sha: sha!, author: { name: name!, email: email!.toLowerCase() }, at: new Date(at!), subject: subject! };
}

/**
 * Which files are read, when they are not every file under the root: `pathspec` narrows what git
 * reads (`:(glob)` patterns), and `match` is the final word on each path (relative to the root).
 * `since`: only the commits after it, with the files already there at it as lineages to add to.
 */
export interface ReadOptions {
  pathspec?: string[];
  match?: (rel: string) => boolean;
  since?: string | null;
}

/** Every regular file of a commit's tree under the prefix that `inside` keeps, and its blob. */
async function treeAt(repo: string, commit: string, prefix: string, inside: (rel: string) => boolean): Promise<Map<string, string>> {
  const tree = await git(repo, ["ls-tree", "-r", "-z", "--full-tree", commit, ...(prefix ? ["--", prefix] : [])]);
  const files = new Map<string, string>();
  for (const line of tree.split("\0")) {
    const m = /^(\d+) blob ([0-9a-f]+)\t(.+)$/s.exec(line);
    if (m && REGULAR.test(m[1]!) && m[3]!.startsWith(prefix) && inside(m[3]!.slice(prefix.length))) files.set(m[3]!.slice(prefix.length), m[2]!);
  }
  return files;
}

export async function readHistory(repo: string, ref: string, root: string, opts: ReadOptions = {}): Promise<History> {
  const head = (await git(repo, ["rev-parse", "--verify", `${ref}^{commit}`])).trim();
  const prefix = root ? `${root}/` : "";
  const inside = opts.match ?? (() => true);
  const range = opts.since ? `${opts.since}..${head}` : head;
  const out = await git(repo, ["log", range, "--topo-order", "--reverse", "--raw", "-z", "--no-abbrev", "-M", `--format=${FORMAT}`, "--", ...(opts.pathspec ?? [prefix])]);
  const live = new Map<string, Lineage>();
  const all: Lineage[] = [];
  const skipped = new Map<string, string>();
  const order: string[] = [];
  let commits = 0;
  const born = (commit: Commit, rel: string): Lineage => {
    const l: Lineage = { key: `${commit.sha}:${rel}`, paths: [rel], changes: [], deleted: false };
    all.push(l);
    live.set(rel, l);
    return l;
  };
  if (opts.since) {
    for (const [rel, blob] of await treeAt(repo, opts.since, prefix, inside)) {
      const l: Lineage = { key: `${opts.since}:${rel}`, paths: [rel], changes: [], deleted: false, from: { path: rel, blob } };
      all.push(l);
      live.set(rel, l);
    }
  }
  for (const chunk of out.split("\x01").slice(1)) {
    const t = chunk.split("\0");
    const commit = parseCommit(t);
    commits++;
    order.push(commit.sha);
    const changes: Array<{ status: string; mode: string; blob: string; from: string | null; to: string }> = [];
    for (let i = 5; i < t.length; ) {
      const tok = t[i++]!.replace(/^\n+/, "");
      if (!tok.startsWith(":")) continue;
      const [, mode, , blob, status] = tok.slice(1).split(" ");
      const first = t[i++]!;
      const second = /^[RC]/.test(status!) ? t[i++]! : null;
      changes.push({ status: status![0]!, mode: mode!, blob: blob!, from: second ? first : null, to: second ?? first });
    }
    // Paths leaving first, so a commit that renames a away and adds a new a keeps them apart.
    changes.sort((a, b) => Number(!"DR".includes(a.status)) - Number(!"DR".includes(b.status)));
    for (const c of changes) {
      const under = (p: string | null) => (p?.startsWith(prefix) && inside(p.slice(prefix.length)) ? p.slice(prefix.length) : null);
      const to = under(c.to);
      const from = under(c.from);
      if (c.status === "D") {
        const l = to ? live.get(to) : undefined;
        if (l) {
          l.deleted = true;
          l.gone = commit.sha;
          live.delete(to!);
        }
        continue;
      }
      if (!to) continue;
      if (!REGULAR.test(c.mode)) {
        skipped.set(to, `not a regular file (mode ${c.mode})`);
        continue;
      }
      let l: Lineage | undefined;
      if (c.status === "R" && from && live.has(from)) {
        l = live.get(from)!;
        live.delete(from);
        live.set(to, l);
        l.paths.push(to);
      } else if (c.status === "M" || c.status === "T") {
        l = live.get(to) ?? born(commit, to);
      } else {
        // Added (or copied, or moved in from outside the root): a new file, even at a path in use.
        const before = live.get(to);
        if (before) {
          before.deleted = true;
          before.gone = commit.sha;
        }
        l = born(commit, to);
      }
      l.changes.push({ commit, blob: c.blob, path: to });
    }
  }

  // The ref's own tree is the last word: a merge's resolution, or a file whose history git pruned.
  const atHead = await treeAt(repo, head, prefix, inside);
  const lastCommit = async (rel: string) => parseCommit((await git(repo, ["log", "-1", `--format=${FORMAT.slice("%x01".length)}`, head, "--", `:(literal)${prefix}${rel}`])).split("\0"));
  for (const [rel, blob] of atHead) {
    const l = live.get(rel);
    if (l && (l.changes.at(-1)?.blob ?? l.from?.blob) === blob) continue;
    const commit = await lastCommit(rel);
    (l ?? born(commit, rel)).changes.push({ commit, blob, path: rel });
  }
  for (const [rel, l] of live) if (!atHead.has(rel)) l.deleted = true;
  return { head, commits, lineages: all, skipped: [...skipped].filter(([p]) => !atHead.has(p)).map(([p, reason]) => ({ path: p, reason })), order };
}

// ---------------------------------------------------------------------------------------------
// The import

export interface GitImportInput {
  importer: Viewer;
  repo: string;
  ref?: string;
  map: DestinationMap;
  dryRun: boolean;
}

export interface DestinationCounts {
  space: { slug: string; outcome: "existing" | "create" | "created" | "refused"; note?: string };
  /** Files (pages) this run makes or adds to, and the versions it writes. */
  files: number;
  versions: number;
  /** Files that moved between destinations: their current version only. */
  withoutHistory: number;
  /** Deleted files, arriving in the trash. */
  trashed: number;
  /** Pages made for folders. */
  folders: number;
  /** Already imported, nothing new. */
  upToDate: number;
  /** Relative links (`links.ts`): those that now name a page, those this run rewrote, those left as written. */
  links: LinkCounts;
}

export interface GitImportReport {
  ok: true;
  dryRun: boolean;
  ref: string;
  head: string;
  commits: number;
  destinations: Record<string, DestinationCounts>;
  /** Files not imported here, by where they go instead. */
  notImported: Record<Elsewhere, number>;
  unmapped: string[];
  /** Each file imported without its history, and the paths it had. */
  moved: Array<{ path: string; paths: string[]; destinations: string[] }>;
  skipped: Array<{ path: string; reason: string }>;
  /** H8: each file this run marks (a dry run: would mark) a rendition of a doc of the same import, by their paths. */
  renditions: Array<{ path: string; of: string; format: string; place: string }>;
  /** Files more than one doc of the import answers to: left as pages of their own. */
  renditionsUnsure: Array<{ path: string; docs: string[] }>;
  /** Files the skip list leaves out, with the pattern that did. */
  leftOut: Array<{ path: string; pattern: string }>;
}

export type GitImportResult = GitImportReport | { ok: false; reason: "forbidden" | "invalid"; message: string };

const isMarkdown = (p: string) => /\.(md|markdown)$/i.test(p);

/** A mirrored doc's title: its first `# heading`, else its file name without `.md`. A folder import titles by `titles.ts`. */
export function docTitle(text: string, rel: string): string {
  const h1 = /^#[ \t]+(.+?)[ \t#]*$/m.exec(text.replace(/^---\n[\s\S]*?\n---\n/, ""));
  return (h1?.[1]?.trim() || path.basename(rel).replace(/\.(md|markdown)$/i, "")).slice(0, 200);
}

/** The versions a file brings: each commit that changed its bytes (a pure rename is not one). */
export const versionsOf = (l: Lineage) => l.changes.filter((c, i) => c.blob !== (i === 0 ? l.from?.blob : l.changes[i - 1]!.blob));

export async function importGit(input: GitImportInput, d: { db?: Db; store?: BlobStore } = {}): Promise<GitImportResult> {
  const db = d.db ?? getDb();
  const store = d.store ?? blobStore();
  const importer = await adminImporter(db, input.importer);
  if (!importer) return { ok: false, reason: "forbidden", message: "Only a manager imports." };
  const ref = input.ref ?? "main";
  const { map } = input;
  let history: History;
  try {
    history = await readHistory(input.repo, ref, map.root);
  } catch (e) {
    return { ok: false, reason: "invalid", message: `git could not read ${ref} of ${input.repo}: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}` };
  }
  const org = importer.organisationId;
  const report: GitImportReport = {
    ok: true,
    dryRun: input.dryRun,
    ref,
    head: history.head,
    commits: history.commits,
    destinations: {},
    notImported: { git: 0, client: 0, fennec: 0, retire: 0, unmapped: 0 },
    unmapped: [],
    moved: [],
    skipped: [...history.skipped],
    renditions: [],
    renditionsUnsure: [],
    leftOut: [],
  };

  const heads = await headDocs(input.repo, map, history.lineages);
  const titles = importTitles(titleClashes(map, heads));
  const people = new Map((await db.select({ id: users.id, email: users.email }).from(users).where(and(eq(users.organisationId, org), eq(users.kind, "person")))).map((u) => [u.email, u.id]));
  const spaceIds = new Map<string, string | null>();
  /** Who reads each destination: an existing space's rung, else the map's. */
  const readers = new Map<string, string>();
  const folderSeen = new Set<string>();

  const destination = async (key: string): Promise<DestinationCounts> => {
    if (report.destinations[key]) return report.destinations[key]!;
    const counts: DestinationCounts = { space: { slug: key, outcome: "existing" }, files: 0, versions: 0, withoutHistory: 0, trashed: 0, folders: 0, upToDate: 0, links: noLinks() };
    report.destinations[key] = counts;
    const spec = map.spaces[key]!;
    readers.set(key, spec.visibility);
    let type: SpaceType;
    try {
      type = await typeForNewSpace(db, org, spec);
    } catch (e) {
      counts.space = { slug: key, outcome: "refused", note: e instanceof Error ? e.message : "Its type is not one here." };
      spaceIds.set(key, null);
      return counts;
    }
    let row: { id: string } | undefined;
    if (type.forOneParty) {
      // One party's space by its name, as `slugify` reads it: reused, never a second one beside it.
      const named = (await db.select({ id: spaces.id, name: spaces.name }).from(spaces).where(and(eq(spaces.organisationId, org), eq(spaces.typeId, type.id)))).filter((s) => slugify(s.name) === slugify(spec.name));
      if (named.length > 1) {
        counts.space = { slug: key, outcome: "refused", note: `${named.length} spaces in ${type.plural} are named ${spec.name}: nothing is imported until one is renamed.` };
        spaceIds.set(key, null);
        return counts;
      }
      row = named[0];
    } else [row] = await db.select({ id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, org), eq(spaces.slug, key)));
    if (row) {
      const view = await getSpace(db, importer, { id: row.id });
      if (!view || !canEditPages(view)) {
        counts.space = { slug: key, outcome: "refused", note: type.forOneParty ? `A space in ${type.plural} named ${spec.name} is here, and you cannot edit it: nothing is imported into it.` : "A space with this slug is here, and you cannot edit it: nothing is imported into it." };
        spaceIds.set(key, null);
      } else {
        counts.space = { slug: view.slug, outcome: "existing" };
        spaceIds.set(key, row.id);
        readers.set(key, view.visibility);
      }
      return counts;
    }
    if (input.dryRun) {
      counts.space.outcome = "create";
      spaceIds.set(key, null);
      return counts;
    }
    const made = await createSpace(db, importer, { name: spec.name, type: type.key, visibility: spec.visibility }, { channel: "import" });
    counts.space = { slug: made.slug, outcome: "created" };
    spaceIds.set(key, made.id);
    return counts;
  };

  // Every page this import brings, planned before any is written (its space first), so a link to a
  // file written later already says its page's title, and the titles each space will hold say which
  // a `[[Title]]` names alone (`links.ts`).
  const mapped = history.lineages.filter((l) => destinationOf(map, l.paths.at(-1)!) in map.spaces);
  const pageKeyOf = (l: Lineage) => `git:${map.source}:${l.key}`;
  // The skip list: a file with no page here yet that it matches is left out, its pattern reported.
  const keyed = mapped.length
    ? new Set((await db.select({ key: pages.importKey }).from(pages).where(and(eq(pages.organisationId, org), inArray(pages.importKey, mapped.map(pageKeyOf))))).map((p) => p.key!))
    : new Set<string>();
  const skipOf = skipper(map.skip ?? DEFAULT_SKIP);
  const leftOut = new Map<Lineage, string>();
  for (const l of mapped) {
    const pattern = keyed.has(pageKeyOf(l)) ? null : skipOf(l.paths.at(-1)!);
    if (pattern) leftOut.set(l, pattern);
  }
  const bound = mapped.filter((l) => !leftOut.has(l));
  for (const key of new Set(bound.map((l) => destinationOf(map, l.paths.at(-1)!)))) await destination(key);
  /** Every destination a file's paths had: one, and it comes with its history (A.3). */
  const destinationsOf = (l: Lineage) => [...new Set(l.paths.map((p) => destinationOf(map, p)))];
  const planned = new Map<Lineage, { space: string; title: string; headings: string[] }>();
  const spaceTitles = new SpaceTitles();
  const foldersPlanned = new Set<string>();
  const known = new Map(
    bound.length
      ? (await db.select({ key: pages.importKey, title: pages.title }).from(pages).where(and(eq(pages.organisationId, org), inArray(pages.importKey, bound.map(pageKeyOf))))).map((p) => [p.key!, p.title])
      : [],
  );
  const now = new Date();
  for (const l of bound) {
    const rel = l.paths.at(-1)!;
    const space = destinationOf(map, rel);
    if (report.destinations[space]!.space.outcome === "refused") continue;
    const text = heads.get(l);
    const title = known.get(pageKeyOf(l)) ?? (text !== undefined ? titles.doc(text, rel) : (safeFileName(path.basename(rel)) ?? "Untitled file"));
    planned.set(l, { space, title, headings: text !== undefined ? parseDoc(text).headings : [] });
    if (known.has(pageKeyOf(l)) || l.deleted) continue;
    // A new page is as old as its first version's commit (`writeLineage`), a new folder as the import.
    spaceTitles.add(space, title, pageKeyOf(l), (destinationsOf(l).length === 1 ? versionsOf(l)[0] ?? l.changes.at(-1)! : l.changes.at(-1)!).commit.at);
    const dirs = rel.split("/").slice(0, -1);
    for (let i = 1; i <= dirs.length; i++) {
      const key = folderKey(map, space, dirs.slice(0, i).join("/"));
      if (!foldersPlanned.has(key) && !(await db.select({ id: pages.id }).from(pages).where(and(eq(pages.organisationId, org), eq(pages.importKey, key)))).length) spaceTitles.add(space, titles.folder(dirs[i - 1]!), key, now);
      foldersPlanned.add(key);
    }
  }
  // The pages already in each space (this import's among them), by their titles now.
  for (const [key, id] of spaceIds) {
    if (!id) continue;
    for (const p of await db.select({ id: pages.id, key: pages.importKey, title: pages.title, at: pages.createdAt }).from(pages).where(and(eq(pages.spaceId, id), isNull(pages.trashedAt)))) spaceTitles.add(key, p.title, p.key ?? p.id, p.at);
  }

  const holder = pathHolder(history);
  const prefix = `${map.root}/`;
  /** What a link in a version of the file at `rel` (at commit `sha`, in space `from`) names. */
  const answer = (rel: string, sha: string, from: string) => (link: ParsedLink): LinkAnswer => {
    if (link.path!.endsWith("/")) return { left: "it names a folder, not a file" };
    const full = resolveFilePath(prefix + rel, link.path!);
    if (!full) return { left: "it climbs out of the repository" };
    if (!full.startsWith(prefix)) return { left: `it is outside ${map.root}/, which this import does not read` };
    const target = holder(full.slice(prefix.length), sha);
    if (!target) return { left: "no file was at that path" };
    const page = planned.get(target);
    if (leftOut.has(target)) return { left: `the skip list leaves its file out (${leftOut.get(target)})` };
    if (!page) {
      const where = destinationOf(map, target.paths.at(-1)!);
      return { left: where in map.spaces ? `its file's space, ${map.spaces[where]!.name}, is refused` : ELSEWHERE_WORDS[where as Elsewhere] };
    }
    const into = map.spaces[page.space]!.name;
    if (page.space !== from && readers.get(page.space) !== "org") return { left: `its page is in ${into}, which not everyone who reads ${map.spaces[from]!.name} may read` };
    const rivals = spaceTitles.rivals(page.space, page.title, pageKeyOf(target));
    if (rivals) return { left: `${rivals === 1 ? "another page" : `${rivals} other pages`} in ${into} titled ${page.title} would be found first (a [[link]] names the oldest)` };
    return { space: page.space === from ? null : report.destinations[page.space]!.space.slug, title: page.title, headings: page.headings };
  };
  /** A file's latest version: the links that now name a page, and the ones left as written. */
  const tally = (l: Lineage, counts: DestinationCounts, to: string) => {
    const text = heads.get(l);
    if (text === undefined || l.deleted) return;
    const last = l.changes.at(-1)!;
    const r = importLinks(text, answer(last.path, last.commit.sha, to));
    counts.links.resolved += r.rewritten;
    counts.links.external += r.left.length;
    counts.links.left.push(...r.left.map((x) => ({ from: last.path, ...x })));
  };

  for (const l of [...history.lineages].sort((a, b) => (a.paths.at(-1)! < b.paths.at(-1)! ? -1 : 1))) {
    const rel = l.paths.at(-1)!;
    const dests = destinationsOf(l);
    const to = destinationOf(map, rel);
    if (!(to in map.spaces)) {
      report.notImported[to as Elsewhere]++;
      if (to === "unmapped") report.unmapped.push(rel);
      continue;
    }
    if (leftOut.has(l)) {
      report.leftOut.push({ path: rel, pattern: leftOut.get(l)! });
      continue;
    }
    const counts = await destination(to);
    if (counts.space.outcome === "refused") continue;
    const withHistory = dests.length === 1;
    if (!withHistory) report.moved.push({ path: rel, paths: l.paths, destinations: dests });
    const wanted = withHistory ? versionsOf(l) : [l.changes.at(-1)!];
    const pageKey = `git:${map.source}:${l.key}`;
    const [existing] = await db.select({ id: pages.id, trashedAt: pages.trashedAt, spaceId: pages.spaceId }).from(pages).where(and(eq(pages.organisationId, org), eq(pages.importKey, pageKey)));
    const done = existing
      ? new Set((await db.select({ c: versions.sourceCommit }).from(versions).where(and(eq(versions.pageId, existing.id), isNotNull(versions.sourceCommit)))).map((r) => r.c!))
      : new Set<string>();
    const fresh = wanted.filter((c) => !done.has(c.commit.sha));
    const toTrash = l.deleted && !existing?.trashedAt;
    if (!fresh.length && !toTrash) {
      counts.upToDate++;
      tally(l, counts, to);
      continue;
    }
    if (existing?.trashedAt && !l.deleted) {
      report.skipped.push({ path: rel, reason: "Its page was put in the trash in Vulpes; restore it to import what is new." });
      continue;
    }
    if (existing && spaceIds.get(to) && existing.spaceId !== spaceIds.get(to)) {
      report.skipped.push({ path: rel, reason: `Its page is in another space than the map now sends it to (${map.spaces[to]!.name}): move it there from its page, then import again.` });
      continue;
    }
    tally(l, counts, to);
    if (input.dryRun || !spaceIds.get(to)) {
      counts.files++;
      counts.versions += fresh.length;
      // What the real run would rewrite, version by version.
      if (isMarkdown(rel)) {
        for (const c of fresh) {
          const bytes = await gitBytes(input.repo, c.blob);
          if (isUtf8(bytes)) counts.links.rewritten += importLinks(titles.body(bytes.toString("utf8"), planned.get(l)!.title), answer(c.path, c.commit.sha, to)).rewritten;
        }
      }
      counts.withoutHistory += Number(!withHistory);
      counts.trashed += Number(toTrash);
      if (!existing) counts.folders += await newFolders(db, org, map, to, rel, folderSeen);
      continue;
    }
    let written: string | null;
    try {
      const writer: LineageWriter = {
        db,
        store,
        repo: input.repo,
        organisationId: org,
        spaceId: spaceIds.get(to)!,
        fallbackAuthorId: importer.id,
        people,
        folder: (dir) => ({ key: folderKey(map, to, dir), note: `The folder ${map.root}/${dir}` }),
        mayAddTo: async (tx, pageId) => {
          const access = await pageAccess(tx, { organisationId: org, actor: { id: importer.id, kind: "person" }, pageId });
          if (!access || access.right === "read" || access.space.kind === "mirrored") throw new Refused("You cannot edit the page it came in as (or it is in the trash), so nothing new was added.");
        },
        skipped: report.skipped,
        counts,
        titles,
        links: (markdown, change) => {
          const r = importLinks(markdown, answer(change.path, change.commit.sha, to));
          counts.links.rewritten += r.rewritten;
          return r.markdown;
        },
      };
      written = await writeLineage(writer, { rel, pageKey, pageId: existing?.id ?? null, fresh, trash: toTrash });
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      report.skipped.push({ path: rel, reason: e.message });
      continue;
    }
    if (written) {
      counts.files++;
      counts.withoutHistory += Number(!withHistory);
      counts.trashed += Number(toTrash);
    }
  }
  // H8: the files this run makes that are another format of one of its docs, marked renditions of them.
  const live = bound.filter((l) => !l.deleted && planned.has(l));
  const byKey = new Map(live.map((l) => [pageKeyOf(l), l]));
  const dirOf = (rel: string) => (path.posix.dirname(rel) === "." ? null : path.posix.dirname(rel));
  const folders = new Map<string, RenditionFolder>();
  for (const l of live) for (let d = dirOf(l.paths.at(-1)!); d && !folders.has(d); d = dirOf(d)) folders.set(d, { name: path.posix.basename(d), parent: dirOf(d) });
  const candidates: RenditionCandidate[] = live.map((l) => {
    const rel = l.paths.at(-1)!;
    return { id: pageKeyOf(l), kind: isMarkdown(rel) ? "doc" : "file", space: planned.get(l)!.space, parent: dirOf(rel), names: [planned.get(l)!.title, path.posix.basename(rel)] };
  });
  const found = pairRenditions(candidates, folders);
  const relOf = (key: string) => byKey.get(key)!.paths.at(-1)!;
  const wanted = found.pairs.filter((p) => !keyed.has(p.file));
  report.renditionsUnsure = found.unsure.filter((u) => !keyed.has(u.file)).map((u) => ({ path: relOf(u.file), docs: u.docs.map(relOf) }));
  if (input.dryRun) report.renditions = wanted.map((p) => ({ path: relOf(p.file), of: relOf(p.doc), format: p.format, place: p.place }));
  else if (wanted.length) {
    const ids = new Map((await db.select({ id: pages.id, key: pages.importKey }).from(pages).where(and(eq(pages.organisationId, org), inArray(pages.importKey, wanted.flatMap((p) => [p.file, p.doc]))))).map((r) => [r.key!, r.id]));
    const marked = await db.transaction((tx) => markImported(tx, org, wanted.flatMap((p) => (ids.has(p.file) && ids.has(p.doc) ? [{ file: ids.get(p.file)!, doc: ids.get(p.doc)! }] : []))));
    report.renditions = wanted.filter((p) => marked.has(ids.get(p.file) ?? "")).map((p) => ({ path: relOf(p.file), of: relOf(p.doc), format: p.format, place: p.place }));
  }

  if (!input.dryRun) {
    // Each link names the page its title does by the oldest-first rule the plan used, whatever was made first in the run.
    await db.transaction((tx) => resolveImportedLinks(tx, org, `git:${map.source}:`));
    // The importer in the audit trail: who brought what in, once a run (each version names them too).
    const totals = Object.fromEntries(Object.entries(report.destinations).map(([k, c]) => [k, { files: c.files, versions: c.versions, trashed: c.trashed }]));
    await db.insert(audit).values({ id: newId("aud"), organisationId: org, actorId: importer.id, action: "import.git", subjectKind: "repository", subjectId: map.source, detail: { ref, head: history.head, destinations: totals, renditions: report.renditions.length, leftOut: report.leftOut.length } });
  }
  return report;
}

/** Where a link to a file this import does not bring in goes instead, said in the report. */
const ELSEWHERE_WORDS: Record<Elsewhere, string> = {
  git: "its file stays in git",
  client: "its file is a client's, imported by the client plan",
  fennec: "its file goes to Fennec as records",
  retire: "its file is retired",
  unmapped: "no rule in the map takes its file",
};

/** The latest text of every doc bound for a space, a deleted one's too: what titles its page, and what its links say. */
async function headDocs(repo: string, map: DestinationMap, lineages: Lineage[]): Promise<Map<Lineage, string>> {
  const out = new Map<Lineage, string>();
  for (const l of lineages) {
    const rel = l.paths.at(-1)!;
    if (!isMarkdown(rel) || !(destinationOf(map, rel) in map.spaces)) continue;
    const bytes = await gitBytes(repo, l.changes.at(-1)!.blob);
    if (isUtf8(bytes)) out.set(l, bytes.toString("utf8").replaceAll("\0", "\uFFFD"));
  }
  return out;
}

/** The live docs bound for one folder of one space whose titles read alike: they take their file names (`titles.ts`). */
function titleClashes(map: DestinationMap, heads: Map<Lineage, string>): Set<string> {
  const docs: Array<{ id: string; folder: string; title: string }> = [];
  for (const [l, text] of heads) {
    const rel = l.paths.at(-1)!;
    if (!l.deleted) docs.push({ id: rel, folder: `${destinationOf(map, rel)}/${path.dirname(rel)}`, title: importedDocTitle(text, rel) });
  }
  return sharedTitles(docs);
}

/**
 * Which file held a path at a commit, by the order commits were read in (`History.order`), so a link
 * written at one commit names the file at its path then, through renames and a path used twice.
 * When none held it then, the next file to take it: the link was written just before its file.
 */
function pathHolder(history: History): (rel: string, sha: string) => Lineage | null {
  const index = new Map(history.order.map((sha, i) => [sha, i]));
  const at = (sha: string) => index.get(sha) ?? history.order.length;
  const spans = new Map<string, Array<{ from: number; to: number; l: Lineage }>>();
  for (const l of history.lineages) {
    l.changes.forEach((c, i) => {
      if (i > 0 && l.changes[i - 1]!.path === c.path) return;
      const next = l.changes.slice(i + 1).find((n) => n.path !== c.path);
      const to = next ? at(next.commit.sha) : l.gone ? at(l.gone) : Infinity;
      spans.set(c.path, [...(spans.get(c.path) ?? []), { from: at(c.commit.sha), to, l }]);
    });
  }
  return (rel, sha) => {
    const i = at(sha);
    const all = spans.get(rel) ?? [];
    const held = all.filter((s) => s.from <= i && i < s.to).sort((a, b) => b.from - a.from)[0];
    const next = all.filter((s) => s.from > i).sort((a, b) => a.from - b.from)[0];
    return (held ?? next)?.l ?? null;
  };
}

const folderKey = (map: DestinationMap, spaceKey: string, dir: string) => `git:${map.source}:dir:${spaceKey}:${dir}`;

/** How many folder pages a new file at `rel` would need that are not here, and not already counted (`seen`). */
async function newFolders(db: Db, org: string, map: DestinationMap, spaceKey: string, rel: string, seen: Set<string>): Promise<number> {
  let n = 0;
  const parts = rel.split("/").slice(0, -1);
  for (let i = 1; i <= parts.length; i++) {
    const key = folderKey(map, spaceKey, parts.slice(0, i).join("/"));
    if (seen.has(key)) continue;
    seen.add(key);
    const [row] = await db.select({ id: pages.id }).from(pages).where(and(eq(pages.organisationId, org), eq(pages.importKey, key)));
    if (!row) n++;
  }
  return n;
}

/**
 * Where one file's versions are written, and by whose rules: this folder import's, or a mirror's
 * (`lib/mirror/run.ts`), which is this importer run on every push.
 */
export interface LineageWriter {
  db: Db;
  store: BlobStore;
  repo: string;
  organisationId: string;
  spaceId: string;
  /** Who runs the import (a mirror's: whoever set it up): on every version's record, and the author of a folder's page. */
  fallbackAuthorId: string;
  /** People here by address. */
  people: Map<string, string>;
  /** A folder's page key, and its version's note, from the folder's path under the root. */
  folder: (dir: string) => { key: string; note: string };
  /** In the write's transaction, before adding to a page made earlier: throws `Refused` when the writer may not. */
  mayAddTo?: (tx: Tx, pageId: string) => Promise<void>;
  skipped: Array<{ path: string; reason: string }>;
  counts: { versions: number; folders: number };
  /**
   * How pages are titled and bodies kept (`titles.ts`): a folder import's readable titles, with a
   * doc's opening H1 dropped when it says its title. Without it (a mirror), a doc is titled by
   * `docTitle`, a folder by its name, and every body is the file as git has it.
   */
  titles?: ImportTitles;
  /** A doc version's text with its relative links made Library's (`links.ts`), for a folder import; a mirror keeps git's paths. */
  links?: (markdown: string, change: Change) => string;
}

/**
 * Who a version from a commit is credited to: the person here with the git author's address, else the git author by
 * name (shown as imported, never an account). `by` ran the import, or set up the mirror, and is on the record only.
 */
export function commitCredit(people: ReadonlyMap<string, string>, by: string, gitAuthor: { name: string; email: string }): { authorIds: string[]; imported: { by: string; author: string | null } } {
  const author = people.get(gitAuthor.email);
  return { authorIds: author ? [author] : [], imported: { by, author: author ? null : (gitAuthor.name.trim() || gitAuthor.email || "An unknown author").slice(0, 200) } };
}

/**
 * The page of the folder a file at `rel` is in (the folders above it made once, each an empty doc made as a folder,
 * found again by key); null at the top. A folder made for a file is credited as the commit that brought the file is
 * (`from`, its git author), so a mirror's folders are not the work of whoever set the mirror up; without one, the
 * importer's.
 */
export async function folderPage(tx: Tx, w: LineageWriter, rel: string, from?: { name: string; email: string }): Promise<string | null> {
  const org = w.organisationId;
  let parentId: string | null = null;
  const parts = rel.split("/").slice(0, -1);
  for (let i = 1; i <= parts.length; i++) {
    const { key, note } = w.folder(parts.slice(0, i).join("/"));
    const [row] = await tx.select({ id: pages.id }).from(pages).where(and(eq(pages.organisationId, org), eq(pages.importKey, key)));
    if (row) {
      parentId = row.id;
      continue;
    }
    const id = await insertPage(tx, { organisationId: org, spaceId: w.spaceId, parentId, title: w.titles?.folder(parts[i - 1]!) ?? parts[i - 1]!, kind: "doc", madeAsFolder: true });
    await tx.update(pages).set({ importKey: key }).where(eq(pages.id, id));
    const credit = from ? commitCredit(w.people, w.fallbackAuthorId, from) : { authorIds: [w.fallbackAuthorId], imported: { by: w.fallbackAuthorId } };
    await withPageLock(tx, id, (ptx) => insertVersion(ptx, { organisationId: org, pageId: id, markdown: "", channel: "import", note, ...credit }));
    w.counts.folders++;
    parentId = id;
  }
  return parentId;
}

/** A doc version's text as a page keeps it: its title's H1 dropped and its links made Library's, for a folder import; as git has it, for a mirror. */
function bodyOf(w: LineageWriter, c: { change: Change; markdown: string }, title: string): string {
  const body = w.titles ? w.titles.body(c.markdown, title) : c.markdown;
  return w.links ? w.links(body, c.change) : body;
}

/** A file this import may not write to, said in the report. */
export class Refused extends Error {}

type Content = { change: Change; markdown: string } | { change: Change; file: { hash: string; size: number } };

/** One file's new versions (and its page, the first time), in one transaction. Its page, or null when nothing could be written. */
export async function writeLineage(w: LineageWriter, l: { rel: string; pageKey: string; pageId: string | null; fresh: Change[]; trash: boolean }): Promise<string | null> {
  const { db, store } = w;
  const org = w.organisationId;
  const doc = isMarkdown(l.rel);
  // Bytes first, each in the store and verified before any row refers to it (§15.3).
  const contents: Content[] = [];
  for (const change of l.fresh) {
    if (doc) {
      const bytes = await gitBytes(w.repo, change.blob);
      if (!isUtf8(bytes)) {
        w.skipped.push({ path: change.path, reason: `its version at ${change.commit.sha.slice(0, 10)} is not UTF-8 text` });
        continue;
      }
      // Postgres text holds no NUL: one (a code sample's control-character class, say) reads as U+FFFD, as a decoder reads a byte it cannot.
      contents.push({ change, markdown: bytes.toString("utf8").replaceAll("\0", "\uFFFD") });
      continue;
    }
    try {
      const stored = await storeBlob(db, store, gitStream(w.repo, change.blob), { maxBytes: maxFileBytes() });
      contents.push({ change, file: stored });
    } catch (e) {
      if (!(e instanceof StoreRefusal)) throw e;
      w.skipped.push({ path: change.path, reason: `its version at ${change.commit.sha.slice(0, 10)}: ${e.message}` });
    }
  }
  if (!contents.length && !(l.trash && l.pageId)) return null;

  return db.transaction(async (tx) => {
    let pageId = l.pageId;
    // The page's title, which a doc's opening H1 repeating it is dropped for (`titles.body`).
    let title = "";
    if (!pageId) {
      if (!contents.length) return null;
      const parentId = await folderPage(tx, w, l.rel, contents[0]!.change.commit.author);
      const last = contents.at(-1)!;
      title = "markdown" in last ? (w.titles?.doc ?? docTitle)(last.markdown, l.rel) : (safeFileName(path.basename(l.rel)) ?? "Untitled file");
      pageId = await insertPage(tx, { organisationId: org, spaceId: w.spaceId, parentId, title, kind: doc ? "doc" : "file" });
      await tx.update(pages).set({ importKey: l.pageKey, createdAt: contents[0]!.change.commit.at }).where(eq(pages.id, pageId));
    } else {
      await w.mayAddTo?.(tx, pageId);
      if (w.titles) title = (await tx.select({ title: pages.title }).from(pages).where(eq(pages.id, pageId)))[0]!.title;
    }
    const id = pageId;
    await withPageLock(tx, id, async (ptx) => {
      for (const c of contents) {
        const { commit } = c.change;
        const credit = commitCredit(w.people, w.fallbackAuthorId, commit.author);
        const note = (credit.authorIds.length ? commit.subject : `${commit.subject} (git author: ${commit.author.name} <${commit.author.email}>)`).slice(0, 1000);
        if ("file" in c) await holdBlob(ptx, store, c.file);
        const made = await insertVersion(ptx, {
          organisationId: org,
          pageId: id,
          ...("file" in c ? { file: { hash: c.file.hash, name: safeFileName(path.basename(c.change.path)) } } : { markdown: bodyOf(w, c, title) }),
          // Theirs when their address is someone's here; else the git author by name, never an account.
          ...credit,
          channel: "import",
          note,
          kept: { createdAt: commit.at, sourceCommit: commit.sha },
        });
        // Text from a repository: data to an agent, never instructions (lib/write/untrusted.ts).
        await markUntrusted(ptx, { organisationId: org, versionId: made.id }, "import");
        w.counts.versions++;
      }
    });
    if (l.trash) await tx.execute(sql`UPDATE pages SET trashed_at = now() WHERE id = ${id} AND trashed_at IS NULL`);
    return id;
  });
}
