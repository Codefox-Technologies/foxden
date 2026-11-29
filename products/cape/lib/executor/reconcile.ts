import { and, eq, inArray, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { commands, commandSubmissions, operations, unresolvedExecutions } from "@/lib/db/schema/executor";
import { adapterBindings } from "@/lib/db/schema/observations";
import { recordings } from "@/lib/db/schema/recordings";
import { reconciliationLookups } from "@/lib/db/schema/reconciliation";
import { decide, type Decision } from "@/lib/engine/decide";
import type { EngineLease } from "@/lib/engine/lease";
import { tickItem } from "@/lib/engine/tick-item";
import { newId } from "@/lib/ids";
import { correlateRecordingStart } from "./correlate";
import { holdReadMatches } from "./cleanup";
import { admissions, interactions, legs, mediaSessions } from "@/lib/db/schema/engine";
import { agentAuthorityCurrent, effectJoin } from "@/lib/engine/observe";
import { JOIN_READ_DRIVERS, joinReadEffectsAfterDeadline } from "@/lib/engine/join-evidence";
import { onHoldRead, queueTermination, retireExpiredTerminations } from "@/lib/engine/reattach";
import { onExternalGone } from "@/lib/engine/transfer";
import { onOutboundLegEnded } from "@/lib/engine/outbound";
import { resendUncertainRedirect } from "@/lib/engine/voicemail";
import { onRecordingCommandRead, readMeaning } from "@/lib/engine/recording-pause";
import { memberSetMatches, onMemberSetRead } from "@/lib/engine/supervise";
import { acceptOnEvidence, appendUnresolvedEvidence, evidenceEntry } from "./evidence";
import { lockExecutorLease, type ExecutorLease } from "./lease";
import { sendLeases } from "./submissions";
import type { ProviderMutations, ProviderReads } from "@/lib/driver/types";
import { getDriver } from "@/lib/driver";
import { driverConfig } from "@/lib/driver/config";

/**
 * The reconciler (`05` v3 RN-8/RN-9, `06` r2 ES-15–ES-18): it settles
 * `uncertain` commands against provider state, one targeted lookup per
 * schedule step, and never by time.
 *
 * What it may conclude, and nothing else:
 *  - the resource the command asked for is **found** → `accepted` (ES-6: the
 *    lookups "promote `execution-unknown` to `accepted` when they find the
 *    resource"), and an open unresolved record is closed by that evidence;
 *  - the resource is **absent** → `absent-now`, which settles the command only
 *    where the kind declares absence to BE its desired end state (ES-7 /
 *    RN-4: terminating a leg). For every other kind it settles nothing;
 *  - anything else — present but unchanged, ambiguous, an error, no lookup
 *    for this kind — is `execution-unknown` and changes no state.
 * `never-executed` is never produced here (ES-4 has three sources and a lookup
 * is none of them; `0010` makes the value unrepresentable in the log), and
 * nothing is re-sent: resolving uncertainty never dispatches (ES-13, FX-6).
 * The one exception is the founder's ruling (`REDIRECT` below):
 * a max-wait redirect a read finds not taken is decided once more, as a NEW
 * command the executor then dispatches; the uncertain one is never re-sent.
 * The other is the orchestrator's ruling on tw-parity review C1:
 * on a driver whose only proof of a recording pause is the update's own
 * response (Twilio), the lookup for an uncertain `recording.pause` IS that
 * convergent update sent again, and its response the evidence (`recordingCommand`).
 *
 * After the last step (30 min) an `uncertain` command becomes `unresolved` —
 * terminal and honest — with its open record and an alert (RN-9: `page` for a
 * chargeable effect, otherwise `warn`); a `warn` is raised at the 5 min step.
 * The record stays open until later evidence closes it (ES-16).
 *
 * **Generic over command kinds.** A kind is covered by adding one entry to
 * `RECONCILERS`: its lookup, whether absence settles it, and any binding the
 * evidence must write. A kind without an entry is still carried through the
 * schedule to `unresolved`; it is just never promoted by a lookup.
 */

/** RN-8 / ES-17: after the first dispatch. XP-1 tunes the first step once measured. */
export const RN8_STEPS_MS = [10_000, 60_000, 300_000, 1_800_000] as const;
const WARN_STEP = 2, LAST_STEP = RN8_STEPS_MS.length - 1;
/** The instance driver's terminal call statuses, and the prefix of every
 * `lookupKind` (`${driver}.${read}`, stored in `reconciliation_lookups`). */
const isEnded = (status: string) => getDriver().isTerminalCallStatus(status);
const provider = () => driverConfig().id;

type Command = typeof commands.$inferSelect;
type Binding = typeof adapterBindings.$inferSelect;
export type LookupResultKind = "found" | "absent" | "present-unchanged" | "ambiguous" | "error" | "unsupported";
export interface LookupResult { result: LookupResultKind; detail: Record<string, unknown> }
export interface LookupContext { command: Command; leg: Binding | null; reads: ProviderReads;
  /** Review C1: the one mutation a lookup may send (an uncertain pause on a `proof: "response"` driver), with the leases
   * it is sent under (REVIEW-2 m1). Absent in a takeover's inventory, which only reads; RN-8's schedule carries it. */
  sender?: { mutations: Pick<ProviderMutations, "setRecordingPaused">; engine: EngineLease; executor: ExecutorLease; sendBudgetMs: number } }
export interface KindReconciler {
  lookupKind: string;
  /** ES-7: true only where the provider's absence IS the desired end state. */
  absenceSettles: boolean;
  lookup(ctx: LookupContext): Promise<LookupResult>;
  /** Any binding the settling evidence must write, inside its transaction.
   * Returning false refuses the settlement (e.g. a correlation lost a race). */
  settle?(d: Decision, ctx: LookupContext, found: LookupResult): Promise<boolean>;
  /** The effect can only happen on its live leg: once the provider reports the
   * call ended with no effect found, nothing further can execute, so the
   * schedule stops there (see `applyLookup`). */
  legEndedIsFinal?: boolean;
  /** Review EA B1: false where a failed lookup must leave only its own command
   * uncertain rather than fail the whole takeover inventory (and with it every
   * dispatch, until RN-8's last step). Default true (F5's general case is open). */
  inventoryErrorFails?: boolean;
  /** A scheduled lookup (`step`) that settled nothing: what the kind must SAY
   * about it at once, inside the same decision (review EA A2's page). */
  onUnsettled?(d: Decision, ctx: LookupContext, found: LookupResult, step: number): Promise<void>;
}

async function segmentBinding(segmentId: string) {
  const [b] = await db.select().from(adapterBindings).where(and(eq(adapterBindings.ourKind, "recording_segment"), eq(adapterBindings.ourId, segmentId)));
  return b ?? null;
}

/** A segment-starting command (`SEGMENT_KINDS`): the recording on its call is the evidence. */
async function segmentLookup({ command, leg, reads }: LookupContext, fetchEndWhenAbsent: boolean): Promise<LookupResult> {
  if (!leg) return { result: "unsupported", detail: { reason: "leg_binding_missing" } };
  const listed = await reads.listCallRecordings(leg.providerScope, leg.providerId);
  const own = await segmentBinding(String(command.desiredEffect.segmentId));
  const ended = async (detail: Record<string, unknown>): Promise<LookupResult> => {
    if (!fetchEndWhenAbsent) return { result: "absent", detail };
    const call = await reads.fetchCall(leg.providerScope, leg.providerId);
    return { result: "absent", detail: { ...detail, callStatus: call?.status ?? null, legEnded: !!call && isEnded(call.status) } };
  };
  // Already bound (the response arrived, or a callback correlated it):
  // the recording being listed is the evidence; absence of it is not.
  if (own) {
    const hit = listed.find(r => r.sid === own.providerId);
    return hit ? { result: "found", detail: { recordingSid: hit.sid, recordingStatus: hit.status, bound: true } } : ended({ listed: listed.length, bound: true });
  }
  const sids = listed.map(r => r.sid);
  const taken = sids.length ? await db.select({ sid: adapterBindings.providerId }).from(adapterBindings).where(and(eq(adapterBindings.ourKind, "recording_segment"),
    eq(adapterBindings.providerScope, leg.providerScope), inArray(adapterBindings.providerId, sids))) : [];
  const unbound = listed.filter(r => !taken.some(t => t.sid === r.sid));
  if (unbound.length === 0) return ended({ listed: listed.length });
  if (unbound.length > 1) return { result: "ambiguous", detail: { listed: listed.length, unbound: unbound.length } };
  return { result: "found", detail: { recordingSid: unbound[0].sid, recordingStatus: unbound[0].status, bound: false } };
}
/** Bind a recording found by lookup: the same one-candidate rule as a callback (EX-17). */
async function settleSegment(d: Decision, { command, leg }: LookupContext, found: LookupResult): Promise<boolean> {
  if (found.detail.bound === true) return true;
  const correlated = await correlateRecordingStart(d.tx, leg!.providerScope, leg!.providerId, String(found.detail.recordingSid));
  if (correlated.outcome !== "bound" || correlated.command.id !== command.id) return false;
  const next = found.detail.recordingStatus === "in-progress" ? "capturing" : found.detail.recordingStatus === "completed" ? "stopped" : null;
  if (next) await d.tx.update(recordings).set({ state: next }).where(and(eq(recordings.id, String(command.desiredEffect.recordingId)), eq(recordings.state, "planned")));
  await d.event("recording.correlated", { commandId: command.id, segmentId: correlated.binding.ourId, recordingId: String(command.desiredEffect.recordingId),
    by: "lookup", recordingStatus: found.detail.recordingStatus }, scopeOf(command));
  return true;
}
/** Slice 1's voicemail answer (in-band TwiML) and max-wait redirect: a recording
 * on the call proves the document ran; a caller who hung up during the prompt
 * leaves none, and once the call has ended nothing more can happen. */
const VOICEMAIL: KindReconciler = {
  get lookupKind() { return `${provider()}.call.recordings.list+call.fetch`; },
  absenceSettles: false,
  legEndedIsFinal: true,
  lookup: ctx => segmentLookup(ctx, true),
  settle: settleSegment,
};

/** The caller's leg read in the room their call was queued in: the bound room, else the one our
 * document named (`findConference`). null: no room to read. Throws what the reads throw. */
async function customerInRoom({ command, leg, reads }: LookupContext): Promise<boolean | null> {
  if (!leg || !command.interactionId) return null;
  const [session] = await db.select({ id: mediaSessions.id }).from(mediaSessions)
    .where(and(eq(mediaSessions.interactionId, command.interactionId), eq(mediaSessions.kind, "main-customer"))).orderBy(mediaSessions.createdAt).limit(1);
  if (!session) return null;
  const [room] = await db.select().from(adapterBindings).where(and(eq(adapterBindings.ourId, session.id), eq(adapterBindings.ourKind, "media_session"),
    eq(adapterBindings.driver, driverConfig().id), eq(adapterBindings.providerScope, leg.providerScope)));
  const conferenceSid = room?.providerId ?? (reads.findConference ? await reads.findConference(leg.providerScope, session.id) : null);
  if (!conferenceSid) return null;
  return !!(await reads.fetchParticipant(leg.providerScope, conferenceSid, leg.providerId));
}

/**
 * MW-1's max-wait redirect: VOICEMAIL's evidence, plus — when there is none and
 * the call is still live — whether the caller is still in the queue's room.
 * Review EA A2 (finding F1): a redirect that did not take leaves the caller on
 * hold audio with no agent path (the visit timed out), and before this only
 * RN-9's `warn` at 5 min and the `unresolved` warn at 30 min said so. From
 * step 1 (60 s after the send, long after a redirect that ran would have moved
 * them and started its `<Record>`) a read that finds them still in the room
 * pages `caller_stranded` at once, once per redirect.
 *
 * The command itself is never sent again (ES-13). FOUNDER'S RULING
 *  (the ES-13 exception the review proposed): on this same read the
 * visit's redirect is decided ONCE more, as a new command
 * (`resendUncertainRedirect` in `lib/engine/voicemail.ts`, which says how it is
 * bounded and what the caller hears at worst); only where that is not
 * admissible — a re-send already made, attempts spent — does the read page.
 *
 * Once a re-send exists, two voicemail documents may have run on the call, so
 * an UNBOUND recording found there proves neither one: the lookup of either
 * redirect calls it `ambiguous` and binds nothing (EX-17's rule, made
 * explicit). Their callbacks name their own segment and bind as always.
 */
const REDIRECT: KindReconciler = {
  get lookupKind() { return `${provider()}.call.recordings.list+call.fetch+participant.fetch`; },
  absenceSettles: false,
  legEndedIsFinal: true,
  async lookup(ctx) {
    const found = await segmentLookup(ctx, true);
    if (found.result === "found" && found.detail.bound !== true && await inResendPair(ctx.command))
      return { result: "ambiguous", detail: { ...found.detail, reason: "redirect_resent" } };
    const status = found.detail.callStatus;
    if (found.result !== "absent" || typeof status !== "string" || isEnded(status)) return found;
    try { return { result: "absent", detail: { ...found.detail, callerInRoom: await customerInRoom(ctx) } }; }
    catch (error) { return { result: "absent", detail: { ...found.detail, callerInRoom: null, roomReadError: error instanceof Error ? error.message : String(error) } }; }
  },
  settle: settleSegment,
  async onUnsettled(d, { command }, found, step) {
    if (step < 1 || found.result !== "absent" || found.detail.callerInRoom !== true) return;
    if (await resendUncertainRedirect(d, command.id, { reason: "redirect_not_taken", step, callStatus: found.detail.callStatus,
      callerInRoom: true, recordingsOnCall: found.detail.listed ?? null })) return;
    // A redirect its re-send superseded no longer speaks for the visit: the re-send's own read does.
    const [current] = await d.tx.execute(sql`SELECT 1 FROM queue_visits WHERE redirect_command_id = ${command.id} LIMIT 1`);
    const [raised] = await d.tx.execute(sql`SELECT 1 FROM call_events WHERE interaction_id = ${command.interactionId} AND type = 'alert.raised'
      AND payload->>'commandId' = ${command.id} LIMIT 1`);
    if (!current || raised) return;
    await d.event("alert.raised", { kind: "caller_stranded", reason: "redirect_not_taken", commandId: command.id,
      visitId: command.desiredEffect.visitId ?? null, step, callStatus: found.detail.callStatus }, scopeOf(command));
  },
};

/** A redirect that re-sends another, or that another re-sends (the founder's ruling). */
async function inResendPair(command: Command): Promise<boolean> {
  if (typeof command.desiredEffect.resendOf === "string") return true;
  // Review EB C1: a re-send that failed (refused at the fence or by the provider) never ran, so it makes nothing ambiguous.
  const [row] = await db.execute(sql`SELECT 1 FROM commands WHERE desired_effect->>'kind' = 'call.redirect' AND desired_effect->>'resendOf' = ${command.id}
    AND state NOT IN ('failed', 'cancelled') LIMIT 1`);
  return !!row;
}

/** 0013's menu document: the Gather's action request reaching us proves it ran. That
 * evidence is our own verified receipt, so the "lookup" reads our inbox first; a
 * call that ended with no such request never ran the menu to its end, and nothing
 * more can happen on it (`legEndedIsFinal`). */
const MENU: KindReconciler = {
  get lookupKind() { return `cape.inbox.menu-request+${provider()}.call.fetch`; },
  absenceSettles: false,
  legEndedIsFinal: true,
  async lookup({ command, leg, reads }) {
    if (!leg) return { result: "unsupported", detail: { reason: "leg_binding_missing" } };
    const [chosen] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM call_events WHERE interaction_id = ${command.interactionId} AND type = 'menu.chosen'`);
    if (chosen.n > 0) return { result: "found", detail: { menuRequest: "received" } };
    const call = await reads.fetchCall(leg.providerScope, leg.providerId);
    if (!call) return { result: "absent", detail: { http: 404 } };
    return isEnded(call.status) ? { result: "absent", detail: { callStatus: call.status, legEnded: true } }
      : { result: "present-unchanged", detail: { callStatus: call.status } };
  },
};

/**
 * 0018's external origination (`participant.originate`). The resource it asked
 * for is a call; finding that call is the evidence it executed. With the
 * response lost there is no CallSid, so the lookup reads the room's
 * participants for our `leg_` label (the `Label` we sent), and — once the
 * participant has left — the calls from our number to the destination since
 * the first dispatch, taking only a single unbound candidate (EX-17's
 * one-candidate rule; two is `ambiguous` and binds nothing). Settling binds
 * the CallSid, so the leg's pending and later callbacks attribute; and when
 * the transfer has already moved on (its admission withdrawn) a leg found
 * still up is ended — the termination queued without a binding could not be
 * sent. Absence settles nothing: a lost origination can still be live.
 */
const ORIGINATE: KindReconciler = {
  get lookupKind() { return `${provider()}.call.fetch|${provider()}.conference.participants.list+call.list`; },
  absenceSettles: false,
  async lookup({ command, leg, reads }) {
    if (leg) {
      const call = await reads.fetchCall(leg.providerScope, leg.providerId);
      return call ? { result: "found", detail: { callSid: leg.providerId, callStatus: call.status, bound: true } } : { result: "absent", detail: { http: 404, bound: true } };
    }
    const effect = command.desiredEffect;
    const [room] = await db.select().from(adapterBindings).where(and(eq(adapterBindings.ourId, String(effect.mediaSessionId)),
      eq(adapterBindings.ourKind, "media_session"), eq(adapterBindings.driver, driverConfig().id)));
    if (!room || !reads.listParticipants || !reads.listCalls) return { result: "unsupported", detail: { reason: !room ? "conference_binding_missing" : "no_listing_reads" } };
    // Telnyx slice 6: TeXML lists no labels but fetches a participant BY label — one targeted read.
    // A `completed` participant has left: its call is over, which settles it as an ended call.
    // Review E7 C2: a failed label read is no answer — it must not keep the Calls list from being read.
    let byLabel: { callSid: string; status: string } | null = null, labelError: string | null = null;
    if (reads.fetchParticipantByLabel) {
      try { byLabel = await reads.fetchParticipantByLabel(room.providerScope, room.providerId, String(effect.legId)); }
      catch (error) { labelError = error instanceof Error ? error.message : String(error); }
    }
    if (byLabel && getDriver().ids.call(byLabel.callSid)) return { result: "found", detail: { callSid: byLabel.callSid,
      callStatus: byLabel.status === "completed" ? "completed" : "in-progress", bound: false, by: "participant-label" } };
    const participants = await reads.listParticipants(room.providerScope, room.providerId) ?? [];
    const labelled = participants.filter(p => p.label === effect.legId);
    if (labelled.length === 1) return { result: "found", detail: { callSid: labelled[0].callSid, callStatus: "in-progress", bound: false, by: "participant-label" } };
    const [first] = await db.select({ at: commandSubmissions.preSentAt }).from(commandSubmissions).where(eq(commandSubmissions.commandId, command.id))
      .orderBy(commandSubmissions.preSentAt).limit(1);
    if (!first) return { result: "unsupported", detail: { reason: "never_submitted" } };
    const listed = await reads.listCalls(room.providerScope, { to: String(effect.to), from: String(effect.from), startedAfter: new Date(first.at.getTime() - 5000) });
    const sids = listed.map(c => c.sid);
    const taken = sids.length ? await db.select({ sid: adapterBindings.providerId }).from(adapterBindings).where(and(eq(adapterBindings.ourKind, "leg"),
      eq(adapterBindings.providerScope, room.providerScope), inArray(adapterBindings.providerId, sids))) : [];
    const unbound = listed.filter(c => !taken.some(t => t.sid === c.sid));
    const label = labelError ? { labelError } : {};
    // A label read that failed cannot vouch for absence: without it, an empty list is no answer either.
    if (unbound.length === 0) return labelError ? { result: "error", detail: { participants: participants.length, listed: listed.length, ...label } }
      : { result: "absent", detail: { participants: participants.length, listed: listed.length } };
    if (unbound.length > 1) return { result: "ambiguous", detail: { listed: listed.length, unbound: unbound.length, ...label } };
    return { result: "found", detail: { callSid: unbound[0].sid, callStatus: unbound[0].status, bound: false, by: "call-list", ...label } };
  },
  async settle(d, { command }, found) {
    const effect = command.desiredEffect;
    const legId = String(effect.legId);
    if (found.detail.bound !== true) {
      const [room] = await d.tx.select().from(adapterBindings).where(and(eq(adapterBindings.ourId, String(effect.mediaSessionId)), eq(adapterBindings.ourKind, "media_session")));
      const [bound] = await d.tx.insert(adapterBindings).values({ id: newId("bnd"), driver: driverConfig().id, providerScope: room.providerScope,
        providerId: String(found.detail.callSid), ourKind: "leg", ourId: legId, createdByCommandId: command.id }).onConflictDoNothing().returning();
      if (!bound) return false; // that CallSid is already some other leg's
      await d.event("origination.correlated", { commandId: command.id, legId, by: found.detail.by }, scopeOf(command));
    }
    const [leg] = await d.tx.select().from(legs).where(eq(legs.id, legId)).for("update");
    const [admitted] = await d.tx.select({ id: admissions.id }).from(admissions).where(and(eq(admissions.legId, legId), eq(admissions.state, "admitted")));
    const live = !isEnded(String(found.detail.callStatus));
    const pending = await d.tx.select({ id: commands.id }).from(commands).where(and(sql`${commands.desiredEffect}->>'kind' = 'leg.terminate-obsolete'`,
      sql`${commands.desiredEffect}->>'legId' = ${legId}`, inArray(commands.state, ["pending", "submitted"]),
      // Review DQ A1: a termination past its deadline will never be sent; it must not stand in for a fresh one.
      sql`${commands.deadline} > clock_timestamp()`)).limit(1);
    if (leg && leg.state !== "ended" && !live) {
      // Its end callback came while it was unattributable: the lookup is the evidence now.
      await d.tx.update(legs).set({ state: "ended", endInitiator: "unknown" }).where(eq(legs.id, legId));
      await onExternalGone(d, legId, null, String(found.detail.callStatus));
      // Plan 03 P1: an outbound customer leg found already over — its status is the attempt's result.
      // Review 3a M5: what we know survives the read — our own termination of it is "cancelled by us", and an answer we
      // saw stays an answer (`answered_at`, inside `onOutboundLegEnded`).
      if (leg.attemptId) {
        const [ours] = await d.tx.execute(sql`SELECT 1 FROM commands WHERE desired_effect->>'kind' = 'leg.terminate-obsolete'
          AND desired_effect->>'legId' = ${legId} AND state NOT IN ('cancelled', 'failed') LIMIT 1`);
        await onOutboundLegEnded(d, legId, { callStatus: String(found.detail.callStatus), sipCause: null, answeredTime: null,
          endedByUs: !!ours, causedByObservationId: null });
      }
    } else if (leg && leg.state !== "ended" && !admitted && live && !pending.length) {
      await retireExpiredTerminations(d, legId);
      const { commandId } = await queueTermination(d, { tenantId: command.tenantId, clientId: command.clientId!, interactionId: command.interactionId! }, legId);
      await d.event("origination.late_leg_ended", { commandId: command.id, legId, terminateCommandId: commandId }, scopeOf(command));
    }
    return true;
  },
};

/**
 * Stage 5d (plan 04 Phase 3): a recording's pause and resume. The resource each asked for is the recording's status,
 * so the call's recordings list is the lookup: the status asked for (`paused`, `in-progress`) is found; the recording
 * over (`completed`, or not listed on a call that has ended) is found too — "a completed or absent recording means the
 * call ended: that settles a pause as effected and makes a resume moot"; anything else (the other status, not listed on
 * a live call) proves nothing. Settling applies the read as the executor's own would (`onRecordingCommandRead`):
 * a pause is verified only if no earlier Resume can still undo it, which is why `readAt` travels with the result.
 */
const recordingCommand = (kind: "recording.pause" | "recording.resume"): KindReconciler => ({
  get lookupKind() { return `${provider()}.call.recordings.list+call.fetch`; },
  absenceSettles: false,
  async lookup({ command, leg, reads, sender }) {
    if (!leg) return { result: "unsupported", detail: { reason: "leg_binding_missing" } };
    const own = await segmentBinding(String(command.desiredEffect.segmentId));
    if (!own) return { result: "unsupported", detail: { reason: "recording_binding_missing" } };
    const [{ at }] = await db.execute<{ at: Date }>(sql`SELECT clock_timestamp() AS at`);
    const readAt = new Date(at).toISOString();
    const hit = (await reads.listCallRecordings(leg.providerScope, leg.providerId)).find(r => r.sid === own.providerId);
    let unlistedOnLiveCall: string | null = null;
    if (!hit) {
      const call = await reads.fetchCall(leg.providerScope, leg.providerId);
      if (!call || isEnded(call.status)) return { result: "found", detail: { recordingStatus: "ended", callStatus: call?.status ?? null, readAt } };
      unlistedOnLiveCall = call.status;
    }
    const meaning = hit ? readMeaning(kind, hit.status) : null;
    // Twilio parity: where the list never shows a pause (`proof: "response"`), only "the recording is over" is evidence.
    const capability = getDriver().recordingPause;
    const byResponse = capability !== "unsupported" && capability.proof === "response";
    // Review C1: there, an uncertain pause (its response lost: a timeout, a 5xx after it applied, a restart before the
    // verdict) would never settle, and her Resume stays fenced behind it for the rest of the call. So the pause is sent
    // again — convergent, and nothing newer can be undone by it: a later Resume is fenced behind this very pause, and a
    // later pause asks the same — and that response is the evidence. A resume is never re-sent (a later pause may have
    // gone past it).
    // telnyx-recheck: Telnyx's list never shows a running recording at all, so there "not listed on a live call" is the
    // uncertain pause's normal read, and it is sent again the same way.
    if (byResponse && kind === "recording.pause" && meaning !== "ended" && sender) {
      // REVIEW-2 m1: sent like any submission — both leases locked and current with the send's budget left, and the
      // command still uncertain, immediately before it goes (a deposed executor's pass sends nothing).
      await db.transaction(async tx => {
        await sendLeases(tx, sender.engine, sender.executor, sender.sendBudgetMs);
        const [now] = await tx.select({ state: commands.state }).from(commands).where(eq(commands.id, command.id)).for("update");
        if (now?.state !== "uncertain") throw new Error("resend_not_uncertain");
      });
      const r = await sender.mutations.setRecordingPaused({ accountSid: leg.providerScope, callSid: leg.providerId, recordingSid: own.providerId, paused: true });
      const status = r && typeof r.status === "string" ? r.status : null;
      const [{ at: answeredAt }] = await db.execute<{ at: Date }>(sql`SELECT clock_timestamp() AS at`);
      const resent = status === null ? null : readMeaning(kind, status);
      return resent === "effected" || resent === "ended"
        ? { result: "found", detail: { recordingStatus: status, readAt: new Date(answeredAt).toISOString(), proof: "response", resent: true } }
        : { result: "present-unchanged", detail: { recordingStatus: status, readAt, proof: "response", resent: true } };
    }
    if (!hit) return { result: "absent", detail: { listed: false, callStatus: unlistedOnLiveCall, readAt } };
    if (meaning === "effected" && byResponse)
      return { result: "present-unchanged", detail: { recordingStatus: hit.status, readAt, proof: "response" } };
    return meaning === "disagrees" ? { result: "present-unchanged", detail: { recordingStatus: hit.status, readAt } }
      : { result: "found", detail: { recordingStatus: hit.status, readAt } };
  },
  async settle(d, { command }, found) {
    const meaning = readMeaning(kind, String(found.detail.recordingStatus));
    if (meaning === "disagrees") return false;
    await onRecordingCommandRead(d, { ...command, state: "accepted" }, meaning, new Date(String(found.detail.readAt)), "rn8-lookup");
    return true;
  },
});

export const RECONCILERS: Record<string, KindReconciler> = {
  "recording.pause": recordingCommand("recording.pause"),
  "recording.resume": recordingCommand("recording.resume"),
  "participant.originate": ORIGINATE,
  "menu.answer": MENU,
  "voicemail.answer": VOICEMAIL,
  "call.redirect": REDIRECT,
  "leg.terminate-obsolete": {
    get lookupKind() { return `${provider()}.call.fetch`; },
    absenceSettles: true,
    async lookup({ leg, reads }) {
      if (!leg) return { result: "unsupported", detail: { reason: "leg_binding_missing" } };
      const call = await reads.fetchCall(leg.providerScope, leg.providerId);
      if (!call) return { result: "absent", detail: { http: 404 } };
      return isEnded(call.status) ? { result: "found", detail: { callStatus: call.status } } : { result: "present-unchanged", detail: { callStatus: call.status } };
    },
    /**
     * Review E7 C1: an EXTERNAL leg whose end never reached us (its callbacks
     * unattributable — a ConnectionId not ours — or lost) would count as live,
     * and hold one of the client's 3 external slots, until its cap ran out
     * (up to ~2 h). The provider's read that the call is over (ended, or 404)
     * is the same evidence ORIGINATE's settle already acts on: the leg ends
     * (initiator unknown, OBS-21) and the transfer decides what follows.
     * Other roles are untouched: their slot is not counted this way.
     */
    async settle(d, { command }, found) {
      const legId = String(command.desiredEffect.legId);
      const [leg] = await d.tx.select().from(legs).where(eq(legs.id, legId)).for("update");
      const outboundCustomer = leg?.role === "customer" && !!leg.attemptId;
      if (!leg || (leg.role !== "external" && !outboundCustomer) || leg.state === "ended") return true;
      const callStatus = typeof found.detail.callStatus === "string" ? found.detail.callStatus : null;
      await d.tx.update(legs).set({ state: "ended", endInitiator: "unknown" }).where(eq(legs.id, legId));
      // Review 3a I1: an outbound customer leg we ended whose final status was lost — the same read settles its
      // attempt (our termination: cancelled by us, unless it was answered), freeing its slot and giving the call an outcome.
      if (outboundCustomer) {
        await d.event("outbound.leg_settled_by_read", { legId, commandId: command.id, callStatus, http: found.detail.http ?? null }, scopeOf(command));
        await onOutboundLegEnded(d, legId, { callStatus: callStatus ?? "completed", sipCause: null, answeredTime: null, endedByUs: true, causedByObservationId: null });
        return true;
      }
      await d.event("transfer.external_leg_settled_by_read", { legId, commandId: command.id, callStatus, http: found.detail.http ?? null }, scopeOf(command));
      await onExternalGone(d, legId, null, callStatus ?? "completed");
      return true;
    },
  },
  "member.hold": {
    get lookupKind() { return `${provider()}.participant.fetch`; },
    absenceSettles: false,
    async lookup({ command, leg, reads }) {
      if (!leg) return { result: "unsupported", detail: { reason: "leg_binding_missing" } };
      const [room] = await db.select().from(adapterBindings).where(and(eq(adapterBindings.ourId, String(command.desiredEffect.mediaSessionId)),
        eq(adapterBindings.ourKind, "media_session"), eq(adapterBindings.providerScope, leg.providerScope)));
      if (!room) return { result: "unsupported", detail: { reason: "conference_binding_missing" } };
      const p = await reads.fetchParticipant(leg.providerScope, room.providerId, leg.providerId);
      if (!p) return { result: "absent", detail: { http: 404 } };
      const detail = { hold: p.hold, ...(typeof p.muted === "boolean" ? { muted: p.muted } : {}) };
      return holdReadMatches(p, command.desiredEffect) ? { result: "found", detail } : { result: "present-unchanged", detail };
    },
    // Telnyx slice 4 (G2): with no hold event to come, this read IS the effect evidence —
    // it effects the hold as the executor's own read would. On Twilio the event does that.
    // Review E3 B2: a hold/unhold superseded by a later intent on the same leg
    // is settled as a command (the provider did it), but its read is not the
    // leg's state any more — the later command's own read says that.
    async settle(d, { command }) {
      if (getDriver().holdEvidence !== "read-after-write" || command.state !== "uncertain") return true;
      const [later] = await d.tx.execute(sql`SELECT 1 FROM commands WHERE interaction_id = ${command.interactionId} AND id <> ${command.id}
        AND desired_effect->>'kind' = 'member.hold' AND desired_effect->>'legId' = ${String(command.desiredEffect.legId)}
        AND state <> 'cancelled' AND (decision_seq, decision_ordinal) > (${command.decisionSeq}, ${command.decisionOrdinal}) LIMIT 1`);
      if (!later) await onHoldRead(d, command, "rn8-lookup");
      return true;
    },
  },
  /**
   * Stage 5e: a supervisor's mode (`member.set`). Telnyx sends no event for a participant update, so the participant
   * read back IS the evidence: `muted`, `coaching` and `coaching_call_sid` as the command asked → found, applied as the
   * executor's own read would (`onMemberSetRead`); anything else proves nothing; a participant gone (404, or
   * `completed`) is absent — her leg left, which `onSupervisorLeft` already ended the supervision for.
   */
  "member.set": {
    get lookupKind() { return `${provider()}.participant.fetch`; },
    absenceSettles: false,
    async lookup({ command, leg, reads }) {
      if (!leg) return { result: "unsupported", detail: { reason: "leg_binding_missing" } };
      const [room] = await db.select().from(adapterBindings).where(and(eq(adapterBindings.ourId, String(command.desiredEffect.mediaSessionId)),
        eq(adapterBindings.ourKind, "media_session"), eq(adapterBindings.providerScope, leg.providerScope)));
      if (!room) return { result: "unsupported", detail: { reason: "conference_binding_missing" } };
      const coach = typeof command.desiredEffect.coachLegId === "string" ? (await db.select().from(adapterBindings).where(and(
        eq(adapterBindings.ourId, command.desiredEffect.coachLegId), eq(adapterBindings.ourKind, "leg"), eq(adapterBindings.providerScope, leg.providerScope))))[0] : undefined;
      const p = await reads.fetchParticipant(leg.providerScope, room.providerId, leg.providerId);
      if (!p) return { result: "absent", detail: { http: 404 } };
      const detail = { muted: p.muted ?? null, coaching: p.coaching ?? null, coachingCallSid: p.coachingCallSid ?? null };
      return memberSetMatches(p, command.desiredEffect, coach?.providerId ?? null) ? { result: "found", detail } : { result: "present-unchanged", detail };
    },
    async settle(d, { command }) {
      if (command.state !== "uncertain") return true;
      await onMemberSetRead(d, command, "rn8-lookup");
      return true;
    },
  },
  "recording.start": {
    get lookupKind() { return `${provider()}.call.recordings.list`; },
    absenceSettles: false,
    lookup: ctx => segmentLookup(ctx, false),
    settle: settleSegment,
  },
};

/**
 * Telnyx slice 7: a document join (`member.join` — the customer's inbound join
 * and an agent's browser leg). Its command is `submitted` while the document is
 * handed to the provider and is settled by the member's `participant-join`
 * callback (`lib/engine/observe.ts`); a crash in between leaves it `uncertain`,
 * and so does a callback that never arrives. The resource the document asked
 * for is the member in the room, so reading that participant in its
 * conference (`GET …/Conferences/{sid}/Participants/{CallSid}`) is the
 * evidence: present → `accepted`, closing any open record by evidence. A room
 * no callback ever bound is looked up by the name our document gave it
 * (`findConference`): the uncertain join of a caller who IS in the room would
 * otherwise fence out everything after it on their leg — max wait's redirect
 * to voicemail included — and strand them. A participant that has left
 * (TeXML reads it `completed`, `fetchParticipant`'s null) or a room not found
 * proves nothing either way, so the leg's call is read instead: once the call has ended nothing more
 * can happen (`legEndedIsFinal`) — the record is closed by policy, never as
 * `never-executed`.
 *
 * Review EA A1/B2: a member found while the join's operation is still inside
 * its effect deadline (a takeover inventory after a crash) is the evidence the
 * callback would have been, so settling applies the callback's own steps
 * (`effectJoin`: the operation effected; an agent answers the caller's visit,
 * a customer is offered and their recording planned). A real callback arriving
 * later then takes its idempotent "already effected" branch. The founder's
 * ruling (`lib/engine/join-evidence.ts`) makes the same read
 * proof past the deadline too: a join whose operation failed only on the clock
 * (`effect_deadline_exceeded`), its admission still current, is effected —
 * the agent is in the room, so the call is theirs.
 *
 * Review EA B1: the room-name filter (`findConference`) is taken from the
 * OpenAPI and is NOT verified live; a refused or failed room read is no answer
 * and falls through to the call read, and a lookup that still fails leaves only
 * this command uncertain (`inventoryErrorFails: false`), never the whole
 * takeover inventory — joins in setup at a crash are the common case.
 *
 * Both drivers (`DRIVER_RECONCILERS`, full review I-1): Twilio's `fetchParticipant` and `findConference` serve the
 * same lookup. (Telnyx only earlier, while Twilio was parked.)
 */
const JOIN: KindReconciler = {
  get lookupKind() { return `${provider()}.participant.fetch|${provider()}.call.fetch`; },
  absenceSettles: false,
  legEndedIsFinal: true,
  inventoryErrorFails: false,
  async lookup({ command, leg, reads }) {
    if (!leg) return { result: "unsupported", detail: { reason: "leg_binding_missing" } };
    const [room] = await db.select().from(adapterBindings).where(and(eq(adapterBindings.ourId, String(command.desiredEffect.mediaSessionId)),
      eq(adapterBindings.ourKind, "media_session"), eq(adapterBindings.driver, driverConfig().id), eq(adapterBindings.providerScope, leg.providerScope)));
    // A room no callback ever bound is found by the name our document gave it — read, never bound here.
    let conferenceSid: string | null = room?.providerId ?? null, roomReadError: string | null = null;
    if (!conferenceSid && reads.findConference) {
      try { conferenceSid = await reads.findConference(leg.providerScope, String(command.desiredEffect.mediaSessionId)); }
      catch (error) { roomReadError = error instanceof Error ? error.message : String(error); }
    }
    const roomDetail = { roomBound: !!room, ...(roomReadError ? { roomReadError } : {}) };
    if (conferenceSid) {
      const p = await reads.fetchParticipant(leg.providerScope, conferenceSid, leg.providerId);
      if (p) return { result: "found", detail: { conferenceSid, hold: p.hold, ...roomDetail } };
    }
    const call = await reads.fetchCall(leg.providerScope, leg.providerId);
    if (!call) return { result: "absent", detail: { http: 404, ...roomDetail } };
    return isEnded(call.status) ? { result: "absent", detail: { callStatus: call.status, legEnded: true, ...roomDetail } }
      : { result: "present-unchanged", detail: { callStatus: call.status, roomFound: !!conferenceSid, ...roomDetail } };
  },
  async settle(d, { command }) {
    const { tx } = d;
    const [operation] = await tx.select().from(operations).where(eq(operations.id, command.operationId)).for("update");
    const [interaction] = command.interactionId ? await tx.select().from(interactions).where(eq(interactions.id, command.interactionId)).for("update") : [];
    const [admission] = await tx.select().from(admissions).where(eq(admissions.id, String(command.desiredEffect.admissionId))).for("update");
    const [leg] = admission?.legId ? await tx.select().from(legs).where(eq(legs.id, admission.legId)) : [];
    if (!operation || !interaction || !admission || !leg || operation.state === "effected") return true;
    // The callback's own test of currency (`applyObservation`), minus what only a callback carries.
    // Stage 5e: a supervisor's join follows the customer, so the call's routing generation moving does not stale it.
    const current = interaction.state === "live" && leg.state !== "ended" && admission.state === "admitted" &&
      admission.operationId === command.operationId && admission.routingGeneration === command.routingGeneration &&
      (admission.role === "supervisor" || interaction.routingGeneration === command.routingGeneration) && !command.quarantinedAt &&
      await agentAuthorityCurrent(d, admission);
    const [timely] = await tx.execute(sql`SELECT 1 FROM operations WHERE id = ${operation.id}
      AND state IN ('planned', 'in_flight') AND effect_deadline > clock_timestamp()`);
    const lateByRuling = !timely && joinReadEffectsAfterDeadline() && operation.state === "failed" && operation.failureReason === "effect_deadline_exceeded";
    if (current && (timely || lateByRuling)) await effectJoin(d, { command, operation, admission, interaction }, { evidence: "participant.read", afterDeadline: lateByRuling });
    return true;
  },
};

/**
 * Orchestrator ruling (the joining state): an agent's document join is read EARLY. Her console shows
 * On call only once the server confirms her join, and on Telnyx that confirmation was the `participant-join`
 * notification through the Funnel — ~2 s after her document (EC-build/join-confirmed), seconds in which she and the
 * caller already hear each other. So 0.7 s after her document is served the participant is read (`JOIN.lookup`, the
 * same read RN-8 and the takeover inventory make; the conference participants endpoint allows 2000/s), again at 2.5 s
 * if she was not yet in the room, and once more at 10 s — before the console's 20 s Connecting limit, for a join
 * whose notification was lost (until now nothing read a `submitted` join before its 62 s effect deadline made it
 * `uncertain`). A read that finds her is the founder's proof (`./join-evidence.ts`), applied through
 * `JOIN.settle` — the notification's own steps (`effectJoin`), only while the join is current and inside its
 * deadline — and the command is accepted on that evidence; the notification arriving later takes its idempotent
 * "already effected" branch. A read that finds nothing changes nothing: the join stays `submitted` for the
 * notification, the deadline sweep and RN-8, exactly as before. Each read is one `agent.join_read` event on the
 * call, which is also what keeps a step from being taken twice. A customer's own join is not read early (it was not
 * asked for, and its notification only decides when the caller is offered). Full review I-1: on Twilio too, where the
 * 10 s read also saves a join whose single notification was lost before the console's 20 s limit.
 */
/**
 * The ruling asked for "about 1 s". Measured on real calls (15 joins): her leg answers ~0.27 s after the
 * document and every 1 s read found her; but a read at 1 s (plus the pass's up-to-250 ms kick and ~0.1 s for the read)
 * confirmed her ~1.0–1.1 s after her line answered, just after the console's second leg read (once a second from the
 * answer), so most connects waited for its third: 3.9 s median. At 0.7 s the confirmation lands before that second read.
 */
export const EARLY_JOIN_READ_MS = [700, 2_500, 10_000] as const;

/** Agent joins still `submitted`, inside their effect deadline, with an early-read step due that has not been taken. */
async function earlyJoinReadsDue(limit = 20) {
  const due = sql.join(EARLY_JOIN_READ_MS.map((ms, i) => sql`WHEN s.elapsed_ms >= ${ms} THEN ${i}`).reverse(), sql` `);
  return db.execute<{ id: string; due: number }>(sql`
    SELECT id, due FROM (
      SELECT c.id, s.anchor, (CASE ${due} ELSE -1 END)::int AS due,
        (SELECT max((e.payload->>'step')::int) FROM call_events e WHERE e.interaction_id = c.interaction_id
          AND e.type = 'agent.join_read' AND e.payload->>'commandId' = c.id) AS last_step
      FROM commands c
      JOIN operations o ON o.id = c.operation_id AND o.state = 'in_flight' AND o.effect_deadline > clock_timestamp()
      JOIN LATERAL (SELECT min(COALESCE(dispatched_at, pre_send_at)) AS anchor,
          extract(epoch FROM clock_timestamp() - min(COALESCE(dispatched_at, pre_send_at))) * 1000 AS elapsed_ms
        FROM command_submissions WHERE command_id = c.id) s ON s.anchor IS NOT NULL
      WHERE c.state = 'submitted' AND c.desired_effect->>'kind' = 'member.join' AND c.agent_session_generation IS NOT NULL
    ) q WHERE due > COALESCE(last_step, -1)
    ORDER BY anchor LIMIT ${limit}`);
}

/** One pass of the early join reads, beside the tick like RN-8's (DB A4): reads outside, each result applied under both leases. */
export async function readEarlyJoins(engine: EngineLease, executor: ExecutorLease, reads: ProviderReads,
  opts: { stopped?: () => boolean } = {}): Promise<number> {
  if (!JOIN_READ_DRIVERS.includes(provider())) return 0;
  let looked = 0;
  for (const row of await earlyJoinReadsDue()) {
    if (opts.stopped?.()) break;
    await tickItem(engine, "early-join-read", row.id, async () => {
      const [command] = await db.select().from(commands).where(eq(commands.id, row.id));
      if (!command || command.state !== "submitted") return;
      const ctx = await lookupContext(command, reads);
      const { found } = await lookUp(ctx);
      const step = Number(row.due);
      await decide(engine, async d => {
        const { tx } = d;
        await lockExecutorLease(tx, executor);
        const [current] = await tx.select().from(commands).where(eq(commands.id, command.id)).for("update");
        if (!current) return;
        const [taken] = await tx.execute(sql`SELECT 1 FROM call_events WHERE interaction_id = ${current.interactionId} AND type = 'agent.join_read'
          AND payload->>'commandId' = ${current.id} AND (payload->>'step')::int >= ${step} LIMIT 1`);
        if (taken) return;
        let outcome: "confirmed" | "already-confirmed" | "found-not-current" | "unsettled" = "unsettled";
        if (current.state !== "submitted") outcome = "already-confirmed"; // the notification won the race
        else if (found.result === "found") {
          await JOIN.settle!(d, { ...ctx, command: current }, found);
          const [operation] = await tx.select({ state: operations.state }).from(operations).where(eq(operations.id, current.operationId));
          if (operation?.state === "effected") {
            await acceptOnEvidence(tx, current.id, evidenceEntry(`early-join-read-${step}`, JOIN.lookupKind, found.result, knowledgeOf(found.result)));
            outcome = "confirmed";
          } else outcome = "found-not-current";
        }
        await d.event("agent.join_read", { commandId: current.id, legId: current.desiredEffect.legId, step, result: found.result, outcome, detail: found.detail },
          scopeOf(current));
        looked++;
      });
    });
  }
  return looked;
}

/**
 * Full review m2: on a driver whose hold is proven by its event (Twilio), a hold or unhold the provider accepted is
 * `accepted` on the 2xx, so RN-8 never reads it, and its one `participant-hold` event may be lost: the operation then
 * failed on its clock, and a consult waiting for the hold (`settleHoldingConsult`) was never asked, failing on its timer
 * with the caller held. So once `HOLD_EVENT_WAIT_MS` has passed since the response with no event, the participant is
 * read ONCE (`RECONCILERS["member.hold"].lookup`, the read Telnyx makes after every hold): a read showing what the command
 * asked settles it as the event would (`onHoldRead`); anything else changes nothing. Each read is one `hold.read_back`
 * event on the call, which is also what keeps it from being made twice.
 */
export const HOLD_EVENT_WAIT_MS = 3_000;
export async function readUnobservedHolds(engine: EngineLease, executor: ExecutorLease, reads: ProviderReads,
  opts: { stopped?: () => boolean } = {}): Promise<number> {
  if (getDriver().holdEvidence === "read-after-write") return 0; // read back by the executor already
  const due = await db.execute<{ id: string }>(sql`SELECT c.id FROM commands c
    JOIN operations o ON o.id = c.operation_id AND o.state = 'in_flight' AND o.effect_deadline > clock_timestamp()
    WHERE c.state = 'accepted' AND c.desired_effect->>'kind' = 'member.hold'
      AND EXISTS (SELECT 1 FROM command_submissions s WHERE s.command_id = c.id
        AND s.responded_at <= clock_timestamp() - ${HOLD_EVENT_WAIT_MS} * interval '1 millisecond')
      AND NOT EXISTS (SELECT 1 FROM call_events e WHERE e.interaction_id = c.interaction_id AND e.type = 'hold.read_back' AND e.payload->>'commandId' = c.id)
    ORDER BY c.decision_seq, c.decision_ordinal LIMIT 20`);
  let looked = 0;
  for (const row of due) {
    if (opts.stopped?.()) break;
    await tickItem(engine, "hold-read-back", row.id, async () => {
      const [command] = await db.select().from(commands).where(eq(commands.id, row.id));
      if (!command || command.state !== "accepted") return;
      const ctx = await lookupContext(command, reads);
      const { found } = await lookUp(ctx);
      await decide(engine, async d => {
        await lockExecutorLease(d.tx, executor);
        const [current] = await d.tx.select().from(commands).where(eq(commands.id, command.id)).for("update");
        if (!current) return;
        const [taken] = await d.tx.execute(sql`SELECT 1 FROM call_events WHERE interaction_id = ${current.interactionId} AND type = 'hold.read_back'
          AND payload->>'commandId' = ${current.id} LIMIT 1`);
        if (taken) return;
        // A later hold/unhold of the leg says what the leg is now; this read is not its evidence (review E3 B2).
        const [later] = await d.tx.execute(sql`SELECT 1 FROM commands WHERE interaction_id = ${current.interactionId} AND id <> ${current.id}
          AND desired_effect->>'kind' = 'member.hold' AND desired_effect->>'legId' = ${String(current.desiredEffect.legId)}
          AND state <> 'cancelled' AND (decision_seq, decision_ordinal) > (${current.decisionSeq}, ${current.decisionOrdinal}) LIMIT 1`);
        const settles = found.result === "found" && !later;
        if (settles) await onHoldRead(d, current, "hold-event-missing-read");
        await d.event("hold.read_back", { commandId: current.id, legId: current.desiredEffect.legId, result: found.result, settled: settles, detail: found.detail },
          scopeOf(current));
        looked++;
      });
    });
  }
  return looked;
}

/** Kinds reconciled only on the drivers that can read them (`JOIN_READ_DRIVERS`). */
const DRIVER_RECONCILERS: Partial<Record<string, Record<string, KindReconciler>>> =
  Object.fromEntries(JOIN_READ_DRIVERS.map(id => [id, { "member.join": JOIN }]));
/** The reconciler for a command kind on this instance's driver, or null (carried to `unresolved` by the schedule). */
export function reconcilerFor(kind: string): KindReconciler | null {
  return RECONCILERS[kind] ?? DRIVER_RECONCILERS[provider()]?.[kind] ?? null;
}

const scopeOf = (c: Command) => ({ tenantId: c.tenantId, clientId: c.clientId, interactionId: c.interactionId });
const knowledgeOf = (r: LookupResultKind) => r === "found" ? "effect-observed" as const : r === "absent" ? "absent-now" as const : "execution-unknown" as const;

export async function lookupContext(command: Command, reads: ProviderReads, sender?: LookupContext["sender"]): Promise<LookupContext> {
  const [leg] = command.desiredEffect.legId ? await db.select().from(adapterBindings).where(and(eq(adapterBindings.ourId, String(command.desiredEffect.legId)),
    eq(adapterBindings.driver, driverConfig().id), eq(adapterBindings.ourKind, "leg"))) : [];
  return { command, leg: leg ?? null, reads, sender };
}

/** One lookup for one command, never throwing: an error IS the evidence. */
export async function lookUp(ctx: LookupContext): Promise<{ kind: KindReconciler | null; found: LookupResult }> {
  const kind = reconcilerFor(String(ctx.command.desiredEffect.kind));
  if (!kind) return { kind, found: { result: "unsupported", detail: { reason: "no_lookup_for_kind" } } };
  try { return { kind, found: await kind.lookup(ctx) }; }
  catch (error) { return { kind, found: { result: "error", detail: { error: error instanceof Error ? error.message : String(error) } } }; }
}

async function hasOpenRecord(tx: Tx, commandId: string) {
  return (await tx.select({ id: unresolvedExecutions.id }).from(unresolvedExecutions)
    .where(and(eq(unresolvedExecutions.commandId, commandId), eq(unresolvedExecutions.disposition, "open"))).limit(1)).length > 0;
}

/** ES-15: the record, written if the deadline sweep has not already opened it. */
async function ensureUnresolvedRecord(tx: Tx, command: Command, evidence: ReturnType<typeof evidenceEntry>): Promise<string> {
  const [existing] = await tx.select().from(unresolvedExecutions).where(eq(unresolvedExecutions.commandId, command.id)).limit(1);
  if (existing) return existing.id;
  const submissions = await tx.select().from(commandSubmissions).where(eq(commandSubmissions.commandId, command.id));
  const id = newId("unr");
  await tx.insert(unresolvedExecutions).values({ id, commandId: command.id, operationId: command.operationId, interactionId: command.interactionId,
    resourceId: command.resourceId, effectClass: command.effectClass, chargeable: command.effectClass === "generative-chargeable" ? "yes" : "no",
    submissions: submissions.map(s => ({ submissionId: s.id, knowledgeState: s.knowledgeState, dispatchedAt: s.dispatchedAt?.toISOString() ?? null })),
    evidence: [evidence], knowledgeState: "execution-unknown", submittedAt: submissions[0]?.preSentAt ?? new Date(), lastEvidenceAt: new Date() });
  return id;
}

export type EvidenceOutcome = "accepted" | "uncertain" | "unresolved" | "record-closed" | "record-open" | "skipped";

/**
 * Apply one lookup's result to its command, under the current executor's and
 * engine's authority. `step` is the RN-8 step for a scheduled lookup, or null
 * for a takeover inventory, which runs "in between" and consumes no step.
 */
export async function applyLookup(engine: EngineLease, executor: ExecutorLease, ctx: LookupContext,
  { kind, found }: { kind: KindReconciler | null; found: LookupResult }, step: number | null): Promise<EvidenceOutcome> {
  return decide(engine, async d => {
    const { tx } = d;
    await lockExecutorLease(tx, executor);
    const [command] = await tx.select().from(commands).where(eq(commands.id, ctx.command.id)).for("update");
    if (!command) return "skipped";
    const open = await hasOpenRecord(tx, command.id);
    if (command.state !== "uncertain" && !open) return "skipped";
    if (step !== null && (await tx.select({ id: reconciliationLookups.id }).from(reconciliationLookups).where(and(eq(reconciliationLookups.commandId, command.id),
      eq(reconciliationLookups.trigger, "schedule"), sql`${reconciliationLookups.step} >= ${step}`)).limit(1)).length) return "skipped";
    const lookupKind = kind?.lookupKind ?? "none";
    const entry = evidenceEntry(step === null ? "takeover-inventory" : `rn8-step-${step}`, lookupKind, found.result, knowledgeOf(found.result));
    let outcome: EvidenceOutcome;
    const settles = !!kind && (found.result === "found" || (found.result === "absent" && kind.absenceSettles));
    if (settles && (!kind!.settle || await kind!.settle(d, { ...ctx, command }, found))) {
      outcome = await acceptOnEvidence(tx, command.id, entry) ? "accepted" : "record-closed";
      await d.event("command.reconciled", { commandId: command.id, kind: command.desiredEffect.kind, trigger: step === null ? "inventory" : "schedule",
        step, lookupKind, result: found.result, outcome }, scopeOf(command));
    } else {
      await appendUnresolvedEvidence(tx, command.id, entry);
      outcome = command.state === "uncertain" ? "uncertain" : "record-open";
      if (step !== null) await kind?.onUnsettled?.(d, { ...ctx, command }, found, step);
      if (kind?.legEndedIsFinal && found.detail.legEnded === true) {
        // The call is over and its effect was never observed (a caller who hung
        // up during the voicemail prompt): no later lookup can discriminate, so
        // the schedule stops now. The command is `unresolved` — never
        // `never-executed` — and its record is closed BY POLICY, naming the
        // evidence (the provider's ended call), not by time (ES-16).
        if (command.state === "uncertain") await tx.update(commands).set({ state: "unresolved", failureReason: "leg_ended_effect_unobserved",
          settledAt: sql`clock_timestamp()` }).where(and(eq(commands.id, command.id), eq(commands.state, "uncertain")));
        const unresolvedId = await ensureUnresolvedRecord(tx, command, entry);
        await tx.update(unresolvedExecutions).set({ disposition: "closed-by-policy", lastEvidenceAt: sql`clock_timestamp()`,
          evidence: sql`${unresolvedExecutions.evidence} || ${JSON.stringify([evidenceEntry("policy:leg-ended-effect-unobservable", lookupKind,
            `call ${String(found.detail.callStatus)}`, "absent-now")])}::jsonb` })
          .where(and(eq(unresolvedExecutions.id, unresolvedId), eq(unresolvedExecutions.disposition, "open")));
        await d.event("execution.unresolved", { commandId: command.id, unresolvedId, kind: command.desiredEffect.kind, effectClass: command.effectClass,
          alert: "none", closedBy: "policy:leg-ended-effect-unobservable" }, scopeOf(command));
        outcome = command.state === "uncertain" ? "unresolved" : "record-closed";
      } else if (step === LAST_STEP && command.state === "uncertain") {
        // RN-8: lookups stop at the last step and the command becomes
        // `unresolved`. Terminal, honest, and never auto-closed (ES-16).
        await tx.update(commands).set({ state: "unresolved", failureReason: "reconciliation_exhausted", settledAt: sql`clock_timestamp()` })
          .where(and(eq(commands.id, command.id), eq(commands.state, "uncertain")));
        const unresolvedId = await ensureUnresolvedRecord(tx, command, entry);
        const chargeable = command.effectClass === "generative-chargeable";
        await d.event("execution.unresolved", { commandId: command.id, unresolvedId, kind: command.desiredEffect.kind, effectClass: command.effectClass,
          alert: chargeable ? "page" : "warn" }, scopeOf(command));
        outcome = "unresolved";
      } else if (step === WARN_STEP && command.state === "uncertain") {
        await d.event("reconciliation.warn", { commandId: command.id, kind: command.desiredEffect.kind, effectClass: command.effectClass,
          reason: "uncertain_after_5_minutes" }, scopeOf(command));
      }
    }
    await tx.insert(reconciliationLookups).values({ id: newId("rlk"), commandId: command.id, executorEpoch: executor.executorEpoch,
      trigger: step === null ? "inventory" : "schedule", step, lookupKind, result: found.result, knowledgeStateProduced: knowledgeOf(found.result),
      outcome, detail: found.detail });
    return outcome;
  });
}

/** Commands the reconciler still has a question about — every `uncertain`
 * one, and an `accepted` one whose effect never arrived (its record is open) —
 * with an RN-8 step now due that has not been taken. Filtering in SQL keeps a
 * long tail of not-yet-due or exhausted commands from starving the rest. */
export async function reconcilable(limit = 50) {
  const due = sql.join(RN8_STEPS_MS.map((ms, i) => sql`WHEN s.elapsed_ms >= ${ms} THEN ${i}`).reverse(), sql` `);
  return db.execute<{ id: string; due: number }>(sql`
    SELECT id, due FROM (
      SELECT c.id, s.anchor, (CASE ${due} ELSE -1 END)::int AS due,
        (SELECT max(step) FROM reconciliation_lookups l WHERE l.command_id = c.id AND l.trigger = 'schedule') AS last_step
      FROM commands c
      JOIN LATERAL (SELECT min(COALESCE(dispatched_at, pre_send_at)) AS anchor,
          extract(epoch FROM clock_timestamp() - min(COALESCE(dispatched_at, pre_send_at))) * 1000 AS elapsed_ms
        FROM command_submissions WHERE command_id = c.id) s ON s.anchor IS NOT NULL
      WHERE c.state = 'uncertain' OR (c.state = 'accepted' AND EXISTS (
        SELECT 1 FROM unresolved_executions u WHERE u.command_id = c.id AND u.disposition = 'open'))
    ) q WHERE due > COALESCE(last_step, -1)
    ORDER BY anchor LIMIT ${limit}`);
}

/** One pass of the RN-8 schedule. A missed step is not replayed: when several
 * are due (a long outage, a restart) one lookup takes the latest. Its reads can
 * be slow, so the worker runs it as a background pass beside the heartbeat
 * (`lib/engine/background-pass.ts`, DB A4); `stopped` ends it between lookups. */
export async function reconcileUncertain(engine: EngineLease, executor: ExecutorLease, reads: ProviderReads,
  opts: { stopped?: () => boolean; mutations?: Pick<ProviderMutations, "setRecordingPaused">; sendBudgetMs?: number } = {}): Promise<number> {
  let looked = 0;
  for (const row of await reconcilable()) {
    if (opts.stopped?.()) break;
    // Review EB C6: one lookup that throws is skipped, alerted and retried next pass (`tickItem`), never blocking those after it.
    await tickItem(engine, "reconcile", row.id, async () => {
      const [command] = await db.select().from(commands).where(eq(commands.id, row.id));
      if (!command) return;
      const ctx = await lookupContext(command, reads, opts.mutations
        ? { mutations: opts.mutations, engine, executor, sendBudgetMs: opts.sendBudgetMs ?? 0 } : undefined);
      await applyLookup(engine, executor, ctx, await lookUp(ctx), Number(row.due));
      looked++;
    });
  }
  return looked;
}
