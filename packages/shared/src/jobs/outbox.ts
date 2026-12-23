/**
 * Enqueue in the SAME transaction as the domain write, so a crash can never lose or double-run a job. The worker
 * leases with FOR UPDATE SKIP LOCKED; the claim commits before any handler runs, and handlers run outside any DB
 * transaction.
 * `leaseJobs` is raw SQL against a table named `job_outbox`: Drizzle's builder cannot express the lease.
 */

import { and, desc, eq, inArray, lte, sql as dsql, type SQL } from "drizzle-orm";

import { OUTBOX_RETRY, type RetryPolicy } from "./retry.ts";
import { retryAtSql } from "./retry-sql.ts";

/** A Drizzle column, unopened: see `mcp/audit-rail.ts` on why it is `any`. */
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type Col = any;

/** The product's `job_outbox` table. */
export interface JobOutboxTable {
  id: Col;
  kind: Col;
  payload: Col;
  runAt: Col;
  status: Col;
  attempts: Col;
  maxAttempts: Col;
  idempotencyKey: Col;
  lastError: Col;
  lockedAt: Col;
  lockedBy: Col;
  leaseGeneration: Col;
  leaseExpiresAt: Col;
  doneAt: Col;
  /**
   * The queue partition (`text NOT NULL DEFAULT 'default'`). Needed only by a product that passes `queue` to
   * `enqueueJob`.
   */
  queue?: Col;
  /** Drizzle's row type, so `listJobs` returns the product's own rows. */
  $inferSelect: unknown;
}

/** The query builders this file drives, with the table types erased (see `mcp/audit-rail.ts`). */
/* eslint-disable @typescript-eslint/no-explicit-any */
interface AnyDb {
  select: (fields?: Record<string, unknown>) => any;
  insert: (table: unknown) => any;
  update: (table: unknown) => any;
  execute: (query: unknown) => Promise<unknown>;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export interface EnqueueOptions {
  runAt?: Date;
  idempotencyKey?: string;
  maxAttempts?: number;
  /** The queue this job leases from. Needs the table's `queue` column. Omitted: the column default applies. */
  queue?: string;
}

export interface LeaseOptions {
  /** Lease only jobs on these queues. Omitted: every job. */
  queues?: readonly string[];
}

export interface JobRow {
  id: string;
  kind: string;
  payload: Record<string, unknown>;
  attempts: number;
  maxAttempts: number;
  lockedBy: string;
  leaseGeneration: number;
  leaseExpiresAt: Date;
}

type JobLease = Pick<JobRow, "id" | "lockedBy" | "leaseGeneration">;

export const LEASE_SECONDS = 60;

export interface JobOutboxOptions<TDb, TKind extends string> {
  table: JobOutboxTable;
  /** The product's own id generator, for job rows. */
  newJobId: () => string;
  /**
   * Called once per job the reaper moved straight to `dead`, after the reap commits. Such a job never reached its
   * handler's failure branch, so nothing that branch would have alerted fired.
   */
  onReapedToDead?: (job: { id: string; kind: string }, db: TDb) => Promise<void>;
  /**
   * When a failed job runs again, and the default attempts budget for `enqueueJob`. Default `OUTBOX_RETRY`:
   * 2^attempts minutes, five attempts.
   */
  retryPolicy?: RetryPolicy;
  /** The lease `leaseJobs` and `renewJobLease` grant when the call names none. Default `LEASE_SECONDS`. */
  leaseSeconds?: number;
  /**
   * The enum type of `status`, when it is one. A CASE of string literals is text, which Postgres will not assign to
   * an enum column (42804), so it is cast.
   */
  statusEnum?: string;
  /**
   * The reaper sets an expired lease `failed` and backs it off by the policy, instead of `pending` and due at once,
   * so a handler that hangs waits between runs as a thrown one does.
   */
  reapWithBackoff?: boolean;
  /**
   * `pg_notify(channel, <queue>)` in the enqueuing transaction: delivered at commit, never for a rollback. Ends the
   * idle wait of a worker with the matching `wake`. Omitted: no NOTIFY.
   */
  notify?: { channel: string };
}

export interface JobOutbox<TDb, TKind extends string, TRow = unknown> {
  /** Null → duplicate idempotency key, already enqueued. */
  enqueueJob(
    tx: TDb,
    kind: TKind,
    payload: Record<string, unknown>,
    opts?: EnqueueOptions,
  ): Promise<string | null>;
  /**
   * Marks up to `batch` due jobs running. The single UPDATE is its own transaction, so the claim is committed before
   * this resolves and no lock is held during handler work.
   */
  leaseJobs(
    db: TDb,
    workerId: string,
    batch?: number,
    leaseSeconds?: number,
    /**
     * Only these kinds; omitted, any. Two workers over one table must each name theirs, so neither leases a job it has
     * no handler for.
     */
    kinds?: readonly string[],
    opts?: LeaseOptions,
  ): Promise<JobRow[]>;
  renewJobLease(db: TDb, job: JobRow, now?: Date, leaseSeconds?: number): Promise<boolean>;
  /**
   * Back to the queue as if never leased: pending, its attempt refunded. For a worker draining (`./drain.ts`). False
   * = ownership lost.
   */
  releaseJob(db: TDb, job: JobLease): Promise<boolean>;
  /** False = ownership was lost (reaped and re-leased elsewhere); no-op. */
  completeJob(db: TDb, job: JobLease): Promise<boolean>;
  /**
   * Backoff by `retryPolicy` (default 2^attempts minutes); dead at maxAttempts. `retryAfterMs` is a server's
   * Retry-After, honoured when the policy says so. False = ownership was lost; no-op.
   */
  failJob(db: TDb, job: JobLease, err: string, opts?: { retryAfterMs?: number }): Promise<boolean>;
  /**
   * Expired leases go back to pending, unless the attempts budget is spent: then the job is dead, or a handler that
   * crashes the worker would cycle forever.
   */
  reapStuckJobs(db: TDb): Promise<number>;
  /**
   * Operator retry of a failed or dead job: fresh attempts budget, due immediately. False = not retryable (absent,
   * or pending/running/done).
   */
  retryJob(dbx: TDb, id: string): Promise<boolean>;
  /** Newest-first (by run_at) listing for the jobs dashboard; limit default 200, max 500. */
  listJobs(dbx: TDb, opts?: { status?: string; limit?: number }): Promise<TRow[]>;
}

export function createJobOutbox<TDb, TKind extends string, TTable extends JobOutboxTable>(
  options: JobOutboxOptions<TDb, TKind> & { table: TTable },
): JobOutbox<TDb, TKind, TTable["$inferSelect"]> {
  const { table, newJobId, onReapedToDead, notify } = options;
  const policy = options.retryPolicy ?? OUTBOX_RETRY;
  const defaultLeaseSeconds = options.leaseSeconds ?? LEASE_SECONDS;
  const asDb = (dbx: TDb) => dbx as unknown as AnyDb;
  if (options.statusEnum !== undefined && !/^[a-z_][a-z0-9_]*$/.test(options.statusEnum)) {
    throw new Error(`createJobOutbox: statusEnum ${JSON.stringify(options.statusEnum)} is not a type name`);
  }
  /** `case when attempts >= max_attempts then 'dead' else <otherwise> end`, cast to the enum if there is one. */
  function deadOr(otherwise: "failed" | "pending"): SQL {
    const expr = dsql`case when attempts >= max_attempts then 'dead' else ${dsql.raw(`'${otherwise}'`)} end`;
    return options.statusEnum ? dsql`(${expr})::${dsql.raw(options.statusEnum)}` : expr;
  }

  /**
   * The row must still be running under THIS worker's exact lease generation. A stale holder can't renew, complete
   * or fail a job another worker re-leased: this is what prevents a double dispatch.
   */
  function ownedBy(job: JobLease) {
    return and(
      eq(table.id, job.id),
      eq(table.status, "running"),
      eq(table.lockedBy, job.lockedBy),
      eq(table.leaseGeneration, job.leaseGeneration),
    );
  }

  async function enqueueJob(
    tx: TDb,
    kind: TKind,
    payload: Record<string, unknown>,
    opts: EnqueueOptions = {},
  ): Promise<string | null> {
    if (opts.queue !== undefined && !table.queue) {
      throw new Error("enqueueJob: this job_outbox table has no queue column");
    }
    const rows = (await asDb(tx)
      .insert(table)
      .values({
        id: newJobId(),
        kind,
        payload,
        runAt: opts.runAt ?? new Date(),
        idempotencyKey: opts.idempotencyKey,
        maxAttempts: opts.maxAttempts ?? policy.maxAttempts ?? 5,
        ...(opts.queue !== undefined ? { queue: opts.queue } : {}),
      })
      .onConflictDoNothing({ target: table.idempotencyKey })
      .returning({ id: table.id })) as Array<{ id: string }>;
    const id = rows[0]?.id ?? null;
    // A duplicate idempotency key enqueued nothing, so it wakes nobody.
    if (id !== null && notify) {
      await asDb(tx).execute(dsql`SELECT pg_notify(${notify.channel}, ${opts.queue ?? "default"})`);
    }
    return id;
  }

  async function leaseJobs(
    db: TDb,
    workerId: string,
    batch = 10,
    leaseSeconds = defaultLeaseSeconds,
    kinds?: readonly string[],
    opts: LeaseOptions = {},
  ): Promise<JobRow[]> {
    if (opts.queues !== undefined && opts.queues.length === 0) {
      throw new Error("leaseJobs: queues must name at least one queue");
    }
    if (opts.queues !== undefined && !table.queue) {
      throw new Error("leaseJobs: this job_outbox table has no queue column");
    }
    const kindFilter = kinds
      ? kinds.length
        ? dsql`AND kind IN (${dsql.join(
            kinds.map((k) => dsql`${k}`),
            dsql`, `,
          )})`
        : dsql`AND FALSE`
      : dsql``;
    // An absent queue filter renders as nothing.
    const queueFilter = opts.queues ? dsql`AND queue IN ${opts.queues} ` : dsql.empty();
    const rows = await asDb(db).execute(dsql`
      UPDATE job_outbox SET
        status = 'running',
        attempts = attempts + 1,
        locked_at = now(),
        locked_by = ${workerId},
        lease_generation = lease_generation + 1,
        lease_expires_at = now() + make_interval(secs => ${leaseSeconds})
      WHERE id IN (
        SELECT id FROM job_outbox
        WHERE status IN ('pending', 'failed') AND run_at <= now() ${queueFilter}${kindFilter}
        ORDER BY run_at ASC
        LIMIT ${batch}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id, kind, payload, attempts, max_attempts, locked_by,
        lease_generation, lease_expires_at
    `);
    return (rows as Array<Record<string, unknown>>).map((r) => ({
      id: r.id as string,
      kind: r.kind as string,
      payload: (r.payload ?? {}) as Record<string, unknown>,
      attempts: Number(r.attempts),
      maxAttempts: Number(r.max_attempts),
      lockedBy: r.locked_by as string,
      leaseGeneration: Number(r.lease_generation),
      leaseExpiresAt: new Date(String(r.lease_expires_at)),
    }));
  }

  async function renewJobLease(
    db: TDb,
    job: JobRow,
    now = new Date(),
    leaseSeconds = defaultLeaseSeconds,
  ): Promise<boolean> {
    const leaseExpiresAt = new Date(now.getTime() + leaseSeconds * 1000);
    const rows = (await asDb(db)
      .update(table)
      .set({ lockedAt: now, leaseExpiresAt })
      .where(ownedBy(job))
      .returning({ id: table.id })) as unknown[];
    if (rows.length === 1) job.leaseExpiresAt = leaseExpiresAt;
    return rows.length === 1;
  }

  async function releaseJob(db: TDb, job: JobLease): Promise<boolean> {
    const rows = (await asDb(db)
      .update(table)
      .set({
        status: "pending",
        attempts: dsql`greatest(attempts - 1, 0)`,
        lockedAt: null,
        lockedBy: null,
        leaseExpiresAt: null,
      })
      .where(ownedBy(job))
      .returning({ id: table.id })) as unknown[];
    return rows.length === 1;
  }

  async function completeJob(db: TDb, job: JobLease): Promise<boolean> {
    const rows = (await asDb(db)
      .update(table)
      .set({
        status: "done",
        doneAt: new Date(),
        lockedAt: null,
        lockedBy: null,
        leaseExpiresAt: null,
      })
      .where(ownedBy(job))
      .returning({ id: table.id })) as unknown[];
    return rows.length === 1;
  }

  async function failJob(
    db: TDb,
    job: JobLease,
    err: string,
    opts: { retryAfterMs?: number } = {},
  ): Promise<boolean> {
    const message = err.slice(0, 2000);
    const rows = (await asDb(db)
      .update(table)
      .set({
        status: deadOr("failed"),
        lastError: message,
        runAt: retryAtSql(policy, dsql`attempts`, opts),
        lockedAt: null,
        lockedBy: null,
        leaseExpiresAt: null,
      })
      .where(ownedBy(job))
      .returning({ id: table.id })) as unknown[];
    return rows.length === 1;
  }

  async function reapStuckJobs(db: TDb): Promise<number> {
    const rows = (await asDb(db)
      .update(table)
      .set({
        status: deadOr(options.reapWithBackoff ? "failed" : "pending"),
        lastError: "lease expired (worker crash?)",
        ...(options.reapWithBackoff ? { runAt: retryAtSql(policy, dsql`attempts`) } : {}),
        lockedAt: null,
        lockedBy: null,
        leaseExpiresAt: null,
      })
      .where(and(eq(table.status, "running"), lte(table.leaseExpiresAt, new Date())))
      .returning({ id: table.id, kind: table.kind, status: table.status })) as Array<{
      id: string;
      kind: string;
      status: string;
    }>;
    if (onReapedToDead) {
      for (const r of rows) {
        if (r.status !== "dead") continue;
        await onReapedToDead({ id: r.id, kind: r.kind }, db);
      }
    }
    return rows.length;
  }

  async function retryJob(dbx: TDb, id: string): Promise<boolean> {
    const rows = (await asDb(dbx)
      .update(table)
      .set({
        status: "pending",
        attempts: 0,
        runAt: dsql`now()`,
        lastError: null,
      })
      .where(and(eq(table.id, id), inArray(table.status, ["failed", "dead"])))
      .returning({ id: table.id })) as unknown[];
    return rows.length === 1;
  }

  async function listJobs(
    dbx: TDb,
    opts: { status?: string; limit?: number } = {},
  ): Promise<TTable["$inferSelect"][]> {
    const limit = Math.min(opts.limit ?? 200, 500);
    return asDb(dbx)
      .select()
      .from(table)
      .where(opts.status ? eq(table.status, opts.status) : undefined)
      .orderBy(desc(table.runAt))
      .limit(limit);
  }

  return {
    enqueueJob,
    leaseJobs,
    renewJobLease,
    releaseJob,
    completeJob,
    failJob,
    reapStuckJobs,
    retryJob,
    listJobs,
  };
}
