/**
 * Show authors: who last wrote each block of a doc as it reads now (the page's latest version), found by
 * walking its versions oldest to newest with History's own block comparison (`blocksIn`, `diffBlocks` in
 * ./diff.ts). A block the same as in the version before keeps its version; one added or changed belongs to
 * the new version; one removed is dropped. Only the last `MAX_AUTHOR_VERSIONS` versions are walked, and a
 * version over `MAX_DIFF_BYTES` ends the walk there: blocks from before it are `version: null` ("written
 * before version `from`").
 *
 * It shows nothing a reader of the page cannot already see on History: who wrote each version, and when.
 */
import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { machineWord } from "@/components/history/provenance";
import { sessionsOfVersions } from "@/lib/ai-sessions/segment";
import { clientName } from "@/lib/ai-sessions/register";
import { togetherSettings } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { aiSessions, users, versions } from "@/lib/db/schema";
import { markdownToDoc } from "@/lib/doc/codec";
import { MAX_DIFF_BYTES } from "@/lib/mcp/diff";
import { authorNames, getPage } from "@/lib/pages/queries";
import type { Viewer } from "@/lib/spaces/access";
import { blocksIn, diffBlocks } from "./diff";

/** How many versions, newest first, the walk reads at most. */
export const MAX_AUTHOR_VERSIONS = 200;

/** A version that wrote at least one block of the page as it reads now. */
export interface AuthoredVersion {
  number: number;
  /** ISO time the version was saved. */
  createdAt: string;
  /** Its authors as History names them (`authorNames`): each person by name, an imported git author marked as such. */
  authors: string[];
  /**
   * Each of `authors` as a face, in the same order: a stable id for the person's colour (a Library person's user id,
   * an imported git author's `imported:` and their name) and Admin's photo, asked for by the page (`photoOf`) and
   * null otherwise.
   */
  faces: AuthorFace[];
  /** History's machine word for it (`machineWord`): "Written by Claude", "From git", "Copied in", "Folder sync"; null for a person's own edit. */
  machine: string | null;
  /** The version's channel, so a reader can say "Restored by …" for a restore. */
  channel: string;
}

/** One author of a version as a face: whose it is, and their photo if any. */
export interface AuthorFace {
  id: string;
  image: string | null;
}

/** One leaf block of the latest version, in reading order (the order `blocksIn(markdownToDoc(markdown))` gives). */
export interface AuthoredBlock {
  /** The version that last wrote it, or null when it was written before `from`. */
  version: number | null;
  /** The block's text, at most `BLOCK_TEXT_CHARS` characters, so an agent can say which block it means. */
  text: string;
}

export const BLOCK_TEXT_CHARS = 120;

export type PageAuthors =
  | {
      kind: "ok";
      pageId: string;
      /** The latest version: the blocks are this version's. */
      version: number;
      /** The oldest version the walk read. */
      from: number;
      /** True when older versions exist that were not read (the limit, or a version too large to compare). */
      truncated: boolean;
      blocks: AuthoredBlock[];
      /** Every version some block names, newest first. */
      versions: AuthoredVersion[];
    }
  | { kind: "unavailable"; pageId: string; reason: "not-a-doc" | "too-large" | "no-versions" };

/**
 * One version as the walk reads it. `markdown` is null for a version with no text (a purged one), which the
 * walk skips; `tooLarge` marks one over `MAX_DIFF_BYTES` whose text was not read (the walk ends there).
 */
export interface AuthorSource {
  number: number;
  markdown: string | null;
  tooLarge?: boolean;
}

/** What the walk finds: the latest version's blocks, each with the version that last wrote it. */
export type Attribution =
  | { kind: "ok"; version: number; from: number; truncated: boolean; blocks: AuthoredBlock[] }
  | { kind: "too-large" }
  | { kind: "no-versions" };

/** Over the cap, in UTF-8 bytes, as the database's `octet_length` counts them (a UTF-16 unit is at most 3 bytes). */
function overCap(source: AuthorSource): boolean {
  if (source.tooLarge) return true;
  const md = source.markdown;
  if (md === null || md.length * 3 <= MAX_DIFF_BYTES) return false;
  return new TextEncoder().encode(md).length > MAX_DIFF_BYTES;
}

/**
 * The walk, pure: `sources` in any order, the newest `MAX_AUTHOR_VERSIONS` read oldest to newest. The first
 * version read owns every block it has, unless older versions exist that were not read (more than the limit,
 * or one too large ends the walk), when those blocks are `version: null`. Each later version's blocks are
 * compared with the one before by `diffBlocks`: same keeps its version, added or changed takes the new one,
 * removed is dropped (so a block moved elsewhere in the doc, which the comparison sees as removed and added,
 * takes the version that moved it). A version with no text is skipped.
 */
export function attributeBlocks(sources: AuthorSource[]): Attribution {
  const sorted = [...sources].sort((a, b) => a.number - b.number);
  const read = sorted.slice(-MAX_AUTHOR_VERSIONS);
  let truncated = read.length < sorted.length;
  const usable = read.filter((s) => s.markdown !== null || s.tooLarge);
  const latest = usable[usable.length - 1];
  if (!latest) return { kind: "no-versions" };
  if (overCap(latest)) return { kind: "too-large" };
  let start = usable.length - 1;
  while (start > 0 && !overCap(usable[start - 1]!)) start--;
  if (start > 0) truncated = true;
  const walk = usable.slice(start) as Array<AuthorSource & { markdown: string }>;

  let doc = markdownToDoc(walk[0]!.markdown);
  let owners: Array<number | null> = blocksIn(doc).map(() => (truncated ? null : walk[0]!.number));
  for (const next of walk.slice(1)) {
    const after = markdownToDoc(next.markdown);
    const now: Array<number | null> = [];
    let i = 0;
    for (const op of diffBlocks(doc, after)) {
      if (op.op === "same") now.push(owners[i++]!);
      else if (op.op === "changed") {
        i++;
        now.push(next.number);
      } else if (op.op === "removed") i++;
      else now.push(next.number);
    }
    doc = after;
    owners = now;
  }
  const blocks = blocksIn(doc).map((node, n) => ({ version: owners[n] ?? null, text: node.textContent.slice(0, BLOCK_TEXT_CHARS) }));
  return { kind: "ok", version: latest.number, from: walk[0]!.number, truncated, blocks };
}

/** Versions never change, so a page's attribution at a version (and its text's digest) is computed once: the newest `CACHE_SIZE` kept, oldest out first. */
const CACHE_SIZE = 200;
const cache = new Map<string, Attribution>();

function remember(key: string, value: Attribution): void {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
}

/**
 * Who wrote each block of a page the viewer can read. Null when the page is missing or the viewer cannot read
 * it (the caller answers 404, like every page route). Never returns another version's text: only the latest
 * version's own blocks, and each block's version number. A latest version flagged for holding a credential
 * (§16.4) sends its blocks with no text at all, whoever asks, since its text cannot reach an agent identity.
 */
export async function pageAuthors(
  db: DbOrTx,
  viewer: Viewer,
  pageId: string,
  /** Each person's photo by their address (Admin's people profile): the page's faces ask, an assistant's answer does not. */
  { photoOf }: { photoOf?: (email: string) => Promise<string | null> } = {},
): Promise<PageAuthors | null> {
  const page = await getPage(db, viewer, pageId);
  if (!page) return null;
  if (page.kind !== "doc") return { kind: "unavailable", pageId, reason: "not-a-doc" };
  const scope = and(eq(versions.organisationId, viewer.organisationId), eq(versions.pageId, pageId));
  // One more than the walk reads, so the walk knows older versions exist.
  const rows = await db
    .select({
      number: versions.number,
      createdAt: versions.createdAt,
      channel: versions.channel,
      mcpSessionId: versions.mcpSessionId,
      authorIds: versions.authorIds,
      importedAuthor: versions.importedAuthor,
      sourceCommit: versions.sourceCommit,
      credentialFlagged: versions.credentialFlagged,
      hasText: sql<boolean>`${versions.markdown} IS NOT NULL`,
      tooLarge: sql<boolean>`coalesce(octet_length(${versions.markdown}) > ${MAX_DIFF_BYTES}, false)`,
    })
    .from(versions)
    .where(scope)
    .orderBy(desc(versions.number))
    .limit(MAX_AUTHOR_VERSIONS + 1);
  const newest = rows.find((r) => r.hasText);
  if (!newest) return { kind: "unavailable", pageId, reason: "no-versions" };

  // Versions never change but for a purge (lib/write/purge.ts), which rewrites a version's text: the latest text's
  // digest is in the key, so the blocks' text never outlives a purge of the version it was read from.
  const [digest] = await db.select({ md5: sql<string | null>`md5(${versions.markdown})` }).from(versions).where(and(scope, eq(versions.number, newest.number)));
  const key = `${viewer.organisationId}:${pageId}:${newest.number}:${digest?.md5 ?? ""}`;
  let computed = cache.get(key);
  if (!computed) {
    // Only the text the walk reads: the versions after the newest one too large to compare.
    const stop = rows.slice(0, MAX_AUTHOR_VERSIONS).find((r) => r.tooLarge)?.number ?? 0;
    const texts = newest.tooLarge
      ? []
      : await db
          .select({ number: versions.number, markdown: versions.markdown })
          .from(versions)
          .where(and(scope, gt(versions.number, stop), inArray(versions.number, rows.map((r) => r.number))));
    const textOf = new Map(texts.map((t) => [t.number, t.markdown]));
    computed = attributeBlocks(rows.map((r) => ({ number: r.number, markdown: textOf.get(r.number) ?? null, tooLarge: r.tooLarge })));
    remember(key, computed);
  }
  const found = computed;
  if (found.kind !== "ok") return { kind: "unavailable", pageId, reason: found.kind };

  const named = new Set(found.blocks.flatMap((b) => (b.version === null ? [] : [b.version])));
  const wrote = rows.filter((r) => named.has(r.number));
  const ids = [...new Set(wrote.flatMap((r) => r.authorIds))];
  const people = ids.length ? await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(and(eq(users.organisationId, viewer.organisationId), inArray(users.id, ids))) : [];
  const nameOf = new Map(people.map((p) => [p.id, p.name]));
  const photos = new Map(photoOf ? await Promise.all(people.map(async (p) => [p.id, await photoOf(p.email).catch(() => null)] as const)) : []);
  const facesOf = (authorIds: string[], importedAuthor: string | null): AuthorFace[] => [
    ...authorIds.map((id) => ({ id, image: photos.get(id) ?? null })),
    ...(importedAuthor ? [{ id: `imported:${importedAuthor.trim().toLowerCase()}`, image: null }] : []),
  ];
  // An AI write is said by its session's client ("Written by Claude"), as History says it.
  const sessions = await sessionsOfVersions(db, viewer.organisationId, wrote, togetherSettings().aiSessionIdleMs);
  const sessionIds = [...new Set(sessions.values())];
  const clients = new Map(
    sessionIds.length
      ? (await db.select({ id: aiSessions.id, client: aiSessions.client }).from(aiSessions).where(and(eq(aiSessions.organisationId, viewer.organisationId), inArray(aiSessions.id, sessionIds)))).map((r) => [r.id, clientName(r.client)])
      : [],
  );
  const flagged = rows.find((r) => r.number === found.version)?.credentialFlagged ?? false;
  return {
    kind: "ok",
    pageId,
    version: found.version,
    from: found.from,
    truncated: found.truncated,
    blocks: flagged ? found.blocks.map((b) => ({ version: b.version, text: "" })) : found.blocks,
    versions: wrote.map((r) => ({
      number: r.number,
      createdAt: r.createdAt.toISOString(),
      authors: authorNames(r.authorIds, r.importedAuthor, nameOf),
      faces: facesOf(r.authorIds, r.importedAuthor),
      machine: machineWord(r, clients.get(sessions.get(r.number) ?? "")),
      channel: r.channel,
    })),
  };
}
