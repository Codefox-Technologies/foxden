/**
 * Library reads a phone call from Cape (H14, "Phone calls filed"), on
 * `@codefox/shared/contracts/library-cape.ts`: one message to Cape's suite door (`call.read`), signed with
 * the pair's secret (`LIBRARY_CAPE_SECRET`), answered in the request. What it cannot get is said, never guessed: not paired,
 * unreachable, refused, or an answer that does not read.
 *
 * A Cape call is kept in `brain_calls` beside Arctic's, as `cape:<Cape's call id>` ({@link capeMeetingId}), so the
 * listener places, files, waits on, forgets and redacts it by the same rules (./file.ts). It is held as not shared
 * with the organisation: Cape has no such notion (a call there is seen by admins, team leads and the agents on it), so
 * it never goes to the space for calls with no company, and the moment's switch is a person's choice, made on screen
 * where it says who will read the notes.
 *
 * What a page is made of is what Cape answers and nothing else: the call's facts, the outcome, the agent's note, Cape's
 * summary and follow-up, the Fennec contact Cape holds the other party as. Never the transcript, the recording or the
 * number: the contract has no field for any of them.
 */
import { type CapeCall, type CapeCallAnswer } from "@codefox/shared/contracts/library-cape.ts";
import { callRead } from "@codefox/shared/suite/app-messages.ts";
import { askPeer } from "@codefox/shared/suite/call.ts";
import { capePeer, env, type Env } from "@/lib/config/env";
import type { BrainCallPayload } from "@/lib/db/schema";

export type CapeFailure = "not_configured" | "unreachable" | "refused" | "unreadable";
/** `origin`: the Cape address this Vulpes reached, on which a call's page draws its link (the answer names a path only). */
export type CapeRead = { ok: true; answer: CapeCallAnswer; origin: string } | { ok: false; why: CapeFailure };

/** What each failure means to a person reading a screen about it. */
export const CAPE_WORDS: Record<CapeFailure, string> = {
  not_configured: "This Vulpes cannot reach Cape: it does not know Cape's address yet, which whoever looks after the server sets.",
  unreachable: "Cape did not answer just now.",
  refused: "Cape refused the request: check LIBRARY_CAPE_SECRET on both sides.",
  unreadable: "Cape's answer could not be read: it may be older than this Vulpes.",
};

const PREFIX = "cape:";
const TIMEOUT_MS = 10_000;

/** A Cape call's key among the brain's calls. No Arctic meeting id starts so (receive.ts refuses one that does). */
export const capeMeetingId = (callId: string) => `${PREFIX}${callId}`;
export const isCapeCall = (meetingId: string) => meetingId.startsWith(PREFIX);
export const capeCallId = (meetingId: string) => meetingId.slice(PREFIX.length);
/** Every phone call among the brain's calls, as a LIKE pattern on `meeting_id` (the prefix holds no wildcard). */
export const CAPE_CALLS_LIKE = `${PREFIX}%`;

export interface CapeDeps {
  env?: Env;
  fetchImpl?: typeof fetch;
}

/** Reads one call of the organisation from Cape. Never throws. */
export async function readCapeCall(organisationId: string, callId: string, deps: CapeDeps = {}): Promise<CapeRead> {
  const peer = capePeer(deps.env ?? env());
  if (!peer) return { ok: false, why: "not_configured" };
  const r = await askPeer(callRead, { type: "library.call.read", orgId: organisationId, callId }, { from: "library", to: "cape", peer, timeoutMs: TIMEOUT_MS, fetchImpl: deps.fetchImpl });
  if (!r.ok) {
    if (r.why === "status" && (r.status === 401 || r.status === 403)) return { ok: false, why: "refused" };
    // A Cape that is deploying, or not paired with Library yet (503), is asked again.
    return { ok: false, why: r.why === "unreadable" ? "unreadable" : "unreachable" };
  }
  // A link is drawn on a page: only ever on the Cape this Vulpes reached, joined to the path the contract allows.
  return { ok: true, answer: r.data, origin: peer.origin };
}

/**
 * What a phone call is held as while it is not filed (waiting, or back to waiting): its facts, as the event gave them,
 * never its words (the outcome, the note, the summary, the follow-up). Its words are kept only once it is placed.
 */
export function capeFacts(p: BrainCallPayload): BrainCallPayload {
  return { ...p, sourceUrl: null, summary: null, notes: null, phone: p.phone && { direction: p.phone.direction, contactId: p.phone.contactId, outcome: null, summary: [], followUp: null, note: null } };
}

/** What a call's page is made of, from Cape's answer: the shape every call the brain keeps has (./render.ts). */
export function capePayload(call: CapeCall, origin: string): BrainCallPayload {
  return {
    title: call.direction === "inbound" ? "Inbound phone call" : "Outbound phone call",
    startedAt: call.startedAt,
    durationSec: call.durationSec,
    sourceUrl: `${origin}${call.path}`,
    attendees: [],
    summary: null,
    notes: null,
    phone: { direction: call.direction, contactId: call.fennecContactId, outcome: call.outcome, summary: call.summary, followUp: call.followUp, note: call.note },
  };
}
