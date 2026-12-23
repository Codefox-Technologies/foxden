import { createHash } from "node:crypto";
import { and, eq, or, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { admissions, interactions, legs, mediaSessions, resources } from "@/lib/db/schema/engine";
import { commands, commandSubmissions, operations } from "@/lib/db/schema/executor";
import { canonicalResources } from "@/lib/engine/decide";
import { anchoredCustomerSql } from "@/lib/engine/observe";
import { ENGINE_LEASE_MS, lockEngineLease, type EngineLease } from "@/lib/engine/lease";
import { agentSessions } from "@/lib/db/schema/scope";
import { recordings } from "@/lib/db/schema/recordings";
import { monitorSessions, supervisions } from "@/lib/db/schema/supervision";
import { supervisionAvailability } from "@/lib/engine/supervise";
import { canMonitor } from "@/lib/lead/scope";
import { newId } from "@/lib/ids";
import { consults, transferDestinations, transfers } from "@/lib/db/schema/hold-transfer";
import { EXTERNAL_CONCURRENT_LEGS_PER_CLIENT, liveExternalLegsSql, liveOutboundSql } from "@/lib/engine/external-transfer";
import { originationsOf } from "@/lib/outbound/limits";
import { admissionFacts, attemptCampaign, attemptEvidence, attemptLead, attemptList, attemptManual, outboundEnabled, placesOutbound, recordAdmission } from "@/lib/engine/outbound";
import { admitCall, type AdmissionInput, type Purpose } from "@/lib/outbound/admission";
import { outboundAttempts } from "@/lib/db/schema/outbound";
import { driverConfig } from "@/lib/driver/config";
import { voicemailProfile } from "@/lib/engine/voicemail-profile";
import { getDriver } from "@/lib/driver";
import { recordingPauseAvailability } from "@/lib/engine/recording-pause";
import { convertAtSubmission } from "./reservations";
import { EXECUTOR_LEASE_MS, LEASE_BUDGET_SHORT, lockExecutorLease, type ExecutorLease } from "./lease";

/**
 * Pre-send registration and fence are one transaction. The worker's egress gate covers the subsequent handoff to the
 * HTTP relay too. `sendBudgetMs`: the send's worst case; both leases must outlast it.
 */
/**
 * Where the update's response is the only proof of a pause (Twilio), a Resume is not held for good behind an
 * unsettled one: a redundant resume is harmless, an unrecorded call is not.
 */
function resumePastStuckPause() {
  const capability = getDriver().recordingPause;
  if (capability === "unsupported" || capability.proof !== "response") return sql``;
  return sql`AND NOT (desired_effect->>'kind' = 'recording.pause' AND state IN ('uncertain', 'unresolved')
    AND (SELECT min(COALESCE(s.dispatched_at, s.pre_send_at)) FROM command_submissions s WHERE s.command_id = commands.id)
      < clock_timestamp() - ${PAUSE_RESEND_BUDGET_SECONDS} * interval '1 second')`;
}
const PAUSE_RESEND_BUDGET_SECONDS = 20;

/**
 * A lease checked before a wait is no authority to send after it, so both are read again here with the send's own
 * worst case left on each. Every submission takes it.
 */
export async function sendLeases(tx: Tx, engine: EngineLease, executor: ExecutorLease, sendBudgetMs: number): Promise<void> {
  await lockEngineLease(tx, engine);
  await lockExecutorLease(tx, executor);
  if (sendBudgetMs > 0) {
    const covered = await tx.execute(sql`SELECT 1 FROM engine_leases e, executor_leases x
      WHERE e.epoch = ${engine.leaderEpoch} AND x.epoch = ${executor.executorEpoch}
        AND e.heartbeat_at + ${ENGINE_LEASE_MS} * interval '1 millisecond' > clock_timestamp() + ${sendBudgetMs} * interval '1 millisecond'
        AND x.heartbeat_at + ${EXECUTOR_LEASE_MS} * interval '1 millisecond' > clock_timestamp() + ${sendBudgetMs} * interval '1 millisecond'`);
    if (!covered.length) throw new Error(LEASE_BUDGET_SHORT);
  }
}

export async function prepareSubmission(engine: EngineLease, executor: ExecutorLease, commandId: string, fingerprint: string, sendBudgetMs = 0) {
  return db.transaction(async tx => {
    await lockEngineLease(tx, engine);
    await lockExecutorLease(tx, executor);
    const [command] = await tx.select().from(commands).where(eq(commands.id, commandId)).for("update");
    if (!command || command.state !== "pending") throw new Error("command_not_dispatchable");
    if (command.leaderEpoch !== engine.leaderEpoch) throw new Error("stale_leader_epoch");
    const previous = await tx.select().from(commandSubmissions).where(eq(commandSubmissions.commandId, commandId)).limit(1);
    if (previous.length) throw new Error("submission_replay_refused");
    const expected = canonicalResources(command.resourceExpectations);
    const locked = new Map<string, typeof resources.$inferSelect>();
    for (const r of expected) {
      const [resource] = await tx.select().from(resources).where(eq(resources.id, r.resourceId)).for("update");
      if (resource) locked.set(resource.id, resource);
    }
    // Acquire the entire conflict set before validating any member.
    for (const r of expected) {
      const resource = locked.get(r.resourceId);
      if (!resource || resource.barrierSeq !== r.barrierSeq || resource.kind !== r.kind ||
          (command.fenceClass === "strict-revision" && resource.currentRevision !== r.revisionAtCommit)) throw new Error("resource_fence_refused");
    }
    const [interaction] = await tx.select().from(interactions).where(eq(interactions.id, command.interactionId!)).for("update");
    if (!interaction || interaction.tenantId !== command.tenantId || interaction.clientId !== command.clientId) throw new Error("scope_violation");
    const effect = command.desiredEffect;
    // These inbound intents use no reservations, capabilities or dependencies. Future intents must implement those
    // fences, not inherit a silent pass.
    const [leg] = await tx.select().from(legs).where(eq(legs.id, String(effect.legId))).for("update");
    const agentJoin = effect.kind === "member.join" && leg?.role === "agent";
    // Reservations are an origination's: declared by every origination, by nothing else.
    if ((command.agentSessionGeneration !== null) !== agentJoin || command.campaignEpoch !== null || command.claimId !== null ||
        (command.reservationRefs.length > 0 && effect.kind !== "participant.originate") || command.capabilityRefs.length || command.dependsOn.length)
      throw new Error("unsupported_command_authority");
    // Cleanup may end any leg of the interaction; a join is a customer's, an agent's or a lead's supervisor leg.
    if (!leg || leg.interactionId !== interaction.id || leg.tenantId !== interaction.tenantId ||
        (effect.kind === "member.join" && leg.role !== "customer" && leg.role !== "agent" && leg.role !== "supervisor")) throw new Error("scope_violation");
    // A command cannot smuggle an unrelated resource into its conflict set.
    for (const r of expected) {
      if (r.kind === "interaction" && r.resourceId === interaction.id) continue;
      if (r.kind === "leg" && r.resourceId === leg.id) continue;
      // A recording pause or resume acts on the recording's own resource: this call's recording, and only it.
      if (r.kind === "recording" && (effect.kind === "recording.pause" || effect.kind === "recording.resume") && r.resourceId === String(effect.recordingId)) {
        const [rec] = await tx.select({ interactionId: recordings.interactionId }).from(recordings).where(eq(recordings.id, r.resourceId));
        if (rec?.interactionId === interaction.id) continue;
      }
      if (r.kind === "media_session") {
        const [session] = await tx.select().from(mediaSessions).where(eq(mediaSessions.id, r.resourceId)).for("update");
        if (session?.interactionId === interaction.id) continue;
      }
      throw new Error("scope_violation");
    }
    if (effect.kind === "member.join") {
      const [session] = await tx.select().from(mediaSessions).where(eq(mediaSessions.id, String(effect.mediaSessionId))).for("update");
      const [admission] = await tx.select().from(admissions).where(eq(admissions.id, String(effect.admissionId))).for("update");
      if (interaction.state !== "live" || interaction.routingGeneration !== command.routingGeneration ||
          session?.state !== "open" || session.interactionId !== interaction.id ||
          admission?.state !== "admitted" || admission.operationId !== command.operationId || admission.legId !== leg.id ||
          admission.mediaSessionId !== session.id || admission.routingGeneration !== command.routingGeneration) throw new Error("admission_fence_refused");
      if (agentJoin) {
        const [agent] = leg.agentSessionId ? await tx.select().from(agentSessions).where(eq(agentSessions.id, leg.agentSessionId)).for("share") : [];
        if (!agent || agent.state !== "active" || agent.tenantId !== interaction.tenantId || agent.generation !== command.agentSessionGeneration ||
            leg.agentSessionGeneration !== command.agentSessionGeneration || admission.agentSessionGeneration !== command.agentSessionGeneration ||
            admission.role !== "agent") throw new Error("agent_session_fence_refused");
      }
      // The lead must still be allowed to monitor this call, and the line still able to listen.
      if (leg.role === "supervisor") await supervisorFence(tx, { legId: leg.id, interaction, admission, supervisionId: String(effect.supervisionId),
        generation: Number(effect.monitorSessionGeneration) });
    } else if (effect.kind === "member.hold") {
      // Only the admitted customer of a live, open room is ever held.
      const [session] = await tx.select().from(mediaSessions).where(eq(mediaSessions.id, String(effect.mediaSessionId))).for("update");
      const admitted = await tx.select().from(admissions).where(and(eq(admissions.legId, leg.id), eq(admissions.mediaSessionId, String(effect.mediaSessionId)),
        eq(admissions.state, "admitted"), eq(admissions.role, "customer"))).limit(1);
      if (interaction.state !== "live" || leg.role !== "customer" || session?.state !== "open" || session.interactionId !== interaction.id ||
          !admitted.length || typeof effect.hold !== "boolean") throw new Error("hold_fence_refused");
    } else if (effect.kind === "member.set" && effect.ending === true) {
      // The mute an ended supervision sends before (or beside) its terminate: only `Muted=true, Coaching=false`, the safe
      // direction, on the ended supervision's own supervisor leg while it is still in the room.
      const [session] = await tx.select().from(mediaSessions).where(eq(mediaSessions.id, String(effect.mediaSessionId))).for("update");
      const [sup] = await tx.select().from(supervisions).where(eq(supervisions.id, String(effect.supervisionId))).for("update");
      if (interaction.state !== "live" || leg.role !== "supervisor" || leg.state === "ended" || session?.state !== "open" || session.interactionId !== interaction.id ||
          !sup?.endedAt || sup.legId !== leg.id || effect.mode !== "listen" || effect.muted !== true || effect.coaching !== false)
        throw new Error("member_set_fence_refused");
    } else if (effect.kind === "member.set") {
      // Only an admitted supervisor leg of an open supervision, in the live call's open room; the mode its supervision asks
      // (a superseded one never goes); a whisper or barge only where the line can (back to listen always may); a whisper's
      // agent still on the call. A refusal sends nothing: the lead stays as she was.
      const [session] = await tx.select().from(mediaSessions).where(eq(mediaSessions.id, String(effect.mediaSessionId))).for("update");
      const [admission] = await tx.select().from(admissions).where(and(eq(admissions.legId, leg.id), eq(admissions.role, "supervisor"),
        eq(admissions.state, "admitted"))).for("update");
      const [sup] = await tx.select().from(supervisions).where(eq(supervisions.id, String(effect.supervisionId))).for("update");
      const mode = String(effect.mode);
      const coach = typeof effect.coachLegId === "string" ? await tx.execute(sql`SELECT 1 FROM admissions a JOIN legs l ON l.id = a.leg_id
        WHERE a.leg_id = ${effect.coachLegId} AND a.interaction_id = ${interaction.id} AND a.role = 'agent' AND a.state = 'admitted' AND l.state <> 'ended'`) : [];
      if (interaction.state !== "live" || leg.role !== "supervisor" || session?.state !== "open" || session.interactionId !== interaction.id || !admission ||
          admission.mediaSessionId !== session.id || !sup || sup.endedAt || sup.legId !== leg.id || sup.modeCommandId !== commandId || sup.mode !== mode ||
          (mode !== "listen" && supervisionAvailability(mode as "whisper" | "barge") !== "yes") ||
          effect.muted !== (mode === "listen") || effect.coaching !== (mode === "whisper") || (mode === "whisper" && !coach.length))
        throw new Error("member_set_fence_refused");
    } else if (effect.kind === "recording.start") {
      const [recording] = await tx.select().from(recordings).where(eq(recordings.id, String(effect.recordingId))).for("update");
      if (interaction.state !== "live" || leg.role !== "customer" || recording?.interactionId !== interaction.id ||
          recording.state !== "planned" || effect.channels !== 2) throw new Error("recording_fence_refused");
    } else if (effect.kind === "recording.pause" || effect.kind === "recording.resume") {
      // Only the live call's own customer-leg recording, still running (capturing or paused), on a driver that can pause
      // one. A refusal sends nothing: a pause then never verifies (fail closed), a resume leaves it paused.
      const [recording] = await tx.select().from(recordings).where(eq(recordings.id, String(effect.recordingId))).for("update");
      if (interaction.state !== "live" || leg.role !== "customer" || recording?.interactionId !== interaction.id ||
          !["capturing", "paused"].includes(recording.state) || getDriver().recordingPause === "unsupported" ||
          command.resourceId !== recording.id) throw new Error("recording_pause_fence_refused");
      // A pause the line cannot prove is never sent (a pause decided under the test seam, after a restart without it). A
      // Resume always may go: it only ends a pause.
      if (effect.kind === "recording.pause" && recordingPauseAvailability() !== "yes") throw new Error("recording_pause_fence_refused:unproven");
    } else if (effect.kind === "leg.terminate-obsolete") {
      // Destructive cleanup does not require an active agent session, but must not terminate a leg that has gained current
      // admission, nor the live call's anchored customer, whose admission survives routing generations.
      const current = await tx.select().from(admissions).where(and(eq(admissions.legId, leg.id), eq(admissions.state, "admitted"),
        or(eq(admissions.routingGeneration, interaction.routingGeneration),
          interaction.state === "live" ? anchoredCustomerSql : sql`false`))).limit(1);
      if (current.length) throw new Error("cleanup_leg_is_current");
    } else if (effect.kind === "participant.originate" && effect.purpose === "outbound-customer") {
      // The lawful-call admission runs a third time here, under lock: the decision's view is not authority to dial. The
      // refusal's evaluation travels on the error so the engine can record it, as this transaction rolls back.
      const refuse = (rule: string, extra?: object): never => { throw Object.assign(new Error(`origination_fence_refused:${rule}`), extra ?? {}); };
      if (!placesOutbound()) refuse("driver");
      // An instance switched to `CAPE_OUTBOUND` unset after the decision places nothing.
      if (!outboundEnabled()) refuse("outbound-off");
      if (command.effectClass !== "generative-chargeable" || !command.attemptId || effect.attemptId !== command.attemptId) refuse("effect-class");
      const [session] = await tx.select().from(mediaSessions).where(eq(mediaSessions.id, String(effect.mediaSessionId))).for("update");
      const [admission] = await tx.select().from(admissions).where(eq(admissions.id, String(effect.admissionId))).for("update");
      const [attempt] = await tx.select().from(outboundAttempts).where(eq(outboundAttempts.id, command.attemptId!)).for("update");
      if (interaction.state !== "live" || interaction.direction !== "outbound" || interaction.routingGeneration !== command.routingGeneration) refuse("interaction");
      if (leg.role !== "customer" || leg.state !== "pending" || leg.attemptId !== command.attemptId) refuse("leg");
      if (session?.state !== "open" || session.interactionId !== interaction.id || session.kind !== "outbound-prejoin") refuse("room");
      if (admission?.state !== "admitted" || admission.role !== "customer" || admission.legId !== leg.id || admission.operationId !== command.operationId ||
          admission.mediaSessionId !== session!.id || admission.routingGeneration !== command.routingGeneration) refuse("admission");
      if (!attempt || attempt.placement !== "pending" || attempt.endedAt || attempt.legId !== leg.id || attempt.interactionId !== interaction.id ||
          attempt.toE164 !== effect.to || attempt.fromNumberId !== effect.fromNumberId) refuse("attempt");
      if (Number(effect.ringTimeoutSeconds) !== attempt!.ringSeconds || attempt!.ringSeconds < 15 || attempt!.ringSeconds > 40) refuse("ring-time");
      const [line] = await tx.execute(sql`SELECT 1 FROM numbers WHERE id = ${attempt!.fromNumberId} AND e164 = ${String(effect.from)}
        AND client_id = ${interaction.clientId} AND driver = ${driverConfig().id}`);
      if (!line) refuse("caller-id");
      // The agent is still in their room, confirmed: the agent always joins first.
      const [agent] = await tx.execute(sql`SELECT 1 FROM admissions a JOIN operations o ON o.id = a.operation_id
        WHERE a.media_session_id = ${session!.id} AND a.role = 'agent' AND a.state = 'admitted' AND o.state = 'effected' LIMIT 1`);
      if (!agent) refuse("agent");
      const fence = await fenceAdmission(tx, attempt!);
      if (fence.verdict.verdict === "refused") refuse(`admission:${fence.verdict.reasons.join(",")}`, { admission: fence });
      await recordAdmission(tx, fence.input, fence.verdict, { interactionId: interaction.id, attemptId: attempt!.id });
    } else if (effect.kind === "participant.originate") {
      // The decision's view is not authority to dial: everything it rested on is re-read under lock.
      const refuse = (rule: string) => { throw new Error(`origination_fence_refused:${rule}`); };
      const consultDial = effect.purpose === "external-consult";
      const [session] = await tx.select().from(mediaSessions).where(eq(mediaSessions.id, String(effect.mediaSessionId))).for("update");
      const [admission] = await tx.select().from(admissions).where(eq(admissions.id, String(effect.admissionId))).for("update");
      const [transfer] = consultDial ? [] : await tx.select().from(transfers).where(eq(transfers.id, String(effect.transferId))).for("update");
      const [consult] = consultDial ? await tx.select().from(consults).where(eq(consults.id, String(effect.consultId))).for("update") : [];
      const [destination] = await tx.select().from(transferDestinations).where(eq(transferDestinations.id, String(effect.destinationId))).for("share");
      if (command.effectClass !== "generative-chargeable" || (effect.purpose !== "external-transfer" && !consultDial)) refuse("effect-class");
      if (interaction.state !== "live" || interaction.routingGeneration !== command.routingGeneration) refuse("interaction");
      if (leg.role !== "external" || leg.state !== "pending") refuse("leg");
      if (session?.state !== "open" || session.interactionId !== interaction.id || session.kind !== "main-customer") refuse("room");
      if (admission?.state !== "admitted" || admission.role !== "external" || admission.legId !== leg.id || admission.operationId !== command.operationId ||
          admission.mediaSessionId !== session!.id || admission.routingGeneration !== command.routingGeneration) refuse("admission");
      if (consultDial) {
        if (consult?.state !== "offered" || consult.targetKind !== "external" || consult.targetLegId !== leg.id || consult.interactionId !== interaction.id ||
            consult.destinationId !== effect.destinationId || consult.originateCommandId !== command.id) refuse("consult");
      } else if (transfer?.state !== "offered" || transfer.externalLegId !== leg.id || transfer.interactionId !== interaction.id ||
          transfer.maxSeconds !== effect.maxSeconds || transfer.destinationId !== effect.destinationId) refuse("transfer");
      if (!destination || destination.archivedAt || destination.clientId !== interaction.clientId || destination.e164 !== effect.to ||
          command.policyRef !== destination.id) refuse("destination");
      const [caller] = await tx.execute(sql`SELECT 1 FROM numbers WHERE e164 = ${String(effect.from)} AND client_id = ${interaction.clientId}`);
      if (!caller) refuse("caller-id");
      // Outbound legs share the provider profile's concurrency with external ones.
      const [live] = await tx.execute<{ n: number }>(sql`SELECT ${liveExternalLegsSql(interaction.clientId)} + ${liveOutboundSql(interaction.clientId)} AS n`);
      // The client's limit: one more than its live calls, never fewer than 3.
      if (live.n > Math.max(EXTERNAL_CONCURRENT_LEGS_PER_CLIENT, await originationsOf(tx, interaction.clientId))) refuse("concurrency");
    } else if (effect.kind === "menu.answer") {
      if (interaction.state !== "live" || leg.role !== "customer" || leg.state === "ended") throw new Error("menu_fence_refused");
    } else if (effect.kind === "voicemail.answer" || effect.kind === "call.redirect") {
      const [recording] = await tx.select().from(recordings).where(eq(recordings.id, String(effect.recordingId))).for("update");
      if (interaction.state !== "live" || leg.role !== "customer" || leg.state === "ended" || recording?.interactionId !== interaction.id ||
          recording.state !== "planned" || recording.profileId !== voicemailProfile()) throw new Error("voicemail_fence_refused");
      if (effect.kind === "call.redirect") {
        // Only the visit's own timed-out redirect, never over a caller an agent reached. An interaction may have had several
        // visits.
        const [visit] = await tx.execute<{ ok: boolean; created_at: string }>(sql`SELECT (state = 'left' AND exit_reason = 'timed-out') AS ok, created_at::text
          FROM queue_visits WHERE interaction_id = ${interaction.id} AND redirect_command_id = ${commandId} FOR UPDATE`);
        // Reached during THAT visit: an agent who answered before a transfer back to the queue does not count.
        const reached = visit ? await tx.execute(sql`SELECT 1 FROM admissions a JOIN operations o ON o.id = a.operation_id JOIN legs l ON l.id = a.leg_id
          WHERE a.interaction_id = ${interaction.id} AND a.role = 'agent' AND o.state = 'effected'
            AND l.started_at >= ${visit.created_at}::timestamptz LIMIT 1`) : [];
        if (!visit?.ok || reached.length) throw new Error("redirect_fence_refused");
      }
    } else throw new Error("unsupported_command");
    const ready = await tx.execute(sql`SELECT 1 FROM commands WHERE id = ${commandId} AND deadline > clock_timestamp()`);
    if (!ready.length) throw new Error("dispatch_deadline_expired");
    // A hold whose effect was never proven must not fence out forever what comes after it on the caller's leg. The
    // max-wait redirect makes it moot, and on a read-after-write driver a later hold or unhold wins over one already
    // SENT. A re-sent redirect is not fenced out by the uncertain one it re-sends.
    const resent = effect.kind === "call.redirect" && typeof effect.resendOf === "string" ? sql`AND id <> ${effect.resendOf}` : sql``;
    // Nor by the caller's own join already SENT on this leg (uncertain: its single callback was lost). That join is moot
    // once the redirect takes them out of the room, exactly as a hold is; fencing on it stranded them.
    const ownJoin = effect.kind === "call.redirect"
      ? sql`AND NOT (desired_effect->>'kind' = 'member.join' AND desired_effect->>'legId' = ${String(effect.legId)} AND state <> 'pending')` : sql``;
    // A join already SENT for another leg whose admission has since been withdrawn orders nothing here: fencing on it
    // would refuse the sender's return join to the caller she had just transferred.
    const withdrawnJoins = sql`AND NOT (desired_effect->>'kind' = 'member.join' AND state <> 'pending'
      AND desired_effect->>'legId' <> ${String(effect.legId)}
      AND NOT EXISTS (SELECT 1 FROM admissions a WHERE a.id = commands.desired_effect->>'admissionId' AND a.state = 'admitted'))`;
    // A pause after a pause already SENT needs no ordering: both ask the one state, and a late one only pauses. A Resume
    // is ordered behind every pause, never behind an earlier Resume already sent, so a stuck one can be asked again.
    const holdsMoot = effect.kind === "call.redirect" ? sql`AND desired_effect->>'kind' <> 'member.hold' ${resent} ${ownJoin}`
      : effect.kind === "member.hold" && getDriver().holdEvidence === "read-after-write"
        ? sql`AND NOT (desired_effect->>'kind' = 'member.hold' AND state <> 'pending')`
        : effect.kind === "member.join" ? withdrawnJoins
        : effect.kind === "recording.pause" ? sql`AND NOT (desired_effect->>'kind' = 'recording.pause' AND state <> 'pending')`
        : effect.kind === "recording.resume" ? sql`AND NOT (desired_effect->>'kind' = 'recording.resume' AND state <> 'pending') ${resumePastStuckPause()}`
        // A whisper or barge waits behind every earlier mode change of the leg, or a late one would land after it and
        // be what the lead really is. Only back to listen goes past them.
        : effect.kind === "member.set" ? sql`AND NOT (desired_effect->>'kind' = 'leg.terminate-obsolete' AND state <> 'pending')
            ${effect.mode === "listen" ? sql`AND NOT (desired_effect->>'kind' = 'member.set' AND desired_effect->>'mode' = 'listen' AND state <> 'pending')` : sql``}`
        // A terminate is never held behind a mode change or a terminate already SENT: an uncertain mute or an uncertain
        // terminate must not keep a lead in the room; it may be sent again. A still-pending mute goes first, but holds the
        // terminate back for at most 5 s: a mute that can't be sent never keeps her there.
        : effect.kind === "leg.terminate-obsolete" ? sql`AND NOT (desired_effect->>'kind' IN ('member.set', 'leg.terminate-obsolete') AND state <> 'pending')
            AND NOT (desired_effect->>'kind' = 'member.set' AND created_at + interval '5 seconds' <= clock_timestamp())` : sql``;
    // A leg end also waits, at most 5 s, behind a lead's still PENDING un-coaching from that leg: Twilio ends a coach's
    // call when its coachee's ends. Any other pending mode change holds no leg end back.
    if (effect.kind === "leg.terminate-obsolete" && command.interactionId) {
      const [coaching] = await tx.execute(sql`SELECT 1 FROM commands c JOIN supervisions sv ON sv.id = c.desired_effect->>'supervisionId' AND sv.ended_at IS NULL
        WHERE c.interaction_id = ${command.interactionId} AND c.id <> ${commandId}
        AND c.desired_effect->>'kind' = 'member.set' AND c.state = 'pending' AND c.desired_effect->>'uncoaches' = ${String(effect.legId)}
        AND c.decision_seq <= ${command.decisionSeq} AND c.created_at + interval '5 seconds' > clock_timestamp() LIMIT 1`);
      if (coaching) throw new Error("resource_execution_uncertain");
    }
    const earlier = await tx.execute<{ priority: string }>(sql`SELECT priority FROM commands WHERE id <> ${commandId}
      AND affected_resources && ARRAY[${sql.join(command.affectedResources.map(id => sql`${id}`), sql`, `)}]::text[]
      AND (decision_seq, decision_ordinal) < (${command.decisionSeq}, ${command.decisionOrdinal})
      AND state IN ('pending', 'submitted', 'uncertain', 'unresolved') ${holdsMoot}`);
    const preemptive = command.priority === "preemptive" && command.effectClass === "convergent";
    if (earlier.some(c => !preemptive || c.priority === "preemptive")) throw new Error("resource_execution_uncertain");
    // Domain/resource locks can wait. A lease checked before those waits is not authority to send afterwards; use fresh
    // wall time here.
    await sendLeases(tx, engine, executor, sendBudgetMs);
    // Every reservation the origination declares is still held or committed, the profile's rate window has a token, and
    // the held ones are committed in THIS transaction, with the `submitted` mark.
    if (effect.kind === "participant.originate") await convertAtSubmission(tx, command);
    const submissionId = newId("sub");
    await tx.insert(commandSubmissions).values({ id: submissionId, commandId, executorEpoch: executor.executorEpoch,
      requestFingerprint: createHash("sha256").update(fingerprint).digest("hex"), preSentAt: sql`clock_timestamp()`, knowledgeState: "execution-unknown" });
    await tx.update(commands).set({ state: "submitted", executorEpoch: executor.executorEpoch }).where(eq(commands.id, commandId));
    await tx.update(operations).set({ state: "in_flight" }).where(and(eq(operations.id, command.operationId), eq(operations.state, "planned")));
    return { submissionId, deadline: command.deadline.toISOString() };
  });
}

/** A supervisor join's own authorities, re-read under the fence's locks (the join decision's view is not enough). */
async function supervisorFence(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], args: { legId: string; interaction: typeof interactions.$inferSelect;
  admission: typeof admissions.$inferSelect; supervisionId: string; generation: number }): Promise<void> {
  const [sup] = await tx.select().from(supervisions).where(eq(supervisions.id, args.supervisionId)).for("update");
  const [monitor] = sup ? await tx.select().from(monitorSessions).where(eq(monitorSessions.id, sup.monitorSessionId)).for("share") : [];
  const check = sup ? await canMonitor(tx, sup.leadUserId, args.interaction, sup.monitorSessionId) : null;
  if (!sup || sup.endedAt || sup.legId !== args.legId || args.admission.role !== "supervisor" || !monitor || monitor.state !== "active" ||
      monitor.generation !== args.generation || sup.monitorSessionGeneration !== args.generation || !check?.ok || supervisionAvailability("listen") !== "yes")
    throw new Error("supervisor_fence_refused");
}

/**
 * Called by the relay only AFTER Next's response-close hook. This is evidence of a possible delivery, never proof
 * Twilio executed the document. A missing marker after a crash proves nothing; we never reopen the submission.
 */
export async function markPossiblyDelivered(submissionId: string): Promise<void> {
  const rows = await db.update(commandSubmissions).set({ dispatchedAt: sql`COALESCE(dispatched_at, clock_timestamp())` })
    .where(eq(commandSubmissions.id, submissionId)).returning({ id: commandSubmissions.id });
  if (!rows.length) throw new Error("submission_not_found");
}

async function fenceAdmission(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], attempt: typeof outboundAttempts.$inferSelect) {
  const evidence = await attemptEvidence(tx, attempt);
  // A campaign call's campaign (the attempt's own) and lead: its state, caps and next-eligible time, read again here.
  const campaign = attemptCampaign(attempt);
  const { at, facts } = await admissionFacts(tx, { tenantId: attempt.tenantId, clientId: attempt.clientId, to: attempt.toE164,
    fromNumberId: attempt.fromNumberId, exceptAttemptId: attempt.id, agentSessionId: attempt.agentSessionId, evidence, campaign, leadId: attemptLead(attempt) });
  const list = await attemptList(tx, attempt);
  const input: AdmissionInput = { phase: "fence", at, tenantId: attempt.tenantId, clientId: attempt.clientId, purpose: attempt.purpose as Purpose,
    to: attempt.toE164, fromNumberId: attempt.fromNumberId, evidence, manual: attemptManual(attempt), ...(list ? { list } : {}), ...(campaign ? { campaign } : {}) };
  return { input, verdict: admitCall(input, facts) };
}
