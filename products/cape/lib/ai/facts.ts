import { and, eq, inArray, sql } from "drizzle-orm";
import { neverSendSql } from "@/lib/calls/customer";
import { env, type Env } from "@/lib/config/env";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { callAi } from "@/lib/db/schema/ai";
import { eligibility, type Eligibility } from "./eligibility";
import { aiGate, readAiPolicy } from "./policy";

/**
 * The facts `eligibility()` weighs, read fresh from the database for one segment (review 7b C1): the import's
 * verdict, the job before every vendor send, Retry, the hourly backfill and every admin change that can make a
 * waiting call ineligible all read them here, so there is one reading of "may this call go to AI now".
 *
 * Read inside the caller's transaction: the import's (its segment row is already updated), an admin change's (under
 * the policy's exclusive lock), or the job's own. The A5 gate comes from the environment the caller runs under.
 */
type GateEnv = Pick<Env, "CAPE_PROVIDER_RECORDING_DELETE" | "BACKUP_RCLONE_REMOTE" | "CAPE_VOICE_DRIVER">;
/** The environment the A5 gate is read from: this process's, unless a test says otherwise. */
let gateOverride: GateEnv | null = null;
export function configureAiGate(e: GateEnv | null): void { gateOverride = e; }

export interface Judged { verdict: Eligibility; scope: { tenantId: string; clientId: string; interactionId: string } }

/**
 * Stage 5d's pauses (0047), across every recording of the call: one is `placed` when it was proven (`verified`) and the
 * import found it in the file (`found`, or `estimated` where the provider cut the gap out) — its stretch is then cut
 * from what is sent (`./transcribe.ts`); one never proven is `unverified` and keeps the whole segment away; one the
 * import could not place (`not-found`, or not imported yet) is `notPlaced` and does too. A pause withdrawn before it was
 * sent is none. There is no card marker: a pause is "sensitive details" whatever was said (founder decision D2), and
 * card-taking stays out of pilots (`00` §2.2) — `card_details` stays reserved for the payment flow that would record it.
 */
const PAUSES = (interactionId: ReturnType<typeof sql>) => sql`(SELECT json_build_object(
    'placed', count(*) FILTER (WHERE p.verification = 'verified' AND p.found_in_file IN ('found', 'estimated')),
    -- Review C1: a pause the provider undid is never a clean one, whatever its last read said.
    'unverified', count(*) FILTER (WHERE p.verification <> 'verified' OR p.undone_at IS NOT NULL),
    'notPlaced', count(*) FILTER (WHERE p.found_in_file IS NULL OR p.found_in_file = 'not-found'))
  FROM recording_pauses p WHERE p.interaction_id = ${interactionId} AND NOT p.withdrawn)`;

/** Review 5d seam: the call's pause facts as `judge` counts them. */
export async function pauseFacts(q: DbOrTx, interactionId: string): Promise<{ placed: number; unverified: number; notPlaced: number }> {
  const [row] = await q.execute<{ pauses: { placed: number; unverified: number; notPlaced: number } }>(sql`SELECT ${PAUSES(sql`${interactionId}`)} AS pauses`);
  return { placed: Number(row.pauses.placed), unverified: Number(row.pauses.unverified), notPlaced: Number(row.pauses.notPlaced) };
}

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
    backupsSafe: aiGate(opts.gate ?? gateOverride ?? env()).canEnable, audioDeleted: f.deleted,
    numberAiEnabled: f.number_ai, queueAiEnabled: f.queues_ai ?? [], importState: f.import_state, recordingState: f.recording_state,
    profile: { declaredChannels: f.declared_channels, channelIdentity: f.channel_identity, topologies: f.topologies },
    pauses: { placed: Number(f.pauses.placed), unverified: Number(f.pauses.unverified), notPlaced: Number(f.pauses.notPlaced) }, releasedFromReview: f.released,
    cardDetails: false, neverSend: f.never_send, speechMs: opts.speechMs ?? null,
  });
  return { verdict, scope: { tenantId: f.tenant_id, clientId: f.client_id, interactionId: f.interaction_id } };
}

/**
 * Review 7b C1: after an admin change (the policy, the never-send list, a number's or queue's switch), every call of the
 * tenant still waiting for AI is judged again, and each that may no longer go is excluded with its reason and its
 * ownership generation bumped — so a job in backoff, or one in flight, cannot send again or keep what it gets back.
 * Run under the policy's exclusive lock (the import's verdict takes it shared). Next writes no call event (the engine
 * is the log's one writer); the row carries the reason, and the call shows it.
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
