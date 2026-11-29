import { and, asc, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { pages, spaces, versions, versionSources } from "@/lib/db/schema";
import { getPage } from "@/lib/pages/queries";
import { readableSpace, type Viewer } from "@/lib/spaces/access";

/**
 * What a version was made from (0058; build phase release 2, item 1): the page versions a caller said it built a
 * version from (`save_page`'s `made_from`), kept per version in `version_sources` and read back by `read_page`,
 * `page_history` and History, as a render's provenance is (lib/render/provenance.ts). It replaces a run id written
 * into a version's note: an agent saves its sources first, then the document naming them.
 *
 * - **Only versions the caller can read may be named**: a page in a space they read, a version it has, not purged,
 *   and for an agent identity not credential-flagged (an agent never reads one).
 * - **Reads never reveal a source the reader cannot open.** A source in a space they cannot read is left out, with
 *   no count and no title. A source since removed from the trash is named by the title it had, only to a reader
 *   who can read the space it was in when it was named; a source in the trash is named, and says so.
 */

/** The most sources one version names. */
export const MAX_SOURCES = 50;

export interface SourceRef {
  pageId: string;
  version: number;
}

/** A source checked for a save: what `recordSources` keeps. */
export interface CheckedSource {
  pageId: string;
  versionId: string;
  version: number;
  title: string;
  spaceId: string;
}

export interface MadeFromSource {
  /** Null once the source page was removed from the trash. */
  pageId: string | null;
  title: string;
  version: number;
  state: "here" | "trashed" | "gone";
}

export type SourcesChecked = { ok: true; sources: CheckedSource[] } | { ok: false; message: string; source: SourceRef };

/** Each named version, checked under the caller's own access, in the order named and once each. */
export async function checkSources(db: DbOrTx, viewer: Viewer & { kind: "person" | "agent" }, refs: SourceRef[]): Promise<SourcesChecked> {
  const out: CheckedSource[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    const id = `${ref.pageId}@${ref.version}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const page = await getPage(db, viewer, ref.pageId);
    if (!page) return { ok: false, message: `There is no page ${ref.pageId} that you can open, so it cannot be named as a source.`, source: ref };
    const [v] = await db
      .select({ id: versions.id, purgedAt: versions.purgedAt, flagged: versions.credentialFlagged })
      .from(versions)
      .where(and(eq(versions.organisationId, viewer.organisationId), eq(versions.pageId, page.id), eq(versions.number, ref.version)));
    if (!v) return { ok: false, message: `"${page.title}" has no version ${ref.version}. Name a version it has (page_history).`, source: ref };
    if (v.purgedAt) return { ok: false, message: `Version ${ref.version} of "${page.title}" was purged, so nothing can be made from it.`, source: ref };
    if (v.flagged && viewer.kind === "agent") return { ok: false, message: `Version ${ref.version} of "${page.title}" holds a credential, which an agent cannot read, so it cannot be named as a source.`, source: ref };
    out.push({ pageId: page.id, versionId: v.id, version: ref.version, title: page.title, spaceId: page.spaceId });
  }
  return { ok: true, sources: out };
}

/** Keeps a version's sources, once: a retry of the save that made the version keeps what the first call kept. */
export async function recordSources(db: DbOrTx, at: { organisationId: string; pageId: string; version: number }, sources: CheckedSource[]): Promise<void> {
  if (!sources.length) return;
  const [v] = await db.select({ id: versions.id }).from(versions).where(and(eq(versions.organisationId, at.organisationId), eq(versions.pageId, at.pageId), eq(versions.number, at.version)));
  if (!v) return;
  await db
    .insert(versionSources)
    .values(
      sources.map((s, position) => ({
        organisationId: at.organisationId,
        versionId: v.id,
        position,
        sourcePageId: s.pageId,
        sourceVersionId: s.versionId,
        sourceVersion: s.version,
        sourceTitle: s.title,
        sourceSpaceId: s.spaceId,
      })),
    )
    .onConflictDoNothing();
}

/** The sources of a page's versions (all, or those `numbers` names) that this viewer may be told of, by number, in order. */
export async function sourcesOf(db: DbOrTx, viewer: Viewer, pageId: string, numbers?: number[]): Promise<Map<number, MadeFromSource[]>> {
  const out = new Map<number, MadeFromSource[]>();
  if (numbers && !numbers.length) return out;
  const rows = await db
    .select({ number: versions.number, pageId: versionSources.sourcePageId, spaceId: versionSources.sourceSpaceId, title: versionSources.sourceTitle, version: versionSources.sourceVersion })
    .from(versionSources)
    .innerJoin(versions, and(eq(versions.organisationId, versionSources.organisationId), eq(versions.id, versionSources.versionId)))
    .where(and(eq(versionSources.organisationId, viewer.organisationId), eq(versions.pageId, pageId), numbers ? inArray(versions.number, numbers) : undefined))
    .orderBy(asc(versions.number), asc(versionSources.position));
  if (!rows.length) return out;

  // A live source is judged by the space it is in now; a removed one by the space it was in when it was named.
  const ids = [...new Set(rows.map((r) => r.pageId).filter((x): x is string => !!x))];
  const open = new Map(
    (ids.length
      ? await db
          .select({ id: pages.id, title: pages.title, trashedAt: pages.trashedAt })
          .from(pages)
          .innerJoin(spaces, eq(spaces.id, pages.spaceId))
          .where(and(inArray(pages.id, ids), readableSpace(viewer)))
      : []
    ).map((p) => [p.id, p]),
  );
  const goneIn = [...new Set(rows.filter((r) => !r.pageId && r.spaceId).map((r) => r.spaceId!))];
  const readSpaces = new Set(goneIn.length ? (await db.select({ id: spaces.id }).from(spaces).where(and(inArray(spaces.id, goneIn), readableSpace(viewer)))).map((s) => s.id) : []);

  for (const r of rows) {
    let s: MadeFromSource | null = null;
    if (r.pageId) {
      const p = open.get(r.pageId);
      if (p) s = { pageId: p.id, title: p.title, version: r.version, state: p.trashedAt ? "trashed" : "here" };
    } else if (r.spaceId && readSpaces.has(r.spaceId)) s = { pageId: null, title: r.title, version: r.version, state: "gone" };
    if (s) out.set(r.number, [...(out.get(r.number) ?? []), s]);
  }
  return out;
}

/** A source as MCP answers it. */
export const sourceJson = (s: MadeFromSource) => ({
  page_id: s.pageId,
  title: s.title,
  version: s.version,
  ...(s.state === "trashed" ? { trashed: true } : s.state === "gone" ? { removed: true } : {}),
});
