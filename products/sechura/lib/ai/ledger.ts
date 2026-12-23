import { sql } from "drizzle-orm";
import type { Id } from "@/lib/core/types";
import { rows, withCommandTx, type Tx } from "@/lib/db/tx";
import { DAY_MS, defineRecurring } from "@/lib/jobs/recurring";
import type { AiCallRefs, AiFeature, PreSendRefusal } from "./contract";

/**
 * ai_call holds one row per call that reached a provider, never prompt or output text.
 * A call refused BEFORE it is sent adds 1 to one ai_refusal_count row per workspace, UTC day, feature and
 * reason: a row per refusal would write thousands a day during a backfill over the cap.
 */

export const LEDGER_RETENTION_DAYS = 400;
const PURGE_BATCH = 5_000;

export const ID_RE = /^[A-Za-z0-9:_.-]{1,200}$/;
const REF_KEYS = new Set<keyof AiCallRefs>(["recordId", "fieldId", "boardId", "automationId", "runId", "nodeId", "proposalId", "brief"]);

/** Refs hold ids only: anything else is a programmer error, thrown. */
export function checkRefs(refs: AiCallRefs | undefined): AiCallRefs {
  for (const [k, v] of Object.entries(refs ?? {})) {
    if (!REF_KEYS.has(k as keyof AiCallRefs) || typeof v !== "string" || !ID_RE.test(v)) throw new Error(`callModel: refs hold ids only (${k})`);
  }
  return refs ?? {};
}

const TODAY = sql`(now() AT TIME ZONE 'UTC')::date`;

/** In the caller's transaction (today, UTC). */
export async function countRefusal(tx: Tx, r: { workspaceId: Id; feature: AiFeature; reason: PreSendRefusal }): Promise<void> {
  await tx.execute(sql`
    INSERT INTO ai_refusal_count AS c (workspace_id, day, feature, reason, refused, last_at)
    VALUES (${r.workspaceId}, ${TODAY}, ${r.feature}, ${r.reason}, 1, now())
    ON CONFLICT (workspace_id, day, feature, reason) DO UPDATE SET refused = c.refused + 1, last_at = now()`);
}

export interface RefusalCount { feature: AiFeature; reason: PreSendRefusal; refused: number }

export function refusalCounts(tx: Tx, workspaceId: Id, day?: string): Promise<RefusalCount[]> {
  return rows<RefusalCount>(tx, sql`
    SELECT feature, reason, refused FROM ai_refusal_count
    WHERE workspace_id = ${workspaceId} AND day = ${day ? sql`${day}::date` : TODAY}
    ORDER BY feature, reason`);
}

export async function purgeAiLedger(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - LEDGER_RETENTION_DAYS * DAY_MS);
  const cutoffDay = cutoff.toISOString().slice(0, 10);
  let total = 0;
  for (;;) {
    const gone = await withCommandTx((tx) => rows(tx, sql`
      DELETE FROM ai_call WHERE id IN (SELECT id FROM ai_call WHERE created_at < ${cutoff.toISOString()}::timestamptz LIMIT ${PURGE_BATCH}) RETURNING 1`));
    total += gone.length;
    if (gone.length < PURGE_BATCH) break;
  }
  for (;;) {
    const gone = await withCommandTx((tx) => rows(tx, sql`
      DELETE FROM ai_refusal_count WHERE ctid IN (SELECT ctid FROM ai_refusal_count WHERE day < ${cutoffDay}::date LIMIT ${PURGE_BATCH}) RETURNING 1`));
    total += gone.length;
    if (gone.length < PURGE_BATCH) return total;
  }
}

defineRecurring({ kind: "ai.purge", everyMs: DAY_MS, run: async () => { await purgeAiLedger(); } });
