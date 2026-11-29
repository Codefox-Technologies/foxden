/**
 * `related` with the suite (phase 4, design §7.4 and §7.6): Library's neighbourhood of a page (lib/links/queries.ts)
 * plus the records its pages link to. A record is a node and a page links to it; at depth 2, two readable pages
 * linking the same visible record are joined through it; a record the reader may not see joins nothing.
 *
 * - **Depth 1:** the records the page links to. **Depth 2:** also the records its depth-1 pages link to, and the
 *   readable pages that link to one of its depth-1 records (joined through that record), within `limit` as
 *   Library's own pages are: the best connected first, `truncated` when some were left out.
 * - **One may-see for the whole neighbourhood**, as the reader, through ./client.ts: a record it does not answer
 *   yes for is not returned, draws no edge and joins no page. A product that did not answer is named in
 *   `suiteUnanswered`, its records left out.
 * - Every page named is one the reader can read and that is not in the trash, as in `related`.
 */
import { sql } from "drizzle-orm";
import type { SuiteGraphApp, SuiteRecordRef } from "@codefox/shared/contracts/suite-graph.ts";
import type { DbOrTx } from "@/lib/db/client";
import type { PageKind } from "@/lib/db/schema";
import { readableSpaceIds, related, RELATED_MAX_PAGES, type LinkContext, type Related, type RelatedPage } from "@/lib/links/queries";
import type { Viewer } from "@/lib/spaces/access";
import { maySee, type SuiteClientOptions, type VisibleRecord } from "./client";
import { recordKey, recordsLinkedFrom, type RecordLink } from "./refs";

export interface RelatedRecord extends VisibleRecord {
  /** `recordKey` (./refs.ts). */
  key: string;
  /** Steps from the page asked about. */
  depth: 1 | 2;
}

export interface RelatedRecordEdge extends LinkContext {
  /** The page the link is written in. */
  from: string;
  /** The record's key. */
  to: string;
}

export interface RelatedWithSuite extends Related {
  records: RelatedRecord[];
  recordEdges: RelatedRecordEdge[];
  /** Products asked that did not answer: their records are left out, never guessed at. */
  suiteUnanswered: SuiteGraphApp[];
}

export interface RelatedWithSuiteOptions extends SuiteClientOptions {
  depth?: 1 | 2;
  limit?: number;
  /** False skips the suite: no product is asked, and no record is returned. */
  suite?: boolean;
}

interface JoinRow {
  id: string;
  title: string;
  kind: PageKind;
  space_id: string;
  slug: string;
  space_name: string;
  links: number;
}

/** Readable, live pages other than `except` linking any of these records, each with how many of its links reach them. */
async function pagesJoinedThrough(db: DbOrTx, viewer: Viewer, records: readonly SuiteRecordRef[], except: readonly string[]): Promise<JoinRow[]> {
  if (!records.length) return [];
  return (await db.execute(sql`
    SELECT p.id, p.title, p.kind, s.id AS space_id, s.slug, s.name AS space_name, count(*)::int AS links
      FROM links l
      JOIN pages p ON p.id = l.from_page_id
      JOIN spaces s ON s.id = p.space_id
      JOIN unnest(${sql.param(records.map((r) => r.app))}::text[], ${sql.param(records.map((r) => r.type))}::text[], ${sql.param(records.map((r) => r.id))}::text[])
           AS r(app, type, id) ON l.target_app = r.app AND l.target_record_type = r.type AND l.target_record_id = r.id
     WHERE l.organisation_id = ${viewer.organisationId} AND NOT (l.from_page_id = ANY(${sql.param([...except])}::text[]))
       AND p.trashed_at IS NULL AND p.space_id IN ${readableSpaceIds(viewer)}
     GROUP BY p.id, p.title, p.kind, s.id, s.slug, s.name`)) as unknown as JoinRow[];
}

const edgeOf = (link: RecordLink): RelatedRecordEdge => ({ from: link.from.id, to: recordKey(link.record), type: link.type, context: link.context, heading: link.heading, anchor: link.anchor });

export async function relatedWithSuite(db: DbOrTx, viewer: Viewer, pageId: string, opts: RelatedWithSuiteOptions = {}): Promise<RelatedWithSuite | null> {
  const base = await related(db, viewer, pageId, { depth: opts.depth, limit: opts.limit });
  if (!base) return null;
  const none: RelatedWithSuite = { ...base, records: [], recordEdges: [], suiteUnanswered: [] };
  if (opts.suite === false) return none;
  const depth = opts.depth === 2 ? 2 : 1;
  const limit = Math.min(Math.max(Math.floor(opts.limit ?? RELATED_MAX_PAGES), 1), RELATED_MAX_PAGES);
  const rootId = base.page.id;
  const nearIds = new Set(base.pages.filter((p) => p.depth === 1).map((p) => p.id));

  const links = await recordsLinkedFrom(db, viewer, [rootId, ...base.pages.map((p) => p.id)]);
  const depthOf = new Map<string, 1 | 2>();
  const refs = new Map<string, SuiteRecordRef>();
  for (const step of depth === 2 ? ([1, 2] as const) : ([1] as const)) {
    for (const l of links) {
      const k = recordKey(l.record);
      const from = step === 1 ? l.from.id === rootId : nearIds.has(l.from.id);
      if (!from || depthOf.has(k)) continue;
      depthOf.set(k, step);
      refs.set(k, l.record);
    }
  }
  if (!refs.size) return none;

  const sight = await maySee(viewer, [...refs.values()], { ...opts, db: opts.db ?? db });
  const shown = (k: string) => sight.visible.has(k) && depthOf.has(k);

  // Depth 2: pages joined through a record the page links to and the reader may see.
  let pages: RelatedPage[] = base.pages;
  let truncated = base.truncated;
  let joinedLinks: RecordLink[] = [];
  if (depth === 2) {
    const through = [...depthOf].filter(([k, d]) => d === 1 && sight.visible.has(k)).map(([k]) => refs.get(k)!);
    const found = [rootId, ...base.pages.map((p) => p.id)];
    const joined = (await pagesJoinedThrough(db, viewer, through, found)).sort(
      (a, b) => b.links - a.links || a.title.localeCompare(b.title) || a.id.localeCompare(b.id),
    );
    const room = Math.max(0, limit - base.pages.length);
    if (joined.length > room) truncated = true;
    const kept = joined.slice(0, room);
    pages = [...base.pages, ...kept.map((r): RelatedPage => ({ id: r.id, title: r.title, kind: r.kind, space: { id: r.space_id, slug: r.slug, name: r.space_name }, depth: 2 }))];
    joinedLinks = await recordsLinkedFrom(db, viewer, kept.map((r) => r.id));
  }

  const records: RelatedRecord[] = [...depthOf].filter(([k]) => shown(k)).map(([k, d]) => ({ ...sight.visible.get(k)!, key: k, depth: d }));
  const recordEdges = [...links, ...joinedLinks].filter((l) => shown(recordKey(l.record))).map(edgeOf);
  return { ...base, pages, truncated, records, recordEdges, suiteUnanswered: sight.unanswered };
}
