import { originFor } from "@codefox/shared/apps/registry.ts";
import { readAsPerson } from "@codefox/shared/contracts/peer.ts";
import { askPeer } from "@codefox/shared/suite/call.ts";
import { readTokensMint } from "@codefox/shared/suite/to-admin-messages.ts";
import {
  buildSuiteMaterialFind,
  buildSuiteMaterialRead,
  buildSuiteMintRequest,
  isSuiteMaterialApp,
  MATERIAL_KIND,
  parseMaterialRef,
  readSuiteMaterial,
  readSuiteMaterialFind,
  readSuiteMintAnswer,
  SUITE_FIND_MAX,
  SUITE_GRAPH_VERSION,
  suiteMintKey,
  type SuiteMaterialApp,
  type SuiteMintRefusal,
  type SuitePresence,
  type SuiteReadOp,
} from "@codefox/shared/contracts/suite-graph.ts";
import { adminConnected, env, type Env } from "@/lib/config/env";
import { getDb, type DbOrTx } from "@/lib/db/client";
import { mentionIdOf, readMentionMaterial } from "@/lib/listening/material";
import { getStudioSettings, materialOn, SOURCE_APP, STUDIO_SOURCES, type StudioSource } from "../settings";
import { isPracticeLibraryRef, practiceLibraryDir, practiceLibraryFetch, PRACTICE_LIBRARY_ORIGIN } from "./practice-library";
import type { MaterialKind, ReadMaterial } from "./types";

/**
 * Growth asks Admin for a token bound to one person, one product and one operation; each product applies
 * its own rule to that person. Nothing is kept but, on a draft, ids, titles, times and addresses. A call
 * never follows a redirect (the token is a bearer) and is never cached.
 * Unanswered is not no: a product that timed out or did not parse is `no_answer`; refusing the person (a
 * 401 or 403) is an answer, nothing. Every mint carries who is there (`./presence.ts`); `unattended`, a
 * routine, is answered only while the person allowed it on their profile, else `not_allowed`.
 */

export const MATERIAL_TIMEOUT_MS = 10_000;

/** A product of the suite graph, or Growth itself (a mention). */
export type MaterialApp = SuiteMaterialApp | "growth";

/** No text, only what names it. */
export interface MaterialItem {
  /** `recall:meeting/m_...`, `cape:call/int_...`, `library:page/pge_...`, `growth:mention/mnt_...` */
  id: string;
  app: MaterialApp;
  kind: MaterialKind;
  title: string;
  detail: string | null;
  at: string | null;
  url: string;
}

export type Unavailable = { source: StudioSource; why: "off" | "not_connected" | "no_answer" | "not_allowed" };
/** Its product or Admin did not answer, or the person's say-so to read as them is missing. */
export type Unread = "no_answer" | "not_allowed" | "not_to_ai";

export interface MaterialOptions {
  /** Admin's proof the person asked (`./presence.ts`). Without it, Admin refuses Growth's reads. */
  presence?: SuitePresence;
  env?: Env;
  /** The process's environment when not given. */
  raw?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  db?: DbOrTx;
  timeoutMs?: number;
}

export const SOURCE_OF: Record<SuiteMaterialApp, StudioSource> = { cape: "calls", recall: "meetings", library: "pages" };
const PERSON_REFUSALS: ReadonlySet<SuiteMintRefusal> = new Set(["not_linked", "no_grant", "identity_suspended", "org_suspended", "cross_org_app"]);
const SAY_SO_REFUSALS: ReadonlySet<SuiteMintRefusal> = new Set(["no_presence", "no_standing_grant"]);
type MintRefusal = "person" | "silent" | "not_allowed";

/**
 * Null when it is not one of a material product's records. A mention (`growth:mention/mnt_...`) is
 * Growth's own: it is read here, never through the suite graph.
 */
export function parseMaterialId(id: unknown): { app: MaterialApp; ref: string; type: string } | null {
  if (typeof id !== "string") return null;
  if (mentionIdOf(id)) return { app: "growth", ref: id.slice("growth:".length), type: "mention" };
  const colon = id.indexOf(":");
  const app = id.slice(0, colon);
  const ref = id.slice(colon + 1);
  if (colon < 1 || !isSuiteMaterialApp(app)) return null;
  const parsed = parseMaterialRef(app, ref);
  return parsed ? { app, ref, type: parsed.type } : null;
}

interface Peer {
  admin: { origin: string; secret: string };
  presence?: SuitePresence;
  fetchImpl: typeof fetch;
  timeoutMs: number;
  origins: Map<SuiteMaterialApp, string>;
  unavailable: Unavailable[];
  /** Its asks are minted by nobody and answered in this process. */
  practiceLibrary: string | null;
}

async function peerFor(sources: readonly StudioSource[], opts: MaterialOptions): Promise<Peer> {
  const e = opts.env ?? env();
  const raw = opts.raw ?? process.env;
  const settings = await getStudioSettings(opts.db ?? getDb());
  const origins = new Map<SuiteMaterialApp, string>();
  const unavailable: Unavailable[] = [];
  // Material off on this server: no source exists, so nothing is minted or asked and nothing is named as
  // unavailable.
  const practice = practiceLibraryDir(e);
  for (const source of materialOn(e) ? sources : []) {
    const app = SOURCE_APP[source];
    // The practice Library of a preview needs no Admin: it answers in this process
    // (`./practice-library.ts`).
    const origin = app === "library" && practice ? PRACTICE_LIBRARY_ORIGIN : adminConnected(e) ? originFor(app, raw) : null;
    if (!origin) unavailable.push({ source, why: "not_connected" });
    else if (!settings.read[source]) unavailable.push({ source, why: "off" });
    else origins.set(app, origin.replace(/\/+$/, ""));
  }
  return {
    admin: { origin: (e.CODEFOX_AUTH_ORIGIN ?? "").replace(/\/+$/, ""), secret: e.CODEFOX_AUTH_FEED_SECRET ?? "" },
    ...(opts.presence ? { presence: opts.presence } : {}),
    fetchImpl: opts.fetchImpl ?? ((input, init) => globalThis.fetch(input, init)),
    timeoutMs: opts.timeoutMs ?? MATERIAL_TIMEOUT_MS,
    origins,
    unavailable,
    practiceLibrary: practice,
  };
}

/**
 * A token per ask, or a refusal. `person`: Admin refused them; `silent`: no answer; `not_allowed`: no
 * proof the person asked, or no standing say-so for a routine.
 */
async function mint(peer: Peer, asker: { id: string }, every: Array<{ app: SuiteMaterialApp; op: SuiteReadOp }>): Promise<Map<string, { token: string } | { refused: MintRefusal }>> {
  const out = new Map<string, { token: string } | { refused: MintRefusal }>();
  // The practice Library's asks need no token.
  const practice = peer.practiceLibrary !== null;
  for (const a of every) if (practice && a.app === "library") out.set(suiteMintKey(a.app, a.op), { token: "practice-library" });
  const asks = every.filter((a) => !(practice && a.app === "library"));
  if (!asks.length) return out;
  const request = buildSuiteMintRequest({ appUserId: asker.id, asks, ...(peer.presence ? { presence: peer.presence } : {}) });
  const minted = await askPeer(readTokensMint, request, {
    from: "growth", to: "management", peer: peer.admin, timeoutMs: peer.timeoutMs, fetchImpl: peer.fetchImpl,
  });
  // Down, slow or not JSON: every ask is silent, below.
  const raw: unknown = minted.ok ? minted.data : null;
  for (const [key, r] of readSuiteMintAnswer(raw, request)) out.set(key, r.ok ? { token: r.token } : { refused: SAY_SO_REFUSALS.has(r.refused) ? "not_allowed" : PERSON_REFUSALS.has(r.refused) ? "person" : "silent" });
  return out;
}

/** Its JSON, `refused` for a 401 or 403 (the person sees nothing), or null for no answer. */
async function ask(peer: Peer, app: SuiteMaterialApp, token: string, request: unknown): Promise<unknown | "refused" | null> {
  try {
    const fetchImpl = app === "library" && peer.practiceLibrary ? practiceLibraryFetch(peer.practiceLibrary) : peer.fetchImpl;
    const res = await readAsPerson({ origin: peer.origins.get(app)!, token, request, timeoutMs: peer.timeoutMs, fetchImpl });
    if (!res.ok && res.why === "status" && (res.status === 401 || res.status === 403)) return "refused";
    if (!res.ok) return null;
    const raw: unknown = res.data;
    return typeof raw === "object" && raw !== null && (raw as { v?: unknown }).v === SUITE_GRAPH_VERSION ? raw : null;
  } catch {
    return null;
  }
}

const KIND_OF: Record<string, MaterialItem["kind"]> = MATERIAL_KIND;

/** Newest first, at most 20 from each source; the last 14 days when neither `q` nor `since` is given. */
export async function findMaterial(
  asker: { id: string },
  input: { kinds?: ReadonlyArray<"call" | "meeting" | "page">; q?: string; since?: Date; limit?: number },
  opts: MaterialOptions = {},
): Promise<{ items: MaterialItem[]; unavailable: Unavailable[] }> {
  const kinds = input.kinds?.length ? input.kinds : (["call", "meeting", "page"] as const);
  const sources = STUDIO_SOURCES.filter((s) => kinds.includes(({ calls: "call", meetings: "meeting", pages: "page" } as const)[s]));
  const peer = await peerFor(sources, opts);
  const apps = [...peer.origins.keys()];
  if (!apps.length) return { items: [], unavailable: peer.unavailable };
  const q = input.q?.trim() || undefined;
  const sinceAt = input.since ?? (q ? undefined : new Date(Date.now() - 14 * 86_400_000));
  const since = sinceAt?.toISOString();
  const request = buildSuiteMaterialFind({ ...(q ? { q: q.slice(0, 200) } : {}), ...(since ? { since } : {}), limit: Math.min(input.limit ?? SUITE_FIND_MAX, SUITE_FIND_MAX) });
  const tokens = await mint(peer, asker, apps.map((app) => ({ app, op: "find" as const })));
  const answers = await Promise.all(
    apps.map(async (app) => {
      const t = tokens.get(suiteMintKey(app, "find"));
      if (!t || !("token" in t)) return { app, items: [] as MaterialItem[], silent: !t || t.refused === "silent", notAllowed: !!t && t.refused === "not_allowed" };
      const raw = await ask(peer, app, t.token, request);
      if (raw === "refused") return { app, items: [], silent: false, notAllowed: false };
      if (raw === null) return { app, items: [], silent: true, notAllowed: false };
      const items = readSuiteMaterialFind(raw, { app, request, origin: peer.origins.get(app) }).map((r) => ({
        id: `${app}:${r.ref}`,
        app,
        kind: KIND_OF[r.ref.slice(0, r.ref.indexOf("/"))]!,
        title: r.title,
        detail: r.detail,
        at: r.at ?? null,
        url: r.url,
      }));
      return { app, items, silent: false, notAllowed: false };
    }),
  );
  const unavailable = [
    ...peer.unavailable,
    ...answers.filter((a) => a.silent).map((a) => ({ source: SOURCE_OF[a.app], why: "no_answer" as const })),
    ...answers.filter((a) => a.notAllowed).map((a) => ({ source: SOURCE_OF[a.app], why: "not_allowed" as const })),
  ];
  const items = answers.flatMap((a) => a.items).sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  return { items, unavailable };
}

/**
 * `null` when they may not (or it is gone); `"no_answer"` when its product or Admin did not answer, or
 * the source is off or not connected; `"not_allowed"` when Admin wants the person's say-so.
 */
export async function readMaterial(asker: { id: string }, materialId: string, opts: MaterialOptions = {}): Promise<ReadMaterial | null | Unread> {
  // A mention is Growth's own data: read here, whatever Settings, Writing and this server's material
  // switch say.
  const mention = mentionIdOf(materialId);
  if (mention) return readMentionMaterial(opts.db ?? getDb(), asker, mention);
  const id = parseMaterialId(materialId);
  if (!id || id.app === "growth" || !materialOn(opts.env ?? env())) return null;
  // A practice Library page is never asked of a real Library: with the practice off it is gone.
  if (id.app === "library" && isPracticeLibraryRef(id.ref) && !practiceLibraryDir(opts.env ?? env())) return null;
  const peer = await peerFor([SOURCE_OF[id.app]], opts);
  if (!peer.origins.has(id.app)) return "no_answer";
  const tokens = await mint(peer, asker, [{ app: id.app, op: "material" }]);
  const t = tokens.get(suiteMintKey(id.app, "material"));
  if (!t || !("token" in t)) return t?.refused === "person" ? null : t?.refused === "not_allowed" ? "not_allowed" : "no_answer";
  const request = buildSuiteMaterialRead(id.ref);
  const raw = await ask(peer, id.app, t.token, request);
  if (raw === "refused") return null;
  if (raw === null) return "no_answer";
  const m = readSuiteMaterial(raw, { app: id.app, request, origin: peer.origins.get(id.app) });
  return m ? { ...m, id: `${id.app}:${m.ref}` } : null;
}
