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
 * Settles `uncertain` commands against provider state, never by time. Absence settles only a kind whose desired end
 * state is absence. `never-executed` is never produced here, and nothing is re-sent, with two exceptions: a max-wait
 * redirect a read finds not taken is decided once more as a NEW command, and an uncertain Twilio recording pause is
 * sent again, because its response is the only proof.
 */

const RN8_STEPS_MS = [10_000, 60_000, 300_000, 1_800_000] as const;
const WARN_STEP = 2, LAST_STEP = RN8_STEPS_MS.length - 1;
const isEnded = (status: string) => getDriver().isTerminalCallStatus(status);
const provider = () => driverConfig().id;

type Command = typeof commands.$inferSelect;
type Binding = typeof adapterBindings.$inferSelect;
type LookupResultKind = "found" | "absent" | "present-unchanged" | "ambiguous" | "error" | "unsupported";
export interface LookupResult { result: LookupResultKind; detail: Record<string, unknown> }
export interface LookupContext { command: Command; leg: Binding | null; reads: ProviderReads;
  /**
   * The one mutation a lookup may send, with the leases it is sent under. Absent in a takeover's inventory, which only
   * reads.
   */
  sender?: { mutations: Pick<ProviderMutations, "setRecordingPaused">; engine: EngineLease; executor: ExecutorLease; sendBudgetMs: number } }
export interface KindReconciler {
  lookupKind: string;
  absenceSettles: boolean;
  lookup(ctx: LookupContext): Promise<LookupResult>;
  /** Returning false refuses the settlement. */
  settle?(d: Decision, ctx: LookupContext, found: LookupResult): Promise<boolean>;
  /** The effect can only happen on its live leg: once the provider reports the
   * call ended with no effect found, nothing further can execute, so the
   * schedule stops there (see `applyLookup`). */
  legEndedIsFinal?: boolean;
  /**
   * False where a failed lookup must leave only its own command uncertain, rather than fail the whole takeover
   * inventory and with it every dispatch.
   */
  inventoryErrorFails?: boolean;
  onUnsettled?(d: Decision, ctx: LookupContext, found: LookupResult, step: number): Promise<void>;
}

async function segmentBinding(segmentId: string) {
  const [b] = await db.select().from(adapterBindings).where(and(eq(adapterBindings.ourKind, "recording_segment"), eq(adapterBindings.ourId, segmentId)));
  return b ?? null;
}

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
/**
 * A recording on the call proves the document ran. A caller who hung up during the prompt leaves none, and once the
 * call has ended nothing more can happen.
 */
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
 * A redirect that did not take leaves the caller on hold audio with no agent path, so a read that finds them still in
 * the room re-sends it once, or pages `caller_stranded`. Once a re-send exists, an UNBOUND recording proves neither
 * one: it is `ambiguous` and binds nothing.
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

async function inResendPair(command: Command): Promise<boolean> {
  if (typeof command.desiredEffect.resendOf === "string") return true;
  // A re-send that failed (refused at the fence or by the provider) never ran, so it makes nothing ambiguous.
  const [row] = await db.execute(sql`SELECT 1 FROM commands WHERE desired_effect->>'kind' = 'call.redirect' AND desired_effect->>'resendOf' = ${command.id}
    AND state NOT IN ('failed', 'cancelled') LIMIT 1`);
  return !!row;
}

/** The Gather's action request reaching us proves the menu ran, so the lookup reads our own inbox first. */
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
 * With the response lost there is no CallSid, so the lookup finds the leg by our `leg_` label, else by a single
 * unbound candidate call. Absence settles nothing: a lost origination can still be live.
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
    // TeXML lists no labels but fetches a participant BY label. A `completed` participant has left: its call is over. A
    // failed label read is no answer, and must not keep the Calls list from being read.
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
      // A termination past its deadline will never be sent; it must not stand in for a fresh one.
      sql`${commands.deadline} > clock_timestamp()`)).limit(1);
    if (leg && leg.state !== "ended" && !live) {
      // Its end callback came while it was unattributable: the lookup is the evidence now.
      await d.tx.update(legs).set({ state: "ended", endInitiator: "unknown" }).where(eq(legs.id, legId));
      await onExternalGone(d, legId, null, String(found.detail.callStatus));
      // Our own termination of the leg is "cancelled by us", and an answer we saw stays an answer.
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
 * The recording being over settles a pause as effected and makes a resume moot; the other status proves nothing. A
 * pause is verified only if no earlier Resume can still undo it, hence `readAt`.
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
    // Where the list never shows a pause (`proof: "response"`), only "the recording is over" is evidence.
    const capability = getDriver().recordingPause;
    const byResponse = capability !== "unsupported" && capability.proof === "response";
    // Where the response is the only proof, an uncertain pause would never settle, and her Resume would stay fenced
    // behind it. So the pause is sent again: convergent. A resume is never re-sent, as a later pause may have gone past
    // it.
    if (byResponse && kind === "recording.pause" && meaning !== "ended" && sender) {
      // Sent like any submission: both leases locked and current with the send's budget left, and the command still
      // uncertain, immediately before it goes (a deposed executor's pass sends nothing).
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

const RECONCILERS: Record<string, KindReconciler> = {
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
    /** An EXTERNAL leg whose end never reached us would hold one of the client's external slots until its cap ran out. */
    async settle(d, { command }, found) {
      const legId = String(command.desiredEffect.legId);
      const [leg] = await d.tx.select().from(legs).where(eq(legs.id, legId)).for("update");
      const outboundCustomer = leg?.role === "customer" && !!leg.attemptId;
      if (!leg || (leg.role !== "external" && !outboundCustomer) || leg.state === "ended") return true;
      const callStatus = typeof found.detail.callStatus === "string" ? found.detail.callStatus : null;
      await d.tx.update(legs).set({ state: "ended", endInitiator: "unknown" }).where(eq(legs.id, legId));
      // An outbound customer leg we ended whose final status was lost: the same read settles its attempt (our termination:
      // cancelled by us, unless it was answered), freeing its slot and giving the call an outcome.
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
    // With no hold event to come, this read IS the effect evidence. A hold superseded by a later intent is settled as a
    // command, but its read is not the leg's state any more.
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
   * No event comes for a participant update, so the participant read back is the evidence. A participant gone is
   * absent: her leg left, which already ended the supervision.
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
 * A room no callback bound is looked up by the name our document gave it. A member who has left, or a room not found,
 * proves nothing, so the call is read. A failed lookup leaves only this command uncertain, never the whole inventory:
 * joins in setup at a crash are the common case.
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
    // A room no callback ever bound is found by the name our document gave it: read, never bound here.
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
    // The callback's own test of currency, minus what only a callback carries. A supervisor's join follows the customer,
    // so the call's routing generation moving does not stale it.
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
 * Read EARLY because her console shows On call only once the server confirms the join, and the provider's
 * notification takes seconds or is lost. The `agent.join_read` event keeps a step from being taken twice.
 */
/**
 * The first at 0.7 s so the confirmation lands before the console's second leg read. The last falls inside the
 * console's 20 s Connecting limit.
 */
const EARLY_JOIN_READ_MS = [700, 2_500, 10_000] as const;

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

/** Reads outside the tick, each result applied under both leases. */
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
        if (current.state !== "submitted") outcome = "already-confirmed";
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
 * A lost hold event would fail the operation, and a consult waiting for the hold with it, so the participant is read
 * ONCE after this wait. The `hold.read_back` event keeps it from being made twice.
 */
const HOLD_EVENT_WAIT_MS = 3_000;
export async function readUnobservedHolds(engine: EngineLease, executor: ExecutorLease, reads: ProviderReads,
  opts: { stopped?: () => boolean } = {}): Promise<number> {
  if (getDriver().holdEvidence === "read-after-write") return 0;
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
        // A later hold/unhold of the leg says what the leg is now; this read is not its evidence.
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

const DRIVER_RECONCILERS: Partial<Record<string, Record<string, KindReconciler>>> =
  Object.fromEntries(JOIN_READ_DRIVERS.map(id => [id, { "member.join": JOIN }]));
/** The reconciler for a command kind on this instance's driver, or null (carried to `unresolved` by the schedule). */
function reconcilerFor(kind: string): KindReconciler | null {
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

/** The record, written if the deadline sweep has not already opened it. */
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
        // The call is over, so no later lookup can tell: `unresolved`, never `never-executed`, and its record is closed BY
        // POLICY, naming the evidence.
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
        // Lookups stop at the last step and the command becomes `unresolved`. Terminal, honest, and never auto-closed.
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

/** Filtered in SQL, so a long tail of not-yet-due or exhausted commands never starves the rest. */
async function reconcilable(limit = 50) {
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

/**
 * A missed step is not replayed: when several are due, one lookup takes the latest. Its reads can be slow, so it runs
 * beside the heartbeat.
 */
export async function reconcileUncertain(engine: EngineLease, executor: ExecutorLease, reads: ProviderReads,
  opts: { stopped?: () => boolean; mutations?: Pick<ProviderMutations, "setRecordingPaused">; sendBudgetMs?: number } = {}): Promise<number> {
  let looked = 0;
  for (const row of await reconcilable()) {
    if (opts.stopped?.()) break;
    // One lookup that throws is skipped, alerted and retried next pass (`tickItem`), never blocking those after it.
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
