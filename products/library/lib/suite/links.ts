/**
 * Decided on the server for one reader. A no, or no answer, is the author's words alone: no chip, no title
 * from the product, no link. Links not live are an ordinary link with no graph edge. The browser cannot do
 * this itself: the contract's module signs with `node:crypto`.
 */
import { placeName } from "@codefox/shared/apps/places.ts";
import { SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import {
  isSuitePrefix,
  parseSuiteTarget,
  prefixForApp,
  recordPath,
  SUITE_GRAPH_APPS,
  SUITE_RECORD_TYPES,
  suiteLink,
  suiteTarget,
  appForPrefix,
  type SuiteGraphApp,
  type SuitePrefix,
  type SuiteRecordRef,
} from "@codefox/shared/contracts/suite-graph.ts";
import { env, suiteLimits } from "@/lib/config/env";
import { getDb, type DbOrTx } from "@/lib/db/client";
import { closedTargets } from "@/lib/links/closed";
import type { Viewer } from "@/lib/spaces/access";
import { find, maySee, type SuiteClientOptions } from "./client";
import { recordKey } from "./refs";
import { suiteProducts } from "./settings";

export type SuiteLinkView =
  | { show: "record"; app: SuiteGraphApp; type: string; title: string; detail: string | null; url: string; state?: string }
  | { show: "link"; app: SuiteGraphApp; href: string }
  | { show: "text"; app: SuiteGraphApp }
  | { show: "name"; app: SuiteGraphApp };

export interface SuiteProductView {
  app: SuiteGraphApp;
  /** What a link to it is written with: `fennec:`, `arctic:`, `corsac:`. */
  prefix: SuitePrefix;
  name: string;
  /** Whether its links are live for this organisation now: chips, the picker and "Choose the record". */
  live: boolean;
}

export interface SuiteLinksAnswer {
  products: SuiteProductView[];
  /** By the link's target exactly as the page holds it; a target that names nothing in the suite is not here. */
  links: Record<string, SuiteLinkView>;
  /** Products asked that did not answer: their links are drawn as text. */
  unanswered: SuiteGraphApp[];
  /** The targets that lead to a page of Library's own this reader may not open (lib/links/closed.ts). */
  closed: string[];
}

/** A record the picker offers: the target and label of the link it writes, and what the menu shows. */
export interface PickableRecord {
  target: string;
  label: string | null;
  title: string;
  detail: string | null;
  type: string;
  url: string;
  state?: string;
}

const product = (app: SuiteGraphApp) => SUITE_APPS.find((a) => a.id === app)!;

/** The types a page may link to in this product (a Fennec document is the room picker's alone). */
const linkableTypes = (app: SuiteGraphApp): string[] =>
  Object.entries(SUITE_RECORD_TYPES[app] as Record<string, { linkable: boolean }>).filter(([, s]) => s.linkable).map(([t]) => t);

/** How each of these link targets is drawn for this reader, now. At most the per-view cap times the products is read. */
export async function suiteLinks(db: DbOrTx, viewer: Viewer, targets: readonly string[], opts: SuiteClientOptions = {}): Promise<SuiteLinksAnswer> {
  const e = opts.env ?? env();
  const states = await suiteProducts(db, viewer.organisationId, e);
  const products = states.map((s): SuiteProductView => ({ app: s.app, prefix: prefixForApp(s.app), name: placeName(s.app, product(s.app).name), live: s.live }));
  const live = new Set(states.filter((s) => s.live).map((s) => s.app));
  const origin = new Map(states.map((s) => [s.app, s.origin]));

  const closed = await closedTargets(db, viewer, targets);
  const unique = [...new Set(targets)].filter((t) => t.includes(":")).slice(0, suiteLimits(e).refsPerView * SUITE_GRAPH_APPS.length);
  const records = new Map<string, SuiteRecordRef>();
  const links: Record<string, SuiteLinkView> = {};
  for (const target of unique) {
    const ref = parseSuiteTarget(target);
    if (ref) {
      records.set(target, ref);
      continue;
    }
    const prefix = target.slice(0, target.indexOf(":")).trim();
    if (isSuitePrefix(prefix) && live.has(appForPrefix(prefix))) links[target] = { show: "name", app: appForPrefix(prefix) };
  }
  const sight = await maySee(viewer, [...records.values()].filter((r) => live.has(r.app)), { ...opts, db, env: e });
  for (const [target, ref] of records) {
    const seen = sight.visible.get(recordKey(ref));
    const path = recordPath(ref);
    const home = origin.get(ref.app);
    if (live.has(ref.app)) links[target] = seen ? { show: "record", app: ref.app, type: ref.type, title: seen.title, detail: seen.detail, url: seen.url, ...(seen.state ? { state: seen.state } : {}) } : { show: "text", app: ref.app };
    else links[target] = home && path ? { show: "link", app: ref.app, href: `${home}${path}` } : { show: "text", app: ref.app };
  }
  return { products, links, unanswered: sight.unanswered, closed };
}

/** The label the picker writes for a record: its title, kept to what a link can hold (`suiteLink`'s rule). */
function labelFor(ref: SuiteRecordRef, title: string): string | null {
  const link = suiteLink(ref, title);
  const head = `[[${suiteTarget(ref)}|`;
  return link.startsWith(head) ? link.slice(head.length, -2) : null;
}

export async function pickableRecords(viewer: Viewer, app: SuiteGraphApp, q: string, opts: SuiteClientOptions = {}): Promise<{ records: PickableRecord[]; unanswered: boolean }> {
  const found = await find(viewer, app, q, linkableTypes(app), { ...opts, db: opts.db ?? getDb() });
  return {
    records: found.records.map((r) => ({ target: suiteTarget(r), label: labelFor(r, r.title), title: r.title, detail: r.detail, type: r.type, url: r.url, ...(r.state ? { state: r.state } : {}) })),
    unanswered: found.unanswered,
  };
}
