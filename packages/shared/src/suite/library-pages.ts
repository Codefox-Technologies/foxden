/**
 * Reading Library's pages as the person at the screen: the app asks Foxden Admin for a reader-bound token for one
 * person and one operation, signed with the feed secret it already holds, then asks Library with it. Library applies
 * its own rule to that person; the app only reads what comes back, through the contract's readers.
 *
 * - Off unless Admin is connected and this server knows Library's address ({@link libraryLink}): an install running
 *   alone asks nobody.
 * - Only for a person at the screen: every mint carries the suite session their sign-in left on this browser. Without
 *   one (a password sign-in, an agent) nothing is asked, and Admin refusing it is `not_confirmed`.
 * - Every call has a 10-second deadline, never follows a redirect (the token is a bearer) and is never cached.
 * - Unanswered is not no: Admin or Library down, slow or answering something that does not parse is `no_answer`.
 *   Refusing the person (Admin's "not linked", Library's 401 or 403) is an answer: nothing they may see.
 */
import { originFor } from "../apps/registry.ts";
import { readAsPerson } from "../contracts/peer.ts";
import { askPeer } from "./call.ts";
import { readTokensMint } from "./to-admin-messages.ts";
import {
  buildSuiteMaterialFind,
  buildSuiteMaterialRead,
  buildSuiteMintRequest,
  readSuiteMaterial,
  readSuiteMaterialFind,
  readSuiteMintAnswer,
  SUITE_FIND_MAX,
  SUITE_GRAPH_VERSION,
  SUITE_QUERY_MAX_CHARS,
  suiteMintKey,
  type SuiteMaterial,
  type SuiteMintRefusal,
  type SuitePresence,
  type SuiteReadRequester,
} from "../contracts/suite-graph.ts";

const LIBRARY_TIMEOUT_MS = 10_000;
/** With no words to look for, a picker offers the pages written in this many days. */
const RECENT_DAYS = 30;

export interface LibraryLink {
  admin: { origin: string; secret: string };
  origin: string;
}

/** Where Library is asked from, or null: Admin is not connected, or nothing names Library's address. */
export function libraryLink(admin: { CODEFOX_AUTH_ORIGIN?: string; CODEFOX_AUTH_FEED_SECRET?: string }, raw: Record<string, string | undefined>): LibraryLink | null {
  const origin = originFor("library", raw);
  if (!admin.CODEFOX_AUTH_ORIGIN || !admin.CODEFOX_AUTH_FEED_SECRET || !origin) return null;
  return { admin: { origin: admin.CODEFOX_AUTH_ORIGIN.replace(/\/+$/, ""), secret: admin.CODEFOX_AUTH_FEED_SECRET }, origin: origin.replace(/\/+$/, "") };
}

/** The person asked for: their id in the app that asks, and Admin's proof they are at the screen. */
export interface PageReader {
  id: string;
  presence?: SuitePresence;
}

export interface LibraryOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** Why nothing was read: nobody answered, or Admin could not confirm the person is at the screen. */
export type Unanswered = "no_answer" | "not_confirmed";

/** A page a picker offers: the ref the app stores, and what names it. */
export interface PageChoice {
  ref: string;
  title: string;
  /** The space it is in. */
  detail: string | null;
}

const PERSON_REFUSALS: ReadonlySet<SuiteMintRefusal> = new Set(["not_linked", "no_grant", "identity_suspended", "org_suspended", "cross_org_app"]);
const SAY_SO_REFUSALS: ReadonlySet<SuiteMintRefusal> = new Set(["no_presence", "no_standing_grant"]);
type Minted = { token: string } | { refused: "person" | Unanswered };

/** One token for one operation on Library, as this person. */
async function mint(app: SuiteReadRequester, link: LibraryLink, reader: PageReader, op: "find" | "material", opts: LibraryOptions): Promise<Minted> {
  if (!reader.presence) return { refused: "not_confirmed" };
  const request = buildSuiteMintRequest({ appUserId: reader.id, asks: [{ app: "library", op }], presence: reader.presence });
  const minted = await askPeer(readTokensMint, request, {
    from: app, to: "management", peer: link.admin,
    timeoutMs: opts.timeoutMs ?? LIBRARY_TIMEOUT_MS, fetchImpl: opts.fetchImpl,
  });
  // Down, slow or not JSON: no answer.
  const r = readSuiteMintAnswer(minted.ok ? minted.data : null, request).get(suiteMintKey("library", op));
  if (!r) return { refused: "no_answer" };
  if (r.ok) return { token: r.token };
  return { refused: SAY_SO_REFUSALS.has(r.refused) ? "not_confirmed" : PERSON_REFUSALS.has(r.refused) ? "person" : "no_answer" };
}

/** One call to Library: its JSON, `refused` for a 401 or 403 (the person sees nothing), or null for no answer. */
async function ask(link: LibraryLink, token: string, request: unknown, opts: LibraryOptions): Promise<unknown | "refused" | null> {
  const res = await readAsPerson({ origin: link.origin, token, request, timeoutMs: opts.timeoutMs ?? LIBRARY_TIMEOUT_MS, fetchImpl: opts.fetchImpl });
  if (!res.ok) return res.why === "status" && (res.status === 401 || res.status === 403) ? "refused" : null;
  const raw: unknown = res.data;
  return typeof raw === "object" && raw !== null && (raw as { v?: unknown }).v === SUITE_GRAPH_VERSION ? raw : null;
}

/** The pages this person may read in Library whose title holds `q`, newest first; the recent ones when `q` is empty. */
export async function findPages(app: SuiteReadRequester, link: LibraryLink, reader: PageReader, q: string, opts: LibraryOptions = {}): Promise<{ pages: PageChoice[] } | { unanswered: Unanswered }> {
  const words = q.trim().slice(0, SUITE_QUERY_MAX_CHARS);
  const request = buildSuiteMaterialFind(words ? { q: words, limit: SUITE_FIND_MAX } : { since: new Date(Date.now() - RECENT_DAYS * 86_400_000).toISOString(), limit: SUITE_FIND_MAX });
  const t = await mint(app, link, reader, "find", opts);
  if ("refused" in t) return t.refused === "person" ? { pages: [] } : { unanswered: t.refused };
  const raw = await ask(link, t.token, request, opts);
  if (raw === "refused") return { pages: [] };
  if (raw === null) return { unanswered: "no_answer" };
  return { pages: readSuiteMaterialFind(raw, { app: "library", request, origin: link.origin }).map((r) => ({ ref: r.ref, title: r.title, detail: r.detail })) };
}

/** One page as this person may see it now: the page, null when they may not (or it is gone), or why nobody answered. */
export async function readPage(app: SuiteReadRequester, link: LibraryLink, reader: PageReader, ref: string, opts: LibraryOptions = {}): Promise<SuiteMaterial | null | Unanswered> {
  const t = await mint(app, link, reader, "material", opts);
  if ("refused" in t) return t.refused === "person" ? null : t.refused;
  const request = buildSuiteMaterialRead(ref);
  const raw = await ask(link, t.token, request, opts);
  if (raw === "refused") return null;
  if (raw === null) return "no_answer";
  return readSuiteMaterial(raw, { app: "library", request, origin: link.origin });
}
