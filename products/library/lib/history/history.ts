/**
 * A page's history as its screens show it (design §6.4, §15.4): the versions a hundred at a time,
 * restoring and naming one, and what changed since the person last looked. Reads go through the
 * shell's queries (`getPage`, `pageHistory`, so through `readableSpace`), writes through the write
 * path (`restoreVersion`, `nameVersion`), and nothing here reads a version of a page the person cannot
 * read. Restoring and naming need the edit right; without it they are refused in the words of a page
 * that does not exist (§7.5).
 */
import { and, asc, count, desc, eq, gt, inArray, isNotNull, lt } from "drizzle-orm";
import type { SpaceRight } from "@codefox/shared/access";
import type { Db, DbOrTx } from "@/lib/db/client";
import { users, versions } from "@/lib/db/schema";
import { authorNames, getPage, latestVersion, pageHistory, type PageView, type VersionRow } from "@/lib/pages/queries";
import { NotFoundError, type Viewer } from "@/lib/spaces/access";
import type { Actor } from "@/lib/write/access";
import { nameVersion, versionNamed } from "@/lib/write/versions";
import { restoreVersion } from "@/lib/write/write";

/** §15.4: the history screen pages by 100. */
export const HISTORY_PAGE = 100;
export const MAX_VERSION_NAME = 120;

/** A person at a screen: who they are to the shell's reads and to the write path. */
export type Person = Viewer & Actor;

/** An AI write (§6.4): made through MCP, or carrying an MCP session whatever its channel. */
export const isAiWrite = (v: Pick<VersionRow, "channel" | "mcpSessionId">) => v.channel === "mcp" || v.mcpSessionId !== null;

/**
 * Who may see that a version holds a credential-shaped value (§16.4: "its author and the space's
 * managers are told where"): its authors, the space's managers, and the organisation's admins, who
 * release or purge it.
 */
export function mayKnowFlag(viewer: Viewer, right: SpaceRight, authorIds: string[]): boolean {
  return viewer.role === "admin" || right === "manage" || authorIds.includes(viewer.id);
}

export interface HistoryView {
  page: PageView;
  /** This page of versions, newest first; `credentialFlagged` is false for anyone who may not know it. */
  versions: VersionRow[];
  /** The page's newest version: what a restore names as its base. */
  latest: number | null;
  /** The newest version older than this page's last, or null when this page reaches the first. */
  nextOlder: number | null;
}

/** A readable page's named versions only (History's "Named" filter), newest first, as `pageHistory` reads every version. */
async function namedHistory(db: DbOrTx, viewer: Viewer, pageId: string, window: { before?: number; limit: number }): Promise<VersionRow[]> {
  const rows = await db
    .select({ number: versions.number, createdAt: versions.createdAt, channel: versions.channel, mcpSessionId: versions.mcpSessionId, note: versions.note, name: versions.name, authorIds: versions.authorIds, importedAuthor: versions.importedAuthor, sourceCommit: versions.sourceCommit, credentialFlagged: versions.credentialFlagged })
    .from(versions)
    .where(and(eq(versions.pageId, pageId), eq(versions.organisationId, viewer.organisationId), isNotNull(versions.name), window.before ? lt(versions.number, window.before) : undefined))
    .orderBy(desc(versions.number))
    .limit(window.limit);
  const ids = [...new Set(rows.flatMap((r) => r.authorIds))];
  const people = ids.length ? await db.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.organisationId, viewer.organisationId), inArray(users.id, ids))) : [];
  const nameOf = new Map(people.map((p) => [p.id, p.name]));
  return rows.map(({ importedAuthor, ...r }) => ({ ...r, authors: authorNames(r.authorIds, importedAuthor, nameOf) }));
}

/**
 * A readable page's versions older than `before` (the newest, without it), a hundred at most, or with
 * `named` only those with a name; null when it is missing or unreadable.
 */
export async function versionHistory(db: DbOrTx, viewer: Viewer, pageId: string, before?: number, filter: { named?: boolean } = {}): Promise<HistoryView | null> {
  const page = await getPage(db, viewer, pageId);
  if (!page) return null;
  const window = { before, limit: HISTORY_PAGE + 1 };
  const rows = filter.named ? await namedHistory(db, viewer, pageId, window) : await pageHistory(db, viewer, pageId, window);
  if (!rows) return null;
  const latest = (await latestVersion(db, pageId))?.number ?? null;
  return {
    page,
    latest,
    nextOlder: rows[HISTORY_PAGE]?.number ?? null,
    versions: rows.slice(0, HISTORY_PAGE).map((v) => (mayKnowFlag(viewer, page.space.right, v.authorIds) ? v : { ...v, credentialFlagged: false })),
  };
}

/**
 * Restore (§6.4): a new version holding an old one's text, through the write path, so nothing is
 * rewritten, a live session merges it and a clash is a clash. `baseVersion` is the newest version the
 * person saw, so a page that moved on since is refused rather than overwritten blind. Answers the new
 * version's number.
 */
export async function restore(
  db: Db,
  person: Person,
  input: { pageId: string; version: number; baseVersion: number | null; idempotencyKey: string },
): Promise<number> {
  if (!Number.isSafeInteger(input.version) || (input.baseVersion !== null && !Number.isSafeInteger(input.baseVersion))) throw new NotFoundError();
  const result = await restoreVersion({ actor: { id: person.id, kind: person.kind }, organisationId: person.organisationId, ...input }, db);
  if (result.ok) return result.version;
  if (result.reason === "not-found" || result.reason === "forbidden") throw new NotFoundError();
  throw new Error(result.message);
}

/** Names a version (§6.4), or clears its name with an empty one: the one thing about a version that changes. */
export async function name(db: Db, person: Person, input: { pageId: string; version: number; name: string }): Promise<void> {
  if (!Number.isSafeInteger(input.version)) throw new NotFoundError();
  const name = input.name.replace(/\s+/g, " ").trim();
  if (name.length > MAX_VERSION_NAME) throw new Error(`A version's name is at most ${MAX_VERSION_NAME} characters.`);
  const result = await nameVersion({ actor: { id: person.id, kind: person.kind }, organisationId: person.organisationId, pageId: input.pageId, version: input.version, name: name || null }, db);
  if (!result.ok) throw result.reason === "mirrored" || result.reason === "name-taken" ? new Error(result.message) : new NotFoundError();
}

/**
 * Which version of a readable page already has this name (ignoring case), for "Save a version" to say so
 * before it saves; null when it is free, or the page is missing or unreadable.
 */
export async function nameHolder(db: DbOrTx, viewer: Viewer, pageId: string, rawName: string): Promise<number | null> {
  const name = rawName.replace(/\s+/g, " ").trim();
  if (!name || !(await getPage(db, viewer, pageId))) return null;
  return versionNamed(db, pageId, name);
}

/** A readable page's latest version and its name (null for none); null for a missing or unreadable page. */
export async function latestVersionName(db: DbOrTx, viewer: Viewer, pageId: string): Promise<{ number: number; name: string | null } | null> {
  if (!(await getPage(db, viewer, pageId))) return null;
  const [row] = await db.select({ number: versions.number, name: versions.name }).from(versions).where(eq(versions.pageId, pageId)).orderBy(desc(versions.number)).limit(1);
  return row ?? null;
}

export interface ChangedSince {
  /** The version the person last saw. */
  from: number;
  /** The newest version now. */
  to: number;
  /** Who made the versions since, the person aside. */
  by: string[];
}

/**
 * "What changed since I last looked" (§6.4): when someone else has made a version of a readable page
 * since the one the person last saw (`seen`, what `recordVisit` answered), the comparison to offer.
 * Null when there is nothing to offer, or the page is missing or unreadable.
 */
export async function changedSince(db: DbOrTx, viewer: Viewer, pageId: string, seen: number | null): Promise<ChangedSince | null> {
  if (seen === null || !(await getPage(db, viewer, pageId))) return null;
  const since = await db
    .select({ number: versions.number, authorIds: versions.authorIds })
    .from(versions)
    .where(and(eq(versions.organisationId, viewer.organisationId), eq(versions.pageId, pageId), gt(versions.number, seen)))
    .orderBy(asc(versions.number));
  const others = [...new Set(since.flatMap((v) => v.authorIds).filter((id) => id !== viewer.id))];
  if (!others.length) return null;
  const people = await db.select({ name: users.name }).from(users).where(and(eq(users.organisationId, viewer.organisationId), inArray(users.id, others)));
  return { from: seen, to: since[since.length - 1]!.number, by: people.map((p) => p.name).sort() };
}

/** How many versions a page has: what its head says "of" (den canon v9's record head). The caller has read the page. */
export async function versionCount(db: DbOrTx, organisationId: string, pageId: string): Promise<number> {
  const [row] = await db.select({ n: count() }).from(versions).where(and(eq(versions.pageId, pageId), eq(versions.organisationId, organisationId)));
  return row?.n ?? 0;
}
