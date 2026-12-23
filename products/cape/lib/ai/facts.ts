import { and, eq, inArray, sql } from "drizzle-orm";
import { neverSendSql } from "@/lib/calls/customer";
import { env, type Env } from "@/lib/config/env";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { callAi } from "@/lib/db/schema/ai";
import { eligibility, type Eligibility } from "./eligibility";
import { aiGate, readAiPolicy } from "./policy";

/**
 * The one reading of "may this call go to AI now", read fresh inside the caller's transaction. The backup gate comes from the
 * environment the caller runs under.
 */
type GateEnv = Pick<Env, "CAPE_PROVIDER_RECORDING_DELETE" | "BACKUP_RCLONE_REMOTE" | "CAPE_VOICE_DRIVER">;

export interface Judged { verdict: Eligibility; scope: { tenantId: string; clientId: string; interactionId: string } }

/**
 * A pause is `placed` when it was proven and the import found it in the file: its stretch is then cut from what is sent. One never
 * proven (`unverified`) or not placed (`notPlaced`) keeps the whole segment away. A pause is "sensitive details" whatever was said;
 * `card_details` stays reserved for a payment flow.
 */
const PAUSES = (interactionId: ReturnType<typeof sql>) => sql`(SELECT json_build_object(
    'placed', count(*) FILTER (WHERE p.verification = 'verified' AND p.found_in_file IN ('found', 'estimated')),
    -- Review C1: a pause the provider undid is never a clean one, whatever its last read said.
    'unverified', count(*) FILTER (WHERE p.verification <> 'verified' OR p.undone_at IS NOT NULL),
    'notPlaced', count(*) FILTER (WHERE p.found_in_file IS NULL OR p.found_in_file = 'not-found'))
  FROM recording_pauses p WHERE p.interaction_id = ${interactionId} AND NOT p.withdrawn)`;

export async function judge(q: DbOrTx, segmentId: string, opts: { speechMs?: number | null; gate?: GateEnv } = {}): Promise<Judged | null> {
  const [f] = await q.execute<{ tenant_id: string; client_id: string; interaction_id: string; import_state: string; recording_state: string;
    deleted: boolean; declared_channels: number; channel_identity: string; topologies: string[]; number_ai: boolean | null; queues_ai: boolean[] | null;
    pauses: { placed: number; unverified: number; notPlaced: number }; never_send: boolean; released: boolean }>(sql`
    SELECT i.tenant_id, i.client_id, i.id AS interaction_id, s.import_state, r.state AS recording_state,
      (s.deleted_at IS NOT NULL OR s.storage_key IS NULL AND s.import_state = 'imported') AS deleted, s.released_at IS NOT NULL AS released,
      p.declared_channels, p.channel_identity, p.topologies,
      (SELECT n.ai_enabled FROM numbers n WHERE n.id = COALESCE((SELECT e.payload->>'numberId' FROM call_events e
          WHERE e.interaction_id = i.id AND e.type = 'inbound.plan_committed' ORDER BY e.log_position LIMIT 1), i.number_id)) AS number_ai,
      (SELECT array_agg(qq.ai_enabled) FROM queue_visits v JOIN queues qq ON qq.id = v.queue_id WHERE v.interaction_id = i.id) AS queues_ai,
      -- Stage 5d: every pause of the call counts for every segment (review 7b); only proven, placed ones may go, cut.
      ${PAUSES(sql`i.id`)} AS pauses,
      ${neverSendSql} AS never_send
    FROM recording_segments s JOIN recordings r ON r.id = s.recording_id JOIN interactions i ON i.id = r.interaction_id
      JOIN recording_profiles p ON p.id = s.profile_id
    WHERE s.id = ${segmentId}`);
  if (!f) return null;
  const policy = await readAiPolicy(q, f.tenant_id);
  const verdict = eligibility({
    policy: policy && { transcribe: policy.transcribe },
    backupsSafe: aiGate(opts.gate ?? env()).canEnable, audioDeleted: f.deleted,
    numberAiEnabled: f.number_ai, queueAiEnabled: f.queues_ai ?? [], importState: f.import_state, recordingState: f.recording_state,
    profile: { declaredChannels: f.declared_channels, channelIdentity: f.channel_identity, topologies: f.topologies },
    pauses: { placed: Number(f.pauses.placed), unverified: Number(f.pauses.unverified), notPlaced: Number(f.pauses.notPlaced) }, releasedFromReview: f.released,
    cardDetails: false, neverSend: f.never_send, speechMs: opts.speechMs ?? null,
  });
  return { verdict, scope: { tenantId: f.tenant_id, clientId: f.client_id, interactionId: f.interaction_id } };
}

/**
 * After an admin change, every call still waiting is judged again; one that may no longer go is excluded and its ownership
 * generation bumped, so a job in backoff or in flight cannot send again or keep what it gets back. Run under the policy's
 * exclusive lock. The web app writes no call event: the engine is the log's one writer.
 */
export async function revalidateOpenAi(tx: Tx, tenantId: string, gate?: GateEnv): Promise<{ segmentId: string; reason: string }[]> {
  const open = await tx.select({ segmentId: callAi.segmentId }).from(callAi)
    .where(and(eq(callAi.tenantId, tenantId), inArray(callAi.state, ["queued", "transcribing", "analysing"]))).for("update");
  const excluded: { segmentId: string; reason: string }[] = [];
  for (const { segmentId } of open) {
    const judged = await judge(tx, segmentId, { gate });
    if (!judged || judged.verdict.eligible) continue;
    await tx.update(callAi).set({ state: "excluded", excludedReason: judged.verdict.reason, failureCode: null,
      ownershipGeneration: sql`${callAi.ownershipGeneration} + 1`, updatedAt: new Date() }).where(eq(callAi.segmentId, segmentId));
    excluded.push({ segmentId, reason: judged.verdict.reason });
  }
  return excluded;
}
