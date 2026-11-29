import { eq, sql } from "drizzle-orm";
import { z } from "zod/v3";
import { db, type DbOrTx, type Tx } from "@/lib/db/client";
import { recordingPolicies } from "@/lib/db/schema/admin";
import { numbers } from "@/lib/db/schema/scope";
import { DEFAULT_NOTICE_TEXT, NOTICE_MAX_CHARS } from "@/lib/recording/notice";
import { logAccess } from "./access-log";

export { DEFAULT_NOTICE_TEXT, NOTICE_MAX_CHARS };

/**
 * The recording policy (`03` §3.9; `00` §2 M0.5 "policy, retention/deletion, recording notice"), one per tenant
 * (0014). No row means the defaults below.
 *
 * **The recording notice (0079).** While an inbound call will be recorded, the caller hears `noticeText` just before
 * joining the queue — after the number's own welcome, before any audio is captured — unless an admin has switched
 * `notice` off. On by default. Outbound calls carry no spoken notice: the founder's ruling (a spoken
 * notice was judged unsuitable for outbound calls) stands for them. 0015 had dropped the inbound notice with it; 0079 brings it back
 * as a setting, because a recorded inbound call should be one the caller was told about.
 */
export const DEFAULT_RETENTION_DAYS = 365;
export const MIN_RETENTION_DAYS = 30;
export const MAX_RETENTION_DAYS = 3650;

/** 0047 (stage 5d): how long a sensitive-details pause runs before the agent is prompted and the lead alerted. It never
 * resumes the recording (`00` §5 rule 4). Plan 04 §7: 180 s, 30–900. */
export const DEFAULT_PAUSE_LIMIT_SECONDS = 180;
export const MIN_PAUSE_LIMIT_SECONDS = 30;
export const MAX_PAUSE_LIMIT_SECONDS = 900;

export interface RecordingPolicy { recordCalls: boolean; retentionDays: number; pauseLimitSeconds: number; notice: boolean; noticeText: string }
export const DEFAULT_POLICY: RecordingPolicy = { recordCalls: true, retentionDays: DEFAULT_RETENTION_DAYS, pauseLimitSeconds: DEFAULT_PAUSE_LIMIT_SECONDS,
  notice: true, noticeText: DEFAULT_NOTICE_TEXT };

export async function recordingPolicy(q: DbOrTx, tenantId: string): Promise<RecordingPolicy> {
  const [row] = await q.select().from(recordingPolicies).where(eq(recordingPolicies.tenantId, tenantId));
  return row ? { recordCalls: row.recordCalls, retentionDays: row.retentionDays, pauseLimitSeconds: row.pauseLimitSeconds, notice: row.notice,
    noticeText: row.noticeText ?? DEFAULT_NOTICE_TEXT } : { ...DEFAULT_POLICY };
}

/** `pauseLimitSeconds`, `notice` and `noticeText` may be left out (an older screen): the policy's current ones stand. */
export const policyPut = z.object({
  recordCalls: z.boolean(),
  retentionDays: z.number().int().min(MIN_RETENTION_DAYS).max(MAX_RETENTION_DAYS),
  pauseLimitSeconds: z.number().int().min(MIN_PAUSE_LIMIT_SECONDS).max(MAX_PAUSE_LIMIT_SECONDS).optional(),
  notice: z.boolean().optional(),
  noticeText: z.string().trim().min(1).max(NOTICE_MAX_CHARS).optional(),
}).strict();
export type RecordingPolicyPut = z.infer<typeof policyPut>;

/** DI A3: the tenant's policy lock. A policy write takes it before it
 * writes; the retention sweep takes it before re-checking a segment and holds
 * it through the deletion. An advisory lock rather than the row's, because
 * the first save inserts the row, and the no-row default must be covered too. */
export async function lockRecordingPolicy(tx: Tx, tenantId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`cape/recording-policy/${tenantId}`}, 0))`);
}

export async function putRecordingPolicy(actor: { userId: string; req: Request }, tenantId: string, input: RecordingPolicyPut): Promise<RecordingPolicy> {
  return db.transaction(async tx => {
    await lockRecordingPolicy(tx, tenantId);
    const before = await recordingPolicy(tx, tenantId);
    const body: RecordingPolicy = { recordCalls: input.recordCalls, retentionDays: input.retentionDays,
      pauseLimitSeconds: input.pauseLimitSeconds ?? before.pauseLimitSeconds, notice: input.notice ?? before.notice, noticeText: input.noticeText ?? before.noticeText };
    // The default wording is kept as no wording, so a policy that never chose its own follows the default.
    const row = { ...body, noticeText: body.noticeText === DEFAULT_NOTICE_TEXT ? null : body.noticeText };
    await tx.insert(recordingPolicies).values({ tenantId, ...row, updatedBy: actor.userId })
      .onConflictDoUpdate({ target: recordingPolicies.tenantId, set: { ...row, updatedBy: actor.userId, updatedAt: new Date() } });
    await logAccess(tx, { userId: actor.userId, action: "admin.recording_policy.update", subject: `recording-policy:${tenantId}`, req: actor.req,
      detail: { before, after: body } });
    return body;
  });
}

/** Does a call on this number record? The tenant's policy AND the number's own switch (`03` §3.2). */
export async function recordsOn(q: DbOrTx, tenantId: string, numberId: string | null): Promise<{ records: boolean; policy: RecordingPolicy }> {
  const policy = await recordingPolicy(q, tenantId);
  if (!policy.recordCalls || !numberId) return { records: false, policy };
  const [number] = await q.select({ recordCalls: numbers.recordCalls }).from(numbers).where(eq(numbers.id, numberId));
  return { records: number?.recordCalls === true, policy };
}
