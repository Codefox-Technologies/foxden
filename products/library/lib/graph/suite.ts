/**
 * The suite on the graph (phase 4, design §7.4 and §7.6): the records in Fennec, Arctic and Corsac that pages the
 * reader can open link to, each one asked about as that reader, at the moment the view is drawn.
 *
 * - **Only live products.** A product's links are live while Foxden Admin is connected, its origin is known and
 *   an admin has switched it on (lib/suite/settings.ts). With none live, nothing is read and nobody is asked.
 * - **Only readable pages.** Links come from live pages in spaces the reader can open, in their own organisation,
 *   so a record linked only from a page they cannot open is never asked about, let alone drawn.
 * - **One may-see batch per product** (`maySee`, lib/suite/client.ts), at most `LIBRARY_SUITE_REFS_PER_VIEW`
 *   records each, the most linked first. A record the product did not answer yes to is left out whole: no title,
 *   no count, no thread. Nothing is kept for the next request, so a yes is never reused after access is withdrawn.
 * - **Columns**, as the graph's payload is (lib/graph/payload.ts), and in its own request after it, so the graph's
 *   budget is untouched.
 */
import { sql, type SQL } from "drizzle-orm";
import { SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import type { SuiteGraphApp, SuiteRecordRef } from "@codefox/shared/contracts/suite-graph.ts";
import { env as readEnv, suiteLimits } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { readableSpaceIds, related, RELATED_MAX_PAGES } from "@/lib/links/queries";
import type { Viewer } from "@/lib/spaces/access";
import { maySee as askMaySee, type SuiteClientOptions, type SuiteSight } from "@/lib/suite/client";
import { recordKey, refsByApp } from "@/lib/suite/refs";
import { suiteProducts } from "@/lib/suite/settings";
import type { SuitePayload } from "./payload";
import { LOCAL_MAX_PAGES } from "./query";

/** Which pages' links: every page the reader can open (the graph screen), or one page's neighbourhood (its local graph). */
export type SuiteScope = { whole: true } | { pageId: string; depth: 1 | 2 };

export interface SuiteLayerOptions extends SuiteClientOptions {
  /** The client that asks the products; the real one (lib/suite/client.ts) unless a test passes its own. */
  maySee?: typeof askMaySee;
}

interface LinkRow {
  page_id: string;
  target_app: SuiteGraphApp;
  target_record_type: string;
  target_record_id: string;
  link_type: string | null;
  since: Date | string;
  weight: number;
}

const seconds = (d: Date | string): number => Math.floor(new Date(d).getTime() / 1000);

const emptyPayload = (apps: SuitePayload["apps"] = []): SuitePayload => ({
  apps,
  types: [],
  pages: [],
  records: { key: [], app: [], type: [], title: [], detail: [], url: [], state: [] },
  links: { page: [], record: [], type: [], since: [], weight: [] },
});

/**
 * The suite layer for the reader: the records the live products let them see, and the links to each from pages
 * they can open. Null only for a local graph whose page they cannot open (a 404, like the graph's own).
 */
export async function suiteLayer(db: DbOrTx, viewer: Viewer, scope: SuiteScope, opts: SuiteLayerOptions = {}): Promise<SuitePayload | null> {
  const e = opts.env ?? readEnv();
  let pageIds: string[] | null = null;
  if ("pageId" in scope) {
    // The same neighbourhood the local graph draws; a record is one step past the page that links it.
    const found = await related(db, viewer, scope.pageId, { depth: scope.depth, limit: Math.min(LOCAL_MAX_PAGES, RELATED_MAX_PAGES) });
    if (!found) return null;
    pageIds = [found.page.id, ...found.pages.filter((p) => p.depth < scope.depth).map((p) => p.id)];
  }
  const live = (await suiteProducts(db, viewer.organisationId, e)).filter((p) => p.live).map((p) => p.app);
  if (!live.length) return emptyPayload();
  const named = (app: SuiteGraphApp) => SUITE_APPS.find((a) => a.id === app)!;

  const onlyPages: SQL = pageIds ? sql`AND p.id = ANY(${sql.param(pageIds)}::text[])` : sql``;
  const rows = (await db.execute(sql`
    SELECT l.from_page_id AS page_id, l.target_app, l.target_record_type, l.target_record_id, l.link_type,
           min(l.since) AS since, count(*)::int AS weight
      FROM links l
      JOIN pages p ON p.id = l.from_page_id
     WHERE l.organisation_id = ${viewer.organisationId} AND l.target_app = ANY(${sql.param(live)}::text[])
       AND p.organisation_id = ${viewer.organisationId} AND p.trashed_at IS NULL AND p.space_id IN ${readableSpaceIds(viewer)} ${onlyPages}
     GROUP BY l.from_page_id, l.target_app, l.target_record_type, l.target_record_id, l.link_type`)) as unknown as LinkRow[];

  // The records, the most linked first, so the per-view cap keeps what the map most needs.
  const linkedBy = new Map<string, { ref: SuiteRecordRef; pages: Set<string>; since: number }>();
  for (const r of rows) {
    const ref = { app: r.target_app, type: r.target_record_type, id: r.target_record_id };
    const k = recordKey(ref);
    const was = linkedBy.get(k) ?? { ref, pages: new Set<string>(), since: Infinity };
    was.pages.add(r.page_id);
    was.since = Math.min(was.since, seconds(r.since));
    linkedBy.set(k, was);
  }
  const ranked = [...linkedBy.values()].sort((a, b) => b.pages.size - a.pages.size || a.since - b.since).map((x) => x.ref);
  const asked = [...refsByApp(ranked, suiteLimits(e).refsPerView).values()].flat();
  const sight: SuiteSight = asked.length ? await (opts.maySee ?? askMaySee)(viewer, asked, { fetchImpl: opts.fetchImpl, env: e }) : { visible: new Map(), unanswered: [] };

  const apps = live.map((app) => ({ app, name: named(app).name, mark: named(app).mark, answered: !sight.unanswered.includes(app) }));
  const out = emptyPayload(apps);
  const appIndex = new Map(live.map((a, k) => [a, k]));
  const recordIndex = new Map<string, number>();
  for (const ref of asked) {
    const k = recordKey(ref);
    const seen = sight.visible.get(k);
    // Only a yes for exactly this record, from a product asked: anything else is left out whole.
    if (!seen || seen.app !== ref.app || seen.type !== ref.type || seen.id !== ref.id || !appIndex.has(ref.app)) continue;
    recordIndex.set(k, out.records.key.length);
    out.records.key.push(k);
    out.records.app.push(appIndex.get(ref.app)!);
    out.records.type.push(ref.type);
    out.records.title.push(seen.title);
    out.records.detail.push(seen.detail ?? null);
    out.records.url.push(seen.url);
    out.records.state.push(seen.state ?? null);
  }
  const pageIndex = new Map<string, number>();
  const typeIndex = new Map<string, number>();
  for (const r of rows) {
    const record = recordIndex.get(recordKey({ app: r.target_app, type: r.target_record_type, id: r.target_record_id }));
    if (record === undefined) continue;
    let page = pageIndex.get(r.page_id);
    if (page === undefined) {
      page = out.pages.push(r.page_id) - 1;
      pageIndex.set(r.page_id, page);
    }
    let type = -1;
    if (r.link_type) {
      type = typeIndex.get(r.link_type) ?? out.types.push(r.link_type) - 1;
      typeIndex.set(r.link_type, type);
    }
    out.links.page.push(page);
    out.links.record.push(record);
    out.links.type.push(type);
    out.links.since.push(seconds(r.since));
    out.links.weight.push(r.weight);
  }
  return out;
}
