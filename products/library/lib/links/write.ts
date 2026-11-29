/**
 * The links table, rewritten from a page's new version (design §7.3), inside that version's
 * transaction and under its page lock, so only the latest version's links are live and a rolled back
 * write leaves the index as it was.
 *
 * A link resolves within the space it names (its page's own for `[[Page]]`, the named one for
 * `[[space-slug:Page]]`), by title and then by alias, case-insensitively, to a page not in the trash
 * (the oldest, when two share a title, a rendition after every page that is not one: a doc's PDF or Word copy
 * titled like it is never the page its title names, H8). One that names nothing is kept by its title; the page made,
 * renamed or restored later with that title claims it (the trigger on `pages`, 0006). A prefix that
 * names no space (`fennec:`, another product's record, §7.6) has no space and never resolves here.
 *
 * A link to a record in another product by id (`[[fennec:deal/dl_…|Apex Rigging]]`, phase 4) is a record, never a
 * page, whatever spaces exist: it has no space and no page, and its app, type and id are kept in their own columns
 * (0039) for the graph and `related`. Nothing here asks the product anything: the write path never waits on another
 * product, and whether a reader may see the record is decided when it is read (lib/suite).
 *
 * Both sides take the target space's links lock first, so a link written while its page appears is
 * resolved by one or the other: a version shares it (saves in one space never wait for each other),
 * and a page made, renamed or restored holds it alone, briefly. Lock order: the page lock, then
 * links locks in ascending space id, then link rows. Nothing that holds a links lock takes a page lock.
 *
 * A link to another file by its path (`[runbook](../ops/runbook.md)`) is kept only in a mirrored
 * space, with its path, and the mirror resolves it at the end of each run (`paths.ts`).
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { links as linksTable, pages, spaces } from "@/lib/db/schema";
import { spaceIdsBySlug } from "@/lib/spaces/slug";
import type { ParsedLink } from "./parse";

/** The advisory lock's first key; the second is `hashtext(space_id)`. 0006's trigger takes it exclusively. */
export const LINKS_LOCK = 874_233_911;

/** The links locks of the spaces a version's links name, shared, until its transaction ends. */
export async function lockLinks(tx: Tx, spaceIds: string[]): Promise<void> {
  for (const id of [...new Set(spaceIds)].sort()) await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(${LINKS_LOCK}, hashtext(${id}))`);
}

interface From {
  organisationId: string;
  pageId: string;
  version: number;
}

export async function writeLinks(tx: Tx, from: From, parsed: ParsedLink[]): Promise<void> {
  const org = from.organisationId;
  const drop = () => tx.delete(linksTable).where(eq(linksTable.fromPageId, from.pageId));
  const [own] = parsed.length
    ? await tx.select({ spaceId: pages.spaceId, kind: spaces.kind }).from(pages).innerJoin(spaces, eq(spaces.id, pages.spaceId)).where(eq(pages.id, from.pageId))
    : [];
  const links = own?.kind === "mirrored" ? parsed : parsed.filter((l) => l.path === null);
  if (!links.length) {
    await drop();
    return;
  }

  const slugs = [...new Set(links.flatMap((l) => (l.space ? [l.space] : [])))];
  const ids = [...new Set(links.flatMap((l) => (l.pageId ? [l.pageId] : [])))];
  const spaceOf = await spaceIdsBySlug(tx, org, slugs);
  const byId = new Map(
    ids.length
      ? (await tx.select({ id: pages.id, spaceId: pages.spaceId }).from(pages).where(and(eq(pages.organisationId, org), inArray(pages.id, ids)))).map((p) => [p.id, p.spaceId])
      : [],
  );

  const named = links.map((l) => ({
    link: l,
    spaceId: l.record ? null : l.pageId ? (byId.get(l.pageId) ?? null) : l.space ? (spaceOf.get(l.space) ?? null) : own!.spaceId,
  }));
  const titled = named.filter((n) => n.link.title !== null && n.spaceId !== null);
  // The locks before any link row: 0006's trigger holds a space's lock and then claims link rows, so a
  // row taken here first (by the delete) and the lock after could deadlock with it. A row whose space
  // is not locked here is never waited on after, so it cannot.
  await lockLinks(tx, titled.map((n) => n.spaceId!));
  const since = await carriedSince(tx, from);
  await drop();
  const resolved = await resolveTitles(tx, org, titled.map((n) => ({ spaceId: n.spaceId!, title: n.link.title! })));

  await tx.insert(linksTable).values(
    named.map(({ link, spaceId }) => {
      const toPageId = link.pageId ? (byId.has(link.pageId) ? link.pageId : null) : spaceId && link.title !== null ? (resolved.get(key(spaceId, link.title)) ?? null) : null;
      return {
        organisationId: org,
        fromPageId: from.pageId,
        ordinal: link.ordinal,
        fromVersion: from.version,
        target: link.target,
        toPageId,
        linkType: link.type,
        context: link.context,
        heading: link.heading,
        targetSpaceId: spaceId,
        targetTitle: link.title,
        targetAnchor: link.anchor,
        targetPath: link.path,
        since: since.of(link, toPageId),
        targetApp: link.record?.app ?? null,
        targetRecordType: link.record?.type ?? null,
        targetRecordId: link.record?.id ?? null,
      };
    }),
  );
}

/**
 * When each of the page's links first appeared (0018's `since`), for its new version: a link the
 * page already had keeps its time, found by the page it resolves to and its type (so a rename's
 * rewrite of `[[Old]]` to `[[New]]` keeps it) or by its target as written and its type; a new one
 * takes the version's own time, which an importer sets to its commit's.
 */
async function carriedSince(tx: Tx, from: From): Promise<{ of: (link: ParsedLink, toPageId: string | null) => Date }> {
  const rows = (await tx.execute(sql`
    SELECT lower(target) AS target, to_page_id, link_type, since FROM links WHERE from_page_id = ${from.pageId}`)) as unknown as Array<{
    target: string;
    to_page_id: string | null;
    link_type: string | null;
    since: Date | string;
  }>;
  const [version] = (await tx.execute(sql`
    SELECT created_at FROM versions WHERE page_id = ${from.pageId} AND number = ${from.version}`)) as unknown as Array<{ created_at: Date | string }>;
  const now = new Date(version?.created_at ?? Date.now());
  const held = new Map<string, Date>();
  const keep = (k: string, at: Date) => {
    const was = held.get(k);
    if (!was || at < was) held.set(k, at);
  };
  for (const r of rows) {
    const at = new Date(r.since);
    keep(`t:${r.link_type ?? ""}\n${r.target}`, at);
    if (r.to_page_id) keep(`p:${r.link_type ?? ""}\n${r.to_page_id}`, at);
  }
  return {
    of: (link, toPageId) => {
      const byTarget = held.get(`t:${link.type ?? ""}\n${link.target.toLowerCase()}`);
      const byPage = toPageId ? held.get(`p:${link.type ?? ""}\n${toPageId}`) : undefined;
      const earliest = [byTarget, byPage].filter((d): d is Date => !!d).sort((a, b) => +a - +b)[0];
      return earliest && earliest < now ? earliest : now;
    },
  };
}

/** How `resolveTitles` keys its answer. */
export const key = (spaceId: string, title: string) => `${spaceId}\n${title.toLowerCase()}`;

/** Each (space, title) to the page it names: a live page's title first, then an alias, the oldest page first, a rendition last. */
export async function resolveTitles(tx: DbOrTx, organisationId: string, wanted: Array<{ spaceId: string; title: string }>): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  if (!wanted.length) return found;
  const spaceIds = [...new Set(wanted.map((w) => w.spaceId))];
  const titles = [...new Set(wanted.map((w) => w.title.toLowerCase()))];
  const rows = (await tx.execute(sql`
    SELECT id, space_id, lower(title) AS title, library_lower_all(aliases) AS aliases
      FROM pages
     WHERE organisation_id = ${organisationId} AND space_id = ANY(${sql.param(spaceIds)}::text[]) AND trashed_at IS NULL
       AND (lower(title) = ANY(${sql.param(titles)}::text[]) OR (aliases <> '{}' AND library_lower_all(aliases) && ${sql.param(titles)}::text[]))
     ORDER BY rendition_of IS NOT NULL, created_at, id`)) as unknown as Array<{ id: string; space_id: string; title: string; aliases: string[] }>;
  for (const pass of ["title", "alias"] as const) {
    for (const r of rows) {
      const names = pass === "title" ? [r.title] : r.aliases;
      for (const n of names) if (!found.has(key(r.space_id, n))) found.set(key(r.space_id, n), r.id);
    }
  }
  return found;
}

/**
 * The links in an importer's pages (those whose import key starts `importKeyPrefix`) pointed again at
 * the page their title names now, by the rule a version's links are resolved by: the oldest live page
 * with the title, then an alias (`resolveTitles`). An import needs it at the end of a run. Its pages
 * arrive together, each as old as its first commit or file, so the page a link names can be made
 * after another with its title (the folder page made for a folder's README, say), and 0006's trigger
 * lets the first to appear claim a waiting link. Answers how many links changed.
 */
export async function resolveImportedLinks(tx: Tx, organisationId: string, importKeyPrefix: string): Promise<number> {
  const rows = (await tx.execute(sql`
    SELECT l.from_page_id, l.ordinal, l.target_space_id, l.target_title, l.to_page_id
      FROM links l JOIN pages p ON p.id = l.from_page_id
     WHERE l.organisation_id = ${organisationId} AND starts_with(p.import_key, ${importKeyPrefix})
       AND l.target_title IS NOT NULL AND l.target_space_id IS NOT NULL`)) as unknown as Array<{ from_page_id: string; ordinal: number; target_space_id: string; target_title: string; to_page_id: string | null }>;
  if (!rows.length) return 0;
  await lockLinks(tx, rows.map((r) => r.target_space_id));
  const resolved = await resolveTitles(tx, organisationId, rows.map((r) => ({ spaceId: r.target_space_id, title: r.target_title })));
  const changed = rows.flatMap((r) => {
    const to = resolved.get(key(r.target_space_id, r.target_title)) ?? null;
    return to === r.to_page_id ? [] : [{ from: r.from_page_id, ordinal: r.ordinal, to }];
  });
  if (!changed.length) return 0;
  await tx.execute(sql`
    UPDATE links l SET to_page_id = c.to_page_id
      FROM unnest(${sql.param(changed.map((c) => c.from))}::text[], ${sql.param(changed.map((c) => c.ordinal))}::int[], ${sql.param(changed.map((c) => c.to))}::text[])
           AS c(from_page_id, ordinal, to_page_id)
     WHERE l.from_page_id = c.from_page_id AND l.ordinal = c.ordinal`);
  return changed.length;
}
