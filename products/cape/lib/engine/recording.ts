import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { resources } from "@/lib/db/schema/engine";
import { commands, operations } from "@/lib/db/schema/executor";
import { adapterBindings, observationInbox, rawPayloads } from "@/lib/db/schema/observations";
import { recordingProfiles, recordingSegments, recordings } from "@/lib/db/schema/recordings";
import { newId } from "@/lib/ids";
import { PROFILE_B_DECLARATIONS, recordingDecision, type Topology } from "@/lib/recording/capture";
import { correlateRecordingStart, SEGMENT_KINDS } from "@/lib/executor/correlate";
import { acceptOnEvidence, evidenceEntry } from "@/lib/executor/evidence";
import { decide, type Decision } from "./decide";
import type { EngineLease } from "./lease";
import { tickItem } from "./tick-item";
import { bindVoicemailRecording, onVoicemailRecordingStatus } from "./voicemail";
import { getDriver } from "@/lib/driver";
import { driverConfig } from "@/lib/driver/config";

/**
 * A two-channel recording of the CUSTOMER'S OWN leg: the customer on channel 1, everything they hear on channel 2.
 * The plan exists before any audio. The start is dispatched once and an unknown outcome is never repeated: a
 * duplicate would capture a person twice. A call whose join did not carry the notice the policy asks for is not
 * recorded.
 */
export { TELNYX_PROFILE_B } from "@/lib/recording/capture";

/** For a database a test has just emptied: a real one gets this row from the migration. */
export async function ensureProfileB(): Promise<void> {
  await db.insert(recordingProfiles).values(PROFILE_B_DECLARATIONS[driverConfig().id]).onConflictDoNothing();
}

type Scope = { tenantId: string; clientId: string; interactionId: string };

export async function planRecording(d: Decision, scope: Scope, customerLegId: string, causedByObservationId: string | null): Promise<void> {
  const { tx } = d;
  const existing = await tx.select({ id: recordings.id }).from(recordings).where(eq(recordings.interactionId, scope.interactionId)).limit(1);
  if (existing.length) return;
  // The tenant's policy and the dialled number must both record. The notice is read from the last join committed for
  // the call.
  const [call] = await tx.execute<{ direction: string; number_id: string | null; told: string | null }>(sql`SELECT i.direction,
    COALESCE((SELECT payload->>'numberId' FROM call_events WHERE interaction_id = i.id AND type = 'inbound.plan_committed' ORDER BY log_position LIMIT 1),
      CASE WHEN i.direction = 'outbound' THEN i.number_id END) AS number_id,
    (SELECT payload->>'recordingNotice' FROM call_events WHERE interaction_id = i.id AND type IN ('inbound.plan_committed', 'menu.routed')
      AND payload ? 'recordingNotice' ORDER BY log_position DESC LIMIT 1) AS told
    FROM interactions i WHERE i.id = ${scope.interactionId}`);
  const topology: Topology = call?.direction === "outbound" ? "outbound-main-customer" : "inbound-main-customer";
  const decision = await recordingDecision(tx, scope.tenantId, call?.number_id ?? null, topology);
  const { profileId } = decision;
  if (!decision.records) {
    await d.event("recording.not_planned", { reason: decision.reason, profileId, topology }, { ...scope, causedByObservationId });
    return;
  }
  // The caller is told before capture, or not recorded.
  const told = call?.told ?? null;
  if (decision.notice !== null && told === null) {
    await d.event("recording.not_planned", { reason: "notice_not_given", profileId, topology }, { ...scope, causedByObservationId });
    return;
  }
  const recordingId = newId("rec"), segmentId = newId("rsg"), operationId = newId("opr"), commandId = newId("cmd");
  await tx.insert(recordings).values({ id: recordingId, interactionId: scope.interactionId, profileId, mode: "auto",
    policyVersion: "recording-policy-0079", retentionClass: "recording-policy",
    noticeRequirement: topology === "outbound-main-customer" ? "none-outbound" : told !== null ? "spoken-before-join" : "off-by-policy",
    noticeEvidence: told !== null ? [{ kind: "spoken-before-join", text: told }] : [],
    capturePaths: ["customer-leg"], renditions: [{ kind: "provider-wav", channels: 2 }], state: "planned" });
  await tx.insert(recordingSegments).values({ id: segmentId, recordingId, profileId, declaredChannels: 2,
    channelMap: { "1": "customer", "2": "customer-hears" } });
  await commitRecordingStart(d, scope, customerLegId, recordingId, segmentId, operationId, commandId);
  await d.event("recording.planned", { recordingId, segmentId, profileId, commandId, channelMap: { "1": "customer", "2": "customer-hears" } },
    { ...scope, causedByObservationId });
}

/** Dispatched once. */
async function commitRecordingStart(d: Decision, scope: Scope, customerLegId: string, recordingId: string, segmentId: string,
  operationId = newId("opr"), commandId = newId("cmd")): Promise<string> {
  const { tx } = d;
  const [resource] = await tx.select().from(resources).where(eq(resources.id, customerLegId));
  const expectations = await d.revise([{ resourceId: customerLegId, kind: "leg", observedRevision: resource.currentRevision, barrierSeq: resource.barrierSeq }]);
  await tx.insert(operations).values({ id: operationId, ...scope, kind: "start-recording", effectObservation: "recording.capturing",
    effectDeadline: sql`clock_timestamp() + interval '30 seconds'` });
  await tx.insert(commands).values({ id: commandId, operationId, ...scope, resourceId: customerLegId,
    affectedResources: expectations.map(r => r.resourceId), resourceExpectations: expectations, fenceClass: "epoch-only",
    leaderEpoch: d.leaderEpoch, decisionSeq: d.seq, decisionOrdinal: d.ordinal(), routingGeneration: null, agentSessionGeneration: null,
    campaignEpoch: null, claimId: null, reservationRefs: [], attemptId: null, deadlineTokenId: null, policyRef: null, dependsOn: [],
    deadline: sql`clock_timestamp() + interval '30 seconds'`,
    desiredEffect: { kind: "recording.start", legId: customerLegId, recordingId, segmentId, channels: 2 },
    effectClass: "irreversible-external", conflictClass: "ordinary", priority: "normal", capabilityRefs: [] });
  return commandId;
}

/**
 * A start refused with a 429 never reached the service, so it is `never-executed`, and only then is the same
 * recording planned again, while the call is live. Any other failure leaves the start `uncertain`, settled by
 * evidence.
 */
const RECORDING_START_REPLANS = 3;
export async function replanRejectedRecordingStart(owner: EngineLease, commandId: string, reason: string): Promise<void> {
  await decide(owner, async d => {
    const { tx } = d;
    const [cmd] = await tx.select().from(commands).where(eq(commands.id, commandId)).for("update");
    if (!cmd || cmd.desiredEffect.kind !== "recording.start" || cmd.state !== "failed" || !cmd.interactionId) return;
    const scope = { tenantId: cmd.tenantId, clientId: cmd.clientId!, interactionId: cmd.interactionId };
    await tx.update(operations).set({ state: "failed", failureReason: reason.slice(0, 200), settledAt: sql`clock_timestamp()` })
      .where(and(eq(operations.id, cmd.operationId), inArray(operations.state, ["planned", "in_flight"])));
    const recordingId = String(cmd.desiredEffect.recordingId), segmentId = String(cmd.desiredEffect.segmentId), legId = String(cmd.desiredEffect.legId);
    const [recording] = await tx.select().from(recordings).where(eq(recordings.id, recordingId)).for("update");
    if (recording?.state !== "planned") return;
    // Already planned again (this is a repeat of the same refusal's handling), or the call is over: nothing to start.
    const later = await tx.select({ id: commands.id }).from(commands).where(and(sql`${commands.desiredEffect}->>'kind' = 'recording.start'`,
      sql`${commands.desiredEffect}->>'segmentId' = ${segmentId}`, sql`(${commands.decisionSeq}, ${commands.decisionOrdinal}) > (${cmd.decisionSeq}, ${cmd.decisionOrdinal})`)).limit(1);
    if (later.length) return;
    const [live] = await tx.execute(sql`SELECT 1 FROM interactions i JOIN legs l ON l.interaction_id = i.id
      WHERE i.id = ${scope.interactionId} AND i.state = 'live' AND l.id = ${legId} AND l.state <> 'ended'`);
    if (!live) return;
    const [starts] = await tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM commands WHERE desired_effect->>'kind' = 'recording.start'
      AND desired_effect->>'segmentId' = ${segmentId}`);
    if (starts.n > RECORDING_START_REPLANS) {
      await tx.update(recordings).set({ state: "failed" }).where(eq(recordings.id, recordingId));
      await d.event("alert.raised", { kind: "recording_not_started", reason, recordingId, segmentId, starts: starts.n }, scope);
      return;
    }
    const next = await commitRecordingStart(d, scope, legId, recordingId, segmentId);
    await d.event("recording.start_replanned", { recordingId, segmentId, rejectedCommandId: cmd.id, commandId: next, reason, attempt: starts.n + 1 }, scope);
  });
}


/**
 * The recording SID was bound to our segment by the executor from the start command's response; an unbound SID is
 * quarantined, never guessed.
 */
async function applyRecordingStatus(owner: EngineLease, inboxId: bigint): Promise<void> {
  await decide(owner, async d => {
    const { tx } = d;
    const [receipt] = await tx.select().from(observationInbox).where(eq(observationInbox.id, inboxId)).for("update");
    if (!receipt || receipt.state !== "pending" || receipt.signatureVerified !== "yes" || receipt.eventType !== "recording-status") return;
    const [raw] = await tx.select().from(rawPayloads).where(eq(rawPayloads.id, receipt.rawPayloadRef));
    // Another driver's receipt is not ours to read: it stays pending for that driver.
    if (raw && raw.driver !== driverConfig().id) return;
    const fact = getDriver().readRecordingStatus(typeof raw?.body?.bytes === "string" ? Buffer.from(raw.body.bytes, "base64").toString("utf8") : "");
    const dispose = async (state: "applied" | "quarantined", reason: string) => {
      await tx.update(observationInbox).set({ state, appliedAt: state === "applied" ? sql`clock_timestamp()` : null }).where(eq(observationInbox.id, inboxId));
      await tx.update(rawPayloads).set({ body: sql`${rawPayloads.body} || ${JSON.stringify({ disposition: { state, reason } })}::jsonb` }).where(eq(rawPayloads.id, receipt.rawPayloadRef));
    };
    if (!fact) return dispose("quarantined", "malformed_recording_status");
    const { scope: account, recordingId: sidValue, status } = fact;
    let [binding] = await tx.select().from(adapterBindings).where(and(eq(adapterBindings.driver, driverConfig().id), eq(adapterBindings.providerScope, account),
      eq(adapterBindings.providerId, sidValue), eq(adapterBindings.ourKind, "recording_segment")));
    if (!binding) binding = (await bindVoicemailRecording(tx, raw?.body, fact))!;
    if (!binding) {
      // A lost start response leaves the command uncertain and the SID unbound; the CallSid names the one start that can
      // have produced it.
      const correlated = status === "absent" ? { outcome: "none" as const } : await correlateRecordingStart(tx, account, fact.callId, sidValue);
      if (correlated.outcome === "bound") {
        binding = correlated.binding;
        await d.event("recording.correlated", { commandId: correlated.command.id, segmentId: binding.ourId, recordingId: String(correlated.command.desiredEffect.recordingId),
          by: "call-sid", recordingStatus: status }, { tenantId: correlated.command.tenantId, clientId: correlated.command.clientId, interactionId: correlated.command.interactionId });
      } else {
        // The callback can outrun the start command's REST response, which is
        // where the SID gets bound. Wait out that race; only then quarantine.
        const [fresh] = await tx.execute(sql`SELECT 1 AS ok FROM observation_inbox WHERE id = ${inboxId} AND received_at > clock_timestamp() - interval '30 seconds'`);
        return fresh ? undefined : dispose("quarantined", correlated.outcome === "ambiguous" ? "ambiguous_recording_correlation" : "unattributed_recording_status");
      }
    }
    const [segment] = await tx.select().from(recordingSegments).where(eq(recordingSegments.id, binding.ourId)).for("update");
    const [recording] = await tx.select().from(recordings).where(eq(recordings.id, segment.recordingId)).for("update");
    const [interaction] = await tx.execute<{ tenant_id: string; client_id: string }>(sql`SELECT tenant_id, client_id FROM interactions WHERE id = ${recording.interactionId}`);
    const scope = { tenantId: interaction.tenant_id, clientId: interaction.client_id, interactionId: recording.interactionId };
    const startedAt = fact.startedAt ? new Date(fact.startedAt) : null;
    // Capture began: the start command is settled `accepted` even when its
    // operation already failed on the clock, and its open record is closed.
    if (status !== "absent") for (const cmd of await tx.select({ id: commands.id }).from(commands).where(and(
      inArray(sql`${commands.desiredEffect}->>'kind'`, SEGMENT_KINDS), sql`${commands.desiredEffect}->>'segmentId' = ${segment.id}`)).for("update"))
      await acceptOnEvidence(tx, cmd.id, evidenceEntry("provider-callback", "recording-status", status!, "effect-observed"));
    if (status === "in-progress") {
      if (recording.state === "planned") await tx.update(recordings).set({ state: "capturing" }).where(eq(recordings.id, recording.id));
      if (startedAt && Number.isFinite(startedAt.getTime())) await tx.update(recordingSegments).set({ captureStartedAt: startedAt }).where(eq(recordingSegments.id, segment.id));
      const open = await tx.select().from(operations).innerJoin(commands, eq(commands.operationId, operations.id)).where(and(
        eq(operations.interactionId, recording.interactionId), eq(operations.kind, "start-recording"), inArray(operations.state, ["planned", "in_flight"]),
        sql`${commands.desiredEffect}->>'segmentId' = ${segment.id}`)).for("update");
      for (const { operations: op, commands: cmd } of open) {
        await tx.update(operations).set({ state: "effected", settledAt: sql`clock_timestamp()` }).where(eq(operations.id, op.id));
        await d.event("operation.effected", { operationId: op.id, commandId: cmd.id, evidence: "recording.capturing" }, scope);
      }
      await d.event("recording.capturing", { recordingId: recording.id, segmentId: segment.id }, scope);
    } else if (status === "completed") {
      const seconds = Number(fact.durationSeconds);
      // Telnyx says when capture began and ended, which is its length to the millisecond. `RecordingDuration` is whole
      // seconds, up to about 0.9 s either side, so a full file could read as "too long".
      const spanMs = fact.endedAt && startedAt ? new Date(fact.endedAt).getTime() - startedAt.getTime() : NaN;
      const durationMs = Number.isFinite(spanMs) && spanMs >= 0 ? spanMs : Number.isFinite(seconds) ? seconds * 1000 : null;
      await tx.update(recordings).set({ state: "stopped" }).where(and(eq(recordings.id, recording.id), inArray(recordings.state, ["planned", "capturing", "paused"])));
      await tx.update(recordingSegments).set({ durationMs,
        captureStopBoundary: "call-ended", ...(startedAt && Number.isFinite(startedAt.getTime()) ? { captureStartedAt: startedAt } : {}) })
        .where(eq(recordingSegments.id, segment.id));
      await d.event("recording.completed", { recordingId: recording.id, segmentId: segment.id, providerChannels: fact.channels,
        durationSeconds: Number.isFinite(seconds) ? seconds : null, durationMs }, scope);
    } else {
      await tx.update(recordings).set({ state: "failed" }).where(eq(recordings.id, recording.id));
      await tx.update(recordingSegments).set({ importState: "failed" }).where(eq(recordingSegments.id, segment.id));
      await d.event("recording.absent", { recordingId: recording.id, segmentId: segment.id, errorCode: fact.errorCode }, scope);
    }
    const duration = fact.durationSeconds === null ? null : Number(fact.durationSeconds);
    await onVoicemailRecordingStatus(d, segment.id, status!, Number.isFinite(duration) ? duration : null, scope);
    await dispose("applied", `recording_${status}`);
  });
}

export const FOREIGN_RECORDING_STATUS_TTL_SECONDS = 3600;

export async function applyPendingRecordingStatuses(owner: EngineLease): Promise<void> {
  const rows = await db.select({ id: observationInbox.id, body: rawPayloads.body }).from(observationInbox)
    .innerJoin(rawPayloads, eq(rawPayloads.id, observationInbox.rawPayloadRef)).where(and(eq(observationInbox.state, "pending"),
      eq(observationInbox.eventType, "recording-status"), eq(rawPayloads.driver, driverConfig().id))).orderBy(observationInbox.id).limit(25);
  // One recording's statuses apply in order: a failed one holds back the rest of that recording's, never another's.
  const held = new Set<string>();
  for (const row of rows) {
    let stream: string | null = null;
    try { stream = getDriver().readRecordingStatus(typeof row.body?.bytes === "string" ? Buffer.from(row.body.bytes, "base64").toString("utf8") : "")?.recordingId ?? null; }
    catch { stream = null; }
    if (stream && held.has(stream)) continue;
    if (!(await tickItem(owner, "recording-status", String(row.id), () => applyRecordingStatus(owner, row.id))) && stream) held.add(stream);
  }
  await refuseForeignRecordingStatuses();
}

/**
 * A verified recording status from another driver's route is never read here, and nothing else disposes of it, so
 * past an hour it is refused with the reason on its receipt. The bytes stay as evidence. Bounded to 100 a pass.
 */
async function refuseForeignRecordingStatuses(): Promise<void> {
  const reason = JSON.stringify({ disposition: { state: "refused", reason: "recording_status_not_instance_driver" } });
  await db.execute(sql`WITH due AS (
      SELECT i.id, i.raw_payload_ref FROM observation_inbox i JOIN raw_payloads r ON r.id = i.raw_payload_ref
      WHERE i.state = 'pending' AND i.event_type = 'recording-status' AND r.driver <> ${driverConfig().id}
        AND i.received_at < clock_timestamp() - ${FOREIGN_RECORDING_STATUS_TTL_SECONDS} * interval '1 second'
      ORDER BY i.id LIMIT 100 FOR UPDATE OF i SKIP LOCKED),
    refused AS (UPDATE observation_inbox SET state = 'refused', applied_at = NULL FROM due WHERE observation_inbox.id = due.id RETURNING due.raw_payload_ref)
    UPDATE raw_payloads SET body = body || ${reason}::jsonb FROM refused WHERE raw_payloads.id = refused.raw_payload_ref`);
}
