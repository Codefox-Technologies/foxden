/**
 * The records Library's pages link to (phase 4, design §7.6), read from the links table's suite columns (0039). Only
 * Library's side: which pages link to which record, from pages the viewer can read and that are not in the trash
 * (§7.5). Whether the viewer may see a record is never answered here: it is the product's, asked through
 * ./client.ts at the moment a view is drawn, and a record nobody asked about is shown as the author's text alone.
 */
import { sql } from "drizzle-orm";
import { SUITE_GRAPH_APPS, type SuiteGraphApp, type SuiteRecordRef } from "@codefox/shared/contracts/suite-graph.ts";
import type { DbOrTx } from "@/lib/db/client";
import type { PageKind } from "@/lib/db/schema";
import { readableSpaceIds, type LinkContext, type LinkEnd } from "@/lib/links/queries";
import type { Viewer } from "@/lib/spaces/access";

/** One record's key across the suite: `fennec:deal/dl_…` by app id, the form a Map or a graph node is keyed by. */
export const recordKey = (ref: SuiteRecordRef): string => `${ref.app}:${ref.type}/${ref.id}`;

/** A link from a page to a record, with why it was written. */
export interface RecordLink extends LinkContext {
  from: LinkEnd;
  record: SuiteRecordRef;
  /** The link's place in its page. */
  ordinal: number;
  /** When the link first appeared in its page (0018). */
  since: Date;
}

interface Row {
  id: string;
  title: string;
  kind: PageKind;
  space_id: string;
  slug: string;
  space_name: string;
  ordinal: number;
  target_app: SuiteGraphApp;
  target_record_type: string;
  target_record_id: string;
  link_type: string | null;
  context: string;
  heading: string | null;
  since: Date | string;
}

const toLink = (r: Row): RecordLink => ({
  from: { id: r.id, title: r.title, kind: r.kind, space: { id: r.space_id, slug: r.slug, name: r.space_name } },
  record: { app: r.target_app, type: r.target_record_type, id: r.target_record_id },
  ordinal: r.ordinal,
  since: new Date(r.since),
  type: r.link_type,
  context: r.context,
  heading: r.heading,
  anchor: null,
});

const COLUMNS = sql`p.id, p.title, p.kind, s.id AS space_id, s.slug, s.name AS space_name, l.ordinal, l.target_app, l.target_record_type,
                    l.target_record_id, l.link_type, l.context, l.heading, l.since`;

/** The records these pages link to, from those of them the viewer can read, in each page's reading order. */
export async function recordsLinkedFrom(db: DbOrTx, viewer: Viewer, pageIds: readonly string[]): Promise<RecordLink[]> {
  if (!pageIds.length) return [];
  const rows = (await db.execute(sql`
    SELECT ${COLUMNS}
      FROM links l
      JOIN pages p ON p.id = l.from_page_id
      JOIN spaces s ON s.id = p.space_id
     WHERE l.organisation_id = ${viewer.organisationId} AND l.from_page_id = ANY(${sql.param([...pageIds])}::text[]) AND l.target_app IS NOT NULL
       AND p.trashed_at IS NULL AND p.space_id IN ${readableSpaceIds(viewer)}
     ORDER BY l.from_page_id, l.ordinal`)) as unknown as Row[];
  return rows.map(toLink);
}

/** Library's side of a record's backlinks: every link to it from a page the viewer can read, typed links first. */
export async function pagesLinkingRecord(db: DbOrTx, viewer: Viewer, record: SuiteRecordRef): Promise<RecordLink[]> {
  const rows = (await db.execute(sql`
    SELECT ${COLUMNS}
      FROM links l
      JOIN pages p ON p.id = l.from_page_id
      JOIN spaces s ON s.id = p.space_id
     WHERE l.organisation_id = ${viewer.organisationId} AND l.target_app = ${record.app} AND l.target_record_id = ${record.id}
       AND l.target_record_type = ${record.type}
       AND p.trashed_at IS NULL AND p.space_id IN ${readableSpaceIds(viewer)}
     ORDER BY l.link_type IS NULL, lower(p.title), p.id, l.ordinal`)) as unknown as Row[];
  return rows.map(toLink);
}

/**
 * The distinct records, grouped by product in the suite's order, each product's at most `perApp` (the operator's
 * `LIBRARY_SUITE_REFS_PER_VIEW`), first written first. What a view asks one product about.
 */
export function refsByApp(records: readonly SuiteRecordRef[], perApp: number): Map<SuiteGraphApp, SuiteRecordRef[]> {
  const out = new Map<SuiteGraphApp, SuiteRecordRef[]>();
  const seen = new Set<string>();
  for (const app of SUITE_GRAPH_APPS) {
    const mine: SuiteRecordRef[] = [];
    for (const r of records) {
      if (r.app !== app || mine.length >= perApp) continue;
      const k = recordKey(r);
      if (seen.has(k)) continue;
      seen.add(k);
      mine.push({ app: r.app, type: r.type, id: r.id });
    }
    if (mine.length) out.set(app, mine);
  }
  return out;
}
