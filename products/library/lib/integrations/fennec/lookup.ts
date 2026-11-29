/**
 * Library's lookups to Fennec for a room linked to a deal, on
 * `@codefox/shared/contracts/library-fennec.ts`: the deal's facts (its company, its contacts as suggested
 * invitees, its owner, its pipeline's paper kinds), the state of its own document of one kind, its
 * company's brand kit, and the signing link's outsider-delivery decision, which is Fennec's to make.
 *
 * Each is one POST to Fennec's `FENNEC_LIBRARY_LOOKUP_PATH`, signed over the exact bytes with the pair's
 * secret, answered in the request and read with the shared answer schemas, never one of Library's own.
 * A lookup gives up at `LIBRARY_GATE_RECONCILE_BUDGET_MS` (how long a source has to answer) or when its
 * caller's signal aborts. What it cannot get is said, never guessed: not set up, unreachable, refused, or
 * an answer that does not read. A signing link Fennec does not allow, or an answer about one that does not
 * parse, is a deny (`readOutsiderDeliveryAnswer`). So is a room's reference to a document version Fennec keeps
 * (phase 4, `askDocumentView`), asked over the same lookup with the purpose `view`.
 */
import {
  buildLibraryLookup,
  FENNEC_LIBRARY_LOOKUP_PATH,
  fennecBrandKitAnswerSchema,
  fennecDealAnswerSchema,
  fennecDealDocumentAnswerSchema,
  fennecPlacementAnswerSchema,
  fennecUpcomingAnswerSchema,
  signLibraryToFennec,
  type FennecBrandKitAnswer,
  type FennecDealAnswer,
  type FennecDealDocumentAnswer,
  type FennecPlacementAnswer,
  type FennecUpcomingAnswer,
  type LibraryLookup,
} from "@codefox/shared/contracts/library-fennec.ts";
import { buildOutsiderDeliveryRequest, denyOutsider, readOutsiderDeliveryAnswer, type OutsiderDeliveryAnswer, type OutsiderDeliveryRequest } from "@codefox/shared/contracts/outsider-delivery.ts";
import { fennecPeer, gateSettings } from "@/lib/config/env";
import { newId } from "@/lib/ids";

export type LookupFailure = "not_configured" | "unreachable" | "refused" | "unreadable";
export type Looked<T> = { ok: true; answer: T } | { ok: false; why: LookupFailure };

export interface LookupOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** What each failure means to a person reading a screen about it. */
export const LOOKUP_WORDS: Record<LookupFailure, string> = {
  not_configured: "This Vulpes is not connected to Fennec.",
  unreachable: "Fennec did not answer just now.",
  refused: "Fennec refused the request: check the pair's secret on both sides.",
  unreadable: "Fennec's answer could not be read.",
};

async function post(lookup: LibraryLookup, opts: LookupOptions): Promise<{ ok: true; body: unknown } | { ok: false; why: LookupFailure }> {
  const peer = fennecPeer();
  if (!peer) return { ok: false, why: "not_configured" };
  const body = JSON.stringify(lookup);
  const signals = [AbortSignal.timeout(opts.timeoutMs ?? gateSettings().budgetMs), ...(opts.signal ? [opts.signal] : [])];
  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(`${peer.origin}${FENNEC_LIBRARY_LOOKUP_PATH}`, {
      method: "POST",
      headers: signLibraryToFennec(body, peer.secret),
      body,
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.any(signals),
    });
  } catch {
    // Never the error itself: it can carry the URL it failed on.
    return { ok: false, why: "unreachable" };
  }
  const answer = await res.json().catch(() => undefined);
  if (res.status === 401 || res.status === 403) return { ok: false, why: "refused" };
  if (!res.ok) return { ok: false, why: "unreachable" };
  return { ok: true, body: answer };
}

async function ask<T>(lookup: LibraryLookup, schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }, opts: LookupOptions): Promise<Looked<T>> {
  const got = await post(lookup, opts);
  if (!got.ok) return got;
  const parsed = schema.safeParse(got.body);
  return parsed.success ? { ok: true, answer: parsed.data } : { ok: false, why: "unreadable" };
}

export function readDeal(organisationId: string, dealId: string, opts: LookupOptions = {}): Promise<Looked<FennecDealAnswer>> {
  return ask(buildLibraryLookup({ type: "library.deal.read", orgId: organisationId, id: newId("lku"), dealId }), fennecDealAnswerSchema, opts);
}

export function readDealDocument(organisationId: string, dealId: string, kind: string, opts: LookupOptions = {}): Promise<Looked<FennecDealDocumentAnswer>> {
  return ask(buildLibraryLookup({ type: "library.deal-document.read", orgId: organisationId, id: newId("lku"), dealId, kind }), fennecDealDocumentAnswerSchema, opts);
}

/**
 * Where a call belongs (the brain's listener, B2): the companies Fennec files these outside addresses under, each with
 * its open deal. Addresses go only to the Fennec this install is paired with, and only those of people on a call
 * Arctic shared with the organisation. A phone call (H14) names its other party by the Fennec contact Cape holds them
 * as (`contactIds`), sent only when there is one, so an Arctic call's message is what it always was.
 */
export function placeContacts(organisationId: string, emails: string[], opts: LookupOptions & { contactIds?: string[] } = {}): Promise<Looked<FennecPlacementAnswer>> {
  const { contactIds, ...rest } = opts;
  return ask(
    buildLibraryLookup({ type: "library.contacts.place", orgId: organisationId, id: newId("lku"), emails, ...(contactIds?.length ? { contactIds } : {}) }),
    fennecPlacementAnswerSchema,
    rest,
  );
}

/**
 * The meetings coming up with these companies' people (the brain's briefings, B4), from the invites Fennec's calendar
 * sync keeps on its contacts' timelines, starting inside `[from, to)`. Library names only companies its client spaces
 * are linked to. An older Fennec refuses the type: read, like any failure, as no meetings known.
 */
export function upcomingMeetings(organisationId: string, companyIds: string[], from: Date, to: Date, opts: LookupOptions = {}): Promise<Looked<FennecUpcomingAnswer>> {
  return ask(
    buildLibraryLookup({ type: "library.meetings.upcoming", orgId: organisationId, id: newId("lku"), companyIds, from: from.toISOString(), to: to.toISOString() }),
    fennecUpcomingAnswerSchema,
    opts,
  );
}

export function readBrandKit(organisationId: string, companyId: string, opts: LookupOptions = {}): Promise<Looked<FennecBrandKitAnswer>> {
  return ask(buildLibraryLookup({ type: "library.company.brand-kit", orgId: organisationId, id: newId("lku"), companyId }), fennecBrandKitAnswerSchema, opts);
}

/**
 * The signing link of the deal's own document, for one reader, if Fennec allows it: only the paper's
 * signatory, with an address a code proved in this room. Anything else, Fennec unreachable included, is
 * a deny. The URL is a bearer credential: the caller hands it to that reader at once and keeps nothing.
 */
export async function askSigningLink(
  input: { organisationId: string; dealId: string; kind: string; outsider: { email: string; verified: boolean }; room: { id: string; name: string } },
  opts: LookupOptions = {},
): Promise<OutsiderDeliveryAnswer> {
  return askDelivery(input.organisationId, { purpose: "signing", item: { app: "fennec", type: "deal-document", dealId: input.dealId, kind: input.kind }, outsider: input.outsider, room: input.room }, opts);
}

/**
 * A room's reference to one version of a document Fennec keeps (phase 4), for one reader:
 * Fennec allows it only while it keeps its own documents, the version is there and still hashes to `sha256`, and
 * the document may go outside. Anything else, Fennec unreachable included, is a deny. The URL is the version's file
 * on Fennec's origin, which Library's server fetches at once and never keeps.
 */
export function askDocumentView(
  input: { organisationId: string; documentId: string; versionId: string; sha256: string; outsider: { email: string; verified: boolean }; room: { id: string; name: string } },
  opts: LookupOptions = {},
): Promise<OutsiderDeliveryAnswer> {
  const item = { app: "fennec" as const, type: "document-version" as const, documentId: input.documentId, versionId: input.versionId, sha256: input.sha256 };
  return askDelivery(input.organisationId, { purpose: "view", item, outsider: input.outsider, room: input.room }, opts);
}

async function askDelivery(organisationId: string, request: Omit<OutsiderDeliveryRequest, "v">, opts: LookupOptions): Promise<OutsiderDeliveryAnswer> {
  let delivery;
  try {
    delivery = buildOutsiderDeliveryRequest(request);
  } catch {
    return denyOutsider("unreadable");
  }
  const got = await post(buildLibraryLookup({ type: "library.outsider.delivery", orgId: organisationId, id: newId("lku"), delivery }), opts);
  if (!got.ok) return denyOutsider(got.why === "not_configured" ? "not_configured" : "unavailable");
  return readOutsiderDeliveryAnswer(got.body);
}
