/**
 * Records are asked of each product as the person reading; a refusal, a timeout or an unreadable answer
 * all mean "not visible", and nothing is kept beyond the request. Asks nobody where links are not live. A
 * token is a bearer, so a call never follows a redirect.
 * Unanswered is not no: a product that was down is named in `unanswered`, but one that refused the person
 * is an answer and is not named.
 */
import {
  buildSuiteFind,
  buildSuiteMaySee,
  buildSuiteMintRequest,
  isRecordId,
  isSuiteGraphApp,
  parseRecordRef,
  readSuiteAnswer,
  readSuiteMintAnswer,
  suiteMintKey,
  SUITE_GRAPH_VERSION,
  SUITE_MAY_SEE_MAX,
  SUITE_FIND_MAX,
  SUITE_QUERY_MAX_CHARS,
  recordTypesOf,
  type SuiteGraphApp,
  type SuiteMintAsk,
  type SuiteMintRefusal,
  type SuiteMintResult,
  type SuitePin,
  type SuiteReadRequest,
  type SuiteRecord,
  type SuiteRecordRef,
} from "@codefox/shared/contracts/suite-graph.ts";
import { readAsPerson } from "@codefox/shared/contracts/peer.ts";
import { askPeer } from "@codefox/shared/suite/call.ts";
import { readTokensMint } from "@codefox/shared/suite/to-admin-messages.ts";
import { adminPeer, env, suiteLimits, type Env } from "@/lib/config/env";
import { getDb, type DbOrTx } from "@/lib/db/client";
import { count } from "@/lib/ops/counters";
import type { Viewer } from "@/lib/spaces/access";
import { LIBRARY_APP_ID } from "./app";
import { recordKey, refsByApp } from "./refs";
import { suiteProducts } from "./settings";

/** A record the product let this person see, in its own words. */
export interface VisibleRecord extends SuiteRecordRef {
  title: string;
  detail: string | null;
  url: string;
  /** Where it is, in the product's words (Corsac: draft, out, completed, voided). */
  state?: string;
  /** A document's pin for a room, on a find record only: the version a room may show and its SHA-256. */
  pin?: SuitePin;
}

interface SuiteSight {
  /** The records the person may see, by `recordKey` (./refs.ts). A record not here is a no, for whatever reason. */
  visible: Map<string, VisibleRecord>;
  /** Products that were asked and did not answer in time, or answered with something that did not parse. */
  unanswered: SuiteGraphApp[];
}

export interface SuiteFound {
  /** At most 20, of the types asked for. */
  records: VisibleRecord[];
  /** True when the product was asked and did not answer. */
  unanswered: boolean;
}

/** What a test or a caller with its own environment passes; production passes nothing. */
export interface SuiteClientOptions {
  fetchImpl?: typeof fetch;
  env?: Env;
  /** Where the organisation's switches are read; the app's pool when not given. */
  db?: DbOrTx;
}

/** Admin's refusals that say the person is not reachable there: an answer (nothing visible), not a silence. */
const PERSON_REFUSALS: ReadonlySet<SuiteMintRefusal> = new Set(["not_linked", "no_grant", "identity_suspended", "org_suspended", "cross_org_app"]);

interface Peer {
  admin: { origin: string; secret: string };
  origins: Map<SuiteGraphApp, string>;
  fetchImpl: typeof fetch;
  timeoutMs: number;
  refsPerView: number;
}

/** The products whose links are live for this viewer's organisation, with where each is; null when none is. */
async function livePeer(viewer: Viewer, opts: SuiteClientOptions): Promise<Peer | null> {
  const e = opts.env ?? env();
  const admin = adminPeer(e);
  if (!admin) return null;
  const products = await suiteProducts(opts.db ?? getDb(), viewer.organisationId, e);
  const origins = new Map(products.filter((p) => p.live && p.origin).map((p) => [p.app, p.origin!] as const));
  if (!origins.size) return null;
  const { timeoutMs, refsPerView } = suiteLimits(e);
  return { admin, origins, fetchImpl: opts.fetchImpl ?? ((input, init) => globalThis.fetch(input, init)), timeoutMs, refsPerView };
}


/** One mint call for these asks, as this person: a token or a refusal per ask; no answer refuses every one as `unavailable`. */
async function mint(peer: Peer, viewer: Viewer, asks: SuiteMintAsk[]): Promise<Map<string, SuiteMintResult>> {
  const request = buildSuiteMintRequest({ appUserId: viewer.id, asks });
  const minted = await askPeer(readTokensMint, request, {
    from: LIBRARY_APP_ID, to: "management", peer: peer.admin, timeoutMs: peer.timeoutMs, fetchImpl: peer.fetchImpl,
  });
  // Down, slow or not JSON: every ask is refused as unavailable, below.
  const raw: unknown = minted.ok ? minted.data : null;
  const results = readSuiteMintAnswer(raw, request);
  // Counted apart: a token, Admin refusing the person for one product, and Admin not answering at all.
  for (const r of results.values()) if (r.ok || r.refused !== "unavailable") count(r.ok ? "suite.minted" : "suite.mint_refused");
  if ([...results.values()].some((r) => !r.ok && r.refused === "unavailable")) count("suite.unanswered");
  return results;
}

/** Whether Admin's refusal leaves the product unasked (no answer about its records), rather than answering no. */
const silent = (result: SuiteMintResult) => !result.ok && !PERSON_REFUSALS.has(result.refused);

/** Only to tell an answer from a silence: the records are read by `readSuiteAnswer` alone. */
const isAnswer = (raw: unknown): boolean => typeof raw === "object" && raw !== null && (raw as { v?: unknown }).v === SUITE_GRAPH_VERSION && Array.isArray((raw as { records?: unknown }).records);

/** Null for no answer. A 401 or 403 is the product refusing this person: an answer, and a no. */
async function ask(peer: Peer, app: SuiteGraphApp, token: string, request: SuiteReadRequest): Promise<SuiteRecord[] | null> {
  const origin = peer.origins.get(app)!;
  count("suite.calls");
  try {
    const res = await readAsPerson({ origin, token, request, timeoutMs: peer.timeoutMs, fetchImpl: peer.fetchImpl });
    if (!res.ok && res.why === "status" && (res.status === 401 || res.status === 403)) {
      count("suite.refused");
      return [];
    }
    const raw: unknown = res.ok ? res.data : null;
    if (!isAnswer(raw)) {
      count("suite.unanswered");
      return null;
    }
    return readSuiteAnswer(raw, { app, request, origin });
  } catch {
    count("suite.unanswered");
    return null;
  }
}

function visibleRecord(app: SuiteGraphApp, record: SuiteRecord): VisibleRecord | null {
  const ref = parseRecordRef(app, record.ref);
  if (!ref) return null;
  return { ...ref, title: record.title, detail: record.detail, url: record.url, ...(record.state ? { state: record.state } : {}), ...(record.pin ? { pin: record.pin } : {}) };
}

function chunks<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** A record not asked about (links not live, a wrong shape, past the per-view cap) is a no. */
export async function maySee(viewer: Viewer, refs: readonly SuiteRecordRef[], opts: SuiteClientOptions = {}): Promise<SuiteSight> {
  const visible = new Map<string, VisibleRecord>();
  const unanswered = new Set<SuiteGraphApp>();
  const shaped = refs.filter((r) => isSuiteGraphApp(r.app) && isRecordId(r.app, r.type, r.id));
  if (!shaped.length) return { visible, unanswered: [] };
  const peer = await livePeer(viewer, opts);
  if (!peer) return { visible, unanswered: [] };
  const byApp = refsByApp(shaped.filter((r) => peer.origins.has(r.app)), peer.refsPerView);

  // Round r asks each product about its r-th batch of 500, with a token from round r's mint call.
  const batches = [...byApp].map(([app, list]) => ({ app, rounds: chunks(list, SUITE_MAY_SEE_MAX) }));
  const rounds = Math.max(0, ...batches.map((b) => b.rounds.length));
  const minted = await Promise.all(
    Array.from({ length: rounds }, (_, r) => mint(peer, viewer, batches.filter((b) => b.rounds[r]).map((b) => ({ app: b.app, op: "may_see" as const })))),
  );
  await Promise.all(
    batches.flatMap(({ app, rounds: list }) =>
      list.map(async (batch, r) => {
        const result = minted[r]!.get(suiteMintKey(app, "may_see"))!;
        if (!result.ok) {
          if (silent(result)) unanswered.add(app);
          return;
        }
        const records = await ask(peer, app, result.token, buildSuiteMaySee(batch));
        if (!records) {
          unanswered.add(app);
          return;
        }
        for (const record of records) {
          const seen = visibleRecord(app, record);
          if (seen) visible.set(recordKey(seen), seen);
        }
      }),
    ),
  );
  return { visible, unanswered: [...unanswered] };
}

export async function find(viewer: Viewer, app: SuiteGraphApp, q: string, types?: readonly string[], opts: SuiteClientOptions = {}): Promise<SuiteFound> {
  const none: SuiteFound = { records: [], unanswered: false };
  if (!isSuiteGraphApp(app)) return none;
  const query = q.trim().slice(0, SUITE_QUERY_MAX_CHARS).trim();
  const known = recordTypesOf(app);
  const wanted = types ? [...new Set(types)].filter((t) => known.includes(t)) : undefined;
  if (!query || wanted?.length === 0) return none;
  const peer = await livePeer(viewer, opts);
  if (!peer?.origins.has(app)) return none;
  const result = (await mint(peer, viewer, [{ app, op: "find" }])).get(suiteMintKey(app, "find"))!;
  if (!result.ok) return { records: [], unanswered: silent(result) };
  const records = await ask(peer, app, result.token, buildSuiteFind({ q: query, types: wanted, limit: SUITE_FIND_MAX }));
  if (!records) return { records: [], unanswered: true };
  return { records: records.flatMap((r) => visibleRecord(app, r) ?? []), unanswered: false };
}
