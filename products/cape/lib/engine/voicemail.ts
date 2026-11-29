import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { admissions, interactions, legs, resources } from "@/lib/db/schema/engine";
import { commands, operations } from "@/lib/db/schema/executor";
import { callerNumbers, queueVisits } from "@/lib/db/schema/never-stranded";
import { queues } from "@/lib/db/schema/hold-transfer";
import { adapterBindings, observations, rawPayloads } from "@/lib/db/schema/observations";
import { recordingProfiles, recordingSegments, recordings } from "@/lib/db/schema/recordings";
import { numbers, tenants } from "@/lib/db/schema/scope";
import { disposeInstructionReceipt } from "@/lib/inbox/persist";
import { VOICEMAIL_LENGTH_LIMITS, WRAPUP_LIMITS } from "./tenant-limits";
import { hasPrefix, newId } from "@/lib/ids";
import { evaluateCalendar, loadCalendar, type CalendarVerdict } from "@/lib/routing/calendar";
import { normaliseCallerNumber } from "@/lib/calls/normalise";
import { numberKey } from "@/lib/calls/number-key";
import { env } from "@/lib/config/env";
import { decide, type Decision } from "./decide";
import type { InboundContext } from "./inbound";
import type { EngineLease } from "./lease";
import { tickItem } from "./tick-item";
import { RESPONSE_ALLOWANCE_MS } from "./plan/inbound";
import { buildVoicemailPlan, parseVoicemailPlan, type PromptAudio, type VoicemailDocumentPlan, type VoicemailReason } from "./plan/voicemail";
import { spokenFor } from "@/lib/prompts/spoken";
import { slotForVoicemail } from "@/lib/prompts/slots";
import { upsertWorklistItem, type WorklistReason } from "./worklist";
import { ensureDefaultQueue } from "./queues";
import { onInteractionClosed } from "./lifecycle";
import { terminateWithdrawnAgentLegs } from "./reattach";
import { getDriver, renderer } from "@/lib/driver";
import { driverConfig } from "@/lib/driver/config";
import { homeCountryOf } from "@/lib/admin/calling";
import { sayLanguageFor } from "@/lib/prompts/say-language";
import type { RecordingStatusFact } from "@/lib/driver/types";
import { JOIN_CONFIRM_BOUND_SECONDS, joinReadEffectsAfterDeadline } from "./join-evidence";

/**
 * A caller is never stranded (`00` §2.4; `02` v4 §3.1, §3.2, §4.8, §4.9, §4.11).
 *
 * Four of the five M1 caller-facing behaviours:
 *
 *  - **closed hours** (CH-1) and **nobody logged in** (MW-2) are decided at plan
 *    time, inside the leased decision that commits the inbound plan: the caller
 *    is answered with the voicemail document instead of the queue;
 *  - **max wait** (MW-1, MW-6) is a sweep on the engine clock. A waiting caller
 *    whose stay reaches 120 s — or 130 s where an accept was committed before
 *    120 s — leaves the queue `timed-out` and is moved to voicemail by a live
 *    redirect: an `irreversible-external`, `last-writer-unsafe` command the
 *    executor sends once and never repeats (`06` ES-9–ES-11);
 *  - the **outcome** (§3.1, OC-2, OC-8) is classified when the contact ends and
 *    re-evaluated when a later fact arrives (a recording that completes after
 *    the call-status callback), and every unserved contact with a worklist
 *    reason becomes a worklist item.
 */
export { isVoicemailProfile, PROFILE_V, TELNYX_PROFILE_V, VOICEMAIL_PROFILES, voicemailProfile } from "./voicemail-profile";
import { isVoicemailProfile, PROFILE_V, TELNYX_PROFILE_V, VOICEMAIL_PROFILES, voicemailProfile } from "./voicemail-profile";
/** `02` K8 / MW-1: the Codefox default max wait. */
export const DEFAULT_MAX_WAIT_SECONDS = 120;
/** MW-6: an accept committed before max wait may finish connecting until +10 s. */
export const CONNECT_GRACE_SECONDS = 10;
/**
 * Staffed (MW-2's default test): a console that polled within this window. Not a setting: it is measured against the
 * console's own poll, every few seconds — a shorter window would call a working console on a slow network absent, and
 * a longer one would queue callers for a laptop that has been closed.
 */
export const STAFFED_HEARTBEAT_SECONDS = 30;
/**
 * The default wrap-up window: an agent whose call ended this recently, with no wrap-up recorded, is in wrap-up and
 * still staffed. Each tenant's own is `tenants.wrapup_seconds` (0080, Settings → Queue), read in SQL by `wrapupSecondsSql`.
 */
export const WRAPUP_GRACE_SECONDS = WRAPUP_LIMITS.default;
/** 0080: the tenant's wrap-up window in seconds, as a SQL expression (`tenantId`: a value or a column). */
export const wrapupSecondsSql = (tenantId: unknown) =>
  sql`COALESCE((SELECT wt.wrapup_seconds FROM tenants wt WHERE wt.id = ${tenantId}), ${WRAPUP_GRACE_SECONDS})`;
/** A redirect that was never sent may be decided again, this many times at most. */
export const MAX_REDIRECT_ATTEMPTS = 5;
/** The redirect's own pacing and deadlines (`06` ES-9–ES-11): protocol bounds on one REST call, not operator choices. */
const REDIRECT_RETRY_SECONDS = 5;
const REDIRECT_COMMAND_SECONDS = 10;
const REDIRECT_EFFECT_SECONDS = 60;

type Scope = { tenantId: string; clientId: string; interactionId: string };

/** The instance driver's profile V row. */
export async function ensureProfileV(tx: Tx): Promise<void> {
  if (voicemailProfile() === TELNYX_PROFILE_V) {
    await tx.insert(recordingProfiles).values({ id: TELNYX_PROFILE_V, driver: "telnyx", label: "V — voicemail mono (TeXML)", topologies: ["inbound-voicemail"],
      declaredChannels: 1, channelIdentity: "none", capturesHold: "no", pausable: "no", stoppable: "no", captureStopMechanism: "terminate-resource",
      startBoundary: "first-audio", processingRegion: null, evidenceRef: null }).onConflictDoNothing();
    return;
  }
  await tx.insert(recordingProfiles).values({ id: PROFILE_V, driver: "twilio", label: "V — voicemail mono", topologies: ["inbound-voicemail"],
    declaredChannels: 1, channelIdentity: "none", capturesHold: "no", pausable: "no", stoppable: "no", captureStopMechanism: "terminate-resource",
    startBoundary: "first-audio", processingRegion: "us1", evidenceRef: "05 v3 §5.1 profile V, T26 (verified 2026-09-20)" }).onConflictDoNothing();
}

async function clock(tx: Tx): Promise<Date> {
  const [row] = await tx.execute<{ at: Date }>(sql`SELECT clock_timestamp() AS at`);
  return new Date(row.at);
}

/** MW-2's *staffed* test: an active agent session in the tenant that is demonstrably
 * present — its console polled recently, it holds a leg on a live call, or its
 * last call ended within the wrap-up grace. Never staffed on a driver that
 * cannot join an agent yet (`VoiceDriver.joinsAgents`, DY A1). An Away (missed
 * calls) session takes no offers, so it never staffs (orchestrator ruling):
 * with every agent Away a caller takes the no-agents path at once. */
export async function isStaffed(tx: Tx, tenantId: string): Promise<boolean> {
  if (!getDriver().joinsAgents) return false;
  const [row] = await tx.execute<{ staffed: boolean }>(sql`SELECT EXISTS (SELECT 1 FROM agent_sessions s
    WHERE s.tenant_id = ${tenantId} AND s.state = 'active' AND s.away_since IS NULL AND (
      s.last_heartbeat_at > clock_timestamp() - ${STAFFED_HEARTBEAT_SECONDS} * interval '1 second'
      OR EXISTS (SELECT 1 FROM legs l JOIN interactions i ON i.id = l.interaction_id
        WHERE l.agent_session_id = s.id AND l.role = 'agent'
          AND (i.state = 'live' OR i.closed_at > clock_timestamp() - ${wrapupSecondsSql(tenantId)} * interval '1 second')))) AS staffed`);
  return row.staffed === true;
}

export type Treatment =
  | { kind: "queue"; staffed: true; calendar: CalendarVerdict | null }
  | { kind: "voicemail"; reason: "closed-hours" | "no-agents"; staffed: boolean; calendar: CalendarVerdict | null };

/** CH-1 before MW-2: a closed line takes the closed action whoever is logged in. */
export async function chooseTreatment(tx: Tx, tenantId: string): Promise<Treatment> {
  const at = await clock(tx);
  const spec = await loadCalendar(tx, tenantId, at);
  const calendar = spec ? evaluateCalendar(spec, at) : null;
  const staffed = await isStaffed(tx, tenantId);
  if (calendar && !calendar.open) return { kind: "voicemail", reason: "closed-hours", staffed, calendar };
  if (!staffed) return { kind: "voicemail", reason: "no-agents", staffed, calendar };
  return { kind: "queue", staffed: true, calendar };
}

/**
 * The caller's `From` (plan 02 P0): normalised before it is classified, so a
 * national SA number on a +27 line is presented rather than "withheld"
 * (`lib/calls/normalise.ts`); stored under the interaction's own tenant,
 * client and start, with PD-4's keyed hash for lookups. The interaction — and
 * its `number_id`, the line whose country a national number takes — must
 * already exist in this decision.
 */
export async function recordCallerNumber(tx: Tx, interactionId: string, from: string | null | undefined): Promise<void> {
  const [i] = await tx.select({ tenantId: interactions.tenantId, clientId: interactions.clientId, startedAt: interactions.startedAt, line: numbers.e164 })
    .from(interactions).leftJoin(numbers, eq(numbers.id, interactions.numberId)).where(eq(interactions.id, interactionId));
  if (!i) throw new Error("caller_number_interaction_missing");
  const n = normaliseCallerNumber(from, i.line);
  const e164 = n.numberClass === "presented" ? n.e164 : null;
  await tx.insert(callerNumbers).values({ interactionId, tenantId: i.tenantId, clientId: i.clientId, startedAt: i.startedAt, numberClass: n.numberClass, e164,
    numberKey: e164 ? numberKey(env().APP_SECRET, i.tenantId, e164) : null }).onConflictDoNothing();
}

/**
 * What the voicemail prompt says for `reason` (0078): the number's library prompt for that slot — with its audio when
 * stored — else the number's old message column, else null (the plan's default wording).
 */
async function messageFor(tx: Tx, numberId: string | null, reason: VoicemailReason, baseUrl: string): Promise<{ message: string | null; audio?: PromptAudio }> {
  if (!numberId) return { message: null };
  const [n] = await tx.select().from(numbers).where(eq(numbers.id, numberId));
  const column = !n ? null : reason === "closed-hours" ? n.closedMessage : reason === "no-agents" ? n.noAgentsMessage : reason === "timed-out" ? n.timeoutMessage : null;
  const spoken = n ? await spokenFor(tx, numberId, slotForVoicemail(reason), column, baseUrl) : null;
  return { message: spoken?.text ?? null, audio: spoken?.audio };
}

/** 0080: the tenant's longest voicemail, stamped into each plan it builds (`record.maxLength`). */
async function voicemailLength(tx: Tx, tenantId: string): Promise<number> {
  const [t] = await tx.select({ seconds: tenants.voicemailMaxSeconds }).from(tenants).where(eq(tenants.id, tenantId));
  return t?.seconds ?? VOICEMAIL_LENGTH_LIMITS.default;
}

/** The recording plan exists before any audio (`05` §5): profile V, one channel, channel 1 = the customer. */
async function planVoicemailRecording(tx: Tx, interactionId: string, reason: VoicemailReason) {
  await ensureProfileV(tx);
  const recordingId = newId("rec"), segmentId = newId("rsg"), profileId = voicemailProfile();
  await tx.insert(recordings).values({ id: recordingId, interactionId, profileId, mode: "auto",
    policyVersion: `m1-voicemail-${reason}`, noticeRequirement: "voicemail-prompt", retentionClass: "m1-voicemail",
    capturePaths: ["customer-leg"], renditions: [{ kind: "provider-wav", channels: 1 }], state: "planned" });
  await tx.insert(recordingSegments).values({ id: segmentId, recordingId, profileId, declaredChannels: 1, channelMap: { "1": "customer" } });
  return { recordingId, segmentId };
}

export type VoicemailPlanned = { status: "voicemail"; commandId: string; plan: VoicemailDocumentPlan };

/**
 * Closed hours or nobody logged in: answer the call with the voicemail document.
 * Same shape as the queue path (9N / OB-8): the interaction, its customer leg,
 * the recording plan and ONE `voicemail.answer` command commit together, and
 * the route renders only the committed plan. The answer is `irreversible-external`
 * (a prompt heard, a voicemail left) and, like the queue join, is handed over
 * once.
 */
export async function planVoicemailAnswer(d: Decision, ctx: InboundContext, treatment: Extract<Treatment, { kind: "voicemail" }>): Promise<VoicemailPlanned> {
  const { tx } = d;
  const a = ctx.attribution;
  const interactionId = newId("int"), legId = newId("leg");
  const scope = { tenantId: a.tenantId, clientId: a.clientId, interactionId };
  await tx.insert(interactions).values({ id: interactionId, tenantId: a.tenantId, clientId: a.clientId, direction: "inbound", routingGeneration: 1, numberId: a.numberId });
  await tx.insert(legs).values({ id: legId, interactionId, tenantId: a.tenantId, role: "customer", state: "ringing" });
  await tx.insert(adapterBindings).values({ id: newId("bnd"), driver: driverConfig().id, ourId: legId, ourKind: "leg", providerId: ctx.callSid, providerScope: ctx.accountSid });
  for (const r of [{ resourceId: interactionId, kind: "interaction" }, { resourceId: legId, kind: "leg" }])
    await tx.insert(resources).values({ id: r.resourceId, kind: r.kind, conflictClass: "ordinary" });
  await recordCallerNumber(tx, interactionId, ctx.from);
  const { commandId, operationId, plan, anchor, recordingId, segmentId } = await commitVoicemailAnswer(d, scope, legId,
    { interaction: 0, leg: 0 }, treatment.reason, a.numberId, ctx.baseUrl);
  await d.event("inbound.plan_committed", { numberId: a.numberId, treatment: "voicemail", treatmentReason: treatment.reason,
    staffed: treatment.staffed, calendar: treatment.calendar, commandId, operationId, planRevision: 1,
    deadlineAnchor: anchor.toISOString(), deadlineAnchorKind: "pre-commit-db-sample", responseAllowanceMs: RESPONSE_ALLOWANCE_MS }, { ...scope, routingGeneration: 1 });
  await d.event("voicemail.planned", { recordingId, segmentId, profileId: voicemailProfile(), commandId, reason: treatment.reason,
    channelMap: { "1": "customer" }, boundSeconds: plan.boundSeconds }, scope);
  if (treatment.reason === "no-agents") await rejectEmptyVisit(d, scope, anchor);
  await disposeInstructionReceipt(tx, ctx.inboxId, { state: "applied", reason: "inbound_voicemail_initialized", interactionId, legId, operationId });
  return { status: "voicemail", commandId, plan };
}

/**
 * The voicemail answer's command: the recording plan and ONE `voicemail.answer`
 * (irreversible-external), rendered in-band by whichever instruction request
 * the decision is answering — the incoming call (closed hours, nobody logged
 * in) or the menu's choice (0013). `observed` is what the decision read of the
 * interaction and customer leg — 0 for ones it has just created.
 */
export async function commitVoicemailAnswer(d: Decision, scope: Scope, legId: string,
  observed: { interaction: number; leg: number; interactionBarrier?: number; legBarrier?: number }, reason: VoicemailReason, numberId: string | null, baseUrl: string) {
  const { tx } = d;
  const interactionId = scope.interactionId, operationId = newId("opr"), commandId = newId("cmd");
  const expectations = await d.revise([{ resourceId: interactionId, kind: "interaction", observedRevision: observed.interaction, barrierSeq: observed.interactionBarrier ?? 0 },
    { resourceId: legId, kind: "leg", observedRevision: observed.leg, barrierSeq: observed.legBarrier ?? 0 }]);
  const { recordingId, segmentId } = await planVoicemailRecording(tx, interactionId, reason);
  const maxLengthSeconds = await voicemailLength(tx, scope.tenantId);
  const language = sayLanguageFor(await homeCountryOf(tx, scope.tenantId));
  const plan = buildVoicemailPlan({ reason, interactionId, legId, recordingId, segmentId, operationId, commandId, maxLengthSeconds,
    planRevision: 1, baseUrl, language, ...(await messageFor(tx, numberId, reason, baseUrl)) });
  renderer().voicemail(plan); // OB-8: an invalid character fails inside the decision, before commit
  const anchor = await clock(tx);
  const deadline = new Date(anchor.getTime() + RESPONSE_ALLOWANCE_MS);
  // The effect is the recording starting: after the prompt and before the
  // silence timeout. A caller who hangs up during the prompt leaves no effect
  // evidence, and the deadline sweep says so rather than inventing one.
  await tx.insert(operations).values({ id: operationId, ...scope, kind: "answer-voicemail", effectObservation: "recording.capturing",
    state: "planned", effectDeadline: new Date(deadline.getTime() + (plan.prompt.boundSeconds + plan.record.timeout + 30) * 1000) });
  await tx.insert(commands).values({ id: commandId, operationId, ...scope, resourceId: interactionId,
    affectedResources: expectations.map(r => r.resourceId), resourceExpectations: expectations,
    fenceClass: "strict-revision", leaderEpoch: d.leaderEpoch, decisionSeq: d.seq, decisionOrdinal: d.ordinal(),
    routingGeneration: 1, agentSessionGeneration: null, campaignEpoch: null, claimId: null, reservationRefs: [],
    attemptId: null, deadlineTokenId: null, policyRef: null, dependsOn: [], deadline,
    desiredEffect: { kind: "voicemail.answer", legId, recordingId, segmentId, reason, planRevision: 1, plan },
    effectClass: "irreversible-external", conflictClass: "ordinary", priority: "normal", capabilityRefs: [], state: "pending" });
  return { commandId, operationId, plan, anchor, recordingId, segmentId };
}

export async function readCommittedVoicemailPlan(commandId: string): Promise<VoicemailDocumentPlan> {
  const [command] = await db.select().from(commands).where(eq(commands.id, commandId));
  if (!command || (command.desiredEffect.kind !== "voicemail.answer" && command.desiredEffect.kind !== "call.redirect")) throw new Error("committed_plan_missing");
  const plan = parseVoicemailPlan(command.desiredEffect.plan);
  if (plan.commandId !== command.id || plan.interactionId !== command.interactionId) throw new Error("committed_plan_mismatch");
  return plan;
}

/** `queue`: the queue's own setting (0014), what every visit gets unless the test-only override is set. */
export type MaxWait = { seconds: number; source: "default" | "queue" | "test-only-override" };
export type VisitOpening = { queueId?: string; cause?: "entry" | "transfer" | "transfer-return" | "rescue"; orderingAt?: Date | null; transferId?: string | null };

/** CV-2: what a visit is routed and measured under, read from its queue when it opens. */
async function queueStamp(tx: Tx, queueId: string) {
  const [q] = await tx.select({ maxWaitSeconds: queues.maxWaitSeconds, slThresholdSeconds: queues.slThresholdSeconds, shortAbandonSeconds: queues.shortAbandonSeconds })
    .from(queues).where(eq(queues.id, queueId));
  return q;
}

/** The visit opens in the same decision that admits the caller to the queue.
 * A transfer (TX-7) or a failed transfer's return (TX-6 step 2) opens a NEW
 * visit; `orderingAt` is the age it keeps, while max wait runs from its own
 * `enteredAt` — "measured as an ordinary live visit". */
export async function openQueueVisit(d: Decision, scope: Scope, enteredAt: Date, requested: MaxWait, opening: VisitOpening = {}): Promise<string> {
  const id = newId("qvs");
  const queueId = opening.queueId ?? await ensureDefaultQueue(d.tx, scope.tenantId, scope.clientId);
  const cause = opening.cause ?? "entry";
  // 0014: the queue's max wait (30–600 s, default 120), read in the decision
  // that opens the visit. The test-only override still wins where it is set.
  const stamp = await queueStamp(d.tx, queueId);
  const maxWait: MaxWait = requested.source === "test-only-override" ? requested : { seconds: stamp.maxWaitSeconds, source: "queue" };
  // The incident: an agent whose join was never confirmed (its callback
  // applied only after she had transferred, a late join) left the entry visit
  // `waiting`; the failed transfer's return then opened a second waiting visit,
  // broke `queue_visits_one_waiting_idx`, threw out of the tick and stopped the
  // worker. A visit opened after entry replaces any visit still waiting: that
  // one leaves `unknown` — nobody confirmed it answered, nor that it did not.
  if (cause !== "entry") {
    const [stale] = await d.tx.select().from(queueVisits).where(and(eq(queueVisits.interactionId, scope.interactionId), eq(queueVisits.state, "waiting"))).for("update");
    if (stale) {
      await d.tx.update(queueVisits).set({ state: "left", exitReason: "unknown", next: cause, exitedAt: sql`clock_timestamp()`, ...UNKNOWN_WAIT }).where(eq(queueVisits.id, stale.id));
      await d.event("queue.left", { visitId: stale.id, exitReason: "unknown", next: cause, reason: "superseded_unanswered", ...UNKNOWN_WAIT }, scope);
    }
  }
  await d.tx.insert(queueVisits).values({ id, ...scope, enteredAt, maxWaitSeconds: maxWait.seconds, graceSeconds: CONNECT_GRACE_SECONDS,
    maxWaitSource: maxWait.source, queueId, cause, orderingAt: opening.orderingAt ?? null, transferId: opening.transferId ?? null,
    slThresholdSeconds: stamp.slThresholdSeconds, shortAbandonSeconds: stamp.shortAbandonSeconds });
  await d.event("queue.entered", { visitId: id, queueId, cause, maxWaitSeconds: maxWait.seconds, maxWaitSource: maxWait.source, graceSeconds: CONNECT_GRACE_SECONDS,
    slThresholdSeconds: stamp.slThresholdSeconds, shortAbandonSeconds: stamp.shortAbandonSeconds,
    enteredAt: enteredAt.toISOString(), enteredAtKind: cause === "entry" ? "pre-commit-db-sample" : "decision-db-sample",
    ...(cause !== "entry" ? { ageKept: !!opening.orderingAt, orderingAt: opening.orderingAt?.toISOString() ?? null, transferId: opening.transferId ?? null } : {}) }, scope);
  return id;
}

/**
 * MW-2: a caller refused because nobody is logged in is a visit all the same —
 * one that exits `rejected-empty` at once, `next: voicemail`, in the decision
 * that answers them with the voicemail document. EM-3 puts it in the SL
 * denominator as not met, so a report built on visits cannot flatter the
 * service level by leaving these callers out (plan 02 §2 gap 2). Zero wait,
 * observed: entry and exit are the same decision clock sample. Closed hours
 * are not a visit (CH-1: hours are checked before the queue).
 */
export async function rejectEmptyVisit(d: Decision, scope: Scope, at: Date, queueId?: string): Promise<string> {
  const id = newId("qvs");
  const queue = queueId ?? await ensureDefaultQueue(d.tx, scope.tenantId, scope.clientId);
  const stamp = await queueStamp(d.tx, queue);
  const fixed = { maxWaitSeconds: stamp.maxWaitSeconds, maxWaitSource: "queue", slThresholdSeconds: stamp.slThresholdSeconds,
    shortAbandonSeconds: stamp.shortAbandonSeconds } as const;
  await d.tx.insert(queueVisits).values({ id, ...scope, enteredAt: at, graceSeconds: CONNECT_GRACE_SECONDS, queueId: queue, cause: "entry", ...fixed,
    state: "left", exitReason: "rejected-empty", next: "voicemail", exitedAt: at, waitMs: 0, waitCompleteness: "observed" });
  await d.event("queue.entered", { visitId: id, queueId: queue, cause: "entry", ...fixed, graceSeconds: CONNECT_GRACE_SECONDS,
    enteredAt: at.toISOString(), enteredAtKind: "pre-commit-db-sample" }, scope);
  await d.event("queue.left", { visitId: id, exitReason: "rejected-empty", next: "voicemail", waitMs: 0, waitCompleteness: "observed", reason: "no-agents" }, scope);
  return id;
}

/** A visit exit whose wait nobody can know (MP-5: never a guessed one). */
const UNKNOWN_WAIT = { waitMs: null, waitCompleteness: "unknown" } as const;

/** The engine's max wait for every visit it opens: the queue's setting
 * (`openQueueVisit` reads it), or the worker's test-only override
 * (`CAPE_TEST_ONLY_MAX_WAIT_SECONDS`), which wins where it is set. */
let configuredMaxWait: MaxWait = { seconds: DEFAULT_MAX_WAIT_SECONDS, source: "default" };
export function configureMaxWait(maxWait: MaxWait | undefined) { configuredMaxWait = maxWait ?? { seconds: DEFAULT_MAX_WAIT_SECONDS, source: "default" }; }
export function currentMaxWait(): MaxWait { return configuredMaxWait; }

// ---------------------------------------------------------------- agents and the visit

/** `media.established` for an agent: a confirmed agent join was applied. */
async function agentMediaEstablished(tx: Tx, interactionId: string, since: Date | null = null): Promise<boolean> {
  // `since`: only an agent leg created during THIS visit answers it — a caller
  // transferred back to the queue was reached before, by someone else (0012).
  const after = since ? sql`AND l.started_at >= ${since.toISOString()}::timestamptz` : sql``;
  const [row] = await tx.execute<{ yes: boolean }>(sql`SELECT EXISTS (SELECT 1 FROM legs l JOIN observations o ON o.leg_id = l.id
    WHERE l.interaction_id = ${interactionId} AND l.role = 'agent' AND o.type = 'member.joined' AND o.applied_at IS NOT NULL ${after}
    UNION ALL SELECT 1 FROM admissions a JOIN operations op ON op.id = a.operation_id JOIN legs l ON l.id = a.leg_id
    WHERE a.interaction_id = ${interactionId} AND a.role = 'agent' AND op.state = 'effected' ${after}) AS yes`);
  return row.yes === true;
}

/**
 * An agent's join was confirmed: the visit exits `answered` (§3.2: at
 * `media.established`). Applied from the join's own callback, the exit is
 * when that callback reached us — our clock at receipt, not when the engine
 * got round to applying it, so neither the pipeline nor an engine outage adds
 * to the caller's wait (review 2a I1) — and the wait is `observed`. Found
 * without one — the participant read (ruling), or the max-wait sweep
 * finding a confirmed join — the join happened before this decision looked,
 * so the wait runs to now and is an upper bound: `bounded`. An upper bound can
 * only make the service level look worse, never better.
 */
export async function markVisitAnswered(d: Decision, interactionId: string, causedByObservationId: string | null): Promise<void> {
  const [visit] = await d.tx.select().from(queueVisits).where(and(eq(queueVisits.interactionId, interactionId), eq(queueVisits.state, "waiting"))).for("update");
  if (!visit) return;
  const [received] = causedByObservationId
    ? await d.tx.select({ at: observations.receivedAt }).from(observations).where(eq(observations.id, causedByObservationId)) : [];
  const [row] = await d.tx.execute<{ at: Date; wait_ms: number }>(sql`SELECT COALESCE(${received?.at.toISOString() ?? null}::timestamptz, clock_timestamp()) AS at,
    GREATEST(0, (extract(epoch FROM COALESCE(${received?.at.toISOString() ?? null}::timestamptz, clock_timestamp())
      - ${visit.enteredAt.toISOString()}::timestamptz) * 1000)::bigint) AS wait_ms`);
  const wait = { waitMs: Number(row.wait_ms), waitCompleteness: received ? "observed" : "bounded" } as const;
  await d.tx.update(queueVisits).set({ state: "left", exitReason: "answered", exitedAt: new Date(row.at), ...wait }).where(eq(queueVisits.id, visit.id));
  await d.event("queue.left", { visitId: visit.id, exitReason: "answered", ...wait,
    maxWaitExceededBySeconds: Math.max(0, Number(row.wait_ms) / 1000 - visit.maxWaitSeconds) },
    { tenantId: visit.tenantId, clientId: visit.clientId, interactionId, ...(causedByObservationId ? { causedByObservationId } : {}) });
}

/**
 * MW-1 / MW-6 as a gate on the agent path: may this interaction still be
 * accepted (offered, accepted, joined)? Not once the visit timed out, and not
 * at or after max wait while still waiting — an accept committed at 119.9 s is
 * inside, one at 120.0 s is late. A visit that exited `answered` stays
 * acceptable, so a reloaded console can re-attach (SP-4).
 */
export async function visitAdmitsAgent(tx: Tx, interactionId: string): Promise<boolean> {
  const [row] = await tx.execute<{ ok: boolean }>(sql`SELECT NOT EXISTS (SELECT 1 FROM queue_visits v WHERE v.interaction_id = ${interactionId}
    AND (v.exit_reason = 'timed-out' OR (v.state = 'waiting' AND v.entered_at + v.max_wait_seconds * interval '1 second' <= clock_timestamp()))) AS ok`);
  return row.ok === true;
}
/** Record the first accept committed while waiting: MW-6's grace hangs on it. */
export async function noteAccept(tx: Tx, interactionId: string): Promise<void> {
  await tx.execute(sql`UPDATE queue_visits SET accepted_at = clock_timestamp()
    WHERE interaction_id = ${interactionId} AND state = 'waiting' AND accepted_at IS NULL`);
}
/** The same gate as SQL, for the read-only offer list. */
export const visitOfferableSql = (interactionIdColumn: unknown) => sql`NOT EXISTS (SELECT 1 FROM queue_visits v WHERE v.interaction_id = ${interactionIdColumn}
  AND (v.exit_reason = 'timed-out' OR (v.state = 'waiting' AND v.entered_at + v.max_wait_seconds * interval '1 second' <= clock_timestamp())))`;

// ---------------------------------------------------------------- max wait

/**
 * Only a redirect that provably never took effect may be decided again: one
 * that never left our process (no submission — ES-4 source 1), or — review EA
 * A2 — one every submission of which the provider refused with a 4xx
 * (`provider-rejection`, ES-4 source 2: a 429 or 422 applied nothing). A
 * redirect whose outcome is unknown is never repeated on that uncertainty
 * alone (ES-13); the one exception is the founder's ruling
 * decided on a read, not by this sweep (`resendUncertainRedirect`).
 */
const redirectMayBeDecidedAgainSql = (commandId: unknown) => sql`EXISTS (SELECT 1 FROM commands c WHERE c.id = ${commandId} AND c.state = 'failed'
  AND NOT EXISTS (SELECT 1 FROM command_submissions s WHERE s.command_id = c.id
    AND NOT (s.knowledge_state = 'never-executed' AND s.proof_source = 'provider-rejection')))`;
export async function redirectMayBeDecidedAgain(tx: Tx, commandId: string): Promise<boolean> {
  const [row] = await tx.execute<{ ok: boolean }>(sql`SELECT ${redirectMayBeDecidedAgainSql(commandId)} AS ok`);
  return row.ok === true;
}

/** The engine tick's max-wait pass: due visits, and redirects that never took effect. */
export async function sweepQueueVisits(owner: EngineLease): Promise<void> {
  const due = await db.execute<{ id: string }>(sql`SELECT v.id FROM queue_visits v WHERE
    (v.state = 'waiting' AND v.entered_at + v.max_wait_seconds * interval '1 second' <= clock_timestamp())
    OR (v.state = 'left' AND v.exit_reason = 'timed-out' AND v.redirect_attempts < ${MAX_REDIRECT_ATTEMPTS}
      AND v.last_redirect_at + ${REDIRECT_RETRY_SECONDS} * interval '1 second' <= clock_timestamp()
      AND ${redirectMayBeDecidedAgainSql(sql`v.redirect_command_id`)})
    ORDER BY v.entered_at LIMIT 50`);
  for (const row of due) await tickItem(owner, "queue-visit", row.id, () => decide(owner, d => timeOutVisit(d, row.id)));
}

/**
 * Review EA A1: an agent's join for this caller that is still unconfirmed — an
 * offer accepted whose join document is not fetched yet (an unspent, unexpired
 * join token), or a join document handed over with no `member.joined` yet and
 * its operation still inside its effect deadline. Timing the visit out then
 * would withdraw that agent and redirect the caller out of what may already be
 * a live conversation (a slow or lost callback; the takeover inventory's read
 * after a crash). Only this visit's own agents count (`since`, as in
 * `agentMediaEstablished`). The founder's ruling: an `uncertain`
 * join past its deadline also counts, while the RN-8 read that may effect it
 * lands — on a driver that reads joins (`joinReadEffectsAfterDeadline`).
 */
async function agentJoinUnconfirmed(tx: Tx, interactionId: string, since: Date): Promise<boolean> {
  // Review EB C3: only the late join a read can still effect (`JOIN.settle`'s `lateByRuling`): failed on its deadline, nothing else.
  const late = joinReadEffectsAfterDeadline() ? sql`OR (op.state = 'failed' AND op.failure_reason = 'effect_deadline_exceeded' AND c.state = 'uncertain')` : sql``;
  const [row] = await tx.execute<{ yes: boolean }>(sql`SELECT EXISTS (SELECT 1 FROM admissions a JOIN operations op ON op.id = a.operation_id
      JOIN legs l ON l.id = a.leg_id JOIN commands c ON c.operation_id = op.id AND c.desired_effect->>'kind' = 'member.join'
    WHERE a.interaction_id = ${interactionId} AND a.role = 'agent' AND a.state = 'admitted' AND l.state <> 'ended'
      AND l.started_at >= ${since.toISOString()}::timestamptz AND c.state IN ('pending', 'submitted', 'uncertain')
      AND ((op.state IN ('planned', 'in_flight') AND op.effect_deadline > clock_timestamp()) ${late})
    UNION ALL SELECT 1 FROM join_tokens t WHERE t.interaction_id = ${interactionId} AND t.used_at IS NULL
      AND t.expires_at > clock_timestamp() AND t.created_at >= ${since.toISOString()}::timestamptz) AS yes`);
  return row.yes === true;
}

export async function timeOutVisit(d: Decision, visitId: string): Promise<void> {
  const { tx } = d;
  const [visit] = await tx.select().from(queueVisits).where(eq(queueVisits.id, visitId)).for("update");
  if (!visit) return;
  let prior: typeof commands.$inferSelect | undefined;
  const [interaction] = await tx.select().from(interactions).where(eq(interactions.id, visit.interactionId)).for("update");
  // A contact that already ended is classified by its close, not here.
  if (!interaction || interaction.state !== "live") return;
  const scope = { tenantId: visit.tenantId, clientId: visit.clientId, interactionId: visit.interactionId };
  if (visit.state === "waiting" && await agentMediaEstablished(tx, visit.interactionId, visit.createdAt)) return markVisitAnswered(d, visit.interactionId, null);
  const [t] = await tx.execute<{ at: Date; due: boolean; hard: boolean; bound: boolean; graced: boolean; wait_ms: number }>(sql`SELECT clock_timestamp() AS at,
    ${visit.enteredAt.toISOString()}::timestamptz + ${visit.maxWaitSeconds} * interval '1 second' <= clock_timestamp() AS due,
    ${visit.enteredAt.toISOString()}::timestamptz + ${visit.maxWaitSeconds + visit.graceSeconds} * interval '1 second' <= clock_timestamp() AS hard,
    ${visit.enteredAt.toISOString()}::timestamptz + ${visit.maxWaitSeconds + visit.graceSeconds + JOIN_CONFIRM_BOUND_SECONDS} * interval '1 second' <= clock_timestamp() AS bound,
    COALESCE(${visit.acceptedAt?.toISOString() ?? null}::timestamptz < ${visit.enteredAt.toISOString()}::timestamptz + ${visit.maxWaitSeconds} * interval '1 second', false) AS graced,
    (extract(epoch FROM clock_timestamp() - ${visit.enteredAt.toISOString()}::timestamptz) * 1000)::bigint AS wait_ms`);
  if (visit.state === "waiting") {
    if (!t.due) return;
    // MW-6: an accept committed strictly before max wait may finish connecting,
    // until max wait + grace, absolutely. No offer is made inside it.
    if (t.graced && !t.hard) return;
    // Review EA A1: nor while an agent's join for this caller is still unconfirmed — bounded, so a
    // join that never happens still ends in voicemail at max wait + grace + 90 s.
    if (!t.bound && await agentJoinUnconfirmed(tx, visit.interactionId, visit.createdAt)) return;
    const waitMs = Number(t.wait_ms);
    await tx.update(queueVisits).set({ state: "left", exitReason: "timed-out", next: "voicemail", exitedAt: new Date(t.at), waitMs, waitCompleteness: "observed" })
      .where(eq(queueVisits.id, visit.id));
    // MW-1: the group is cancelled — an agent admitted but not yet confirmed in
    // the room is withdrawn, so a late join takes the obsolete-leg path.
    const withdrawn = await tx.update(admissions).set({ state: "refused", decidedAt: sql`clock_timestamp()` })
      .where(and(eq(admissions.interactionId, visit.interactionId), eq(admissions.role, "agent"), eq(admissions.state, "admitted")))
      .returning({ id: admissions.id });
    // Review EB A1: and the withdrawn agent's leg is ended, so a join that lands late leaves nobody in the room.
    await terminateWithdrawnAgentLegs(d, scope, withdrawn.map(w => w.id));
    // A queued hold/unhold is moot once the caller is leaving the room; left
    // pending it would also fence the redirect out (EX-7 ordering).
    await tx.update(commands).set({ state: "cancelled", failureReason: "queue_timed_out", settledAt: sql`clock_timestamp()` })
      .where(and(eq(commands.interactionId, visit.interactionId), eq(commands.state, "pending"), sql`${commands.desiredEffect}->>'kind' = 'member.hold'`));
    await d.event("queue.left", { visitId: visit.id, exitReason: "timed-out", next: "voicemail", waitMs, waitCompleteness: "observed",
      maxWaitSeconds: visit.maxWaitSeconds, maxWaitSource: visit.maxWaitSource, graceApplied: t.graced,
      maxWaitExceededBySeconds: Math.max(0, waitMs / 1000 - visit.maxWaitSeconds), withdrawnAdmissions: withdrawn.map(w => w.id) }, scope);
  } else {
    // Only a redirect that provably never took effect may be decided again (`redirectMayBeDecidedAgain`).
    if (visit.exitReason !== "timed-out" || visit.redirectAttempts >= MAX_REDIRECT_ATTEMPTS || !visit.redirectCommandId) return;
    [prior] = await tx.select().from(commands).where(eq(commands.id, visit.redirectCommandId)).for("update");
    if (!(await redirectMayBeDecidedAgain(tx, visit.redirectCommandId))) return;
  }
  const [customer] = await tx.select().from(legs).where(and(eq(legs.interactionId, visit.interactionId), eq(legs.role, "customer"))).orderBy(legs.startedAt).limit(1);
  if (!customer || customer.state === "ended") return;
  // A re-send the provider refused (4xx) and that is decided again still re-sends the same uncertain redirect.
  const resendOf = typeof prior?.desiredEffect.resendOf === "string" ? prior.desiredEffect.resendOf : undefined;
  await planRedirect(d, scope, visit.id, visit.redirectAttempts, customer.id, await numberIdOf(tx, visit.interactionId), resendOf);
}

/**
 * FOUNDER'S RULING, (review EA A2, finding F1 — the ES-13
 * exception): a max-wait redirect whose outcome is unknown (`uncertain`), and
 * that the RN-8 read from step 1 cannot prove took — the call still live, the
 * caller still in the queue's room, no voicemail recording on the call — is
 * re-sent ONCE. Called by the reconciler (`REDIRECT.onUnsettled`) inside the
 * decision that records that read; returns false, deciding nothing, when the
 * re-send is not admissible, and the reconciler then pages `caller_stranded`.
 *
 * Bounded, never more than once:
 *  - once per queue visit, whatever becomes of the re-send — it carries
 *    `resendOf` (the uncertain redirect it re-sends), and a visit that already
 *    has one is refused; the visit row is locked, and decisions are serial;
 *  - only the visit's CURRENT redirect, still `uncertain` (never `accepted`,
 *    `failed` or `unresolved`), within `MAX_REDIRECT_ATTEMPTS`, on a live call
 *    whose caller's leg has not ended;
 *  - the uncertain redirect itself is never sent again: the re-send is a new
 *    command with its own voicemail recording and segment, so the first can
 *    still be settled by its own evidence.
 * Worst case (XP-12: the first executes late, after the read): both run, so
 * the caller hears the voicemail prompt twice and their message may be split
 * across two recordings, both kept. Neither is ever attributed by read to the
 * other's segment (`REDIRECT.lookup`): the callbacks name their segment.
 */
export async function resendUncertainRedirect(d: Decision, commandId: string, why: Record<string, unknown>): Promise<boolean> {
  const { tx } = d;
  const [visit] = await tx.select().from(queueVisits).where(eq(queueVisits.redirectCommandId, commandId)).for("update");
  if (!visit || visit.state !== "left" || visit.exitReason !== "timed-out" || visit.redirectAttempts >= MAX_REDIRECT_ATTEMPTS) return false;
  const [command] = await tx.select().from(commands).where(eq(commands.id, commandId)).for("update");
  if (command?.state !== "uncertain" || command.desiredEffect.kind !== "call.redirect") return false;
  const [spent] = await tx.execute(sql`SELECT 1 FROM commands WHERE desired_effect->>'kind' = 'call.redirect'
    AND desired_effect->>'visitId' = ${visit.id} AND desired_effect ? 'resendOf' LIMIT 1`);
  if (spent) return false;
  const [interaction] = await tx.select().from(interactions).where(eq(interactions.id, visit.interactionId)).for("update");
  const [customer] = await tx.select().from(legs).where(eq(legs.id, String(command.desiredEffect.legId)));
  if (interaction?.state !== "live" || !customer || customer.state === "ended") return false;
  const scope = { tenantId: visit.tenantId, clientId: visit.clientId, interactionId: visit.interactionId };
  await d.event("voicemail.redirect_resend_decided", { visitId: visit.id, previousCommandId: commandId, ruling: "2026-10-07 one re-send of an uncertain redirect",
    ...why }, scope);
  await planRedirect(d, scope, visit.id, visit.redirectAttempts, customer.id, await numberIdOf(tx, visit.interactionId), commandId);
  return true;
}

async function numberIdOf(tx: Tx, interactionId: string): Promise<string | null> {
  const [row] = await tx.execute<{ number_id: string | null }>(sql`SELECT payload->>'numberId' AS number_id FROM call_events
    WHERE interaction_id = ${interactionId} AND type IN ('inbound.plan_committed', 'voicemail.outage_imported') ORDER BY log_position LIMIT 1`);
  return row?.number_id ?? null;
}

/** `06` ES-9–ES-11: a redirect of a live call into the enumerated voicemail document. */
async function planRedirect(d: Decision, scope: Scope, visitId: string, attempts: number, legId: string, numberId: string | null, resendOf?: string) {
  const { tx } = d;
  const rows = await tx.select().from(resources).where(inArray(resources.id, [scope.interactionId, legId]));
  const expectations = await d.revise(rows.map(r => ({ resourceId: r.id, kind: r.kind, observedRevision: r.currentRevision, barrierSeq: r.barrierSeq })));
  const operationId = newId("opr"), commandId = newId("cmd");
  const { recordingId, segmentId } = await planVoicemailRecording(tx, scope.interactionId, "timed-out");
  const maxLengthSeconds = await voicemailLength(tx, scope.tenantId);
  const language = sayLanguageFor(await homeCountryOf(tx, scope.tenantId));
  const plan = buildVoicemailPlan({ reason: "timed-out", interactionId: scope.interactionId, legId, recordingId, segmentId, operationId, commandId, maxLengthSeconds,
    planRevision: 1, baseUrl: redirectBaseUrl(), language, ...(await messageFor(tx, numberId, "timed-out", redirectBaseUrl())) });
  renderer().voicemail(plan); // OB-8: an invalid character fails inside the decision, before commit
  await tx.insert(operations).values({ id: operationId, ...scope, kind: "redirect-to-voicemail", effectObservation: "recording.capturing",
    effectDeadline: sql`clock_timestamp() + ${REDIRECT_EFFECT_SECONDS} * interval '1 second'` });
  await tx.insert(commands).values({ id: commandId, operationId, ...scope, resourceId: legId,
    affectedResources: expectations.map(r => r.resourceId), resourceExpectations: expectations, fenceClass: "strict-revision",
    leaderEpoch: d.leaderEpoch, decisionSeq: d.seq, decisionOrdinal: d.ordinal(), routingGeneration: null, agentSessionGeneration: null,
    campaignEpoch: null, claimId: null, reservationRefs: [], attemptId: null, deadlineTokenId: null, policyRef: null, dependsOn: [],
    deadline: sql`clock_timestamp() + ${REDIRECT_COMMAND_SECONDS} * interval '1 second'`,
    desiredEffect: { kind: "call.redirect", target: "voicemail", legId, recordingId, segmentId, visitId, planRevision: 1, plan, ...(resendOf ? { resendOf } : {}) },
    // ES-10: at least irreversible-external, and last-writer-unsafe while the
    // current document holds the leg in a media session.
    effectClass: "irreversible-external", conflictClass: "last-writer-unsafe", priority: "normal", capabilityRefs: [] });
  await tx.update(queueVisits).set({ redirectCommandId: commandId, redirectAttempts: attempts + 1, lastRedirectAt: sql`clock_timestamp()` })
    .where(eq(queueVisits.id, visitId));
  await d.event("voicemail.redirect_requested", { visitId, commandId, operationId, recordingId, segmentId, legId, attempt: attempts + 1, ...(resendOf ? { resendOf } : {}) }, scope);
}

let baseUrlForRedirects: string | null = null;
/** The worker's configured public base; redirect documents name our callback URLs with it. */
export function configureVoicemail(baseUrl: string) { baseUrlForRedirects = baseUrl; }
function redirectBaseUrl(): string {
  if (!baseUrlForRedirects) throw new Error("voicemail_base_url_unconfigured");
  return baseUrlForRedirects;
}

/** The fence refused a redirect before anything was sent (ES-4 source 1): unwind it. */
export async function abandonUnsentRedirect(owner: EngineLease, commandId: string, reason: string): Promise<void> {
  await unwindRedirect(owner, commandId, reason, "pending", "dispatch_refused");
}

/**
 * Review EA A2: the provider refused the redirect with a 4xx (ES-4 source 2,
 * `provider-rejection`: nothing was applied — a 429 or 422). Unwound like a
 * fenced one, so the max-wait sweep decides it again, at most
 * `MAX_REDIRECT_ATTEMPTS` times. The submission's own proof is the executor's
 * to record (`dispatchRedirects`); this checks it is there.
 */
export async function failRejectedRedirect(owner: EngineLease, commandId: string, reason: string): Promise<void> {
  await unwindRedirect(owner, commandId, reason, "submitted", "provider_rejected");
}

async function unwindRedirect(owner: EngineLease, commandId: string, reason: string, from: "pending" | "submitted", failureReason: string): Promise<void> {
  await decide(owner, async d => {
    const { tx } = d;
    const [command] = await tx.select().from(commands).where(eq(commands.id, commandId)).for("update");
    if (!command || command.state !== from || command.desiredEffect.kind !== "call.redirect") return;
    if (!(await tx.execute<{ ok: boolean }>(sql`SELECT NOT EXISTS (SELECT 1 FROM command_submissions WHERE command_id = ${commandId}
      AND NOT (knowledge_state = 'never-executed' AND proof_source = 'provider-rejection')) AS ok`))[0].ok) return;
    await tx.update(commands).set({ state: "failed", failureReason, settledAt: sql`clock_timestamp()` }).where(eq(commands.id, commandId));
    await tx.update(operations).set({ state: "failed", failureReason, settledAt: sql`clock_timestamp()` })
      .where(and(eq(operations.id, command.operationId), inArray(operations.state, ["planned", "in_flight"])));
    await tx.update(recordings).set({ state: "failed" }).where(and(eq(recordings.id, String(command.desiredEffect.recordingId)), eq(recordings.state, "planned")));
    await tx.update(recordingSegments).set({ importState: "failed" }).where(eq(recordingSegments.id, String(command.desiredEffect.segmentId)));
    const [visit] = await tx.select().from(queueVisits).where(eq(queueVisits.redirectCommandId, commandId));
    const scope = { tenantId: command.tenantId, clientId: command.clientId!, interactionId: command.interactionId! };
    await d.event("voicemail.redirect_refused", { commandId, reason, attempts: visit?.redirectAttempts ?? null, ...(from === "submitted" ? { by: "provider" } : {}) }, scope);
    if (visit && visit.redirectAttempts >= MAX_REDIRECT_ATTEMPTS)
      await d.event("alert.raised", { kind: "caller_stranded", reason: "redirect_refused_repeatedly", visitId: visit.id, lastReason: reason }, scope);
  });
}

// ---------------------------------------------------------------- effect evidence

/** Settle a voicemail answer or redirect whose effect the provider has now shown. */
async function effectVoicemailOperations(d: Decision, scope: Scope, match: { segmentId?: string; legId?: string }, evidence: string, causedByObservationId?: string) {
  const open = await d.tx.select({ op: operations, cmd: commands }).from(operations).innerJoin(commands, eq(commands.operationId, operations.id))
    .where(and(eq(operations.interactionId, scope.interactionId), inArray(operations.kind, ["answer-voicemail", "redirect-to-voicemail"]),
      inArray(operations.state, ["planned", "in_flight"]),
      match.segmentId ? sql`${commands.desiredEffect}->>'segmentId' = ${match.segmentId}` : sql`${commands.desiredEffect}->>'legId' = ${match.legId ?? ""}`,
      // A never-sent redirect has no effect to confirm.
      inArray(commands.state, ["submitted", "uncertain", "accepted"]))).for("update");
  for (const { op, cmd } of open) {
    await d.tx.update(operations).set({ state: "effected", settledAt: sql`clock_timestamp()` }).where(eq(operations.id, op.id));
    // Like `C0` A: the provider's effect settles a command a lost response left
    // uncertain. The submission's own evidence is untouched.
    await d.tx.update(commands).set({ state: "accepted", failureReason: null, settledAt: sql`clock_timestamp()` })
      .where(and(eq(commands.id, cmd.id), inArray(commands.state, ["submitted", "uncertain"])));
    await d.event("operation.effected", { operationId: op.id, commandId: cmd.id, evidence }, { ...scope, ...(causedByObservationId ? { causedByObservationId } : {}) });
  }
}

/** A `member.left`'s reason class. A row the pre-driver worker wrote has no
 * `reasonClass` (0019 backfilled only the rows present when it ran, and the old
 * worker keeps normalising until it is restarted), so it falls back to that
 * worker's own read of Twilio's raw `ReasonParticipantLeft` (review DT B1).
 * Every such row is Twilio's. Delete the fallback once no pre-0019 worker can
 * be running. */
async function leftReasonClass(tx: Tx, obs: typeof observations.$inferSelect): Promise<unknown> {
  if (obs.payload.reasonClass !== undefined || !obs.rawPayloadRef) return obs.payload.reasonClass;
  const [raw] = await tx.select().from(rawPayloads).where(eq(rawPayloads.id, obs.rawPayloadRef));
  const bytes = raw?.body?.bytes;
  const reason = typeof bytes === "string" ? new URLSearchParams(Buffer.from(bytes, "base64").toString("utf8")).get("ReasonParticipantLeft") : null;
  return reason === "participant_updated_via_api" ? "api-redirect" : reason === "participant_hung_up" ? "hung-up" : reason ? "other" : "unknown";
}

/** The customer's member left the room. `reasonClass: api-redirect` (the driver's
 * normaliser, from the provider's own leave reason) is our redirect taking effect. */
export async function onCustomerLeft(d: Decision, obs: typeof observations.$inferSelect, scope: Scope): Promise<void> {
  if ((await leftReasonClass(d.tx, obs)) === "api-redirect")
    await effectVoicemailOperations(d, scope, { legId: obs.legId ?? "" }, `member.left:${String(obs.payload.providerReason ?? "participant_updated_via_api")}`, obs.id);
  await classifyInteraction(d, scope.interactionId, obs.id);
}

/** A voicemail redirect that may be executing: the room ending is not the contact ending. */
export async function voicemailRedirectInFlight(tx: Tx, interactionId: string): Promise<boolean> {
  const [row] = await tx.execute<{ yes: boolean }>(sql`SELECT EXISTS (SELECT 1 FROM commands WHERE interaction_id = ${interactionId}
    AND desired_effect->>'kind' = 'call.redirect' AND state IN ('pending', 'submitted', 'accepted', 'uncertain', 'unresolved')) AS yes`);
  return row.yes === true;
}

/**
 * The customer's call ended (call-status): the contact has ended (`02` §3.1:
 * "the customer's last leg ended"), whatever the room says. This is the close
 * for a voicemail answer (no room) and after a redirect (the room ended when the
 * caller left it for voicemail).
 */
export async function onCustomerLegEnded(d: Decision, legId: string, obs: Pick<typeof observations.$inferSelect, "providerTime"> & { id: string | null },
  scope: Scope, read?: "call.read"): Promise<void> {
  const [interaction] = await d.tx.select().from(interactions).where(eq(interactions.id, scope.interactionId)).for("update");
  if (!interaction) return;
  if (interaction.state === "live") {
    const [other] = await d.tx.select({ id: legs.id }).from(legs).where(and(eq(legs.interactionId, interaction.id), eq(legs.role, "customer"),
      sql`${legs.state} <> 'ended'`, sql`${legs.id} <> ${legId}`)).limit(1);
    if (other) return;
    await d.tx.update(interactions).set({ state: "closed", closedAt: obs.providerTime ?? sql`clock_timestamp()` }).where(eq(interactions.id, interaction.id));
    // The room is left to its own `session.ended`: the leg's end is not the provider saying the room is gone.
    // Review F1b: or a read of their call (`./room-ends.ts`) found it ended, its call-status lost — no observation, no provider time.
    await d.event("interaction.closed", { reason: "customer_leg_ended", legId, ...(read ? { evidence: read } : {}) },
      obs.id ? { ...scope, causedByObservationId: obs.id } : scope);
    await onInteractionClosed(d, scope);
  }
  await classifyInteraction(d, interaction.id, obs.id);
}

/**
 * A recording-status for a profile-V segment, after `applyRecordingStatus` has
 * applied it: the provider's evidence settles the answer/redirect, a completed
 * recording is `voicemail.recorded`, and a closed contact is re-classified.
 */
export async function onVoicemailRecordingStatus(d: Decision, segmentId: string, status: string, durationSeconds: number | null, scope: Scope): Promise<void> {
  const [segment] = await d.tx.select().from(recordingSegments).where(eq(recordingSegments.id, segmentId));
  if (!isVoicemailProfile(segment?.profileId)) return;
  if (status === "in-progress" || status === "completed") await effectVoicemailOperations(d, scope, { segmentId }, `recording.${status}`);
  if (status === "completed" && durationSeconds !== 0)
    await d.event("voicemail.recorded", { segmentId, recordingId: segment.recordingId, durationSeconds }, scope);
  await classifyInteraction(d, scope.interactionId, null);
}

/**
 * EX-17-style correlation for our own `<Record>`: the callback URL names the
 * segment, and the call must be that segment's own customer leg. The first
 * recording binds; a second recording for the same segment does not (it is
 * quarantined by the caller, never guessed onto the segment).
 */
export async function bindVoicemailRecording(tx: Tx, body: Record<string, unknown> | null | undefined, fact: RecordingStatusFact) {
  let segmentId: string | null = null;
  try { segmentId = new URL(String(body?.url ?? "")).searchParams.get("segment"); } catch { return undefined; }
  const account = fact.scope, callSid = fact.callId, recordingSid = fact.recordingId;
  if (!segmentId || !hasPrefix(segmentId, "rsg") || !account || !callSid || !recordingSid) return undefined;
  const [segment] = await tx.select().from(recordingSegments).where(eq(recordingSegments.id, segmentId)).for("update");
  if (!isVoicemailProfile(segment?.profileId)) return undefined;
  const [recording] = await tx.select().from(recordings).where(eq(recordings.id, segment.recordingId));
  const [leg] = await tx.select({ leg: legs }).from(adapterBindings).innerJoin(legs, eq(legs.id, adapterBindings.ourId))
    .where(and(eq(adapterBindings.driver, driverConfig().id), eq(adapterBindings.providerScope, account), eq(adapterBindings.providerId, callSid), eq(adapterBindings.ourKind, "leg")));
  if (!recording || !leg || leg.leg.interactionId !== recording.interactionId || leg.leg.role !== "customer") return undefined;
  const bound = await tx.select().from(adapterBindings).where(and(eq(adapterBindings.ourId, segmentId), eq(adapterBindings.ourKind, "recording_segment"))).limit(1);
  if (bound.length) return undefined;
  const [binding] = await tx.insert(adapterBindings).values({ id: newId("bnd"), driver: driverConfig().id, providerScope: account, providerId: recordingSid,
    ourKind: "recording_segment", ourId: segmentId }).returning();
  return binding;
}

// ---------------------------------------------------------------- the outcome

type Outcome = "handled" | "voicemail" | "abandoned" | "timed-out" | "closed-hours" | "rejected" | "unserved-unknown";
type EndCause = "voicemail-completed" | "timed-out" | "customer-disconnect" | "unknown";

/**
 * `02` §3.1 for the inbound contact, evaluated as a set in OC-8's bands: what
 * was achieved (an agent's `media.established` — `handled` — or else a
 * voicemail) → the customer's own ending (abandoned, only on Twilio's
 * `participant_hung_up` or Telnyx's call-status `HangupSource=caller` while
 * queued, never on an absence) → the rule we ran (timed-out, closed-hours,
 * rejected) → the residual (unserved-unknown). OC-3 (plan 02 P0): `handled`
 * is recorded like every other outcome; its end cause is the customer's
 * hang-up where one was observed, a voicemail's where the call ended in one,
 * else `unknown`. Re-running with the same facts changes nothing; a new fact
 * amends the record with an event, never silently.
 */
export async function classifyInteraction(d: Decision, interactionId: string, causedByObservationId: string | null): Promise<void> {
  const { tx } = d;
  const [interaction] = await tx.select().from(interactions).where(eq(interactions.id, interactionId)).for("update");
  if (!interaction || interaction.state !== "closed" || interaction.direction !== "inbound") return;
  const handled = await agentMediaEstablished(tx, interactionId);
  const scope = { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId };
  const events = await tx.execute<{ type: string; payload: Record<string, unknown> }>(sql`SELECT type, payload FROM call_events
    WHERE interaction_id = ${interactionId} AND type IN ('inbound.plan_committed', 'voicemail.outage_imported', 'menu.routed') ORDER BY log_position`);
  const plan = events.find(e => e.type === "inbound.plan_committed")?.payload;
  // 0013: a menu call's treatment is decided at the caller's choice.
  const routed = events.find(e => e.type === "menu.routed")?.payload;
  const outage = events.find(e => e.type === "voicemail.outage_imported")?.payload;
  const [visit] = await tx.select().from(queueVisits).where(eq(queueVisits.interactionId, interactionId))
    .orderBy(desc(queueVisits.createdAt), desc(queueVisits.enteredAt)).limit(1).for("update");
  const [recorded] = await tx.select({ segment: recordingSegments, recording: recordings }).from(recordingSegments)
    .innerJoin(recordings, eq(recordings.id, recordingSegments.recordingId))
    .where(and(eq(recordings.interactionId, interactionId), inArray(recordingSegments.profileId, [...VOICEMAIL_PROFILES]),
      sql`${recordingSegments.captureStopBoundary} IS NOT NULL`, sql`COALESCE(${recordingSegments.durationMs}, 1) > 0`))
    .orderBy(desc(recordingSegments.createdAt)).limit(1);
  const [customer] = await tx.select().from(legs).where(and(eq(legs.interactionId, interactionId), eq(legs.role, "customer"))).orderBy(legs.startedAt).limit(1);
  let hungUp = false;
  // When the hang-up first reached us (our clock): the abandoned wait's upper bound (CL-3).
  let hungUpAt: Date | null = null;
  const heard = (at: Date) => { hungUp = true; if (!hungUpAt || at < hungUpAt) hungUpAt = at; };
  // MW-2: a rejected-empty visit was never a live stay — its caller hanging up on the message is no abandon.
  if (customer && visit && visit.exitReason !== "rejected-empty") {
    const left = await tx.select().from(observations).where(and(eq(observations.legId, customer.id), eq(observations.type, "member.left")));
    for (const o of left) if ((await leftReasonClass(tx, o)) === "hung-up") heard(o.receivedAt);
    // Telnyx's leave carries no reason (G3); its call-status says who hung up.
    // The customer is the inbound call's caller. After our redirect to voicemail
    // (the visit left timed-out) their hang-up is on the greeting, not the queue.
    if (!hungUp && visit.exitReason !== "timed-out") {
      const ended = await tx.select({ payload: observations.payload, receivedAt: observations.receivedAt }).from(observations)
        .where(and(eq(observations.legId, customer.id), eq(observations.type, "leg.ended")));
      for (const o of ended) if (o.payload.endedBy === "caller") heard(o.receivedAt);
    }
  }
  // §3.2: an abandon's exit time is the hang-up; we know only when it reached us, so the wait is an upper bound.
  const abandonWait = () => hungUpAt && visit
    ? { waitMs: Math.max(0, (hungUpAt as Date).getTime() - visit.enteredAt.getTime()), waitCompleteness: "bounded" as const } : UNKNOWN_WAIT;
  const timedOut = visit?.exitReason === "timed-out";
  const treatmentReason = (routed?.treatmentReason ?? plan?.treatmentReason) as "closed-hours" | "no-agents" | "menu" | undefined;
  let outcome: Outcome, endCause: EndCause, item: { kind: "voicemail" | "missed"; reason: WorklistReason; segmentId: string | null } | null;
  if (handled) {
    // After a transfer back to the queue (0012) a handled call can still end in
    // a voicemail — returned from the worklist like any other.
    outcome = "handled"; endCause = recorded ? (timedOut ? "timed-out" : "voicemail-completed") : hungUp ? "customer-disconnect" : "unknown";
    item = recorded ? { kind: "voicemail", reason: timedOut ? "timed-out" : "outage", segmentId: recorded.segment.id } : null;
  } else if (recorded) {
    outcome = "voicemail"; endCause = timedOut ? "timed-out" : "voicemail-completed";
    const reason: WorklistReason = outage ? "outage" : timedOut ? "timed-out" : treatmentReason ?? "outage";
    item = { kind: "voicemail", reason, segmentId: recorded.segment.id };
  } else if (hungUp) {
    outcome = "abandoned"; endCause = "customer-disconnect"; item = { kind: "missed", reason: "abandoned", segmentId: null };
  } else if (timedOut) {
    outcome = "timed-out"; endCause = "timed-out"; item = { kind: "missed", reason: "timed-out", segmentId: null };
  } else if (treatmentReason === "closed-hours") {
    outcome = "closed-hours"; endCause = "unknown"; item = { kind: "missed", reason: "closed-hours", segmentId: null };
  } else if (treatmentReason === "no-agents") {
    outcome = "rejected"; endCause = "unknown"; item = { kind: "missed", reason: "no-agents", segmentId: null };
  } else {
    outcome = "unserved-unknown"; endCause = "unknown"; item = null;
  }
  if (visit?.state === "waiting") {
    const exitReason = hungUp ? "abandoned" : "unknown";
    const wait = hungUp ? abandonWait() : UNKNOWN_WAIT;
    // Review 2a I2: the exit is on our clock (BK-4 buckets visits where they left) — when the hang-up reached
    // us, or this decision for an unknown exit — never the interaction's close, which is the provider's time.
    await tx.update(queueVisits).set({ state: "left", exitReason, next: "disconnect", exitedAt: hungUpAt ?? sql`clock_timestamp()`, ...wait })
      .where(eq(queueVisits.id, visit.id));
    await d.event("queue.left", { visitId: visit.id, exitReason, next: "disconnect", ...wait, ...(hungUp ? { phase: "queue" } : {}) }, scope);
  } else if (hungUp && visit?.state === "left" && visit.exitReason === "unknown" && visit.next === "disconnect") {
    // Review E1 C1: the room ended first (visit left `unknown`), then Telnyx's call-status said the caller hung up.
    const wait = abandonWait();
    await tx.update(queueVisits).set({ exitReason: "abandoned", ...(hungUpAt ? { exitedAt: hungUpAt } : {}), ...wait }).where(eq(queueVisits.id, visit.id));
    await d.event("queue.left_amended", { visitId: visit.id, from: "unknown", exitReason: "abandoned", next: "disconnect", phase: "queue", ...wait }, scope);
  }
  const changed = interaction.outcome !== outcome || (customer && customer.endCause !== endCause);
  if (changed) {
    await tx.update(interactions).set({ outcome }).where(eq(interactions.id, interactionId));
    if (customer) await tx.update(legs).set({ endCause }).where(eq(legs.id, customer.id));
    await d.event(interaction.outcome ? "interaction.outcome_amended" : "interaction.outcome_recorded",
      { outcome, endCause, previousOutcome: interaction.outcome, ...(outcome === "abandoned" ? { phase: "queue" } : {}),
        evidence: { voicemailSegmentId: recorded?.segment.id ?? null, customerHungUp: hungUp, visitExit: visit?.exitReason ?? null,
          treatmentReason: treatmentReason ?? null, outage: !!outage } },
      { ...scope, ...(causedByObservationId ? { causedByObservationId } : {}) });
  }
  if (item) await upsertWorklistItem(d, scope, { ...item, numberId: (plan?.numberId ?? outage?.numberId ?? null) as string | null });
}
