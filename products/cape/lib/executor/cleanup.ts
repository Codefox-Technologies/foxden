import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { commands, commandSubmissions } from "@/lib/db/schema/executor";
import { adapterBindings } from "@/lib/db/schema/observations";
import { recordingSegments, recordings } from "@/lib/db/schema/recordings";
import type { EngineLease } from "@/lib/engine/lease";
import { LEASE_BUDGET_SHORT, lockExecutorLease, type ExecutorGate, type ExecutorLease } from "./lease";
import { markPossiblyDelivered, prepareSubmission } from "./submissions";
import { CPS_WAIT, releaseByProof } from "./reservations";
import { newId } from "@/lib/ids";
import { abandonUnsentRedirect, failRejectedRedirect } from "@/lib/engine/voicemail";
import { VOICEMAIL_PROFILES } from "@/lib/engine/voicemail-profile";
import { parseVoicemailPlan } from "@/lib/engine/plan/voicemail";
import { getDriver, renderer } from "@/lib/driver";
import { driverConfig } from "@/lib/driver/config";
import type { HoldParticipant, OriginateParticipant, ProviderMutations, ProviderReads, RedirectCall, SendBudgets, SetMember, SetRecordingPaused, StartRecording, TerminateCall } from "@/lib/driver/types";
import { memberSetMatches, onMemberSetRead } from "@/lib/engine/supervise";
import { onRecordingCommandRead, readMeaning } from "@/lib/engine/recording-pause";
import { RECORDING_PAUSE_READ_GAP_MS, RECORDING_PAUSE_READS } from "@/lib/driver/types";
import { departingAgentSql, onHoldRead } from "@/lib/engine/reattach";
import { decide } from "@/lib/engine/decide";
import { replanRejectedRecordingStart } from "@/lib/engine/recording";
import { settleOutboundDispatch } from "@/lib/engine/outbound";
import { tickItem } from "@/lib/engine/tick-item";
import { logSafe } from "@/lib/log-safe";
import { countryOf } from "@/lib/outbound/number";
import { noteCountryRefused } from "@/lib/outbound/country-permissions";

/**
 * Response evidence survives lost authority, but command transitions require the current executor and a legal,
 * still-owned state.
 */
async function completeCleanup(owner: ExecutorLease, commandId: string, accepted: boolean, uncertainReason = "cleanup_delivery_unknown"): Promise<void> {
  try {
    await db.transaction(async tx => {
      await lockExecutorLease(tx, owner);
      const [command] = await tx.select().from(commands).where(eq(commands.id, commandId)).for("update");
      // The command lock may have waited past the lease lifetime.
      await lockExecutorLease(tx, owner);
      if (!command || command.executorEpoch !== owner.executorEpoch) return;
      const prior = accepted ? ["submitted", "uncertain"] : ["submitted"];
      await tx.update(commands).set(accepted
        ? { state: "accepted", failureReason: null, settledAt: sql`clock_timestamp()` }
        : { state: "uncertain", failureReason: uncertainReason })
        .where(and(eq(commands.id, commandId), eq(commands.executorEpoch, owner.executorEpoch), inArray(commands.state, prior)));
    });
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "executor_lease_lost") throw error;
    // The independently persisted response is for the current owner to
    // reconcile. An old executor must not finish the command by id alone.
  }
}
/**
 * One preemptive, convergent termination of the proven obsolete leg. A REST acceptance is not the leg.ended effect;
 * no capacity is released.
 */
export async function dispatchCleanup(engine: EngineLease, gate: ExecutorGate, terminate: TerminateCall): Promise<void> {
  await dispatchConvergent(engine, gate, "leg.terminate-obsolete", "terminate", async (command, leg) =>
    terminate({ accountSid: leg.providerScope, callSid: leg.providerId }));
}

/**
 * Where no hold event is sent, the participant is read back ONCE and only that read decides. The update is never sent
 * again: only a pending command is ever dispatched.
 */
/** It must show the hold asked for, and the mute too where the command asked for one. */
export function holdReadMatches(p: { hold: boolean; muted?: boolean }, effect: Record<string, unknown>): boolean {
  return p.hold === (effect.hold === true) && (typeof effect.mute !== "boolean" || p.muted === effect.mute);
}

export async function dispatchHolds(engine: EngineLease, gate: ExecutorGate, hold: HoldParticipant,
  reads?: Pick<ProviderReads, "fetchParticipant">): Promise<void> {
  const conference = async (command: typeof commands.$inferSelect, leg: typeof adapterBindings.$inferSelect) => {
    const [room] = await db.select().from(adapterBindings).where(and(eq(adapterBindings.ourId, String(command.desiredEffect.mediaSessionId)),
      eq(adapterBindings.driver, driverConfig().id), eq(adapterBindings.ourKind, "media_session"), eq(adapterBindings.providerScope, leg.providerScope)));
    if (!room) throw new Error("conference_binding_missing");
    return room.providerId;
  };
  const readBack = getDriver().holdEvidence === "read-after-write" ? async (command: typeof commands.$inferSelect, leg: typeof adapterBindings.$inferSelect) => {
    if (!reads) return "hold_effect_unread";
    try {
      const p = await reads.fetchParticipant(leg.providerScope, await conference(command, leg), leg.providerId);
      if (!p) return "hold_read_absent"; // absent-now: proves nothing either way
      return holdReadMatches(p, command.desiredEffect) ? "effected" : "hold_read_disagrees";
    } catch { return "hold_effect_unread"; }
  } : undefined;
  await dispatchConvergent(engine, gate, "member.hold", "hold", async (command, leg) => {
    await hold({ accountSid: leg.providerScope, conferenceSid: await conference(command, leg), callSid: leg.providerId, hold: command.desiredEffect.hold === true,
      ...(typeof command.desiredEffect.mute === "boolean" ? { mute: command.desiredEffect.mute } : {}) });
  }, readBack);
}

/** The executor's own read-after-write proved the hold: accepted and effected in one decision, under both leases. */
async function acceptHoldOnRead(engine: EngineLease, owner: ExecutorLease, commandId: string): Promise<void> {
  try {
    await decide(engine, async d => {
      await lockExecutorLease(d.tx, owner);
      const [command] = await d.tx.select().from(commands).where(eq(commands.id, commandId)).for("update");
      await lockExecutorLease(d.tx, owner);
      if (!command || command.executorEpoch !== owner.executorEpoch) return;
      const [promoted] = await d.tx.update(commands).set({ state: "accepted", failureReason: null, settledAt: sql`clock_timestamp()` })
        .where(and(eq(commands.id, commandId), eq(commands.state, "submitted"))).returning({ id: commands.id });
      if (promoted) await onHoldRead(d, command, "executor-read-after-write");
    });
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "executor_lease_lost") throw error;
  }
}

/**
 * Never repeated: an unknown outcome leaves the command uncertain. The one exception is a 429, answered at the
 * provider's gateway before the service, so nothing started: the engine plans the start again.
 */
export async function dispatchRecordingStarts(engine: EngineLease, gate: ExecutorGate, start: StartRecording,
  replan: (engine: EngineLease, commandId: string, reason: string) => Promise<void> = replanRejectedRecordingStart): Promise<void> {
  await dispatchConvergent(engine, gate, "recording.start", "startRecording", async (command, leg) => {
    const { recordingSid } = await start({ accountSid: leg.providerScope, callSid: leg.providerId, channels: Number(command.desiredEffect.channels) });
    if (!getDriver().ids.recording(recordingSid)) throw new Error("invalid_recording_sid");
    await db.insert(adapterBindings).values({ id: newId("bnd"), driver: driverConfig().id, providerScope: leg.providerScope, providerId: recordingSid,
      ourKind: "recording_segment", ourId: String(command.desiredEffect.segmentId), createdByCommandId: command.id });
  }, undefined, async (command, submissionId, status) => {
    if (status !== 429) return false;
    await db.update(commandSubmissions).set({ responseClass: "rejected", knowledgeState: "never-executed", proofSource: "provider-rejection" })
      .where(and(eq(commandSubmissions.id, submissionId), eq(commandSubmissions.executorEpoch, gate.owner.executorEpoch)));
    await failUnsent(gate.owner, command.id, "provider_rejected:429", ["submitted"]);
    await replan(engine, command.id, "provider_rejected:429");
    return true;
  });
}

/**
 * Never repeated, whatever the response. One refused by the fence or with a 4xx applied nothing and is decided again;
 * any other lost response stays `uncertain`, settled only by the provider's own evidence.
 */
export async function dispatchRedirects(engine: EngineLease, gate: ExecutorGate, redirect: RedirectCall,
  abandon: (engine: EngineLease, commandId: string, reason: string) => Promise<void> = abandonUnsentRedirect,
  rejected: (engine: EngineLease, commandId: string, reason: string) => Promise<void> = failRejectedRedirect): Promise<void> {
  const pending = await db.select().from(commands).where(and(eq(commands.state, "pending"),
    sql`${commands.desiredEffect}->>'kind' = 'call.redirect'`)).orderBy(commands.decisionSeq, commands.decisionOrdinal).limit(20);
  for (const command of pending) await tickItem(engine, "dispatch:call.redirect", command.id, () => gate.run(async () => {
    const [binding] = await db.select().from(adapterBindings).where(and(eq(adapterBindings.ourId, String(command.desiredEffect.legId)),
      eq(adapterBindings.driver, driverConfig().id), eq(adapterBindings.ourKind, "leg"), eq(adapterBindings.state, "live")));
    if (!binding) return;
    const twiml = renderer().voicemail(parseVoicemailPlan(command.desiredEffect.plan));
    const budget = await gate.reserve("redirect");
    let submission: Awaited<ReturnType<typeof prepareSubmission>>;
    try { submission = await prepareSubmission(engine, gate.owner, command.id, twiml, budget); }
    catch (error) {
      // Never sent: next tick: a short lease budget, or the profile's rate window full this second.
      if (error instanceof Error && (error.message === LEASE_BUDGET_SHORT || error.message === CPS_WAIT)) return;
      await abandon(engine, command.id, error instanceof Error ? error.message : "dispatch_refused");
      return;
    }
    // It may still be running on this call. Never a voicemail's own.
    const running = command.interactionId ? await db.select({ id: recordings.id }).from(recordings).where(and(eq(recordings.interactionId, command.interactionId),
      inArray(recordings.state, ["planned", "capturing", "paused"]), notInArray(recordings.profileId, [...VOICEMAIL_PROFILES]))) : [];
    // And their provider sids, since Telnyx's list never shows a running recording (spike-04).
    const recordingSids = running.length ? (await db.select({ sid: adapterBindings.providerId }).from(adapterBindings)
      .innerJoin(recordingSegments, eq(recordingSegments.id, adapterBindings.ourId))
      .where(and(eq(adapterBindings.ourKind, "recording_segment"), eq(adapterBindings.driver, driverConfig().id),
        inArray(recordingSegments.recordingId, running.map(r => r.id))))).map(r => r.sid) : [];
    const sending = (async () => redirect({ accountSid: binding.providerScope, callSid: binding.providerId, twiml,
      ...(running.length ? { stopCallRecordings: true, recordingSids } : {}) }))()
      .then(() => ({ ok: true as const }), (error: unknown) => ({ ok: false as const, status: (error as { status?: unknown })?.status }));
    let result: Awaited<typeof sending>;
    try { await markPossiblyDelivered(submission.submissionId); }
    catch { /* The response write below records possible delivery too. */ }
    finally { result = await sending; }
    const accepted = result.ok;
    const status = result.ok ? null : result.status;
    const refused = typeof status === "number" && status >= 400 && status < 500;
    await db.update(commandSubmissions).set({ responseClass: accepted ? "accepted" : refused ? "rejected" : "error", respondedAt: sql`clock_timestamp()`,
      dispatchedAt: sql`COALESCE(dispatched_at, clock_timestamp())`,
      ...(refused ? { knowledgeState: "never-executed", proofSource: "provider-rejection" } : {}) })
      .where(and(eq(commandSubmissions.id, submission.submissionId), eq(commandSubmissions.executorEpoch, gate.owner.executorEpoch)));
    if (refused) await rejected(engine, command.id, `provider_rejected:${String(status)}`);
    else await completeCleanup(gate.owner, command.id, accepted);
  }));
}

/**
 * Sent once and never repeated whatever happens to the response. `accepted` is a request the provider took, not an
 * answered call. An external party is not dialled while the sender's leg is still confirmed in the room: a blind
 * transfer's sender never hears the transferee. An outside consult is the exception.
 */
export async function dispatchOriginations(engine: EngineLease, gate: ExecutorGate, originate: OriginateParticipant): Promise<void> {
  const pending = await db.select().from(commands).where(and(eq(commands.state, "pending"),
    sql`${commands.desiredEffect}->>'kind' = 'participant.originate'`)).orderBy(commands.decisionSeq, commands.decisionOrdinal).limit(20);
  for (const command of pending) await tickItem(engine, "dispatch:participant.originate", command.id, () => gate.run(async () => {
    const effect = command.desiredEffect;
    const [departing] = await db.execute<{ busy: boolean }>(sql`SELECT ${departingAgentSql(String(effect.mediaSessionId))} AS busy`);
    const [expired] = await db.execute<{ gone: boolean }>(sql`SELECT deadline <= clock_timestamp() AS gone FROM commands WHERE id = ${command.id}`);
    if (departing?.busy && !expired?.gone && effect.purpose !== "external-consult") return; // next tick (a consult's dial: never on another's leave)
    const [room] = await db.select().from(adapterBindings).where(and(eq(adapterBindings.ourId, String(effect.mediaSessionId)),
      eq(adapterBindings.driver, driverConfig().id), eq(adapterBindings.ourKind, "media_session")));
    const budget = await gate.reserve("originateIntoSession");
    let submission: Awaited<ReturnType<typeof prepareSubmission>>;
    const outbound = effect.purpose === "outbound-customer";
    const settle = async (fence?: Parameters<typeof settleOutboundDispatch>[2]) => {
      // Best effort here: `sweepOutbound` reads any dispatch outcome no decision has read yet.
      if (outbound) await settleOutboundDispatch(engine, command.id, fence)
        .catch(error => console.error(`Cape outbound dispatch not settled yet (the sweep will): ${logSafe(error)}`));
    };
    try {
      if (!room) throw new Error("origination_fence_refused:conference-binding");
      submission = await prepareSubmission(engine, gate.owner, command.id, JSON.stringify(effect), budget);
    } catch (error) {
      // Never sent: next tick: a short lease budget, or the profile's rate window full this second.
      if (error instanceof Error && (error.message === LEASE_BUDGET_SHORT || error.message === CPS_WAIT)) return;
      await failUnsent(gate.owner, command.id, error instanceof Error ? error.message : "dispatch_refused");
      await settle((error as { admission?: Parameters<typeof settleOutboundDispatch>[2] })?.admission);
      return;
    }
    const sending = (async () => originate({ accountSid: room.providerScope, conferenceSid: room.providerId, to: String(effect.to), from: String(effect.from),
      label: String(effect.legId), ringTimeoutSeconds: Number(effect.ringTimeoutSeconds), maxSeconds: Number(effect.maxSeconds),
      ...(outbound ? { purpose: "outbound-customer" as const } : {}) }))()
      .then(r => ({ ok: true as const, callSid: r.callSid }), (error: unknown) => ({ ok: false as const, status: (error as { status?: unknown })?.status,
        reason: (error as { reason?: unknown })?.reason, refusal: (error as { refusal?: unknown })?.refusal }));
    let result: Awaited<typeof sending>;
    try { await markPossiblyDelivered(submission.submissionId); }
    catch { /* The response write below records possible delivery too. */ }
    finally { result = await sending; }
    const rejected = !result.ok && typeof result.status === "number" && result.status >= 400 && result.status < 500;
    const callSid = result.ok && getDriver().ids.call(result.callSid) ? result.callSid : null;
    await db.transaction(async tx => {
      // Evidence, not authority: the response is retained even by a deposed executor.
      await tx.update(commandSubmissions).set({ responseClass: callSid ? "accepted" : rejected ? "rejected" : "error", respondedAt: sql`clock_timestamp()`,
        dispatchedAt: sql`COALESCE(dispatched_at, clock_timestamp())`,
        ...(rejected ? { knowledgeState: "never-executed", proofSource: "provider-rejection" } : {}) })
        .where(and(eq(commandSubmissions.id, submission.submissionId), eq(commandSubmissions.executorEpoch, gate.owner.executorEpoch)));
      // The response is the binding. A lost race to the reconciler's binding keeps that one.
      if (callSid) await tx.insert(adapterBindings).values({ id: newId("bnd"), driver: driverConfig().id, providerScope: room!.providerScope, providerId: callSid,
        ourKind: "leg", ourId: String(effect.legId), createdByCommandId: command.id }).onConflictDoNothing();
    });
    const country = rejected && !result.ok && result.refusal === "provider_country_blocked" ? countryOf(String(effect.to)) ?? "" : null;
    if (rejected) await failUnsent(gate.owner, command.id, country !== null ? `provider_country_blocked:${country}`
      : `provider_rejected:${String(result.ok ? "" : result.status)}${!result.ok && typeof result.reason === "string" ? ` ${result.reason}` : ""}`, ["submitted"]);
    else await completeCleanup(gate.owner, command.id, !!callSid);
    if (country) noteCountryRefused(country);
    await settle();
  }));
}

async function failUnsent(owner: ExecutorLease, commandId: string, reason: string, from: string[] = ["pending"]): Promise<void> {
  try {
    await db.transaction(async tx => {
      await lockExecutorLease(tx, owner);
      await tx.update(commands).set({ state: "failed", failureReason: reason.slice(0, 200), settledAt: sql`clock_timestamp()`, executorEpoch: owner.executorEpoch })
        .where(and(eq(commands.id, commandId), inArray(commands.state, from)));
      // A fence refusal or a provider's 4xx is never-executed proof: its reservations go back with it.
      await releaseByProof(tx, { commandId }, reason);
    });
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "executor_lease_lost") throw error;
  }
}

async function dispatchConvergent(engine: EngineLease, gate: ExecutorGate, kind: string, mutation: keyof SendBudgets,
  send: (command: typeof commands.$inferSelect, leg: typeof adapterBindings.$inferSelect) => Promise<void>,
  readBack?: (command: typeof commands.$inferSelect, leg: typeof adapterBindings.$inferSelect) => Promise<string>,
  /** A failed request whose HTTP status proves the provider never executed it (the recording start's 429): handled
   * there, and true; false leaves the ordinary path (uncertain). */
  provenUnexecuted?: (command: typeof commands.$inferSelect, submissionId: string, status: number) => Promise<boolean>,
  acceptRead: (engine: EngineLease, owner: ExecutorLease, commandId: string) => Promise<void> = acceptHoldOnRead): Promise<void> {
  const pending = await db.select().from(commands).where(and(eq(commands.state, "pending"),
    sql`${commands.desiredEffect}->>'kind' = ${kind}`)).orderBy(commands.decisionSeq, commands.decisionOrdinal).limit(20);
  for (const command of pending) await tickItem(engine, `dispatch:${kind}`, command.id, () => gate.run(async () => {
    const [binding] = await db.select().from(adapterBindings).where(and(eq(adapterBindings.ourId, String(command.desiredEffect.legId)),
      eq(adapterBindings.driver, driverConfig().id), eq(adapterBindings.ourKind, "leg"), eq(adapterBindings.state, "live")));
    if (!binding) return;
    const budget = await gate.reserve(mutation);
    let submission: Awaited<ReturnType<typeof prepareSubmission>>;
    try { submission = await prepareSubmission(engine, gate.owner, command.id, JSON.stringify(command.desiredEffect), budget); }
    catch { return; } // Refusal (a short lease budget too) sends nothing; the engine deadline still owns failure.
    let status: unknown = null;
    const sending = (async () => send(command, binding))()
      .then(() => true, (error: unknown) => { status = (error as { status?: unknown })?.status ?? null; return false; });
    let accepted: boolean;
    try {
      await markPossiblyDelivered(submission.submissionId);
    } catch {
      // The response write below also records possible delivery. If storage
      // is still unavailable it throws, with execution knowledge unchanged.
    } finally {
      // Every exit retains the REAL transport in the gate's drain. A failed marker or later persistence write cannot
      // manufacture a zero.
      accepted = await sending;
    }
    if (!accepted && typeof status === "number" && provenUnexecuted) {
      await db.update(commandSubmissions).set({ respondedAt: sql`clock_timestamp()`, dispatchedAt: sql`COALESCE(dispatched_at, clock_timestamp())` })
        .where(and(eq(commandSubmissions.id, submission.submissionId), eq(commandSubmissions.executorEpoch, gate.owner.executorEpoch)));
      if (await provenUnexecuted(command, submission.submissionId, status)) return;
    }
    // Evidence, not authority: even a deposed executor may retain the response
    // to its own submission. Neither an error nor acceptance proves the effect.
    await db.update(commandSubmissions).set({ responseClass: accepted ? "accepted" : "error", respondedAt: sql`clock_timestamp()`,
      dispatchedAt: sql`COALESCE(dispatched_at, clock_timestamp())` })
      .where(and(eq(commandSubmissions.id, submission.submissionId), eq(commandSubmissions.executorEpoch, gate.owner.executorEpoch)));
    if (accepted && readBack) {
      const verdict = await readBack(command, binding);
      if (verdict === "effected") await acceptRead(engine, gate.owner, command.id);
      else await completeCleanup(gate.owner, command.id, false, verdict);
      return;
    }
    await completeCleanup(gate.owner, command.id, accepted);
  }));
}

/**
 * Convergent and sent once. Pause is preemptive: the fence lets it past a Resume already sent, never the other way
 * round.
 */
export async function dispatchRecordingPauses(engine: EngineLease, gate: ExecutorGate, setPaused: SetRecordingPaused,
  reads?: Pick<ProviderReads, "listCallRecordings">): Promise<void> {
  const reading = new Map<string, { meaning: "effected" | "ended"; readAt: Date }>();
  const recordingSid = async (command: typeof commands.$inferSelect, leg: typeof adapterBindings.$inferSelect) => {
    const [bound] = await db.select().from(adapterBindings).where(and(eq(adapterBindings.ourId, String(command.desiredEffect.segmentId)),
      eq(adapterBindings.ourKind, "recording_segment"), eq(adapterBindings.driver, driverConfig().id), eq(adapterBindings.providerScope, leg.providerScope)));
    if (!bound) throw new Error("recording_binding_missing");
    return bound.providerId;
  };
  // Where the provider's reads never show a pause (`proof: "response"`), the update's own response status is the
  // evidence, kept here between the send and its verdict.
  const capability = getDriver().recordingPause;
  const byResponse = capability !== "unsupported" && capability.proof === "response";
  const responded = new Map<string, string | null>();
  for (const kind of ["recording.pause", "recording.resume"] as const) {
    await dispatchConvergent(engine, gate, kind, "setRecordingPaused", async (command, leg) => {
      const r = await setPaused({ accountSid: leg.providerScope, callSid: leg.providerId, recordingSid: await recordingSid(command, leg), paused: kind === "recording.pause" });
      responded.set(command.id, r && typeof r.status === "string" ? r.status : null);
    },
    async (command, leg) => {
      if (byResponse) {
        const status = responded.get(command.id) ?? null;
        responded.delete(command.id);
        const meaning = status === null ? null : readMeaning(kind, status);
        if (meaning !== "effected" && meaning !== "ended") return status === null ? "recording_pause_response_unread" : "recording_pause_response_disagrees";
        const [{ at }] = await db.execute<{ at: Date }>(sql`SELECT clock_timestamp() AS at`);
        reading.set(command.id, { meaning, readAt: new Date(at) });
        return "effected";
      }
      if (!reads) return "recording_pause_unread";
      let last = "recording_pause_read_absent";
      for (let attempt = 0; attempt < RECORDING_PAUSE_READS; attempt++) {
        if (attempt) await new Promise(resolve => setTimeout(resolve, RECORDING_PAUSE_READ_GAP_MS));
        const [{ at }] = await db.execute<{ at: Date }>(sql`SELECT clock_timestamp() AS at`);
        let status: string | null;
        try {
          const sid = await recordingSid(command, leg);
          status = (await reads.listCallRecordings(leg.providerScope, leg.providerId)).find(r => r.sid === sid)?.status ?? null;
        } catch { return "recording_pause_unread"; }
        // Not listed proves nothing while the call is up: read again, then leave it to the reads.
        const meaning = status === null ? null : readMeaning(kind, status);
        if (meaning === "effected" || meaning === "ended") { reading.set(command.id, { meaning, readAt: new Date(at) }); return "effected"; }
        last = meaning === "disagrees" ? "recording_pause_read_disagrees" : "recording_pause_read_absent";
      }
      return last;
    }, undefined, async (engine2, owner, commandId) => {
      const read = reading.get(commandId);
      reading.delete(commandId);
      if (read) await acceptRecordingCommandOnRead(engine2, owner, commandId, read);
    });
  }
}

/** Convergent and sent once. Only the participant read back proves the mode. */
export async function dispatchMemberSets(engine: EngineLease, gate: ExecutorGate, setMember: SetMember,
  reads?: Pick<ProviderReads, "fetchParticipant">): Promise<void> {
  const conference = async (command: typeof commands.$inferSelect, leg: typeof adapterBindings.$inferSelect) => {
    const [room] = await db.select().from(adapterBindings).where(and(eq(adapterBindings.ourId, String(command.desiredEffect.mediaSessionId)),
      eq(adapterBindings.driver, driverConfig().id), eq(adapterBindings.ourKind, "media_session"), eq(adapterBindings.providerScope, leg.providerScope)));
    if (!room) throw new Error("conference_binding_missing");
    return room.providerId;
  };
  const coachCall = async (command: typeof commands.$inferSelect, leg: typeof adapterBindings.$inferSelect) => {
    if (typeof command.desiredEffect.coachLegId !== "string") return null;
    const [coach] = await db.select().from(adapterBindings).where(and(eq(adapterBindings.ourId, command.desiredEffect.coachLegId),
      eq(adapterBindings.driver, driverConfig().id), eq(adapterBindings.ourKind, "leg"), eq(adapterBindings.providerScope, leg.providerScope)));
    if (!coach) throw new Error("coach_binding_missing");
    return coach.providerId;
  };
  await dispatchConvergent(engine, gate, "member.set", "setMember", async (command, leg) => {
    const effect = command.desiredEffect;
    await setMember({ accountSid: leg.providerScope, conferenceSid: await conference(command, leg), callSid: leg.providerId,
      muted: effect.muted === true, coaching: effect.coaching === true, coachCallSid: await coachCall(command, leg) });
  }, async (command, leg) => {
    if (!reads) return "member_set_unread";
    try {
      const p = await reads.fetchParticipant(leg.providerScope, await conference(command, leg), leg.providerId);
      if (!p) return "member_set_read_absent"; // absent-now: proves nothing either way
      return memberSetMatches(p, command.desiredEffect, await coachCall(command, leg)) ? "effected" : "member_set_read_disagrees";
    } catch { return "member_set_unread"; }
  }, undefined, acceptMemberSetOnRead);
}

async function acceptMemberSetOnRead(engine: EngineLease, owner: ExecutorLease, commandId: string): Promise<void> {
  try {
    await decide(engine, async d => {
      await lockExecutorLease(d.tx, owner);
      const [command] = await d.tx.select().from(commands).where(eq(commands.id, commandId)).for("update");
      await lockExecutorLease(d.tx, owner);
      if (!command || command.executorEpoch !== owner.executorEpoch) return;
      const [promoted] = await d.tx.update(commands).set({ state: "accepted", failureReason: null, settledAt: sql`clock_timestamp()` })
        .where(and(eq(commands.id, commandId), eq(commands.state, "submitted"))).returning({ id: commands.id });
      if (promoted) await onMemberSetRead(d, command, "executor-read-after-write");
    });
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "executor_lease_lost") throw error;
  }
}

async function acceptRecordingCommandOnRead(engine: EngineLease, owner: ExecutorLease, commandId: string,
  read: { meaning: "effected" | "ended"; readAt: Date }): Promise<void> {
  try {
    await decide(engine, async d => {
      await lockExecutorLease(d.tx, owner);
      const [command] = await d.tx.select().from(commands).where(eq(commands.id, commandId)).for("update");
      await lockExecutorLease(d.tx, owner);
      if (!command || command.executorEpoch !== owner.executorEpoch) return;
      const [promoted] = await d.tx.update(commands).set({ state: "accepted", failureReason: null, settledAt: sql`clock_timestamp()` })
        .where(and(eq(commands.id, commandId), eq(commands.state, "submitted"))).returning({ id: commands.id });
      if (promoted) await onRecordingCommandRead(d, { ...command, state: "accepted" }, read.meaning, read.readAt, "executor-read-after-write");
    });
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "executor_lease_lost") throw error;
  }
}

/**
 * Supervision modes go FIRST: a decision that both changes a lead's mode and ends a leg must reach the provider in
 * that order, because Twilio ends a whispering lead's own call when the coached agent's leg ends.
 */
export async function dispatchPass(engine: EngineLease, gate: ExecutorGate, rest: ProviderMutations, reads: ProviderReads): Promise<void> {
  if (!gate.owner.recoveryRequired) await dispatchMemberSets(engine, gate, rest.setMember, reads);
  if (!gate.owner.recoveryRequired) await dispatchCleanup(engine, gate, rest.terminate);
  if (!gate.owner.recoveryRequired) await dispatchHolds(engine, gate, rest.hold, reads);
  if (!gate.owner.recoveryRequired) await dispatchOriginations(engine, gate, rest.originateIntoSession);
  if (!gate.owner.recoveryRequired) await dispatchRecordingStarts(engine, gate, rest.startRecording);
  if (!gate.owner.recoveryRequired) await dispatchRedirects(engine, gate, rest.redirect);
  if (!gate.owner.recoveryRequired) await dispatchRecordingPauses(engine, gate, rest.setRecordingPaused, reads);
}
