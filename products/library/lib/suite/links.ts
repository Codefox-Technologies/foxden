/**
 * How a page draws its links into Fennec, Arctic and Corsac (phase 4, design §7.6), decided on the server for one
 * reader, so the browser never reads the link form itself (the contract's module signs with `node:crypto`):
 *
 * - **A record the product lets this reader see** is a chip: its own title, its one-line detail, its address and its
 *   state, in the product's words (`show: "record"`).
 * - **A no, or no answer**, where the product's links are live, is the author's shown text, plain: no chip, no title
 *   from the product, no link (`show: "text"`). The browser draws the label the author wrote, nothing else.
 * - **Links not live** (no Admin, or the organisation's switch for the product off) are an ordinary link to the
 *   record's page on the product's origin, when that origin is known (`show: "link"`), with no graph edge; else the
 *   author's text.
 * - **A name typed by hand** (`[[fennec:Apex Rigging]]`) names no record: where the product's links are live it is
 *   `show: "name"`, and editors are offered "Choose the record"; it stays the link it was written as.
 *
 * And `find` for the `[[` picker: the records a writer may see, as the link the picker writes.
 */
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
  /** The registry's two letters. */
  mark: string;
  /** Whether its links are live for this organisation now: chips, the picker and "Choose the record". */
  live: boolean;
}

export interface SuiteLinksAnswer {
  products: SuiteProductView[];
  /** By the link's target exactly as the page holds it; a target that names nothing in the suite is not here. */
  links: Record<string, SuiteLinkView>;
  /** Products asked that did not answer: their links are drawn as text. */
  unanswered: SuiteGraphApp[];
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
export const linkableTypes = (app: SuiteGraphApp): string[] =>
  Object.entries(SUITE_RECORD_TYPES[app] as Record<string, { linkable: boolean }>).filter(([, s]) => s.linkable).map(([t]) => t);

/** How each of these link targets is drawn for this reader, now. At most the per-view cap times the products is read. */
export async function suiteLinks(db: DbOrTx, viewer: Viewer, targets: readonly string[], opts: SuiteClientOptions = {}): Promise<SuiteLinksAnswer> {
  const e = opts.env ?? env();
  const states = await suiteProducts(db, viewer.organisationId, e);
  const products = states.map((s): SuiteProductView => ({ app: s.app, prefix: prefixForApp(s.app), name: product(s.app).name, mark: product(s.app).mark, live: s.live }));
  const live = new Set(states.filter((s) => s.live).map((s) => s.app));
  const origin = new Map(states.map((s) => [s.app, s.origin]));

  const unique = [...new Set(targets)].slice(0, suiteLimits(e).refsPerView * SUITE_GRAPH_APPS.length);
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
  return { products, links, unanswered: sight.unanswered };
}

/** The label the picker writes for a record: its title, kept to what a link can hold (`suiteLink`'s rule). */
function labelFor(ref: SuiteRecordRef, title: string): string | null {
  const link = suiteLink(ref, title);
  const head = `[[${suiteTarget(ref)}|`;
  return link.startsWith(head) ? link.slice(head.length, -2) : null;
}

/** What the `[[` picker offers for `q` in one product: the writer's own matches, of the types a page may link to. */
export async function pickableRecords(viewer: Viewer, app: SuiteGraphApp, q: string, opts: SuiteClientOptions = {}): Promise<{ records: PickableRecord[]; unanswered: boolean }> {
  const found = await find(viewer, app, q, linkableTypes(app), { ...opts, db: opts.db ?? getDb() });
  return {
    records: found.records.map((r) => ({ target: suiteTarget(r), label: labelFor(r, r.title), title: r.title, detail: r.detail, type: r.type, url: r.url, ...(r.state ? { state: r.state } : {}) })),
    unanswered: found.unanswered,
  };
}
