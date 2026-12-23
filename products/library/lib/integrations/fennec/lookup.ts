/**
 * Library's lookups to Fennec, each one POST signed over the exact bytes with the pair's secret. One gives
 * up at `LIBRARY_GATE_RECONCILE_BUDGET_MS` or when its caller's signal aborts. What it cannot get is said,
 * never guessed. A signing link or document view Fennec does not allow, or an answer about one that does
 * not parse, is a deny.
 */
import { askPeer } from "@codefox/shared/suite/call.ts";
import { roomLookup } from "@codefox/shared/suite/fennec-messages.ts";
import {
  buildLibraryLookup,
  fennecBrandKitAnswerSchema,
  fennecDealAnswerSchema,
  fennecDealDocumentAnswerSchema,
  fennecPlacementAnswerSchema,
  fennecUpcomingAnswerSchema,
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

export const LOOKUP_WORDS: Record<LookupFailure, string> = {
  not_configured: "This Vulpes is not connected to Fennec.",
  unreachable: "Fennec did not answer just now.",
  refused: "Fennec refused the request: check the pair's secret on both sides.",
  unreadable: "Fennec's answer could not be read.",
};

async function post(lookup: LibraryLookup, opts: LookupOptions): Promise<{ ok: true; body: unknown } | { ok: false; why: LookupFailure }> {
  const peer = fennecPeer();
  if (!peer) return { ok: false, why: "not_configured" };
  const r = await askPeer(roomLookup, lookup, { from: "library", to: "fennec", peer,
    timeoutMs: opts.timeoutMs ?? gateSettings().budgetMs, signal: opts.signal, fetchImpl: opts.fetchImpl });
  if (r.ok) return { ok: true, body: r.data };
  // A 2xx that is not JSON is an answer of nothing: the reader below says it is unreadable.
  if (r.why === "unreadable") return { ok: true, body: undefined };
  if (r.why === "status" && (r.status === 401 || r.status === 403)) return { ok: false, why: "refused" };
  return { ok: false, why: "unreachable" };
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
 * The companies Fennec files these outside addresses under, each with its open deal. Addresses go only to
 * the paired Fennec. `contactIds` names a phone call's other party, sent only when there is one.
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
 * Starting inside `[from, to)`. Library names only companies its client spaces are linked to. An older
 * Fennec refuses the type: read, like any failure, as no meetings known.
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
 * Only the paper's signatory, with an address a code proved in this room. Anything else, Fennec
 * unreachable included, is a deny. The URL is a bearer credential: hand it to that reader at once and keep
 * nothing.
 */
export async function askSigningLink(
  input: { organisationId: string; dealId: string; kind: string; outsider: { email: string; verified: boolean }; room: { id: string; name: string } },
  opts: LookupOptions = {},
): Promise<OutsiderDeliveryAnswer> {
  return askDelivery(input.organisationId, { purpose: "signing", item: { app: "fennec", type: "deal-document", dealId: input.dealId, kind: input.kind }, outsider: input.outsider, room: input.room }, opts);
}

/**
 * Allowed only while Fennec keeps its own documents, the version still hashes to `sha256`, and the
 * document may go outside. Anything else, Fennec unreachable included, is a deny. The server fetches the
 * URL at once and never keeps it.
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
