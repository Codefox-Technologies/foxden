/**
 * A mirror's run (§5.7): the git importer (`lib/import/git.ts`) run on every push.
 *
 * 1. **One run per mirror at a time,** in any number of processes: a session advisory lock on the
 *    mirror's key, on a connection reserved for the run. A second run finds it held and says so
 *    (`busy`); whoever holds it is fetching the same push, and the poll comes back in 30 s anyway.
 * 2. **Fetch** the followed branch into the mirror's own bare clone (`remote.ts`), kept between runs.
 * 3. **Only the commits since the last run** (`last_commit`), read by `readHistory` with the files
 *    already mirrored as the lineages they add to. With no last run, after a force push rewrote the
 *    history, or once what it follows changed, the whole history instead: the first run of a mirror
 *    brings each file with its full history (renames followed), and never a file deleted before then.
 * 4. **Each commit that changed a file is a version** with its author, time and commit id, through
 *    `writeLineage` (so `insertVersion`, the index and the credential flags apply). A deleted file goes
 *    to the trash; a renamed one keeps its page, which follows it to its new folder and title.
 * 5. **Idempotent.** Pages are found again by their file (`mirror_files`, as of the last commit) or
 *    by their import key, and a commit already on a page is never imported twice. `mirror_files` and
 *    `last_commit` move together in one transaction at the end, so a run that dies half way is run
 *    again from the same commit and finds what it already wrote.
 * 6. **Links by path** (`[runbook](../ops/runbook.md)`) are resolved in that same transaction, once
 *    every file's place is known (`lib/links/paths.ts`).
 *
 * Nothing else writes a mirrored page: every other writer refuses one (`PageAccess.mirror`).
 */
import path from "node:path";
import type postgres from "postgres";
import { and, desc, eq, inArray, isNotNull, isNull, max, sql } from "drizzle-orm";
import { env } from "@/lib/config/env";
import { getDb, pgClient, type Db, type Tx } from "@/lib/db/client";
import { mirrorFiles, mirrors, pages, users, versions } from "@/lib/db/schema";
import { blobStore, type BlobStore } from "@/lib/files/store";
import { safeFileName } from "@/lib/files/upload";
import { docTitle, folderPage, readHistory, versionsOf, writeLineage, type Lineage, type LineageWriter } from "@/lib/import/git";
import { resolveMirrorLinks } from "@/lib/links/paths";
import { keyBetween } from "@/lib/pages/order";
import { cleanTitle, lockSpace } from "@/lib/pages/write";
import { requireOpenSpace, SpaceClosedError } from "@/lib/write/access";
import { mirrorBox } from "./config";
import { pathMatcher, pathspecOf } from "./paths";
import { fetchBranch, isAncestor } from "./remote";
import { repoLabel } from "./source";

/**
 * A mirror's advisory key: one bigint hashed from its space, as the collab rooms' are, so it never
 * meets the two-key locks (the tree's, the links') whatever its value.
 */
const mirrorKey = (spaceId: string) => `library-mirror:${spaceId}`;

export const mirrorDir = () => path.resolve(env().LIBRARY_MIRROR_DIR);

export interface MirrorCounts {
  /** Pages this run made, added versions to, or put in the trash. */
  files: number;
  versions: number;
  trashed: number;
  folders: number;
  skipped: Array<{ path: string; reason: string }>;
}

export type RunResult =
  | { ok: true; outcome: "up-to-date" | "mirrored"; head: string; since: string | null; counts: MirrorCounts }
  | { ok: false; reason: "busy" | "not-found" | "failed"; message: string };

export interface RunDeps {
  db?: Db;
  /** The pool a run reserves its lock's connection from. */
  sql?: ReturnType<typeof postgres>;
  store?: BlobStore;
  /** Where clones are kept (`LIBRARY_MIRROR_DIR`). */
  dir?: string;
}

const followed = (m: { repository: string; branch: string; paths: string[] }) => JSON.stringify([m.repository, m.branch, [...m.paths].sort()]);

export async function runMirror(spaceId: string, d: RunDeps = {}): Promise<RunResult> {
  const db = d.db ?? getDb();
  const conn = await (d.sql ?? pgClient()).reserve();
  try {
    const [lock] = await conn<{ held: boolean }[]>`SELECT pg_try_advisory_lock(hashtextextended(${mirrorKey(spaceId)}, 0)) AS held`;
    if (!lock?.held) return { ok: false, reason: "busy", message: "This mirror is running elsewhere." };
    try {
      return await mirrorOnce(db, spaceId, d);
    } catch (e) {
      // A failed query's own words, never the query: its parameters are the files' text.
      const cause = (e as { cause?: unknown }).cause;
      const message = (cause instanceof Error ? cause.message : e instanceof Error ? e.message : String(e)).slice(0, 1000);
      await db.update(mirrors).set({ lastRunAt: new Date(), lastError: message }).where(eq(mirrors.spaceId, spaceId));
      return { ok: false, reason: "failed", message };
    } finally {
      await conn`SELECT pg_advisory_unlock(hashtextextended(${mirrorKey(spaceId)}, 0))`;
    }
  } finally {
    conn.release();
  }
}

const byPath = (a: Lineage, b: Lineage) => (a.paths.at(-1)! < b.paths.at(-1)! ? -1 : 1);

async function mirrorOnce(db: Db, spaceId: string, d: RunDeps): Promise<RunResult> {
  const [m] = await db.select().from(mirrors).where(eq(mirrors.spaceId, spaceId));
  if (!m) return { ok: false, reason: "not-found", message: "This space mirrors nothing yet." };
  // A push that arrives for an archived or deleted space (0094) copies nothing: its mirror waits for the restore.
  try {
    await requireOpenSpace(db, { spaceId });
  } catch (err) {
    if (err instanceof SpaceClosedError) return { ok: false, reason: "not-found", message: err.message };
    throw err;
  }
  const root = d.dir ?? mirrorDir();
  const repo = path.join(root, `${spaceId}.git`);
  const remote = { repository: m.repository, credential: m.credential ? mirrorBox.decryptSecret(m.credential) : null };
  const head = await fetchBranch(remote, m.branch, repo, path.join(root, "known_hosts"));
  const counts: MirrorCounts = { files: 0, versions: 0, trashed: 0, folders: 0, skipped: [] };
  if (head === m.lastCommit) {
    await db.update(mirrors).set({ lastRunAt: new Date(), lastError: null }).where(eq(mirrors.spaceId, spaceId));
    return { ok: true, outcome: "up-to-date", head, since: head, counts };
  }

  const since = m.lastCommit && (await isAncestor(repo, m.lastCommit, head)) ? m.lastCommit : null;
  const history = await readHistory(repo, head, "", { pathspec: pathspecOf(m.paths), match: pathMatcher(m.paths), since });
  counts.skipped.push(...history.skipped);
  const org = m.organisationId;
  const keyOf = (k: string) => `git:mirror:${spaceId}:${k}`;
  const before = await db.select({ path: mirrorFiles.path, pageId: mirrorFiles.pageId }).from(mirrorFiles).where(eq(mirrorFiles.spaceId, spaceId));
  const known = new Map(since ? before.map((r) => [r.path, r.pageId]) : []);
  const people = new Map((await db.select({ id: users.id, email: users.email }).from(users).where(and(eq(users.organisationId, org), eq(users.kind, "person")))).map((u) => [u.email, u.id]));
  const writer: LineageWriter = {
    db,
    store: d.store ?? blobStore(),
    repo,
    organisationId: org,
    spaceId,
    fallbackAuthorId: m.createdBy,
    people,
    folder: (dir) => ({ key: keyOf(`dir:${dir}`), note: `The folder ${dir} in ${repoLabel(m.repository)}` }),
    skipped: counts.skipped,
    counts,
  };

  /** Each file at the head, and its page: `mirror_files` once the run is done. */
  const files = new Map<string, string>();
  for (const l of [...history.lineages].sort(byPath)) {
    const rel = l.paths.at(-1)!;
    const knownId = l.from ? known.get(l.from.path) : undefined;
    // A file untouched since the last run: its page is as it was.
    if (knownId && !l.changes.length && !l.deleted) {
      files.set(rel, knownId);
      continue;
    }
    const [page] = await db
      .select({ id: pages.id, trashedAt: pages.trashedAt })
      .from(pages)
      .where(and(eq(pages.organisationId, org), knownId ? eq(pages.id, knownId) : eq(pages.importKey, keyOf(l.key))));
    // Never here, and gone now: a file deleted before the mirror began, or added and deleted between two runs.
    if (!page && l.deleted) continue;
    const done = page
      ? new Set((await db.select({ c: versions.sourceCommit }).from(versions).where(and(eq(versions.pageId, page.id), isNotNull(versions.sourceCommit)))).map((r) => r.c!))
      : new Set<string>();
    const fresh = versionsOf(l).filter((c) => !done.has(c.commit.sha));
    const trash = l.deleted && !!page && !page.trashedAt;
    let pageId = page?.id ?? null;
    if (fresh.length || trash) {
      const written = await writeLineage(writer, { rel, pageKey: keyOf(l.key), pageId, fresh, trash });
      if (written) {
        counts.files++;
        counts.trashed += Number(trash);
      }
      pageId = written ?? pageId;
    }
    if (!pageId || l.deleted) continue;
    files.set(rel, pageId);
    if (page && (l.changes.length || page.trashedAt)) await place(writer, pageId, rel, l.changes.at(-1)?.commit.author);
  }

  await db.transaction(async (tx) => {
    const [now] = await tx.select().from(mirrors).where(eq(mirrors.spaceId, spaceId)).for("update");
    if (!now) return;
    // Files that left what the mirror follows (it was changed, and this run read everything again).
    const kept = new Set(files.values());
    const left = before.filter((r) => !kept.has(r.pageId)).map((r) => r.pageId);
    if (left.length) {
      const gone = await tx.update(pages).set({ trashedAt: sql`now()` }).where(and(inArray(pages.id, left), isNull(pages.trashedAt))).returning({ id: pages.id });
      counts.trashed += gone.length;
    }
    await tx.delete(mirrorFiles).where(eq(mirrorFiles.spaceId, spaceId));
    if (files.size) await tx.insert(mirrorFiles).values([...files].map(([p, pageId]) => ({ organisationId: org, spaceId, path: p, pageId })));
    await tidyFolders(tx, spaceId, keyOf("dir:"));
    // Links between the files by path, now that every file's place is known (lib/links/paths.ts).
    await resolveMirrorLinks(tx, spaceId);
    // Changed while this ran: the next run reads it all again under the new settings.
    const unchanged = followed(now) === followed(m);
    await tx.update(mirrors).set({ lastRunAt: new Date(), lastError: null, ...(unchanged ? { lastCommit: head } : {}) }).where(eq(mirrors.spaceId, spaceId));
  });
  return { ok: true, outcome: "mirrored", head, since, counts };
}

/** An existing page whose file moved or changed: back from the trash if it was there, under its folder, titled as its file now is. */
async function place(w: LineageWriter, pageId: string, rel: string, from?: { name: string; email: string }): Promise<void> {
  await w.db.transaction(async (tx) => {
    await lockSpace(tx, w.spaceId);
    const parentId = await folderPage(tx, w, rel, from);
    const [page] = await tx.select({ title: pages.title, parentId: pages.parentId, kind: pages.kind, trashedAt: pages.trashedAt }).from(pages).where(eq(pages.id, pageId));
    const [latest] = await tx.select({ markdown: versions.markdown }).from(versions).where(eq(versions.pageId, pageId)).orderBy(desc(versions.number)).limit(1);
    const title = cleanTitle(page!.kind === "doc" ? docTitle(latest?.markdown ?? "", rel) : (safeFileName(path.basename(rel)) ?? page!.title));
    const set: Partial<typeof pages.$inferInsert> = {};
    if (page!.trashedAt) set.trashedAt = null;
    if (title !== page!.title) {
      set.title = title;
      // The old title stays an alias, so links written to it still resolve (§7.3), as a rename keeps it.
      set.aliases = sql`CASE WHEN ${page!.title} = ANY(${pages.aliases}) THEN array_remove(${pages.aliases}, ${title}) ELSE array_append(array_remove(${pages.aliases}, ${title}), ${page!.title}) END` as unknown as string[];
    }
    if (parentId !== page!.parentId) {
      const [last] = await tx.select({ key: max(pages.sortKey) }).from(pages).where(and(eq(pages.spaceId, w.spaceId), parentId ? eq(pages.parentId, parentId) : isNull(pages.parentId)));
      Object.assign(set, { parentId, sortKey: keyBetween(last?.key ?? null, null) });
    }
    if (Object.keys(set).length) await tx.update(pages).set(set).where(eq(pages.id, pageId));
  });
}

/** A folder's page shows while a file is under it: back from the trash when one arrives, to the trash when the last goes. */
async function tidyFolders(tx: Tx, spaceId: string, folderPrefix: string): Promise<void> {
  await tx.execute(sql`
    WITH RECURSIVE keep AS (
      SELECT parent_id AS id FROM pages
       WHERE space_id = ${spaceId} AND trashed_at IS NULL AND parent_id IS NOT NULL AND NOT starts_with(import_key, ${folderPrefix})
      UNION
      SELECT p.parent_id FROM pages p JOIN keep ON p.id = keep.id WHERE p.parent_id IS NOT NULL
    )
    UPDATE pages SET trashed_at = CASE WHEN id IN (SELECT id FROM keep) THEN NULL ELSE now() END
     WHERE space_id = ${spaceId} AND starts_with(import_key, ${folderPrefix})
       AND (trashed_at IS NULL) <> (id IN (SELECT id FROM keep))`);
}

export interface MirrorPlan {
  head: string;
  commits: number;
  docs: number;
  files: number;
  versions: number;
  folders: number;
  /** Files deleted before the mirror would begin: never brought in. */
  deletedBefore: number;
  skipped: Array<{ path: string; reason: string }>;
}

/** What a first run would bring from a repository, read from git alone: a dry run, writing nothing. */
export async function planMirror(repo: string, branch: string, globs: string[]): Promise<MirrorPlan> {
  const history = await readHistory(repo, branch, "", { pathspec: pathspecOf(globs), match: pathMatcher(globs) });
  const live = history.lineages.filter((l) => !l.deleted);
  const folders = new Set(live.flatMap((l) => l.paths.at(-1)!.split("/").slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join("/"))));
  const docs = live.filter((l) => /\.(md|markdown)$/i.test(l.paths.at(-1)!)).length;
  return {
    head: history.head,
    commits: history.commits,
    docs,
    files: live.length - docs,
    versions: live.reduce((n, l) => n + versionsOf(l).length, 0),
    folders: folders.size,
    deletedBefore: history.lineages.length - live.length,
    skipped: history.skipped,
  };
}
