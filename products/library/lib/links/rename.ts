/**
 * A renamed page keeps its old title as an alias, so every link still resolves; this rewrites the links to
 * the new title, as versions on channel `rename`, in each page the renamer can edit. A link is rewritten
 * only where every reader of the linking page can read the renamed one: anywhere else the new title would
 * tell them it exists. With `ai` the rewrites are the AI's, in its session, and are never filed as
 * proposals: where its saves are proposals the links are left to the alias.
 * A page moved to another space leaves links by title naming nothing, so each is rewritten to name it
 * there, under the same narrowing (`rewriteLinksToMoved`).
 */
import { randomId } from "@codefox/shared/ids/index.ts";
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { links, pages, spaces, versions } from "@/lib/db/schema";
import { readableSpace, type Viewer } from "@/lib/spaces/access";
import type { Actor } from "@/lib/write/access";
import { writePage } from "@/lib/write/write";
import type { LinkLeft } from "@/lib/write/move";
import { respaceLinks, rewriteLinks } from "./parse";
import { everyReaderReads } from "./queries";

/**
 * See the header for where it never does. With `ai`, each page's idempotency key is `ai.keyPrefix` and the
 * page's id. The answer counts only pages the renamer can edit.
 */
export async function rewriteLinksTo(db: Db, viewer: Viewer, pageId: string, ai?: AiRename): Promise<{ rewritten: number }> {
  const [page] = await db
    .select({ title: pages.title, spaceId: pages.spaceId, visibility: spaces.visibility })
    .from(pages)
    .innerJoin(spaces, eq(spaces.id, pages.spaceId))
    .where(and(eq(pages.id, pageId), eq(pages.organisationId, viewer.organisationId)));
  if (!page) return { rewritten: 0 };

  const rows = await db
    .select({ fromPageId: links.fromPageId, ordinal: links.ordinal, fromVersion: links.fromVersion, fromSpaceId: pages.spaceId })
    .from(links)
    .innerJoin(pages, eq(pages.id, links.fromPageId))
    .where(and(eq(links.organisationId, viewer.organisationId), eq(links.toPageId, pageId), isNotNull(links.targetTitle)));
  const byPage = new Map<string, { version: number; ordinals: Set<number> }>();
  for (const r of rows) {
    if (!everyReaderReads({ id: page.spaceId, visibility: page.visibility }, r.fromSpaceId)) continue;
    const entry = byPage.get(r.fromPageId) ?? { version: r.fromVersion, ordinals: new Set<number>() };
    entry.ordinals.add(r.ordinal);
    byPage.set(r.fromPageId, entry);
  }

  let rewritten = 0;
  for (const [fromPageId, { version, ordinals }] of [...byPage].sort(([a], [b]) => a.localeCompare(b))) {
    const retitle = (markdown: string) => rewriteLinks(markdown, (link) => (ordinals.has(link.ordinal) ? page.title : null));
    if (await rewriteOne(db, viewer, fromPageId, version, retitle, `Links now say “${page.title}”: the page was renamed.`, ai)) rewritten++;
  }
  return { rewritten };
}

/**
 * A link still naming nothing when this reads it is rewritten; one written again since is the writer's.
 * `narrowed` counts pages left because their readers cannot all open the new space. Only pages the mover
 * reads are counted, so the number tells them nothing they could not see.
 */
export async function rewriteLinksToMoved(db: Db, viewer: Viewer, moved: { spaceId: string; links: readonly LinkLeft[] }, ai?: AiRename): Promise<{ rewritten: number; narrowed: number }> {
  if (!moved.links.length) return { rewritten: 0, narrowed: 0 };
  const [space] = await db
    .select({ slug: spaces.slug, name: spaces.name, visibility: spaces.visibility })
    .from(spaces)
    .where(and(eq(spaces.id, moved.spaceId), eq(spaces.organisationId, viewer.organisationId)));
  if (!space) return { rewritten: 0, narrowed: 0 };
  const wanted = new Set(moved.links.map((l) => `${l.fromPageId}:${l.ordinal}`));
  const rows = await db
    .select({ fromPageId: links.fromPageId, ordinal: links.ordinal, fromVersion: links.fromVersion, fromSpaceId: pages.spaceId, readable: sql<boolean>`${readableSpace(viewer)}` })
    .from(links)
    .innerJoin(pages, eq(pages.id, links.fromPageId))
    .innerJoin(spaces, eq(spaces.id, pages.spaceId))
    .where(and(eq(links.organisationId, viewer.organisationId), inArray(links.fromPageId, [...new Set(moved.links.map((l) => l.fromPageId))]), isNull(links.toPageId), isNotNull(links.targetTitle)));
  const byPage = new Map<string, { version: number; spaceId: string; ordinals: Set<number> }>();
  const narrowed = new Set<string>();
  for (const r of rows) {
    if (!wanted.has(`${r.fromPageId}:${r.ordinal}`)) continue;
    if (!everyReaderReads({ id: moved.spaceId, visibility: space.visibility }, r.fromSpaceId)) {
      if (r.readable) narrowed.add(r.fromPageId);
      continue;
    }
    const entry = byPage.get(r.fromPageId) ?? { version: r.fromVersion, spaceId: r.fromSpaceId, ordinals: new Set<number>() };
    entry.ordinals.add(r.ordinal);
    byPage.set(r.fromPageId, entry);
  }

  let rewritten = 0;
  for (const [fromPageId, { version, spaceId, ordinals }] of [...byPage].sort(([a], [b]) => a.localeCompare(b))) {
    // In a page of the new space a link needs no prefix; anywhere else it names the space by its slug.
    const prefix = spaceId === moved.spaceId ? "" : space.slug;
    const respace = (markdown: string) => respaceLinks(markdown, (link) => (ordinals.has(link.ordinal) ? prefix : null));
    if (await rewriteOne(db, viewer, fromPageId, version, respace, `Links now find the page in ${space.name}: it was moved there.`, ai)) rewritten++;
  }
  return { rewritten, narrowed: narrowed.size };
}

/** An MCP rename's caller, its session, and the prefix of each rewrite's idempotency key. */
export interface AiRename {
  actor: Actor;
  mcpSessionId: string;
  keyPrefix: string;
}

/** One linking page's latest version with `rewrite` applied to its markdown, saved as a version with `note`. */
async function rewriteOne(db: Db, viewer: Viewer, pageId: string, indexed: number, rewrite: (markdown: string) => string | null, note: string, ai?: AiRename): Promise<boolean> {
  // The index's ordinals are its latest version's; a page whose index is behind is left as it is.
  const [latest] = await db.select({ number: versions.number, markdown: versions.markdown }).from(versions).where(eq(versions.pageId, pageId)).orderBy(desc(versions.number)).limit(1);
  if (!latest || latest.number !== indexed || latest.markdown === null) return false;
  const markdown = rewrite(latest.markdown);
  if (markdown === null) return false;
  const result = await writePage(
    {
      actor: ai?.actor ?? { id: viewer.id, kind: "person" },
      organisationId: viewer.organisationId,
      pageId,
      baseVersion: latest.number,
      markdown,
      channel: ai ? "mcp" : "rename",
      idempotencyKey: ai ? `${ai.keyPrefix}:${pageId}` : `rename:${randomId()}`,
      ...(ai ? { mcpSessionId: ai.mcpSessionId } : {}),
      note,
    },
    db,
  );
  return result.ok;
}
