import { hostname } from "node:os";
import { and, eq, sql } from "drizzle-orm";
import { createJobOutbox, type JobRow } from "@codefox/shared/jobs/outbox.ts";
import { createJobWorker } from "@codefox/shared/jobs/worker.ts";
import { retryAtSql } from "@codefox/shared/jobs/retry-sql.ts";
import { db, type DbOrTx } from "@/lib/db/client";
import { callAi } from "@/lib/db/schema/ai";
import { jobOutbox } from "@/lib/db/schema/ops";
import { decide } from "@/lib/engine/decide";
import type { EngineLease } from "@/lib/engine/lease";
import { newId } from "@/lib/ids";
import { FAILURE_CODES, type FailureCode } from "./words";
import { judge } from "./facts";
import { lockAiPolicy, readAiPolicy } from "./policy";
import { AI_MAX_ATTEMPTS, AI_RETRY } from "./backoff";
import { logSafe } from "@/lib/log-safe";

/**
 * The AI jobs (plan 05 A1) on Cape's `job_outbox`, through `@codefox/shared/jobs/{outbox,worker}` — the queries and the
 * batch processor Corsac and Pampas run on. Cape runs them as one more pass beside the engine's tick (`lib/engine/
 * main.ts`), never inside it and never as a new process: the commits go through `decide()` under the engine lease,
 * so there is still one writer of the call log.
 *
 * Kinds: `ai.transcribe` (one segment), `ai.analyze` (stage 7c: one committed transcript revision to the summary model,
 * `./analyze.ts`), and `ai.backfill` (hourly: a queued or analysing segment whose job is gone gets one again —
 * Fennec's redrive).
 *
 * Failures, Cape's own rule rather than the shared outbox's 2^n: at most six attempts, min(attempts², 60) minutes
 * apart. A 429, a 5xx, a timeout or a dropped connection is retried; a refusal (a 4xx), a hash mismatch, missing
 * audio, Codefox Admin not connected or one of Admin's own refusals (a limit, no key, no route for Cape's tier) is
 * terminal at once, with its code. There is no fallback: a gateway that stays down ends `route_down`, visibly, on the
 * call and in Settings → AI, where Retry starts it again under a new ownership generation.
 */
export const AI_JOB_KINDS = ["ai.transcribe", "ai.analyze", "ai.backfill"] as const;
export type AiJobKind = typeof AI_JOB_KINDS[number];
export { AI_MAX_ATTEMPTS, retryDelayMinutes } from "./backoff";
export const AI_BATCH = 2;

export const aiOutbox = createJobOutbox<DbOrTx, AiJobKind, typeof jobOutbox>({ table: jobOutbox, newJobId: () => newId("job") });

/** A failure the handler names. `retryable` failures back off; the rest end the job with their code. */
export class AiJobError extends Error {
  constructor(readonly code: FailureCode | "route_down", readonly retryable: boolean, detail?: string) { super(detail ? `${code}: ${detail}` : code); }
}
/** The engine is stopping: the job goes back to the queue as it was, its attempt not counted. */
export class AiJobReleased extends Error { constructor() { super("released: engine stopping"); } }

type Verdict = { kind: "fail"; code: string; terminal: boolean; detail: string } | { kind: "release" };

/** The code a job's `last_error` starts with — what the screens show; the detail after it is for an operator. */
export function jobCode(lastError: string | null): string | null {
  if (!lastError) return null;
  const code = lastError.split(":")[0].trim();
  return /^[a-z_]+$/.test(code) ? code : "internal_error";
}

/**
 * The shared worker's failure step with Cape's rule (see the header). Ownership-guarded exactly as the shared one is:
 * a job reaped and re-leased elsewhere is not touched.
 */
function failWith(verdicts: Map<string, Verdict>) {
  return async (dbx: DbOrTx, job: Pick<JobRow, "id" | "lockedBy" | "leaseGeneration">, message: string): Promise<boolean> => {
    const v = verdicts.get(job.id) ?? { kind: "fail", code: "internal_error", terminal: false, detail: message };
    verdicts.delete(job.id);
    const owned = sql`id = ${job.id} AND status = 'running' AND locked_by = ${job.lockedBy} AND lease_generation = ${job.leaseGeneration}`;
    const rows = v.kind === "release"
      ? await dbx.execute(sql`UPDATE job_outbox SET status = 'pending', attempts = GREATEST(attempts - 1, 0), run_at = now(),
          locked_at = NULL, locked_by = NULL, lease_expires_at = NULL WHERE ${owned} RETURNING id`)
      : await dbx.execute(sql`UPDATE job_outbox SET status = CASE WHEN ${v.terminal} OR attempts >= max_attempts THEN 'dead' ELSE 'failed' END,
          last_error = ${`${v.code}: ${v.detail}`.slice(0, 500)}, run_at = ${retryAtSql(AI_RETRY, sql`attempts`)},
          locked_at = NULL, locked_by = NULL, lease_expires_at = NULL WHERE ${owned} RETURNING id`);
    return (rows as unknown[]).length === 1;
  };
}

/** A segment's AI work failed for good: the call says so, unless someone else owns it by now. */
export async function markFailed(owner: EngineLease, segmentId: string, generation: number, code: string, attempts: number): Promise<void> {
  const failureCode = (FAILURE_CODES as readonly string[]).includes(code) ? code : "internal_error";
  await decide(owner, async d => {
    const [row] = await d.tx.select().from(callAi).where(eq(callAi.segmentId, segmentId)).for("update");
    if (!row || row.ownershipGeneration !== generation || !["queued", "transcribing", "analysing"].includes(row.state)) return;
    await d.tx.update(callAi).set({ state: "failed", failureCode, updatedAt: new Date() }).where(eq(callAi.segmentId, segmentId));
    await d.event("ai.failed", { segmentId, code: failureCode, attempts, ownershipGeneration: generation },
      { tenantId: row.tenantId, clientId: row.clientId, interactionId: row.interactionId });
  });
}

/**
 * Open rows whose job is dead without the row saying so — a job the reaper moved straight to dead (the engine stopped
 * under it on its last attempt), which never reached the handler's failure branch.
 */
async function closeDeadJobs(owner: EngineLease): Promise<void> {
  const rows = await db.execute<{ segment_id: string; generation: number; last_error: string | null; attempts: number }>(sql`
    SELECT a.segment_id, a.ownership_generation AS generation, j.last_error, j.attempts FROM call_ai a JOIN job_outbox j ON j.id = a.job_id
    WHERE a.state IN ('queued', 'transcribing', 'analysing') AND j.status = 'dead' LIMIT 50`);
  for (const r of rows) {
    const code = r.last_error?.startsWith("lease expired") ? "worker_crashed" : jobCode(r.last_error) ?? "internal_error";
    await markFailed(owner, r.segment_id, r.generation, code, r.attempts);
  }
}

/** Stage 7c: queue the summary of one committed transcript revision (`./analyze.ts`). */
export async function enqueueAnalyze(tx: DbOrTx, a: { segmentId: string; generation: number; transcriptId: string; revision: number },
  key = "commit"): Promise<string | null> {
  return aiOutbox.enqueueJob(tx, "ai.analyze", { segmentId: a.segmentId, ownershipGeneration: a.generation, transcriptId: a.transcriptId,
    revision: a.revision }, { idempotencyKey: `ai.analyze:${a.segmentId}:${a.generation}:${a.revision}:${key}`, maxAttempts: AI_MAX_ATTEMPTS });
}

/** `ai.backfill`: a queued segment of the last 7 days whose job is missing or finished gets a job again. */
export async function backfill(): Promise<number> {
  return db.transaction(async tx => {
    const rows = await tx.execute<{ segment_id: string; generation: number }>(sql`
      SELECT a.segment_id, a.ownership_generation AS generation FROM call_ai a LEFT JOIN job_outbox j ON j.id = a.job_id
      WHERE a.state = 'queued' AND a.created_at > clock_timestamp() - interval '7 days' AND a.updated_at < clock_timestamp() - interval '15 minutes'
        AND (j.id IS NULL OR j.status = 'done') FOR UPDATE OF a SKIP LOCKED LIMIT 100`);
    let n = 0;
    for (const r of rows) {
      // Review 7b C1: judged again before it is queued again — never trusted from the import.
      const judged = await judge(tx, r.segment_id);
      if (!judged?.verdict.eligible) {
        await tx.update(callAi).set({ state: "excluded", excludedReason: judged?.verdict.eligible === false ? judged.verdict.reason : "recording_failed",
          ownershipGeneration: r.generation + 1, updatedAt: new Date() }).where(eq(callAi.segmentId, r.segment_id));
        continue;
      }
      const jobId = await aiOutbox.enqueueJob(tx, "ai.transcribe", { segmentId: r.segment_id, ownershipGeneration: r.generation },
        { idempotencyKey: `ai.transcribe:${r.segment_id}:${r.generation}:redrive:${Date.now()}`, maxAttempts: AI_MAX_ATTEMPTS });
      if (jobId) { await tx.update(callAi).set({ jobId, updatedAt: new Date() }).where(eq(callAi.segmentId, r.segment_id)); n++; }
    }
    // Stage 7c: a segment waiting on its summary whose analyze job is gone gets one again, for its latest transcript.
    const analysing = await tx.execute<{ segment_id: string; generation: number; transcript_id: string; revision: number }>(sql`
      SELECT a.segment_id, a.ownership_generation AS generation, t.id AS transcript_id, t.revision
      FROM call_ai a LEFT JOIN job_outbox j ON j.id = a.job_id
      JOIN LATERAL (SELECT id, revision FROM transcripts WHERE segment_id = a.segment_id AND deleted_at IS NULL ORDER BY revision DESC LIMIT 1) t ON TRUE
      WHERE a.state = 'analysing' AND a.created_at > clock_timestamp() - interval '7 days' AND a.updated_at < clock_timestamp() - interval '15 minutes'
        AND (j.id IS NULL OR j.status = 'done') FOR UPDATE OF a SKIP LOCKED LIMIT 100`);
    for (const r of analysing) {
      const jobId = await enqueueAnalyze(tx, { segmentId: r.segment_id, generation: r.generation, transcriptId: r.transcript_id, revision: r.revision },
        `redrive:${Date.now()}`);
      if (jobId) { await tx.update(callAi).set({ jobId, updatedAt: new Date() }).where(eq(callAi.segmentId, r.segment_id)); n++; }
    }
    return n;
  });
}

/**
 * Settings → AI's Retry: a failed or dead job starts again, fresh attempts, under a new ownership generation — so if the
 * old run is somehow still talking to the vendor, what it gets back is discarded. Review 7b C1: the call is judged
 * again first, with the same `eligibility()` as the import; one that may no longer go is excluded with its reason, and
 * Retry says so. Only an AI job of this tenant's call can be retried: a transcription, or (stage 7c) a summary — which
 * goes again on the segment's latest transcript, and only while the tenant still summarises.
 */
export type RetryResult = { status: "queued" } | { status: "not_found" } | { status: "not_retryable" } | { status: "excluded"; reason: string };
export async function retryAiJob(actor: { userId: string; log: (tx: DbOrTx) => Promise<void> }, tenantId: string, jobId: string): Promise<RetryResult> {
  return db.transaction(async tx => {
    const [job] = await tx.select().from(jobOutbox).where(eq(jobOutbox.id, jobId)).for("update");
    const segmentId = typeof job?.payload.segmentId === "string" ? job.payload.segmentId : null;
    if (!job || (job.kind !== "ai.transcribe" && job.kind !== "ai.analyze") || !segmentId) return { status: "not_found" } as const;
    await lockAiPolicy(tx, tenantId);
    const [row] = await tx.select().from(callAi).where(and(eq(callAi.segmentId, segmentId), eq(callAi.tenantId, tenantId))).for("update");
    if (!row) return { status: "not_found" } as const;
    if (!["failed", "dead"].includes(job.status)) return { status: "not_retryable" } as const;
    const generation = row.ownershipGeneration + 1;
    const judged = await judge(tx, segmentId);
    if (!judged?.verdict.eligible) {
      const reason = judged?.verdict.eligible === false ? judged.verdict.reason : "recording_failed";
      await tx.update(callAi).set({ ownershipGeneration: generation, state: "excluded", failureCode: null, excludedReason: reason, updatedAt: new Date() })
        .where(eq(callAi.segmentId, segmentId));
      await actor.log(tx);
      return { status: "excluded", reason } as const;
    }
    if (job.kind === "ai.analyze") {
      // Stage 7c: the summary goes again on the latest live transcript, to whatever model Admin routes Cape's summaries to now.
      const policy = await readAiPolicy(tx, tenantId);
      const [t] = await tx.execute<{ id: string; revision: number }>(sql`SELECT id, revision FROM transcripts WHERE segment_id = ${segmentId}
        AND deleted_at IS NULL ORDER BY revision DESC LIMIT 1`);
      if (!policy?.summarise || !t) return { status: "not_retryable" } as const;
      await tx.update(callAi).set({ ownershipGeneration: generation, state: "analysing", failureCode: null, excludedReason: null, jobId, updatedAt: new Date() })
        .where(eq(callAi.segmentId, segmentId));
      await tx.update(jobOutbox).set({ payload: { ...job.payload, ownershipGeneration: generation, transcriptId: t.id, revision: t.revision } })
        .where(eq(jobOutbox.id, jobId));
    } else {
      await tx.update(callAi).set({ ownershipGeneration: generation, state: "queued", failureCode: null, excludedReason: null, jobId, updatedAt: new Date() })
        .where(eq(callAi.segmentId, segmentId));
      await tx.update(jobOutbox).set({ payload: { ...job.payload, ownershipGeneration: generation } }).where(eq(jobOutbox.id, jobId));
    }
    if (!await aiOutbox.retryJob(tx, jobId)) return { status: "not_retryable" } as const;
    await actor.log(tx);
    return { status: "queued" } as const;
  });
}

export type AiJobHandler = (job: JobRow, signal: AbortSignal) => Promise<void>;

export interface AiRunner {
  /** One pass: reap, close what died, the hourly backfill, then up to `AI_BATCH` jobs. */
  pass(stopped: () => boolean): Promise<void>;
  /** Abort the job in flight (it is released, not failed); the caller then awaits the pass. */
  abort(): void;
}

export function aiRunner(owner: EngineLease, handlers: { transcribe: AiJobHandler; analyze?: AiJobHandler },
  opts: { workerId?: string; now?: () => Date } = {}): AiRunner {
  const verdicts = new Map<string, Verdict>();
  const controller = new AbortController();
  const workerId = opts.workerId ?? `${hostname()}:${process.pid}:engine-ai`;
  const outbox = { ...aiOutbox, failJob: failWith(verdicts) };
  const worker = createJobWorker<DbOrTx>({ outbox, dispatch: async () => {} });
  async function dispatch(job: JobRow): Promise<void> {
    try {
      if (controller.signal.aborted) throw new AiJobReleased();
      if (job.kind === "ai.transcribe") await handlers.transcribe(job, controller.signal);
      else if (job.kind === "ai.analyze" && handlers.analyze) await handlers.analyze(job, controller.signal);
      else if (job.kind === "ai.backfill") await backfill();
      else throw new AiJobError("internal_error", false, `no handler for ${job.kind}`);
    } catch (error) {
      if (error instanceof AiJobReleased || controller.signal.aborted) { verdicts.set(job.id, { kind: "release" }); throw error; }
      const code = error instanceof AiJobError ? error.code : "internal_error";
      const terminal = error instanceof AiJobError ? !error.retryable : false;
      // Review M1 (security): the job keeps this; a failed query's params never reach it.
      const detail = logSafe(error).replace(new RegExp(`^${code}: ?`), "");
      verdicts.set(job.id, { kind: "fail", code, terminal, detail });
      const segmentId = typeof job.payload.segmentId === "string" ? job.payload.segmentId : null;
      if (segmentId && (terminal || job.attempts >= job.maxAttempts))
        await markFailed(owner, segmentId, Number(job.payload.ownershipGeneration), code, job.attempts)
          .catch(e => console.error(`Cape AI: could not mark ${segmentId} failed: ${logSafe(e)}`));
      // Review 7b (minor): waiting out a backoff is not "Transcribing" — the call reads "Queued for AI" until the next try.
      else if (segmentId) await db.update(callAi).set({ state: "queued", updatedAt: new Date() }).where(and(eq(callAi.segmentId, segmentId),
        eq(callAi.ownershipGeneration, Number(job.payload.ownershipGeneration)), eq(callAi.state, "transcribing")));
      throw error;
    }
  }
  let lastBackfillHour = "";
  return {
    abort: () => controller.abort(),
    async pass(stopped) {
      await aiOutbox.reapStuckJobs(db);
      await closeDeadJobs(owner);
      const hour = (opts.now?.() ?? new Date()).toISOString().slice(0, 13);
      if (hour !== lastBackfillHour) {
        await aiOutbox.enqueueJob(db, "ai.backfill", {}, { idempotencyKey: `ai.backfill:${hour}`, maxAttempts: 1 });
        // Review 7b (minor): finished AI jobs go after 30 days (the call keeps its state; `job_outbox` stops growing).
        await db.execute(sql`DELETE FROM job_outbox WHERE kind IN ('ai.transcribe', 'ai.analyze', 'ai.backfill') AND status = 'done'
          AND done_at < now() - interval '30 days'`);
        lastBackfillHour = hour;
      }
      if (stopped()) return;
      // Stage 9: `job_outbox` also carries the Fennec deliveries (`lib/fennec/deliver.ts`), leased by their own runner.
      const jobs = await aiOutbox.leaseJobs(db, workerId, AI_BATCH, undefined, AI_JOB_KINDS);
      if (jobs.length) await worker.processBatch(db, jobs, { dispatch });
    },
  };
}

/** The AI jobs, newest first, for Settings → AI. */
export async function listAiJobs(tenantId: string, status?: string) {
  const rows = await db.execute<{ id: string; kind: string; status: string; attempts: number; max_attempts: number; last_error: string | null;
    run_at: Date; created_at: Date; done_at: Date | null; interaction_id: string | null; segment_id: string | null; call_state: string | null }>(sql`
    SELECT j.id, j.kind, j.status, j.attempts, j.max_attempts, j.last_error, j.run_at, j.created_at, j.done_at,
      a.interaction_id, a.segment_id, a.state AS call_state
    FROM job_outbox j LEFT JOIN call_ai a ON a.segment_id = j.payload->>'segmentId'
    WHERE j.kind IN ('ai.transcribe', 'ai.analyze') AND a.tenant_id = ${tenantId}
      ${status ? sql`AND j.status = ${status}` : sql``}
    ORDER BY j.created_at DESC LIMIT 200`);
  return rows.map(r => ({ id: r.id, kind: r.kind, status: r.status as "pending" | "running" | "done" | "failed" | "dead", attempts: r.attempts,
    maxAttempts: r.max_attempts, code: jobCode(r.last_error), runAt: new Date(r.run_at).toISOString(), createdAt: new Date(r.created_at).toISOString(),
    doneAt: r.done_at ? new Date(r.done_at).toISOString() : null, interactionId: r.interaction_id, segmentId: r.segment_id,
    callState: r.call_state as never, retryable: r.status === "failed" || r.status === "dead" }));
}

