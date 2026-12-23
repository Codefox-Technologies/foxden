import { sql } from "drizzle-orm";
import type { Id } from "@/lib/core/types";
import { getDb } from "@/lib/db/client";
import { one, rows, withCommandTx, type Tx } from "@/lib/db/tx";
import { enqueueJob } from "@/lib/jobs/service";
import { defineRecurring } from "@/lib/jobs/recurring";
import { advance, failNode, loadPlan, lockRun } from "./run";
import { after, enter, locate } from "./plan";
import { waitDueKey, waitTimeoutKey } from "./keys";

/**
 * Resolution is ONE compare-and-set on `run_wait.state`: exactly one of the timer, event, timeout or
 * cancel wins. Every resolver locks the run row first, then the wait.
 * Inserting a wait and offering an event each enqueue a `match` job in their OWN transaction. It takes an
 * advisory lock on the correlation and pairs committed waits with committed events, so whichever side
 * commits second, its job sees the other. A periodic sweep is the backstop.
 */

const counted = async (tx: Tx, runId: Id) => {
  const r = await rows<{ node_id: string; n: number }>(tx, sql`
    SELECT node_id, jsonb_array_length(output->'items') AS n FROM run_node
    WHERE run_id = ${runId} AND kind = 'for_each' AND iteration = 0 AND state = 'succeeded'`);
  const m = new Map(r.map((x) => [x.node_id, Number(x.n)]));
  return (id: string) => m.get(id) ?? 0;
};

interface WaitRow { id: Id; run_id: Id; node_id: string; iteration: number; kind: string; event_type: string | null; correlation: string | null; state: string }

type Outcome = "elapsed" | "timed_out" | "matched" | "cancelled";

/** False if someone else resolved it first. */
async function resolve(tx: Tx, waitId: Id, outcome: Outcome, matched: { eventId: number; payload: unknown } | null = null): Promise<boolean> {
  const head = await one<WaitRow>(tx, sql`SELECT * FROM run_wait WHERE id = ${waitId}`);
  if (!head) return false;
  const run = await lockRun(tx, head.run_id);
  const w = await one<WaitRow>(tx, sql`
    UPDATE run_wait SET state = ${outcome}, resolved_at = now(), matched_event = ${matched?.eventId ?? null}
    WHERE id = ${waitId} AND state = 'open' RETURNING *`);
  if (!w || !run) return false;
  if (outcome === "cancelled" || run.state !== "waiting") return true;
  const plan = await loadPlan(tx, run.automation_id, run.version);
  const node = locate(plan, w.node_id)!.node;
  await tx.execute(sql`
    UPDATE run_node SET state = ${outcome === "timed_out" ? "timed_out" : "resumed"}, finished_at = now(),
      output = COALESCE(output, '{}'::jsonb) || ${JSON.stringify(matched ? { matchedEvent: matched.eventId, event: matched.payload } : { outcome })}::jsonb
    WHERE run_id = ${w.run_id} AND node_id = ${w.node_id} AND iteration = ${w.iteration}`);
  const count = await counted(tx, run.id);
  await advance(tx, run, outcome === "timed_out" ? enter(plan, node, "onTimeout", count) : after(plan, node.id, w.iteration, count), plan);
  return true;
}

export async function runWaitDueJob(payload: Record<string, unknown>): Promise<void> {
  await withCommandTx((tx) => resolve(tx, String(payload.waitId), "elapsed"));
}

export async function runWaitTimeoutJob(payload: Record<string, unknown>): Promise<void> {
  await withCommandTx((tx) => resolve(tx, String(payload.waitId), "timed_out"));
}

/** The caller holds the run lock and has set the run cancelled. */
export async function cancelWaits(tx: Tx, runId: Id): Promise<void> {
  await tx.execute(sql`UPDATE run_wait SET state = 'cancelled', resolved_at = now() WHERE run_id = ${runId} AND state = 'open'`);
}

const RECORD_EVENT_KINDS: Record<string, string[]> = {
  "record.updated": ["updated", "stage_changed", "linked", "unlinked", "reparented", "moved_board"],
  "record.stage_changed": ["stage_changed", "updated"],
};

async function firstEvent(tx: Tx, w: WaitRow & { lower_bound: string }): Promise<{ eventId: number; payload: unknown } | null> {
  if (w.correlation!.startsWith("record:")) {
    const recordId = w.correlation!.slice("record:".length);
    const kinds = RECORD_EVENT_KINDS[w.event_type!] ?? [];
    const stageOnly = w.event_type === "record.stage_changed";
    const e = await one<{ id: string; kind: string }>(tx, sql`
      SELECT e.id::text, e.kind FROM record_event e
      WHERE e.record_id = ${recordId}::uuid AND NOT e.historical
        AND e.kind = ANY(ARRAY[${sql.join(kinds.map((k) => sql`${k}`), sql`, `)}]::text[])
        AND NOT pg_visible_in_snapshot(e.local_txid, ${w.lower_bound}::pg_snapshot)
        ${stageOnly ? sql`AND EXISTS (SELECT 1 FROM record_event_field ef JOIN field f ON f.id = ef.field_id
                                      WHERE ef.event_id = e.id AND f.type = 'status')` : sql``}
      ORDER BY e.id LIMIT 1`);
    return e ? { eventId: Number(e.id), payload: { recordEvent: Number(e.id), kind: e.kind } } : null;
  }
  const e = await one<{ id: string; payload: unknown }>(tx, sql`
    SELECT id::text, payload FROM wait_event
    WHERE correlation = ${w.correlation} AND event_type = ${w.event_type}
      AND NOT pg_visible_in_snapshot(txid, ${w.lower_bound}::pg_snapshot)
    ORDER BY id LIMIT 1`);
  return e ? { eventId: Number(e.id), payload: e.payload } : null;
}

export async function runMatchJob(payload: Record<string, unknown>): Promise<number> {
  const correlation = String(payload.correlation);
  return withCommandTx(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`match:${correlation}`}, 0))`);
    const waits = await rows<WaitRow & { lower_bound: string }>(tx, sql`
      SELECT id, run_id, node_id, iteration, kind, event_type, correlation, state, lower_bound::text AS lower_bound
      FROM run_wait WHERE correlation = ${correlation} AND state = 'open' ORDER BY created_at, id`);
    let matched = 0;
    for (const w of waits) {
      const e = await firstEvent(tx, w);
      if (e && (await resolve(tx, w.id, "matched", e))) matched++;
    }
    return matched;
  });
}

/** Inside the producer's own transaction, with its match job. For producers other than record writes. */
export async function offerWaitEvent(tx: Tx, e: { workspaceId: Id; eventType: string; correlation: string; payload?: unknown }): Promise<number> {
  const r = await one<{ id: string }>(tx, sql`
    INSERT INTO wait_event (workspace_id, event_type, correlation, payload)
    VALUES (${e.workspaceId}, ${e.eventType}, ${e.correlation}, ${JSON.stringify(e.payload ?? {})}::jsonb) RETURNING id::text`);
  await enqueueJob(tx, "automation.match", { correlation: e.correlation }, { idempotencyKey: `automation.match:event:${r!.id}` });
  return Number(r!.id);
}

/**
 * In the writer's transaction. The advisory lock is the one a record wait takes while it is created, so a
 * wait committing concurrently is either seen here or sees this event in its own snapshot.
 */
export async function offerRecordEvent(tx: Tx, recordId: Id, eventId: number): Promise<void> {
  const correlation = `record:${recordId}`;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`wait:${correlation}`}, 0))`);
  const open = await one(tx, sql`SELECT 1 FROM run_wait WHERE correlation = ${correlation} AND state = 'open' LIMIT 1`);
  if (open) await enqueueJob(tx, "automation.match", { correlation }, { idempotencyKey: `automation.match:re:${eventId}` });
}

export const SWEEP_EVERY_MS = 5 * 60_000;
export const RETAIN_DAYS = 30;

/**
 * Every 5 minutes: re-runs matching for open wait_fors, re-books due timers whose job died, fails runs
 * whose node job is dead, and purges offered events and undecided dispatch rows past retention.
 */
export async function sweep(now = new Date()): Promise<{ matched: number; failed: number }> {
  const db = getDb();
  const slot = Math.floor(now.getTime() / SWEEP_EVERY_MS);
  const corr = (await db.execute(sql`SELECT DISTINCT correlation FROM run_wait WHERE state = 'open' AND kind = 'wait_for'`)) as unknown as Array<{ correlation: string }>;
  let matched = 0;
  for (const c of corr) matched += await runMatchJob({ correlation: c.correlation });
  await withCommandTx(async (tx) => {
    const late = await rows<{ id: Id; kind: string; resume_at: unknown; timeout_at: unknown }>(tx, sql`
      SELECT id, kind, resume_at, timeout_at FROM run_wait
      WHERE state = 'open' AND COALESCE(resume_at, timeout_at) < now() - interval '1 minute'`);
    for (const w of late) {
      const kind = w.kind === "wait" ? "automation.wait_due" : "automation.wait_timeout";
      const key = `${w.kind === "wait" ? waitDueKey(w.id) : waitTimeoutKey(w.id)}:sweep:${slot}`;
      await enqueueJob(tx, kind, { waitId: w.id }, { idempotencyKey: key });
    }
  });
  const failed = await withCommandTx(async (tx) => {
    const dead = await rows<{ id: Id; node_id: string; iteration: number; attempts: number; last_error: string | null }>(tx, sql`
      SELECT DISTINCT ON (r.id) r.id, j.payload->>'nodeId' AS node_id, COALESCE((j.payload->>'iteration')::int, 0) AS iteration, j.attempts, j.last_error
      FROM automation_run r JOIN job_outbox j ON j.kind = 'automation.node' AND j.status = 'dead' AND j.payload->>'runId' = r.id::text
      WHERE r.state = 'running' ORDER BY r.id, j.created_at DESC`);
    for (const d of dead) {
      const run = await lockRun(tx, d.id);
      if (run?.state !== "running") continue;
      const plan = await loadPlan(tx, run.automation_id, run.version);
      // What a step says of its own last try is written for people (run.ts throws it as "retryable: …"); anything else stays in the log.
      const why = /^retryable: (.*)$/s.exec(d.last_error ?? "")?.[1] ?? "The step failed.";
      await failNode(tx, run, plan, locate(plan, d.node_id)!.node, d.iteration, { code: "engine_error", message: `${why} It was tried ${d.attempts} times.` });
    }
    await tx.execute(sql`DELETE FROM wait_event WHERE created_at < now() - make_interval(days => ${RETAIN_DAYS})`);
    await tx.execute(sql`
      DELETE FROM automation_dispatch WHERE outcome <> 'started' AND created_at < now() - make_interval(days => ${RETAIN_DAYS})`);
    return dead.length;
  });
  return { matched, failed };
}

defineRecurring({ kind: "automation.sweep", everyMs: SWEEP_EVERY_MS, run: async () => { await sweep(); } });
