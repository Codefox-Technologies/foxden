import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { interactions, resources } from "@/lib/db/schema/engine";
import { commands, operations } from "@/lib/db/schema/executor";
import { recordingPauses, recordings } from "@/lib/db/schema/recordings";
import { recordingPolicies } from "@/lib/db/schema/admin";
import { DEFAULT_PAUSE_LIMIT_SECONDS } from "@/lib/admin/recording-policy";
import { getDriver } from "@/lib/driver";
import { driverConfig } from "@/lib/driver/config";
import type { ProviderReads, VoiceDriver } from "@/lib/driver/types";
import { acceptOnEvidence, evidenceEntry } from "@/lib/executor/evidence";
import { lockExecutorLease, type ExecutorLease } from "@/lib/executor/lease";
import { newId } from "@/lib/ids";
import { decide, type Decision } from "./decide";
import { currentSession, liveCustomer, myAdmission } from "./hold";
import type { EngineLease } from "./lease";
import { tickItem } from "./tick-item";
import { VOICEMAIL_PROFILES } from "./voicemail-profile";
import { endSupervisionsOnCall } from "./supervise";

/**
 * The "sensitive details" recording pause (plan 04 Phase 3, stage 5d; `05` v3 §5.6 RC-12/RC-14, FX-7/FX-9; `00` §5
 * safety rule 4). Founder decision D2: it is a sensitive-details pause, never a PCI design — card-taking stays out of
 * pilots until a real payment flow exists (`00` §2.2), and nothing here says otherwise.
 *
 * One `recording_pauses` row per pause of a call's profile-B recording (0047), one decision per step:
 *  - `pauseRecording` — any agent admitted on the call. A `recording.pause` command on the recording's own resource
 *    (`kind = recording`, `last-writer-unsafe`), PREEMPTIVE (FX-7): it raises the resource's barrier, cancels a Resume
 *    not yet sent, and is dispatched past a Resume already sent. The executor sends `Status=paused` and reads the call's
 *    recordings back; only a read that shows `paused` proves it (Telnyx sends no pause callback).
 *  - The console says "Recording paused" only once the pause is `verified`: read back paused, with no earlier Resume of
 *    this recording still unresolved — a Resume already at the provider can still execute after our pause (X15/C18),
 *    so a read taken while one is in flight proves nothing about later (FX-9). Not verified 5 s after it was asked
 *    (`PAUSE_CONFIRM_SECONDS`) → `unverified`: the agent is told not to take card details and the lead is alerted
 *    (ruling 21, fail closed). A later read can still prove it; a proven pause the provider later reads as recording
 *    again is `unverified` at once (`read_disagrees`).
 *  - `resumeRecording` — a person's Resume, the ONLY thing that ever sends `recording.resume` (rule 4): not a transfer,
 *    a hand-over, a hold or unhold, a re-attach, the hold cap, the limit or any sweep. Normal priority, so the fence
 *    sends it only after every earlier pause on the recording has settled; read back `in-progress`, it closes the pause.
 *    A Resume before the pause was ever sent withdraws it: nothing is sent either way.
 *  - `sweepRecordingPauses` (the tick) — the 5 s rule, and the limit: at each limit the agent is prompted and the lead
 *    alerted once (`alert.raised{audience: lead}`); the recording stays paused.
 *  - `readRecordingPauses` (beside the tick) — reads each open pause back: a pause not yet proven about once a second,
 *    a proven one every few seconds, a Resume in flight until it is proven.
 *  - The call ending closes an open pause (`call-ended`, `closePausesAtEnd`); the import then finds the gap in the file
 *    or quarantines the segment (`lib/recording/import.ts`, `lib/recording/pause-gap.ts`).
 *
 * The pause follows the call, not the agent: after a blind transfer or a warm hand-over the new agent sees "Recording
 * paused by Jamie" and her Resume is hers. Shipped refused on Telnyx until the spike's real call (`recordingPause`).
 */
export const PAUSE_CONFIRM_SECONDS = 5;
/** The read pass's cadence: a pause not yet proven (or a Resume in flight), and a proven one (watching for the provider resuming it). */
export const PAUSE_READ_PENDING_MS = 1000;
/**
 * Review I2: a proven pause is read every 2 s, so a provider that records again (a late Resume, or a hold or transfer
 * if spike-04 shows one resumes a recording) is seen within ~2 s. The call's recordings list is the "Recordings" bucket
 * Reliability A measured at 2000/s (`x-ratelimit-limit`), not the 1/s single-call read — that this per-call list
 * shares the Recordings bucket is not yet confirmed live; a 429 is waited out by the client either way (`./api.ts`).
 */
export const PAUSE_READ_VERIFIED_MS = 2000;
/** The commands' own deadlines (as a hold's). */
export const PAUSE_EFFECT_SECONDS = 30;
/** Review 5d (orchestrator ruling): automatic re-pauses after a pause is undone, at most this many a pause. */
export const AUTO_REPAUSE_CAP = 3;

export type PauseAvailability = "yes" | "unproven" | "unsupported";
/** `recording_unknown` (review C2): the call's recording is planned but its state at the provider not yet known. */
export type PauseRefusal = "stale_session" | "not_your_call" | "call_ended" | "pause_unsupported" | "pause_unproven" | "not_recording" | "not_paused"
  | "recording_unknown";
export type PauseResult = { status: "accepted"; pauseId: string } | { status: "refused"; reason: PauseRefusal };
export type PauseState = "pausing" | "paused" | "unverified" | "resuming";
export type UnverifiedReason = "not_confirmed" | "resume_unresolved" | "read_disagrees";
/** `undone` (review C1): the provider recorded during this pause at least once — said for good, whatever comes after.
 * `autoRepauses`: how many times the engine has re-paused it on its own (at most `AUTO_REPAUSE_CAP`). */
export interface PauseView { id: string; state: PauseState; pausedAt: string; byName: string; byMe: boolean; limitSeconds: number; limitPrompts: number;
  resumeStuck: boolean; unverifiedReason: UnverifiedReason | null; undone: boolean; autoRepauses: number }
/**
 * What the web knows of the call's recording (review C2, I4): `yes` — capturing or paused at the provider; `unknown` —
 * planned, its state at the provider not yet known (never "not recorded"); `not-recording` — proof there is none (no
 * recording planned once the caller was confirmed, or one that failed or stopped); `unsupported` — this driver can never
 * pause one. Whether THIS line can pause yet (`unproven`) is the engine's to say — only it knows its test seam — and
 * rides the device token (`recordingPause`), never this read.
 */
export interface RecordingView { pausable: "yes" | "unknown" | "not-recording" | "unsupported"; pause: PauseView | null }
export interface PauseSpan { id: string; pausedAt: string; resumedAt: string | null; byName: string; resumedByName: string | null;
  closeReason: "resumed" | "call-ended" | null; verification: "pending" | "verified" | "unverified";
  fileFromMs: number | null; fileToMs: number | null; position: "found" | "estimated" | "not-found" | null; undone: boolean }
type Agent = { userId: string; agentSessionId: string; generation: number; interactionId: string };
type Scope = { tenantId: string; clientId: string; interactionId: string };
type Command = typeof commands.$inferSelect;
type Pause = typeof recordingPauses.$inferSelect;

// ---------------------------------------------------------------- the capability and the test seams

let assumeProven = false;
let limitOverride: number | null = null;
/** Test seams (`CAPE_TEST_ONLY_ASSUME_RECORDING_PAUSE`, `CAPE_TEST_ONLY_PAUSE_LIMIT_SECONDS`), refused in production. */
export function configureRecordingPause(next: { assumeProven?: boolean; limitOverrideSeconds?: number | null }): void {
  if (next.assumeProven !== undefined) assumeProven = next.assumeProven;
  if (next.limitOverrideSeconds !== undefined) limitOverride = next.limitOverrideSeconds;
}
export function recordingPauseSwitches(e: { CAPE_TEST_ONLY_ASSUME_RECORDING_PAUSE?: "1"; CAPE_TEST_ONLY_PAUSE_LIMIT_SECONDS?: number }, nodeEnv: string | undefined) {
  if ((e.CAPE_TEST_ONLY_ASSUME_RECORDING_PAUSE || e.CAPE_TEST_ONLY_PAUSE_LIMIT_SECONDS) && nodeEnv === "production")
    throw new Error("CAPE_TEST_ONLY_ASSUME_RECORDING_PAUSE / CAPE_TEST_ONLY_PAUSE_LIMIT_SECONDS are test seams: never in production");
  return { assumeProven: e.CAPE_TEST_ONLY_ASSUME_RECORDING_PAUSE === "1", limitOverrideSeconds: e.CAPE_TEST_ONLY_PAUSE_LIMIT_SECONDS ?? null };
}
/** PRODUCT.md rule 4: no evidence = no. A driver with no path to evidence (Twilio, parked) is never switched on by the seam. */
export function recordingPauseAvailability(driver: VoiceDriver = getDriver()): PauseAvailability {
  const capability = driver.recordingPause;
  if (capability === "unsupported") return "unsupported";
  return capability.evidenceRef || assumeProven ? "yes" : "unproven";
}

// ---------------------------------------------------------------- reads shared with the views

/** The call's profile-B recording that a pause can act on: capturing (or paused), its provider id bound. Never a voicemail's. */
async function pausableRecording(q: Pick<Decision["tx"], "execute">, interactionId: string) {
  const [row] = await q.execute<{ recording_id: string; segment_id: string; state: string }>(sql`SELECT r.id AS recording_id, s.id AS segment_id, r.state
    FROM recordings r JOIN recording_segments s ON s.recording_id = r.id
    WHERE r.interaction_id = ${interactionId} AND r.state IN ('capturing', 'paused')
      AND r.profile_id NOT IN (${sql.join(VOICEMAIL_PROFILES.map(p => sql`${p}`), sql`, `)})
      AND EXISTS (SELECT 1 FROM adapter_bindings b WHERE b.our_kind = 'recording_segment' AND b.our_id = s.id AND b.driver = ${driverConfig().id})
    ORDER BY r.created_at DESC, s.created_at DESC LIMIT 1`);
  return row;
}

/**
 * Review C2: the call's recording is known to be absent — the latest one failed or stopped, or none was planned once the
 * caller was confirmed in the room (an inbound caller's effected join, an outbound call's answer: `planRecording` runs
 * in that decision, so no row after it is no recording, whether by policy or because recording is off). Anything else
 * that is not capturing is unknown.
 */
async function recordingKnownAbsent(q: Pick<Decision["tx"], "execute">, interactionId: string): Promise<boolean> {
  const [row] = await q.execute<{ absent: boolean }>(sql`SELECT CASE
      WHEN EXISTS (SELECT 1 FROM recordings r WHERE r.interaction_id = ${interactionId}
        AND r.profile_id NOT IN (${sql.join(VOICEMAIL_PROFILES.map(p => sql`${p}`), sql`, `)}))
      THEN (SELECT r.state IN ('failed', 'stopped', 'imported', 'capture-refused-unverified') FROM recordings r WHERE r.interaction_id = ${interactionId}
        AND r.profile_id NOT IN (${sql.join(VOICEMAIL_PROFILES.map(p => sql`${p}`), sql`, `)}) ORDER BY r.created_at DESC LIMIT 1)
      ELSE EXISTS (SELECT 1 FROM call_events e WHERE e.interaction_id = ${interactionId} AND e.type IN ('recording.not_planned', 'outbound.answered'))
        OR EXISTS (SELECT 1 FROM admissions a JOIN operations o ON o.id = a.operation_id AND o.state = 'effected'
          JOIN media_sessions m ON m.id = a.media_session_id AND m.kind = 'main-customer'
          WHERE a.interaction_id = ${interactionId} AND a.role = 'customer')
    END AS absent`);
  return row?.absent === true;
}

/** An open pause's state as the console says it (one definition, for the console's read and the lead's board). */
export const pauseStateSql = (p: ReturnType<typeof sql>) => sql`CASE WHEN ${p}.resume_requested_at IS NOT NULL THEN 'resuming'
  WHEN ${p}.verification = 'verified' THEN 'paused' WHEN ${p}.verification = 'unverified' THEN 'unverified' ELSE 'pausing' END`;

/**
 * The busy console's view (`GET /api/agent/status` `recording`): the live call this session is admitted on, whether
 * Pause recording works there, and the call's open pause — whoever pressed it (a transfer or hand-over keeps it).
 * Null when this session is on no live call.
 */
export async function readRecordingView(userId: string, agentSessionId: string): Promise<RecordingView | null> {
  const [call] = await db.execute<{ interaction_id: string }>(sql`SELECT a.interaction_id FROM admissions a
    JOIN legs l ON l.id = a.leg_id AND l.agent_session_id = ${agentSessionId}
    JOIN interactions i ON i.id = a.interaction_id AND i.state = 'live'
    WHERE a.role = 'agent' AND a.state = 'admitted' AND a.routing_generation = i.routing_generation
    ORDER BY l.started_at DESC LIMIT 1`);
  if (!call) return null;
  const recording = await pausableRecording(db, call.interaction_id);
  const pausable: RecordingView["pausable"] = getDriver().recordingPause === "unsupported" ? "unsupported" : recording ? "yes"
    : await recordingKnownAbsent(db, call.interaction_id) ? "not-recording" : "unknown";
  const [p] = await db.execute<{ id: string; state: PauseState; paused_at: Date; by_name: string; pause_user_id: string; limit_seconds: number;
    limit_prompts: number; unverified_reason: UnverifiedReason | null; resume_state: string | null; undone: boolean; auto_repauses: number }>(sql`
    SELECT p.id, ${pauseStateSql(sql`p`)} AS state, p.pause_requested_at AS paused_at, COALESCE(NULLIF(u.name, ''), u.email) AS by_name,
      p.pause_user_id, p.limit_seconds, p.limit_prompts, p.unverified_reason, p.undone_at IS NOT NULL AS undone, p.auto_repauses,
      (SELECT c.state FROM commands c WHERE c.id = p.resume_command_id) AS resume_state
    FROM recording_pauses p JOIN users u ON u.id = p.pause_user_id
    WHERE p.interaction_id = ${call.interaction_id} AND p.closed_at IS NULL ORDER BY p.pause_requested_at DESC LIMIT 1`);
  const pause: PauseView | null = p ? { id: p.id, state: p.state, pausedAt: new Date(p.paused_at).toISOString(), byName: p.by_name,
    byMe: p.pause_user_id === userId, limitSeconds: Number(p.limit_seconds), limitPrompts: Number(p.limit_prompts),
    resumeStuck: p.state === "resuming" && RESUME_STUCK.includes(p.resume_state ?? ""), unverifiedReason: p.unverified_reason,
    undone: p.undone === true, autoRepauses: Number(p.auto_repauses) } : null;
  return { pausable, pause };
}

/** Call detail's spans (`GET /api/calls/[id]` `pauses`): every pause on the call, where the import placed it in the file. */
export async function pauseSpansOf(interactionId: string): Promise<PauseSpan[]> {
  const rows = await db.execute<{ id: string; pause_requested_at: Date; closed_at: Date | null; close_reason: PauseSpan["closeReason"]; by_name: string;
    resumed_by: string | null; verification: PauseSpan["verification"]; file_from_ms: number | null; file_to_ms: number | null; found_in_file: PauseSpan["position"];
    undone: boolean }>(sql`
    SELECT p.id, p.pause_requested_at, p.closed_at, p.close_reason, COALESCE(NULLIF(u.name, ''), u.email) AS by_name,
      (SELECT COALESCE(NULLIF(ru.name, ''), ru.email) FROM users ru WHERE ru.id = p.resume_user_id) AS resumed_by,
      p.verification, p.file_from_ms, p.file_to_ms, p.found_in_file, p.undone_at IS NOT NULL AS undone
    FROM recording_pauses p JOIN users u ON u.id = p.pause_user_id
    WHERE p.interaction_id = ${interactionId} AND NOT p.withdrawn ORDER BY p.pause_requested_at`);
  return rows.map(r => ({ id: r.id, pausedAt: new Date(r.pause_requested_at).toISOString(), resumedAt: r.close_reason === "resumed" && r.closed_at ? new Date(r.closed_at).toISOString() : null,
    byName: r.by_name, resumedByName: r.close_reason === "resumed" ? r.resumed_by : null, closeReason: r.close_reason, verification: r.verification,
    fileFromMs: r.file_from_ms, fileToMs: r.file_to_ms, position: r.found_in_file, undone: r.undone === true }));
}

// ---------------------------------------------------------------- the decisions

const refused = (reason: PauseRefusal) => ({ status: "refused", reason }) as const;
/** A Resume the person may send again (review I1): never confirmed and no longer in flight, or never sent before its deadline. */
const RESUME_STUCK = ["uncertain", "unresolved", "failed", "cancelled"];

/** The one row per recording a pause and its resume act on (`kind = recording`, FX-9: `last-writer-unsafe`). */
async function recordingResource(d: Decision, recordingId: string) {
  await d.tx.insert(resources).values({ id: recordingId, kind: "recording", conflictClass: "last-writer-unsafe" }).onConflictDoNothing();
  const [resource] = await d.tx.select().from(resources).where(eq(resources.id, recordingId));
  return resource;
}

/** One `recording.pause` (preemptive: FX-7's barrier) or `recording.resume` command, on the recording's resource. */
async function pauseCommand(d: Decision, scope: Scope, target: { recordingId: string; segmentId: string; legId: string; pauseId: string }, paused: boolean) {
  const resource = await recordingResource(d, target.recordingId);
  const expectations = await d.revise([{ resourceId: target.recordingId, kind: "recording", observedRevision: resource.currentRevision, barrierSeq: resource.barrierSeq }], paused);
  const operationId = newId("opr"), commandId = newId("cmd");
  await d.tx.insert(operations).values({ id: operationId, ...scope, kind: paused ? "pause-recording" : "resume-recording",
    effectObservation: paused ? "recording.paused.read" : "recording.resumed.read", effectDeadline: sql`clock_timestamp() + ${PAUSE_EFFECT_SECONDS} * interval '1 second'` });
  await d.tx.insert(commands).values({ id: commandId, operationId, ...scope, resourceId: target.recordingId,
    affectedResources: expectations.map(r => r.resourceId), resourceExpectations: expectations, fenceClass: "epoch-only",
    leaderEpoch: d.leaderEpoch, decisionSeq: d.seq, decisionOrdinal: d.ordinal(), routingGeneration: null, agentSessionGeneration: null,
    campaignEpoch: null, claimId: null, reservationRefs: [], attemptId: null, deadlineTokenId: null, policyRef: null, dependsOn: [],
    deadline: sql`clock_timestamp() + ${PAUSE_EFFECT_SECONDS} * interval '1 second'`,
    desiredEffect: { kind: paused ? "recording.pause" : "recording.resume", legId: target.legId, recordingId: target.recordingId,
      segmentId: target.segmentId, pauseId: target.pauseId },
    effectClass: "convergent", conflictClass: "last-writer-unsafe", priority: paused ? "preemptive" : "normal", capabilityRefs: [] });
  return { commandId, operationId };
}

/** A command never sent, cancelled with its operation. False when it was sent (or is no longer pending). */
async function cancelUnsent(d: Decision, commandId: string | null, reason: string): Promise<boolean> {
  if (!commandId) return false;
  const [cancelled] = await d.tx.update(commands).set({ state: "cancelled", failureReason: reason, settledAt: sql`clock_timestamp()` })
    .where(and(eq(commands.id, commandId), eq(commands.state, "pending"), sql`NOT EXISTS (SELECT 1 FROM command_submissions s WHERE s.command_id = ${commandId})`))
    .returning({ operationId: commands.operationId });
  if (!cancelled) return false;
  await d.tx.update(operations).set({ state: "cancelled", failureReason: reason, settledAt: sql`clock_timestamp()` })
    .where(and(eq(operations.id, cancelled.operationId), inArray(operations.state, ["planned", "in_flight"])));
  return true;
}

/** Whose call this is to pause or resume: a current session's admitted agent on the live call, and its recording. */
async function onTheCall(d: Decision, args: Agent) {
  const session = await currentSession(d, args);
  if (!session) return { refused: refused("stale_session") };
  const [interaction] = await d.tx.select().from(interactions).where(eq(interactions.id, args.interactionId)).for("update");
  if (!interaction || interaction.tenantId !== session.tenantId) return { refused: refused("not_your_call") };
  if (interaction.state !== "live") return { refused: refused("call_ended") };
  if (!await myAdmission(d, interaction.id, session.id, interaction.routingGeneration)) return { refused: refused("not_your_call") };
  const customer = await liveCustomer(d, interaction.id);
  if (!customer) return { refused: refused("call_ended") };
  return { session, interaction, customer, scope: { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId: interaction.id } };
}

async function openPause(d: Decision, interactionId: string): Promise<Pause | undefined> {
  const [p] = await d.tx.select().from(recordingPauses).where(and(eq(recordingPauses.interactionId, interactionId), sql`${recordingPauses.closedAt} IS NULL`))
    .for("update");
  return p;
}

/** Pause recording (a person's act). Idempotent on a paused call; on a Resume or an unverified pause it asks again. */
export async function pauseRecording(owner: EngineLease, args: Agent): Promise<PauseResult> {
  const availability = recordingPauseAvailability();
  // Refused before anything is decided: no command, no row (PRODUCT.md rule 4).
  if (availability !== "yes") return refused(availability === "unsupported" ? "pause_unsupported" : "pause_unproven");
  return decide(owner, async d => {
    const call = await onTheCall(d, args);
    if (call.refused) return call.refused;
    const { session, scope, customer } = call;
    const recording = await pausableRecording(d.tx, scope.interactionId);
    const open = await openPause(d, scope.interactionId);
    // Review C2: "not recording" only on proof; a recording whose state at the provider is not known yet is unknown.
    if (!recording && !open) return refused(await recordingKnownAbsent(d.tx, scope.interactionId) ? "not_recording" : "recording_unknown");
    if (open) {
      // FX-7: a Resume not yet sent is cancelled by the pause (it never goes); the pause stands as it was.
      if (open.resumeRequestedAt && await cancelUnsent(d, open.resumeCommandId, "superseded_by_pause")) {
        await d.tx.update(recordingPauses).set({ resumeUserId: null, resumeAgentSessionId: null, resumeRequestedAt: null, resumeCommandId: null })
          .where(eq(recordingPauses.id, open.id));
        await d.event("recording.resume_withdrawn", { pauseId: open.id, commandId: open.resumeCommandId, byUserId: session.userId }, scope);
        return { status: "accepted", pauseId: open.id } as const;
      }
      // A Resume already sent (it may still execute), or a pause never proven and not being asked already: pause again, past it.
      const [current] = await d.tx.select({ state: commands.state }).from(commands).where(eq(commands.id, open.pauseCommandId));
      const asking = current?.state === "pending" || current?.state === "submitted";
      if (open.resumeRequestedAt || (open.verification === "unverified" && !asking)) {
        await repause(d, scope, open, customer.leg.id, session);
        return { status: "accepted", pauseId: open.id } as const;
      }
      return { status: "accepted", pauseId: open.id } as const;
    }
    const target = { recordingId: recording!.recording_id, segmentId: recording!.segment_id, legId: customer.leg.id, pauseId: newId("rps") };
    const [policy] = await d.tx.select({ limit: recordingPolicies.pauseLimitSeconds }).from(recordingPolicies).where(eq(recordingPolicies.tenantId, scope.tenantId));
    const { commandId } = await pauseCommand(d, scope, target, true);
    await d.tx.insert(recordingPauses).values({ id: target.pauseId, ...scope, recordingId: target.recordingId, segmentId: target.segmentId,
      pauseUserId: session.userId, pauseAgentSessionId: session.id, pauseCommandId: commandId,
      limitSeconds: limitOverride ?? policy?.limit ?? DEFAULT_PAUSE_LIMIT_SECONDS });
    await d.tx.update(recordings).set({ state: "paused" }).where(and(eq(recordings.id, target.recordingId), eq(recordings.state, "capturing")));
    await d.event("recording.pause_requested", { pauseId: target.pauseId, recordingId: target.recordingId, segmentId: target.segmentId, commandId,
      userId: session.userId, agentSessionId: session.id, legId: customer.leg.id, ...testSeam() }, scope);
    // Stage 5e: a sensitive-details pause ends any lead's monitoring of the call, in this decision (`lib/engine/supervise.ts`:
    // the pause stops the recording, not the live audio — nobody but the agent and the caller hears the details).
    await endSupervisionsOnCall(d, scope.interactionId, "sensitive_pause", target.pauseId);
    return { status: "accepted", pauseId: target.pauseId } as const;
  });
}

/**
 * Pause again on an open pause — a person's, or the engine's own after an undo (`session` null): a fresh pause command,
 * its own 5 s; the span still starts where the pause did. Review C1: it never clears what is permanent — the first
 * confirmation and the undone marker — and a pause the provider undid keeps its alarm (`unverified`) until this
 * re-pause is read back.
 */
async function repause(d: Decision, scope: Scope, open: Pause, legId: string, session: { id: string; userId: string } | null) {
  // Stage 5e: every pause request — a person's Pause again or the engine's own re-pause of an undone pause — ends any
  // lead's monitoring of the call, as the first Pause does. None can be open while this pause is (the first Pause ended
  // them and a start is refused until it closes); this keeps it true against any race, at no cost.
  await endSupervisionsOnCall(d, scope.interactionId, "sensitive_pause", `${open.id} ${session ? "pause again" : "auto re-pause"}`);
  // An earlier pause command of this pause still unsent is superseded (the new one asks the same).
  await cancelUnsent(d, open.pauseCommandId, "superseded_by_later_pause");
  const { commandId } = await pauseCommand(d, scope, { recordingId: open.recordingId, segmentId: open.segmentId, legId, pauseId: open.id }, true);
  const alarm = open.undoneAt !== null;
  await d.tx.update(recordingPauses).set({ pauseCommandId: commandId, pauseAskedAt: sql`clock_timestamp()`, pauseConfirmedAt: null,
    ...(alarm ? { verification: "unverified", verifiedAt: null, unverifiedReason: "read_disagrees", unverifiedAt: sql`COALESCE(${recordingPauses.unverifiedAt}, clock_timestamp())` }
      : { verification: "pending", verifiedAt: null, unverifiedAt: null, unverifiedReason: null }),
    resumeUserId: null, resumeAgentSessionId: null, resumeRequestedAt: null, resumeCommandId: null, resumeConfirmedAt: null }).where(eq(recordingPauses.id, open.id));
  await d.tx.update(recordings).set({ state: "paused" }).where(and(eq(recordings.id, open.recordingId), eq(recordings.state, "capturing")));
  await d.event("recording.pause_requested", { pauseId: open.id, recordingId: open.recordingId, segmentId: open.segmentId, commandId,
    userId: session?.userId ?? null, agentSessionId: session?.id ?? null, legId, again: true, ...(session ? {} : { automatic: true }),
    after: open.resumeRequestedAt ? "resume" : alarm ? "undone" : "unverified", ...testSeam() }, scope);
}

/** Review M3: a pause decided under the test seam says so in its event (the seam is refused in production). */
const testSeam = () => assumeProven && getDriver().recordingPause !== "unsupported" && !(getDriver().recordingPause as { evidenceRef: string | null }).evidenceRef
  ? { testSeam: true } : {};

/** Resume recording — the only path to `recording.resume` (rule 4). */
export async function resumeRecording(owner: EngineLease, args: Agent): Promise<PauseResult> {
  return decide(owner, async d => {
    const call = await onTheCall(d, args);
    if (call.refused) return call.refused;
    const { session, scope, customer } = call;
    const open = await openPause(d, scope.interactionId);
    if (!open) return refused("not_paused");
    if (open.resumeRequestedAt) {
      // A Resume already asked for stands while it is on its way. Review I1: one never confirmed and no longer in flight
      // (uncertain, unresolved), or never sent before its deadline, may be asked again — a Resume is convergent, and the
      // fence orders a Resume behind every pause, never behind an earlier Resume already sent.
      const [current] = await d.tx.select({ state: commands.state }).from(commands).where(eq(commands.id, open.resumeCommandId ?? ""));
      if (!current || !RESUME_STUCK.includes(current.state)) return { status: "accepted", pauseId: open.id } as const;
    }
    // Its latest pause command never sent: cancel it. If no pause command of this pause was EVER sent, nothing was
    // asked of the provider — the pause is withdrawn and nothing is sent either way.
    await cancelUnsent(d, open.pauseCommandId, "superseded_by_resume");
    const [sent] = await d.tx.execute(sql`SELECT 1 FROM commands c JOIN command_submissions s ON s.command_id = c.id
      WHERE c.desired_effect->>'kind' = 'recording.pause' AND c.desired_effect->>'pauseId' = ${open.id} LIMIT 1`);
    const [pending] = await d.tx.execute(sql`SELECT 1 FROM commands c WHERE c.desired_effect->>'kind' = 'recording.pause'
      AND c.desired_effect->>'pauseId' = ${open.id} AND c.state = 'pending' LIMIT 1`);
    if (!sent && !pending) {
      await d.tx.update(recordingPauses).set({ resumeUserId: session.userId, resumeAgentSessionId: session.id, resumeRequestedAt: sql`clock_timestamp()`,
        withdrawn: true, closedAt: sql`clock_timestamp()`, closeReason: "resumed" }).where(eq(recordingPauses.id, open.id));
      await restoreCapturing(d, open.recordingId);
      await d.event("recording.resumed", { pauseId: open.id, recordingId: open.recordingId, byUserId: session.userId, withdrawn: true }, scope);
      return { status: "accepted", pauseId: open.id } as const;
    }
    const { commandId } = await pauseCommand(d, scope, { recordingId: open.recordingId, segmentId: open.segmentId, legId: customer.leg.id, pauseId: open.id }, false);
    await d.tx.update(recordingPauses).set({ resumeUserId: session.userId, resumeAgentSessionId: session.id, resumeRequestedAt: sql`clock_timestamp()`,
      resumeCommandId: commandId }).where(eq(recordingPauses.id, open.id));
    await d.event("recording.resume_requested", { pauseId: open.id, recordingId: open.recordingId, commandId, userId: session.userId,
      agentSessionId: session.id }, scope);
    return { status: "accepted", pauseId: open.id } as const;
  });
}

async function restoreCapturing(d: Decision, recordingId: string) {
  await d.tx.update(recordings).set({ state: "capturing" }).where(and(eq(recordings.id, recordingId), eq(recordings.state, "paused")));
}

// ---------------------------------------------------------------- evidence

const scopeOf = (c: { tenantId: string; clientId: string | null; interactionId: string | null }): Scope =>
  ({ tenantId: c.tenantId, clientId: c.clientId!, interactionId: c.interactionId! });

/** A read status in one of three words: the state asked for, the recording over (the call ended), or anything else. */
export function readMeaning(kind: "recording.pause" | "recording.resume", status: string | null): "effected" | "ended" | "disagrees" {
  if (status === "completed" || status === "stopped" || status === "ended") return "ended";
  return status === (kind === "recording.pause" ? "paused" : "in-progress") ? "effected" : "disagrees";
}

/**
 * A read of the call's recordings settled this command (the executor's own read-back, the read pass, RN-8 or a
 * takeover's inventory): it showed the state the command asked for, or the recording over (`ended`: "a completed or
 * absent recording means the call ended — that settles a pause as effected and makes a resume moot"). The caller has
 * already moved the command to `accepted`. `readAt` is when the read began, on the database's clock.
 */
export async function onRecordingCommandRead(d: Decision, command: Command, meaning: "effected" | "ended", readAt: Date, source: string): Promise<void> {
  const scope = scopeOf(command);
  const kind = String(command.desiredEffect.kind) as "recording.pause" | "recording.resume";
  const [effected] = await d.tx.update(operations).set({ state: "effected", settledAt: sql`clock_timestamp()` })
    .where(and(eq(operations.id, command.operationId), inArray(operations.state, ["planned", "in_flight"]))).returning({ id: operations.id });
  if (effected) await d.event("operation.effected", { operationId: command.operationId, commandId: command.id,
    evidence: meaning === "ended" ? "recording.ended.read" : kind === "recording.pause" ? "recording.paused.read" : "recording.resumed.read" }, scope);
  if (meaning === "ended") return; // the pause closes with the call (`closePausesAtEnd`); the import finds the gap
  const [pause] = await d.tx.select().from(recordingPauses).where(eq(recordingPauses.id, String(command.desiredEffect.pauseId))).for("update");
  if (!pause || pause.closedAt) return;
  if (kind === "recording.pause") {
    if (pause.pauseCommandId !== command.id) return; // a pause this one's Pause again superseded
    await d.tx.update(recordingPauses).set({ pauseConfirmedAt: sql`COALESCE(${recordingPauses.pauseConfirmedAt}, clock_timestamp())`,
      firstConfirmedAt: sql`COALESCE(${recordingPauses.firstConfirmedAt}, clock_timestamp())`, lastReadAt: sql`clock_timestamp()` })
      .where(eq(recordingPauses.id, pause.id));
    await settleVerification(d, pause.id, readAt, source, command.id);
    return;
  }
  // Her Resume — the one asked last, or (review I1) an earlier one of hers asked after this pause's latest Pause, which she
  // has since asked again: it agrees with what she wants, and closes the pause.
  const [ordered] = pause.resumeRequestedAt && pause.resumeCommandId !== command.id ? await d.tx.execute<{ after: boolean }>(sql`SELECT
      (c.decision_seq, c.decision_ordinal) > (p.decision_seq, p.decision_ordinal) AS after FROM commands c, commands p
      WHERE c.id = ${command.id} AND p.id = ${pause.pauseCommandId}`) : [];
  if (pause.resumeCommandId === command.id || ordered?.after === true) {
    if (pause.resumeCommandId !== command.id) await cancelUnsent(d, pause.resumeCommandId, "superseded_by_earlier_resume_read");
    await d.tx.update(recordingPauses).set({ resumeConfirmedAt: sql`clock_timestamp()`, closedAt: sql`clock_timestamp()`, closeReason: "resumed",
      lastReadAt: sql`clock_timestamp()` }).where(eq(recordingPauses.id, pause.id));
    await restoreCapturing(d, pause.recordingId);
    await d.event("recording.resumed", { pauseId: pause.id, recordingId: pause.recordingId, commandId: command.id, byUserId: pause.resumeUserId, source }, scope);
    return;
  }
  // X15 / C18: an older Resume executed after the pause was asked again — the recording runs. Never "paused" now.
  await markUndone(d, pause, scope, "late_resume", { resumeCommandId: command.id, source });
}

/**
 * Review C1 and the orchestrator's ruling: the provider recorded during a pause — an older Resume that executed late, or
 * the recording found running again with no Resume asked (a hold or transfer at the provider, if spike-04 shows one does
 * that). The pause is marked undone for good (`undone_at`: its segment is held for review at import, never a clean gap,
 * never AI), it is unverified at once (the agent told not to take card details), and the lead is alerted
 * (`recording_pause_undone`). Then, only while the call is live and its recording running, and only when no newer Resume
 * of a person is waiting (that Resume agrees with what happened), the engine pauses again on its own — at most
 * `AUTO_REPAUSE_CAP` times a pause; past that it stays alarmed and the alert says so.
 *
 * Re-review I-1: an undo is counted once per stretch the provider recorded. `pause_confirmed_at` is cleared here (as a
 * re-pause clears it), so the read pass's next in-progress read is not another undo; only a fresh paused read, then
 * recording again, is. An alert that reports no new re-pause (the cap reached, the call over, her Resume asked) is
 * raised once a pause for each reason — never one a read, which buried every other alert in the lead's list.
 * Re-review M-1: the alert carries `notRepaused`, so its words never claim a re-pause Cape did not make.
 */
async function markUndone(d: Decision, pause: Pause, scope: Scope, cause: "late_resume" | "provider_resumed", detail: Record<string, unknown>): Promise<void> {
  await d.tx.update(recordingPauses).set({ undoneAt: sql`COALESCE(${recordingPauses.undoneAt}, clock_timestamp())`,
    undoneCount: sql`${recordingPauses.undoneCount} + 1` }).where(eq(recordingPauses.id, pause.id));
  await d.event("recording.pause_undone", { pauseId: pause.id, cause, ...detail }, scope);
  await markUnverified(d, pause, "read_disagrees", scope);
  // Unverified first (0047: a verified pause has a confirmation), then the confirmation goes: this stretch is counted.
  await d.tx.update(recordingPauses).set({ pauseConfirmedAt: null }).where(eq(recordingPauses.id, pause.id));
  const [call] = await d.tx.execute<{ live: boolean; running: boolean }>(sql`SELECT i.state = 'live' AS live,
    EXISTS (SELECT 1 FROM recordings r WHERE r.id = ${pause.recordingId} AND r.state IN ('capturing', 'paused')) AS running
    FROM interactions i WHERE i.id = ${scope.interactionId}`);
  const [command] = await d.tx.select({ legId: sql<string>`${commands.desiredEffect}->>'legId'` }).from(commands).where(eq(commands.id, pause.pauseCommandId));
  const notRepaused: UndoneWhyNot | null = !call?.live ? "call_ended" : !call.running ? "recording_stopped" : pause.resumeRequestedAt ? "resume_asked"
    : !command?.legId ? "no_line" : pause.autoRepauses >= AUTO_REPAUSE_CAP ? "capped" : null;
  let autoRepause: number | null = null;
  if (!notRepaused) {
    const [fresh] = await d.tx.select().from(recordingPauses).where(eq(recordingPauses.id, pause.id));
    await repause(d, scope, fresh, command.legId, null);
    autoRepause = pause.autoRepauses + 1;
    await d.tx.update(recordingPauses).set({ autoRepauses: autoRepause }).where(eq(recordingPauses.id, pause.id));
  } else {
    const [said] = await d.tx.execute(sql`SELECT 1 FROM call_events WHERE interaction_id = ${scope.interactionId} AND type = 'alert.raised'
      AND payload->>'kind' = 'recording_pause_undone' AND payload->>'pauseId' = ${pause.id} AND payload->>'notRepaused' = ${notRepaused} LIMIT 1`);
    if (said) return;
  }
  await d.event("alert.raised", { kind: "recording_pause_undone", audience: "lead", userId: pause.pauseUserId, pauseId: pause.id, cause, autoRepause,
    ...(notRepaused ? { notRepaused } : {}), ...(notRepaused === "capped" ? { capped: true } : {}) }, scope);
}

/** Re-review M-1: why the engine did not pause an undone pause again — said in the lead's alert. */
export type UndoneWhyNot = "call_ended" | "recording_stopped" | "resume_asked" | "no_line" | "capped";

/** Earlier Resumes of this recording still unresolved, or settled only after `readAt` (FX-9): a read proves nothing past them. */
async function resumesOutstanding(d: Decision, pause: Pause, readAt: Date): Promise<boolean> {
  const [row] = await d.tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM commands c, commands p
    WHERE p.id = ${pause.pauseCommandId} AND c.desired_effect->>'kind' = 'recording.resume' AND c.desired_effect->>'recordingId' = ${pause.recordingId}
      AND (c.decision_seq, c.decision_ordinal) < (p.decision_seq, p.decision_ordinal)
      AND (c.state IN ('pending', 'submitted', 'uncertain', 'unresolved') OR c.settled_at > ${readAt.toISOString()}::timestamptz)`);
  return row.n > 0;
}

/** The pause is `verified` once its own command's read showed paused and no earlier Resume can still undo it.
 * `accepting`: the command this read is accepting in the same decision (RN-8 and the inventory accept after settling). */
async function settleVerification(d: Decision, pauseId: string, readAt: Date, source: string, accepting: string | null = null): Promise<void> {
  const [pause] = await d.tx.select().from(recordingPauses).where(eq(recordingPauses.id, pauseId)).for("update");
  if (!pause || pause.closedAt || pause.verification === "verified" || !pause.pauseConfirmedAt) return;
  const [command] = await d.tx.select({ state: commands.state }).from(commands).where(eq(commands.id, pause.pauseCommandId));
  if (command?.state !== "accepted" && pause.pauseCommandId !== accepting) return;
  if (await resumesOutstanding(d, pause, readAt)) {
    // Said once, by the read that first found it so (the read pass then keeps reading quietly).
    if (source !== "pause-read") await d.event("recording.pause_held_unverified", { pauseId, reason: "resume_unresolved", source }, scopeOf(pause));
    return;
  }
  const late = pause.verification === "unverified";
  await d.tx.update(recordingPauses).set({ verification: "verified", verifiedAt: sql`clock_timestamp()`, unverifiedAt: null, unverifiedReason: null })
    .where(eq(recordingPauses.id, pauseId));
  await d.event("recording.paused", { pauseId, recordingId: pause.recordingId, segmentId: pause.segmentId, commandId: pause.pauseCommandId,
    byUserId: pause.pauseUserId, source, ...(late ? { afterUnverified: true } : {}) }, scopeOf(pause));
}

/** Ruling 21: the agent is told not to take card details and the lead is alerted — once per pause. */
async function markUnverified(d: Decision, pause: Pause, reason: UnverifiedReason, scope: Scope): Promise<void> {
  if (pause.verification === "unverified" && pause.unverifiedReason === reason) return;
  await d.tx.update(recordingPauses).set({ verification: "unverified", unverifiedAt: sql`clock_timestamp()`, unverifiedReason: reason })
    .where(eq(recordingPauses.id, pause.id));
  await d.event("recording.pause_unverified", { pauseId: pause.id, reason, commandId: pause.pauseCommandId }, scope);
  const [raised] = await d.tx.execute(sql`SELECT 1 FROM call_events WHERE interaction_id = ${scope.interactionId} AND type = 'alert.raised'
    AND payload->>'kind' = 'recording_pause_unverified' AND payload->>'pauseId' = ${pause.id} LIMIT 1`);
  if (!raised) await d.event("alert.raised", { kind: "recording_pause_unverified", audience: "lead", userId: pause.pauseUserId, pauseId: pause.id, reason }, scope);
}

// ---------------------------------------------------------------- the tick: 5 s, and the limit

export async function sweepRecordingPauses(owner: EngineLease): Promise<void> {
  const due = await db.execute<{ id: string }>(sql`
    SELECT p.id FROM recording_pauses p JOIN interactions i ON i.id = p.interaction_id
    WHERE p.closed_at IS NULL AND (i.state <> 'live'
      OR (p.verification = 'pending' AND p.pause_asked_at + ${PAUSE_CONFIRM_SECONDS} * interval '1 second' <= clock_timestamp())
      OR p.pause_requested_at + p.limit_seconds * (p.limit_prompts + 1) * interval '1 second' <= clock_timestamp())
    ORDER BY p.pause_requested_at LIMIT 50`);
  for (const row of due) await tickItem(owner, "recording-pause", row.id, () => decide(owner, d => sweepOne(d, row.id)));
}

async function sweepOne(d: Decision, pauseId: string): Promise<void> {
  const [pause] = await d.tx.select().from(recordingPauses).where(eq(recordingPauses.id, pauseId)).for("update");
  if (!pause || pause.closedAt) return;
  const scope = scopeOf(pause);
  const [interaction] = await d.tx.select({ state: interactions.state }).from(interactions).where(eq(interactions.id, pause.interactionId));
  if (interaction?.state !== "live") { await closePausesAtEnd(d, scope); return; }
  const [late] = await d.tx.execute(sql`SELECT 1 FROM recording_pauses WHERE id = ${pauseId} AND verification = 'pending'
    AND pause_asked_at + ${PAUSE_CONFIRM_SECONDS} * interval '1 second' <= clock_timestamp()`);
  if (late) await markUnverified(d, pause, pause.pauseConfirmedAt ? "resume_unresolved" : "not_confirmed", scope);
  const [limit] = await d.tx.execute<{ paused_seconds: number }>(sql`SELECT extract(epoch FROM clock_timestamp() - pause_requested_at)::int AS paused_seconds
    FROM recording_pauses WHERE id = ${pauseId} AND pause_requested_at + limit_seconds * (limit_prompts + 1) * interval '1 second' <= clock_timestamp()`);
  if (!limit) return;
  // Rule 4: prompt the agent, alert the lead (once a pause). Nothing here — or anywhere but a person's Resume — resumes.
  const prompt = pause.limitPrompts + 1;
  await d.tx.update(recordingPauses).set({ limitPrompts: prompt, limitPromptedAt: sql`clock_timestamp()`,
    ...(pause.leadAlertedAt ? {} : { leadAlertedAt: sql`clock_timestamp()` }) }).where(eq(recordingPauses.id, pauseId));
  await d.event("recording.pause_limit_reached", { pauseId, prompt, limitSeconds: pause.limitSeconds, pausedSeconds: limit.paused_seconds,
    userId: pause.pauseUserId }, scope);
  if (!pause.leadAlertedAt) await d.event("alert.raised", { kind: "recording_pause_limit", audience: "lead", userId: pause.pauseUserId, pauseId,
    limitSeconds: pause.limitSeconds }, scope);
}

/** The contact ended (`onInteractionClosed`): an open pause closes with it — the recording ends paused (never resumed). */
export async function closePausesAtEnd(d: Decision, scope: Scope): Promise<void> {
  const closed = await d.tx.update(recordingPauses).set({ closedAt: sql`clock_timestamp()`, closeReason: "call-ended" })
    .where(and(eq(recordingPauses.interactionId, scope.interactionId), sql`${recordingPauses.closedAt} IS NULL`))
    .returning({ id: recordingPauses.id, verification: recordingPauses.verification });
  for (const p of closed) await d.event("recording.pause_ended", { pauseId: p.id, reason: "call-ended", verification: p.verification }, scope);
}

// ---------------------------------------------------------------- the read pass (beside the tick)

/**
 * Reads each open pause back from the provider (`listCallRecordings` on the customer's leg): a pause not yet proven,
 * or whose Resume is in flight, about once a second; a proven one every few seconds. What a read shows is applied
 * under both leases (as RN-8's): paused → the pause command accepted and the pause verified (if no earlier Resume can
 * still undo it); in-progress → the Resume in flight accepted and the pause closed, or a proven pause the provider
 * resumed made `unverified` at once; the recording over → the commands settled as moot. Reads only outside the decision.
 */
export async function readRecordingPauses(engine: EngineLease, executor: ExecutorLease, reads: ProviderReads,
  opts: { stopped?: () => boolean } = {}): Promise<number> {
  const due = await db.execute<{ id: string; scope: string; call_sid: string; recording_sid: string }>(sql`
    SELECT p.id, lb.provider_scope AS scope, lb.provider_id AS call_sid, rb.provider_id AS recording_sid
    FROM recording_pauses p
    JOIN commands pc ON pc.id = p.pause_command_id
    JOIN adapter_bindings lb ON lb.our_kind = 'leg' AND lb.our_id = pc.desired_effect->>'legId' AND lb.driver = ${driverConfig().id}
    JOIN adapter_bindings rb ON rb.our_kind = 'recording_segment' AND rb.our_id = p.segment_id AND rb.driver = ${driverConfig().id}
    WHERE p.closed_at IS NULL AND EXISTS (SELECT 1 FROM command_submissions s WHERE s.command_id = pc.id)
      AND (p.last_read_at IS NULL OR p.last_read_at + (CASE WHEN p.verification = 'verified' AND p.resume_requested_at IS NULL
        THEN ${PAUSE_READ_VERIFIED_MS}::int ELSE ${PAUSE_READ_PENDING_MS}::int END) * interval '1 millisecond' <= clock_timestamp())
    ORDER BY p.last_read_at NULLS FIRST LIMIT 20`);
  let looked = 0;
  for (const row of due) {
    if (opts.stopped?.()) break;
    await tickItem(engine, "recording-pause-read", row.id, async () => {
      const [{ at: readAt }] = await db.execute<{ at: Date }>(sql`SELECT clock_timestamp() AS at`);
      const listed = await reads.listCallRecordings(row.scope, row.call_sid);
      let status: string | null = listed.find(r => r.sid === row.recording_sid)?.status ?? null;
      if (status === null) {
        // Not listed: proves nothing while the call is up (ES-5); the call over is the recording over.
        const call = await reads.fetchCall(row.scope, row.call_sid);
        status = call && !getDriver().isTerminalCallStatus(call.status) ? null : "ended";
      }
      await decide(engine, async d => {
        await lockExecutorLease(d.tx, executor);
        const [pause] = await d.tx.select().from(recordingPauses).where(eq(recordingPauses.id, row.id)).for("update");
        if (!pause || pause.closedAt) return;
        await d.tx.update(recordingPauses).set({ lastReadAt: sql`clock_timestamp()` }).where(eq(recordingPauses.id, pause.id));
        if (status !== null) await applyPauseRead(d, pause, status, new Date(readAt));
      });
      looked++;
    });
  }
  await readStartingRecordings(engine, executor, reads, opts);
  return looked;
}

/**
 * Review C2: a recording whose start went out (its provider id bound) but whose `in-progress` callback has not been
 * applied — late, retried, or lost — is read back, so the console stops saying "Recording status unknown" as soon as
 * Telnyx has it: capturing (or paused) there → `capturing` here (`recording.capturing_read`). The callback, when it
 * comes, still sets the provider's own start time. Every `STARTING_READ_MS` per recording at most, from
 * `STARTING_READ_AFTER_MS` after the start was sent; only while the call is live.
 */
export const STARTING_READ_AFTER_MS = 2000;
const STARTING_READ_MS = 2000;
const startingReadAt = new Map<string, number>();
async function readStartingRecordings(engine: EngineLease, executor: ExecutorLease, reads: ProviderReads, opts: { stopped?: () => boolean }) {
  const due = await db.execute<{ recording_id: string; segment_id: string; scope: string; call_sid: string; recording_sid: string }>(sql`
    SELECT r.id AS recording_id, s.id AS segment_id, lb.provider_scope AS scope, lb.provider_id AS call_sid, rb.provider_id AS recording_sid
    FROM recordings r JOIN recording_segments s ON s.recording_id = r.id JOIN interactions i ON i.id = r.interaction_id AND i.state = 'live'
    JOIN commands c ON c.desired_effect->>'kind' = 'recording.start' AND c.desired_effect->>'segmentId' = s.id
    JOIN adapter_bindings lb ON lb.our_kind = 'leg' AND lb.our_id = c.desired_effect->>'legId' AND lb.driver = ${driverConfig().id}
    JOIN adapter_bindings rb ON rb.our_kind = 'recording_segment' AND rb.our_id = s.id AND rb.driver = ${driverConfig().id}
    WHERE r.state = 'planned' AND r.profile_id NOT IN (${sql.join(VOICEMAIL_PROFILES.map(p => sql`${p}`), sql`, `)})
      AND EXISTS (SELECT 1 FROM command_submissions cs WHERE cs.command_id = c.id
        AND COALESCE(cs.dispatched_at, cs.pre_send_at) + ${STARTING_READ_AFTER_MS}::int * interval '1 millisecond' <= clock_timestamp())
    LIMIT 20`);
  const now = Date.now();
  for (const row of due) {
    if (opts.stopped?.()) break;
    if (now - (startingReadAt.get(row.recording_id) ?? 0) < STARTING_READ_MS) continue;
    startingReadAt.set(row.recording_id, now);
    await tickItem(engine, "recording-start-read", row.recording_id, async () => {
      const status = (await reads.listCallRecordings(row.scope, row.call_sid)).find(r => r.sid === row.recording_sid)?.status ?? null;
      if (status !== "in-progress" && status !== "paused") return;
      await decide(engine, async d => {
        await lockExecutorLease(d.tx, executor);
        const [moved] = await d.tx.update(recordings).set({ state: "capturing" }).where(and(eq(recordings.id, row.recording_id), eq(recordings.state, "planned")))
          .returning({ interactionId: recordings.interactionId });
        if (!moved) return;
        const [scope] = await d.tx.execute<{ tenant_id: string; client_id: string }>(sql`SELECT tenant_id, client_id FROM interactions WHERE id = ${moved.interactionId}`);
        await d.event("recording.capturing_read", { recordingId: row.recording_id, segmentId: row.segment_id, recordingStatus: status },
          { tenantId: scope.tenant_id, clientId: scope.client_id, interactionId: moved.interactionId });
      });
    });
  }
  for (const [id, at] of startingReadAt) if (now - at > 60_000) startingReadAt.delete(id);
}

/** One read of the recording's status, applied to the pause and to every command of it the read can settle. */
async function applyPauseRead(d: Decision, pause: Pause, status: string, readAt: Date): Promise<void> {
  const settle = async (command: Command, meaning: "effected" | "ended") => {
    if (["submitted", "uncertain"].includes(command.state))
      await acceptOnEvidence(d.tx, command.id, evidenceEntry("recording-pause-read", `${driverConfig().id}.call.recordings.list`, status, "effect-observed"));
    await onRecordingCommandRead(d, { ...command, state: "accepted" }, meaning, readAt, "pause-read");
  };
  // Every Resume of this recording still unsettled: an in-progress read is its effect (or an old one's, executed late).
  const resumes = await d.tx.select().from(commands).where(and(sql`${commands.desiredEffect}->>'kind' = 'recording.resume'`,
    sql`${commands.desiredEffect}->>'recordingId' = ${pause.recordingId}`, inArray(commands.state, ["submitted", "uncertain"])))
    .orderBy(commands.decisionSeq, commands.decisionOrdinal).for("update");
  const [pauseCommand] = await d.tx.select().from(commands).where(eq(commands.id, pause.pauseCommandId)).for("update");
  const meaningFor = (kind: "recording.pause" | "recording.resume") => readMeaning(kind, status);
  if (meaningFor("recording.pause") === "ended") {
    for (const c of [...resumes, ...(pauseCommand && ["submitted", "uncertain"].includes(pauseCommand.state) ? [pauseCommand] : [])]) await settle(c, "ended");
    return;
  }
  // Twilio parity: a driver whose reads never show a pause (`proof: "response"`, Twilio) — a list read says only that the
  // recording is over (above). Its "in-progress" while paused is no Resume's effect and no undoing.
  const capability = getDriver().recordingPause;
  if (capability !== "unsupported" && capability.proof === "response") return;
  if (status === "in-progress") {
    for (const c of resumes) await settle(c, "effected");
    const [fresh] = await d.tx.select().from(recordingPauses).where(eq(recordingPauses.id, pause.id));
    // A pause the provider had paused (this pause command's read showed it) now reads as recording, with no Resume of
    // hers asked: undone (review C1), said at once, and re-paused (the ruling).
    if (fresh && !fresh.closedAt && fresh.pauseConfirmedAt && !fresh.resumeRequestedAt)
      await markUndone(d, fresh, scopeOf(fresh), "provider_resumed", { source: "pause-read" });
    return;
  }
  if (status === "paused" && pauseCommand) {
    if (["submitted", "uncertain"].includes(pauseCommand.state)) await settle(pauseCommand, "effected");
    else if (pauseCommand.state === "accepted") {
      await d.tx.update(recordingPauses).set({ pauseConfirmedAt: sql`COALESCE(${recordingPauses.pauseConfirmedAt}, clock_timestamp())`,
        firstConfirmedAt: sql`COALESCE(${recordingPauses.firstConfirmedAt}, clock_timestamp())` }).where(eq(recordingPauses.id, pause.id));
      await settleVerification(d, pause.id, readAt, "pause-read");
    }
  }
}
