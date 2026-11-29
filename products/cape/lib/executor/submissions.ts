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
import { admissionFacts, attemptCampaign, attemptEvidence, attemptLead, attemptList, outboundEnabled, placesOutbound, recordAdmission } from "@/lib/engine/outbound";
import { admitCall, type AdmissionInput, type Purpose } from "@/lib/outbound/admission";
import { outboundAttempts } from "@/lib/db/schema/outbound";
import { driverConfig } from "@/lib/driver/config";
import { voicemailProfile } from "@/lib/engine/voicemail-profile";
import { getDriver } from "@/lib/driver";
import { recordingPauseAvailability } from "@/lib/engine/recording-pause";
import { convertAtSubmission } from "./reservations";
import { EXECUTOR_LEASE_MS, LEASE_BUDGET_SHORT, lockExecutorLease, type ExecutorLease } from "./lease";

/** FX-16 / REV-2: pre-send registration and fence are one transaction. The
 * worker's egress gate covers the subsequent handoff to the HTTP relay too.
 * `sendBudgetMs` (review E7 C4): the send's worst case; both leases must outlast it. */
/**
 * tw-parity REVIEW-2 IB backstop: on a driver whose only proof of a pause is the update's response (Twilio), a Resume is
 * not held behind a pause still unsettled `PAUSE_RESEND_BUDGET_SECONDS` after it was sent — by then RN-8's first re-send
 * (10 s) has had its answer, and her Resume (30 s) has not lapsed. A redundant resume is harmless; an unrecorded call
 * is not. Telnyx keeps the full order (its list read can still prove the pause).
 */
function resumePastStuckPause() {
  const capability = getDriver().recordingPause;
  if (capability === "unsupported" || capability.proof !== "response") return sql``;
  return sql`AND NOT (desired_effect->>'kind' = 'recording.pause' AND state IN ('uncertain', 'unresolved')
    AND (SELECT min(COALESCE(s.dispatched_at, s.pre_send_at)) FROM command_submissions s WHERE s.command_id = commands.id)
      < clock_timestamp() - ${PAUSE_RESEND_BUDGET_SECONDS} * interval '1 second')`;
}
/** See `resumePastStuckPause`. */
export const PAUSE_RESEND_BUDGET_SECONDS = 20;

/**
 * FX-1 and review E7 C4, the leases a send needs: both locked and current now (fresh wall time — a lease checked before
 * a wait is no authority to send after it), with at least the send's own worst case left on each. Every submission
 * takes it; so does RN-8's one re-send (tw-parity REVIEW-2 m1, `lib/executor/reconcile.ts`).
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
    // FX-16: acquire the entire conflict set before validating any member.
    for (const r of expected) {
      const resource = locked.get(r.resourceId);
      if (!resource || resource.barrierSeq !== r.barrierSeq || resource.kind !== r.kind ||
          (command.fenceClass === "strict-revision" && resource.currentRevision !== r.revisionAtCommit)) throw new Error("resource_fence_refused");
    }
    const [interaction] = await tx.select().from(interactions).where(eq(interactions.id, command.interactionId!)).for("update");
    if (!interaction || interaction.tenantId !== command.tenantId || interaction.clientId !== command.clientId) throw new Error("scope_violation");
    const effect = command.desiredEffect;
    // These two inbound intents use no agent/campaign authority, reservations,
    // capabilities or dependencies. Future intents must implement those fences,
    // not inherit a silent pass through this narrowly scoped executor.
    // The one authority beyond those: an agent join carries its agent
    // session generation, fenced against the live session below (SP-3).
    const [leg] = await tx.select().from(legs).where(eq(legs.id, String(effect.legId))).for("update");
    const agentJoin = effect.kind === "member.join" && leg?.role === "agent";
    // Plan 03 P4: reservations are an origination's (RSV-13) — declared by every origination, by nothing else.
    if ((command.agentSessionGeneration !== null) !== agentJoin || command.campaignEpoch !== null || command.claimId !== null ||
        (command.reservationRefs.length > 0 && effect.kind !== "participant.originate") || command.capabilityRefs.length || command.dependsOn.length)
      throw new Error("unsupported_command_authority");
    // Cleanup may end any leg of the interaction; a join is a customer's, an agent's or (stage 5e) a lead's supervisor leg.
    if (!leg || leg.interactionId !== interaction.id || leg.tenantId !== interaction.tenantId ||
        (effect.kind === "member.join" && leg.role !== "customer" && leg.role !== "agent" && leg.role !== "supervisor")) throw new Error("scope_violation");
    // A command cannot smuggle an unrelated resource into its conflict set.
    for (const r of expected) {
      if (r.kind === "interaction" && r.resourceId === interaction.id) continue;
      if (r.kind === "leg" && r.resourceId === leg.id) continue;
      // Stage 5d: a recording pause or resume acts on the recording's own resource — this call's recording, and only it.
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
      // Stage 5e: a lead's join — her monitor session at the generation the plan named, the supervision open for this
      // leg, the lead still allowed to monitor this call (`canMonitor`, CV-3) and the line still able to listen.
      if (leg.role === "supervisor") await supervisorFence(tx, { legId: leg.id, interaction, admission, supervisionId: String(effect.supervisionId),
        generation: Number(effect.monitorSessionGeneration) });
    } else if (effect.kind === "member.hold") {
      // SP-4: only the admitted customer of a live, open room is ever held.
      const [session] = await tx.select().from(mediaSessions).where(eq(mediaSessions.id, String(effect.mediaSessionId))).for("update");
      const admitted = await tx.select().from(admissions).where(and(eq(admissions.legId, leg.id), eq(admissions.mediaSessionId, String(effect.mediaSessionId)),
        eq(admissions.state, "admitted"), eq(admissions.role, "customer"))).limit(1);
      if (interaction.state !== "live" || leg.role !== "customer" || session?.state !== "open" || session.interactionId !== interaction.id ||
          !admitted.length || typeof effect.hold !== "boolean") throw new Error("hold_fence_refused");
    } else if (effect.kind === "member.set" && effect.ending === true) {
      // 5e review I1: the mute an ended supervision sends before (or beside) its terminate — only `Muted=true,
      // Coaching=false`, the safe direction, on the ended supervision's own supervisor leg while it is still in the room.
      const [session] = await tx.select().from(mediaSessions).where(eq(mediaSessions.id, String(effect.mediaSessionId))).for("update");
      const [sup] = await tx.select().from(supervisions).where(eq(supervisions.id, String(effect.supervisionId))).for("update");
      if (interaction.state !== "live" || leg.role !== "supervisor" || leg.state === "ended" || session?.state !== "open" || session.interactionId !== interaction.id ||
          !sup?.endedAt || sup.legId !== leg.id || effect.mode !== "listen" || effect.muted !== true || effect.coaching !== false)
        throw new Error("member_set_fence_refused");
    } else if (effect.kind === "member.set") {
      // Stage 5e: only an admitted supervisor leg of an open supervision, in the live call's open room; the mode its
      // supervision asks (a superseded one never goes); a whisper or barge only where the line can (back to listen
      // always may); a whisper's agent still on the call. A refusal sends nothing: the lead stays as she was.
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
      // RP-5: one start, for a planned recording of the live customer's own leg.
      const [recording] = await tx.select().from(recordings).where(eq(recordings.id, String(effect.recordingId))).for("update");
      if (interaction.state !== "live" || leg.role !== "customer" || recording?.interactionId !== interaction.id ||
          recording.state !== "planned" || effect.channels !== 2) throw new Error("recording_fence_refused");
    } else if (effect.kind === "recording.pause" || effect.kind === "recording.resume") {
      // Stage 5d: only the live call's own customer-leg recording, still running (capturing or paused), on a driver
      // that can pause one. A refusal sends nothing: a pause then never verifies (fail closed), a resume leaves it paused.
      const [recording] = await tx.select().from(recordings).where(eq(recordings.id, String(effect.recordingId))).for("update");
      if (interaction.state !== "live" || leg.role !== "customer" || recording?.interactionId !== interaction.id ||
          !["capturing", "paused"].includes(recording.state) || getDriver().recordingPause === "unsupported" ||
          command.resourceId !== recording.id) throw new Error("recording_pause_fence_refused");
      // Review M1: a pause the line cannot prove is never sent (a pause decided under the test seam, after a restart
      // without it). A Resume always may go: it only ends a pause.
      if (effect.kind === "recording.pause" && recordingPauseAvailability() !== "yes") throw new Error("recording_pause_fence_refused:unproven");
    } else if (effect.kind === "leg.terminate-obsolete") {
      // FX-20: destructive cleanup does not require an active agent session.
      // It still must not terminate a leg that has gained current admission,
      // nor the live call's anchored customer, whose admission survives agent
      // routing generations (DI A1): only withdrawing it (hang-up) ends them.
      const current = await tx.select().from(admissions).where(and(eq(admissions.legId, leg.id), eq(admissions.state, "admitted"),
        or(eq(admissions.routingGeneration, interaction.routingGeneration),
          interaction.state === "live" ? anchoredCustomerSql : sql`false`))).limit(1);
      if (current.length) throw new Error("cleanup_leg_is_current");
    } else if (effect.kind === "participant.originate" && effect.purpose === "outbound-customer") {
      // Plan 03 P1 §3.3: an outbound call's customer. The lawful-call admission runs a third time, here, under
      // lock — the decision's view (and the join's) is not authority to dial — and the room, the attempt, the
      // caller ID and the agent still waiting in the room are re-read. A refusal sends nothing: never-executed,
      // not counted; its evaluation travels on the error so the engine can record it (this transaction rolls back).
      const refuse = (rule: string, extra?: object): never => { throw Object.assign(new Error(`origination_fence_refused:${rule}`), extra ?? {}); };
      if (!placesOutbound()) refuse("driver");
      // Review 3a M2: an instance switched to `CAPE_OUTBOUND` unset after the decision places nothing.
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
      // Plan 03 P7 (`01` §2.5): the ring time sent is the attempt's own, never under 15 s or over 40 s.
      if (Number(effect.ringTimeoutSeconds) !== attempt!.ringSeconds || attempt!.ringSeconds < 15 || attempt!.ringSeconds > 40) refuse("ring-time");
      const [line] = await tx.execute(sql`SELECT 1 FROM numbers WHERE id = ${attempt!.fromNumberId} AND e164 = ${String(effect.from)}
        AND client_id = ${interaction.clientId} AND driver = ${driverConfig().id}`);
      if (!line) refuse("caller-id");
      // The agent is still in her room, confirmed (§3.2: agent first, always).
      const [agent] = await tx.execute(sql`SELECT 1 FROM admissions a JOIN operations o ON o.id = a.operation_id
        WHERE a.media_session_id = ${session!.id} AND a.role = 'agent' AND a.state = 'admitted' AND o.state = 'effected' LIMIT 1`);
      if (!agent) refuse("agent");
      const fence = await fenceAdmission(tx, attempt!);
      if (fence.verdict.verdict === "refused") refuse(`admission:${fence.verdict.reasons.join(",")}`, { admission: fence });
      await recordAdmission(tx, fence.input, fence.verdict, { interactionId: interaction.id, attemptId: attempt!.id });
    } else if (effect.kind === "participant.originate") {
      // TR-3 / PO-7: an origination passes the policy again at the fence. The
      // decision's view is not authority to dial: the allowlist row, the
      // caller ID, the transfer still waiting for this leg, the admission, the
      // room and the client's concurrency bound are all re-read under lock.
      // Stage 5f: an outside consult's dial the same, with its consult (still
      // ringing-to-be, this leg's) in the transfer's place.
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
      // Plan 03 P1: outbound legs share the provider profile's concurrency with external ones.
      const [live] = await tx.execute<{ n: number }>(sql`SELECT ${liveExternalLegsSql(interaction.clientId)} + ${liveOutboundSql(interaction.clientId)} AS n`);
      // Review F4 I2: the client's limit (one more than its live calls, never fewer than 3).
      if (live.n > Math.max(EXTERNAL_CONCURRENT_LEGS_PER_CLIENT, await originationsOf(tx, interaction.clientId))) refuse("concurrency");
    } else if (effect.kind === "menu.answer") {
      // 0013: the one enumerated menu document, answered once, for the live customer's own leg.
      if (interaction.state !== "live" || leg.role !== "customer" || leg.state === "ended") throw new Error("menu_fence_refused");
    } else if (effect.kind === "voicemail.answer" || effect.kind === "call.redirect") {
      // `00` §2.4: the one enumerated voicemail document (ES-11), for the live
      // customer's own leg, whose profile-V recording is planned and unstarted.
      const [recording] = await tx.select().from(recordings).where(eq(recordings.id, String(effect.recordingId))).for("update");
      if (interaction.state !== "live" || leg.role !== "customer" || leg.state === "ended" || recording?.interactionId !== interaction.id ||
          recording.state !== "planned" || recording.profileId !== voicemailProfile()) throw new Error("voicemail_fence_refused");
      if (effect.kind === "call.redirect") {
        // MW-1: only the visit's own timed-out redirect, never over a caller an agent reached.
        // 0012: an interaction may have had several visits; the redirect is its own visit's.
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
    // A hold whose effect was never proven (uncertain, later unresolved) must
    // not fence out, forever, what comes after it on the caller's leg:
    //  - the max-wait redirect (Telnyx slice 4; review E3 A1 makes it reachable
    //    on Twilio too, as every lost agent's caller is now re-queued): a
    //    participant hold is moot once the redirect takes the call out of the
    //    room, which is why the timed-out sweep already cancels a PENDING one;
    //  - (review E3 B2, read-after-write driver) a later hold/unhold: an earlier
    //    one that has already been SENT no longer needs ordering — the later
    //    request is sent after it either way — and a convergent `Hold=` of a
    //    participant already in that state is harmless. Last intent wins, and
    //    its own read-back proves it. A still-pending earlier one keeps
    //    fencing (it is cancelled when superseded, `holdCommand`).
    // The founder's ruling: a re-sent redirect (`resendOf`) is not fenced out by the uncertain
    // redirect it re-sends — that one is never sent again, and the re-send is the visit's only path to voicemail.
    const resent = effect.kind === "call.redirect" && typeof effect.resendOf === "string" ? sql`AND id <> ${effect.resendOf}` : sql``;
    // Full review I-1: nor by the caller's own join already SENT on this leg (uncertain: its single callback was lost).
    // That join is moot once the redirect takes them out of the room, exactly as a hold is; fencing on it stranded them.
    const ownJoin = effect.kind === "call.redirect"
      ? sql`AND NOT (desired_effect->>'kind' = 'member.join' AND desired_effect->>'legId' = ${String(effect.legId)} AND state <> 'pending')` : sql``;
    // The incident (harness transfer-fail): a join already SENT for
    // another leg whose admission has since been withdrawn (a transfer, a
    // reclaim, a late join's quarantine) orders nothing for this join. If it
    // ever lands it is an obsolete leg — quarantined and ended — and its own
    // uncertainty stays its own, for the reconciler's reads. Fencing on it
    // refused the sender's return join to the caller she had just transferred,
    // because her first join's confirmation had arrived after the transfer.
    const withdrawnJoins = sql`AND NOT (desired_effect->>'kind' = 'member.join' AND state <> 'pending'
      AND desired_effect->>'legId' <> ${String(effect.legId)}
      AND NOT EXISTS (SELECT 1 FROM admissions a WHERE a.id = commands.desired_effect->>'admissionId' AND a.state = 'admitted'))`;
    // Stage 5d: a pause after a pause already SENT needs no ordering — both ask the one state, and a late one only pauses.
    // (A pause still pending was cancelled by the one that superseded it.) A Resume is ordered behind every pause; review
    // I1: never behind an earlier Resume already sent (both ask the one state), so a stuck one can be asked again.
    const holdsMoot = effect.kind === "call.redirect" ? sql`AND desired_effect->>'kind' <> 'member.hold' ${resent} ${ownJoin}`
      : effect.kind === "member.hold" && getDriver().holdEvidence === "read-after-write"
        ? sql`AND NOT (desired_effect->>'kind' = 'member.hold' AND state <> 'pending')`
        : effect.kind === "member.join" ? withdrawnJoins
        : effect.kind === "recording.pause" ? sql`AND NOT (desired_effect->>'kind' = 'recording.pause' AND state <> 'pending')`
        : effect.kind === "recording.resume" ? sql`AND NOT (desired_effect->>'kind' = 'recording.resume' AND state <> 'pending') ${resumePastStuckPause()}`
        // Stage 5e, review C1: a whisper or barge waits behind every earlier mode change of the leg until it settles — a
        // late one would otherwise land after it and be what the lead really is. Only back to listen (preemptive, the
        // safe direction) goes past a whisper or barge, and past a listen already SENT (both ask the one state); what
        // lands late after it is read back and muted again (`observeMode`). Neither waits on a terminate already sent.
        : effect.kind === "member.set" ? sql`AND NOT (desired_effect->>'kind' = 'leg.terminate-obsolete' AND state <> 'pending')
            ${effect.mode === "listen" ? sql`AND NOT (desired_effect->>'kind' = 'member.set' AND desired_effect->>'mode' = 'listen' AND state <> 'pending')` : sql``}`
        // Review I1: a terminate is never held behind a mode change or a terminate already SENT — an uncertain mute or an
        // uncertain terminate must not keep a lead in the room; it may be sent again. A still-pending mute goes first,
        // but (re-review N4) holds the terminate back for at most 5 s: a mute that can't be sent never keeps her there.
        : effect.kind === "leg.terminate-obsolete" ? sql`AND NOT (desired_effect->>'kind' IN ('member.set', 'leg.terminate-obsolete') AND state <> 'pending')
            AND NOT (desired_effect->>'kind' = 'member.set' AND created_at + interval '5 seconds' <= clock_timestamp())` : sql``;
    // Twilio parity (first real supervise-transfer, `int_Fv0VMFf7dvfRYHVZ`): a leg end also waits behind a
    // lead's un-coaching FROM THAT LEG still PENDING — the one a transfer away from her coachee decides — for at most 5 s,
    // as N4's mute, and only while that supervision is still open (one ended in the same decision, as for lost access,
    // holds nothing back). Twilio ends a coach's call when its coachee's ends: the agent's termination, sent first, took
    // the whispering lead out of the call. Once the change is sent, nothing waits. Review M1: any other pending mode change
    // (another lead's Barge, say) holds no leg end back.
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
    // Domain/resource locks can wait. A lease checked before those waits is
    // not authority to send afterwards (FX-1); use fresh wall time here.
    await sendLeases(tx, engine, executor, sendBudgetMs);
    // Plan 03 P4 (RSV-3, RSV-6, RSV-12): every reservation the origination declares is still held or committed, the
    // profile's rate window has a token, and the held ones are committed in THIS transaction, with the `submitted` mark.
    if (effect.kind === "participant.originate") await convertAtSubmission(tx, command);
    const submissionId = newId("sub");
    await tx.insert(commandSubmissions).values({ id: submissionId, commandId, executorEpoch: executor.executorEpoch,
      requestFingerprint: createHash("sha256").update(fingerprint).digest("hex"), preSentAt: sql`clock_timestamp()`, knowledgeState: "execution-unknown" });
    await tx.update(commands).set({ state: "submitted", executorEpoch: executor.executorEpoch }).where(eq(commands.id, commandId));
    await tx.update(operations).set({ state: "in_flight" }).where(and(eq(operations.id, command.operationId), eq(operations.state, "planned")));
    return { submissionId, deadline: command.deadline.toISOString() };
  });
}

/** Stage 5e: a supervisor join's own authorities, re-read under the fence's locks (the join decision's view is not enough). */
async function supervisorFence(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], args: { legId: string; interaction: typeof interactions.$inferSelect;
  admission: typeof admissions.$inferSelect; supervisionId: string; generation: number }): Promise<void> {
  const [sup] = await tx.select().from(supervisions).where(eq(supervisions.id, args.supervisionId)).for("update");
  const [monitor] = sup ? await tx.select().from(monitorSessions).where(eq(monitorSessions.id, sup.monitorSessionId)).for("share") : [];
  const check = sup ? await canMonitor(tx, sup.leadUserId, args.interaction, sup.monitorSessionId) : null;
  if (!sup || sup.endedAt || sup.legId !== args.legId || args.admission.role !== "supervisor" || !monitor || monitor.state !== "active" ||
      monitor.generation !== args.generation || sup.monitorSessionGeneration !== args.generation || !check?.ok || supervisionAvailability("listen") !== "yes")
    throw new Error("supervisor_fence_refused");
}

/** Called by the relay only AFTER Next's response-close hook. This is evidence
 * of a possible delivery, never proof Twilio executed the document. A missing
 * marker after a crash proves nothing (ES-4); we never reopen the submission. */
export async function markPossiblyDelivered(submissionId: string): Promise<void> {
  const rows = await db.update(commandSubmissions).set({ dispatchedAt: sql`COALESCE(dispatched_at, clock_timestamp())` })
    .where(eq(commandSubmissions.id, submissionId)).returning({ id: commandSubmissions.id });
  if (!rows.length) throw new Error("submission_not_found");
}

/** Plan 03 P1: the fence's own evaluation of an outbound attempt, on facts read under the fence's locks. */
async function fenceAdmission(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], attempt: typeof outboundAttempts.$inferSelect) {
  const evidence = await attemptEvidence(tx, attempt);
  // Plan 03 P7: a campaign call's campaign (the attempt's own) and lead — its state, caps and next-eligible time, read again here.
  const campaign = attemptCampaign(attempt);
  const { at, facts } = await admissionFacts(tx, { tenantId: attempt.tenantId, clientId: attempt.clientId, to: attempt.toE164,
    fromNumberId: attempt.fromNumberId, exceptAttemptId: attempt.id, agentSessionId: attempt.agentSessionId, evidence, campaign, leadId: attemptLead(attempt) });
  const list = await attemptList(tx, attempt); // plan 03 P6: a list call's list and lead, on the fence's row too
  const input: AdmissionInput = { phase: "fence", at, tenantId: attempt.tenantId, clientId: attempt.clientId, purpose: attempt.purpose as Purpose,
    to: attempt.toE164, fromNumberId: attempt.fromNumberId, evidence, ...(list ? { list } : {}), ...(campaign ? { campaign } : {}) };
  return { input, verdict: admitCall(input, facts) };
}
