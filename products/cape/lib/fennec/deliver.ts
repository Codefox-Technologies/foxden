import { hostname } from "node:os";
import { and, eq, sql } from "drizzle-orm";
import { ZodError } from "zod";
import { createJobOutbox, type JobRow } from "@codefox/shared/jobs/outbox.ts";
import { askPeer } from "@codefox/shared/suite/call.ts";
import { callTell } from "@codefox/shared/suite/fennec-messages.ts";
import { env, type Env } from "@/lib/config/env";
import { db, type DbOrTx, type Tx } from "@/lib/db/client";
import { jobOutbox } from "@/lib/db/schema/ops";
import { fennecDeliveries, type FennecEventType } from "@/lib/db/schema/fennec";
import { decide } from "@/lib/engine/decide";
import type { EngineLease } from "@/lib/engine/lease";
import { newId } from "@/lib/ids";
import { customerCallSql, fennecLinkOnSql, recordingSettledSql, wrapUpSettledSql } from "@/lib/calls/customer";
import type { TranscriptChannel } from "@/lib/db/schema/ai";
import { completedEvent, type CompletedTrigger } from "./facts";
import { analyzedEvent, deletedEvent } from "./events";
import { activeLink, capeOrigin, FENNEC_DELIVER_KIND, fennecPeer } from "./settings";
import { pruneMatches } from "./lookup";
import { REFUSALS_PAUSE_MS, tellRefusals } from "./refusals";

/**
 * Plan 06 §3 "Delivery": every settled call goes to Fennec exactly once, survives a crash, and is retried until Fennec
 * takes it or says no.
 *
 * **What decides a call is ready** is the log, read by `exportCalls` beside the engine's tick: the call is closed and
 * (in this order) its owner's wrap-up is saved (before or after the close), it was an outbound call nobody answered, an inbound call
 * no agent took (missed, or a voicemail), or it ended an hour ago with no wrap-up (sent with no disposition). A call
 * whose recording is still being imported waits for it (at most 15 minutes). Only calls that ended after the client's
 * link was switched on go, and never an internal one. The trigger facts are append-only rows already committed by the
 * engine, so reading them is as durable as writing the delivery in the same transaction would be — and it keeps the
 * engine's decisions free of a second product's concerns.
 *
 * **One `call.completed` per call** is a database fact (`fennec_deliveries_one_completed`), and its idempotency key is
 * the one Fennec recomputes from the body (`cape:call.completed:<interaction>`), so even a delivery Fennec took twice is
 * one row there. Each delivery row and its `fennec.deliver` job are written in one transaction on the shared outbox.
 *
 * **The POST** (`deliverJob`): 2xx — including Fennec's `{replay: true}` — is delivered. A 4xx other than 408/429 is a
 * contract bug, not a blip: dead at once, with the code; so is a call whose facts the contract will not carry
 * (`unbuildable`), and no call that cannot be queued holds up the ones after it. Anything else (5xx, timeout, refused connection) retries on
 * the shared outbox's backoff, 2^n minutes, up to 12 attempts (about 2.8 days), then dead. `call.analyzed` is sent only
 * once its call's `call.completed` was taken (Fennec updates the row it made). A dead delivery raises one lead alert an
 * hour at most ("Fennec hasn't taken 3 calls"); Settings → Recording and AI lists it with Send again.
 */
const FENNEC_MAX_ATTEMPTS = 12;
const FENNEC_TIMEOUT_MS = 10_000;
/** Plan 06 §3: an answered call with no wrap-up goes this long after it ended; a recording still importing holds it back at most so long (`@/lib/calls/customer`). */

export const fennecOutbox = createJobOutbox<DbOrTx, typeof FENNEC_DELIVER_KIND, typeof jobOutbox>({ table: jobOutbox, newJobId: () => newId("job") });

interface QueueInput { tenantId: string; clientId: string; interactionId: string; type: FennecEventType; eventId: string;
  trigger?: CompletedTrigger | null; body: Record<string, unknown> }

/** The delivery row and its job, in the caller's transaction. Null: already queued (the key). */
async function queue(tx: Tx, q: QueueInput): Promise<string | null> {
  const id = newId("fdl");
  const [row] = await tx.insert(fennecDeliveries).values({ id, tenantId: q.tenantId, clientId: q.clientId, interactionId: q.interactionId,
    eventType: q.type, eventId: q.eventId, idempotencyKey: `cape:${q.type}:${q.eventId}`, trigger: q.trigger ?? null, body: q.body })
    .onConflictDoNothing().returning({ id: fennecDeliveries.id });
  if (!row) return null;
  const jobId = await fennecOutbox.enqueueJob(tx, FENNEC_DELIVER_KIND, { deliveryId: id },
    { idempotencyKey: `fennec.deliver:${id}`, maxAttempts: FENNEC_MAX_ATTEMPTS });
  await tx.update(fennecDeliveries).set({ jobId }).where(eq(fennecDeliveries.id, id));
  return id;
}

/**
 * An event that could not be queued. Refused by the contract, it would be refused on every pass: a dead delivery says so,
 * and to the leads. Anything else is said in the log and met again next pass. Either way the pass goes on.
 */
async function unbuildable(error: unknown, q: Omit<QueueInput, "body">, owner: EngineLease | null | undefined): Promise<null> {
  console.error(`Cape Fennec export: ${q.type} ${q.eventId} not queued: ${error instanceof ZodError
    ? error.issues.map(i => `${i.path.join(".")} ${i.code}`).join(", ") : error instanceof Error ? error.message : String(error)}`);
  if (!(error instanceof ZodError)) return null;
  const [row] = await db.insert(fennecDeliveries).values({ id: newId("fdl"), tenantId: q.tenantId, clientId: q.clientId, interactionId: q.interactionId,
    eventType: q.type, eventId: q.eventId, idempotencyKey: `cape:${q.type}:${q.eventId}`, trigger: q.trigger ?? null, body: null,
    state: "dead", lastCode: "not_sendable", deadAt: sql`clock_timestamp()` }).onConflictDoNothing().returning({ id: fennecDeliveries.id });
  if (row && owner) await alertLeads(owner, q.tenantId, q.clientId);
  return null;
}

export interface ExportOptions { storageDir: string; now?: () => Date; limit?: number; env?: Env;
  /** Who tells the leads of a call that cannot be sent; none in a test that does not look. */
  owner?: EngineLease | null }
export interface ExportReport { completed: number; analyzed: number; deleted: number }

/** One pass: queue what has become ready. Nothing at all while the instance has no Fennec link. */
export async function exportCalls(opts: ExportOptions): Promise<ExportReport> {
  const e = opts.env ?? env();
  const report: ExportReport = { completed: 0, analyzed: 0, deleted: 0 };
  if (!fennecPeer(e)) return report;
  const now = opts.now ?? (() => new Date());
  const limit = opts.limit ?? 50;
  const selfDial = e.CAPE_TEST_ONLY_SELF_DIAL_E164 ?? null;

  const ready = await db.execute<{ id: string; client_id: string; tenant_id: string; trigger: CompletedTrigger }>(sql`
    SELECT * FROM (SELECT i.id, i.client_id, i.tenant_id, i.closed_at, ${wrapUpSettledSql} AS trigger
      FROM interactions i
      JOIN fennec_links f ON f.client_id = i.client_id AND ${fennecLinkOnSql}
      LEFT JOIN caller_numbers cn ON cn.interaction_id = i.id
      WHERE i.state = 'closed' AND i.closed_at > clock_timestamp() - interval '7 days'
        AND NOT EXISTS (SELECT 1 FROM fennec_deliveries d WHERE d.interaction_id = i.id AND d.event_type = 'call.completed')
        -- A customer's call: not internal, and an outbound one placed. A recording still importing holds it back a while.
        AND ${customerCallSql(selfDial)}
        AND ${recordingSettledSql}
    ) c WHERE c.trigger IS NOT NULL ORDER BY c.closed_at LIMIT ${limit}`);
  for (const r of ready) {
    const call = { tenantId: r.tenant_id, clientId: r.client_id, interactionId: r.id, type: "call.completed", eventId: r.id, trigger: r.trigger } as const;
    const queued = await db.transaction(async tx => {
      const link = await activeLink(tx, r.client_id, e);
      if (!link) return null;
      const body = await completedEvent(tx, r.id, { link, storageDir: e.STORAGE_DIR, capeOrigin: capeOrigin(e), selfDialE164: selfDial, now: now(), trigger: r.trigger })
        .catch(error => { if (error instanceof Error && /^internal_call/.test(error.message)) return null; throw error; });
      return body ? queue(tx, { ...call, body }) : null;
    }).catch(error => unbuildable(error, call, opts.owner));
    if (queued) report.completed++;
  }

  // The latest transcript of each call Fennec holds, once its AI work is finished (with or without a summary).
  const analyses = await db.execute<{ interaction_id: string; client_id: string; tenant_id: string; event_id: string; channels: TranscriptChannel[] | null;
    summary: string[] | null; follow_up: string | null }>(sql`
    SELECT * FROM (SELECT DISTINCT ON (d.interaction_id) d.interaction_id, d.client_id, d.tenant_id, COALESCE(a.id, t.id) AS event_id,
        t.channels, a.summary, a.follow_up
      FROM fennec_deliveries d
      JOIN transcripts t ON t.interaction_id = d.interaction_id AND t.deleted_at IS NULL
      JOIN call_ai ca ON ca.segment_id = t.segment_id AND ca.state = 'ready'
      LEFT JOIN call_analyses a ON a.transcript_id = t.id AND a.deleted_at IS NULL
      -- AI work ends within days (its backfill looks back 7): older calls are not read again on every pass.
      WHERE d.event_type = 'call.completed' AND d.state = 'delivered' AND d.created_at > clock_timestamp() - interval '14 days'
      ORDER BY d.interaction_id, t.created_at DESC, t.revision DESC) x
    WHERE NOT EXISTS (SELECT 1 FROM fennec_deliveries k WHERE k.idempotency_key = 'cape:call.analyzed:' || x.event_id)
    LIMIT ${limit}`);
  for (const a of analyses) {
    const analysis = { tenantId: a.tenant_id, clientId: a.client_id, interactionId: a.interaction_id, type: "call.analyzed", eventId: a.event_id } as const;
    const queued = await db.transaction(async tx => {
      const link = await activeLink(tx, a.client_id, e);
      if (!link) return null;
      const body = analyzedEvent({ link, id: a.event_id, interactionId: a.interaction_id, channels: a.channels, summary: a.summary, followUp: a.follow_up, now: now() });
      return queue(tx, { ...analysis, body });
    }).catch(error => unbuildable(error, analysis, opts.owner));
    if (queued) report.analyzed++;
  }

  // Retention removed a call Fennec holds: Fennec clears its copy (D28) — whether or not the link is still on.
  const removed = await db.execute<{ interaction_id: string; client_id: string; tenant_id: string; org_id: string | null }>(sql`
    SELECT DISTINCT d.interaction_id, d.client_id, d.tenant_id, d.body->>'orgId' AS org_id
    FROM call_events e JOIN fennec_deliveries d ON d.interaction_id = e.interaction_id
    -- Driven by the deletions themselves (recent ones: a pass every few seconds never misses a week), not by every call ever sent.
    -- Review M5: through call_events_recording_deleted_idx (0072); now(), as a volatile bound is no index condition.
    WHERE e.type = 'recording.deleted' AND e.recorded_at > now() - interval '7 days'
      AND d.event_type = 'call.completed' AND d.state = 'delivered'
      AND NOT EXISTS (SELECT 1 FROM fennec_deliveries k WHERE k.idempotency_key = 'cape:call.deleted:' || d.interaction_id)
    LIMIT ${limit}`);
  for (const r of removed) {
    if (!r.org_id) continue;
    const queued = await db.transaction(async tx => {
      const id = await queue(tx, { tenantId: r.tenant_id, clientId: r.client_id, interactionId: r.interaction_id, type: "call.deleted",
        eventId: r.interaction_id, body: deletedEvent({ orgId: r.org_id!, interactionId: r.interaction_id, now: now() }) });
      // What Cape kept of what it sent is personal data too, and goes with the call's.
      if (id) await tx.update(fennecDeliveries).set({ body: null })
        .where(and(eq(fennecDeliveries.interactionId, r.interaction_id), sql`${fennecDeliveries.eventType} <> 'call.deleted'`));
      return id;
    });
    if (queued) report.deleted++;
  }
  return report;
}

type AttemptOutcome = { kind: "done" } | { kind: "retry"; code: string };
type Fetch = typeof fetch;

/** One POST of one delivery. Never throws for Fennec's answer: the outcome says what the job does next. */
async function attemptDelivery(deliveryId: string, opts: { fetchImpl?: Fetch; env?: Env; lastAttempt: boolean; owner?: EngineLease | null;
  timeoutMs?: number }): Promise<AttemptOutcome> {
  const e = opts.env ?? env();
  const [d] = await db.select().from(fennecDeliveries).where(eq(fennecDeliveries.id, deliveryId));
  if (!d || d.state !== "pending") return { kind: "done" };
  const peer = fennecPeer(e);
  if (!peer) return dead(d, "not_configured", opts.owner);
  // Cape deleted the call's personal data before this went: nothing to send, and nothing for a lead to fix.
  if (!d.body) return dead(d, "gone", null);
  if (d.eventType !== "call.deleted" && !await activeLink(db, d.clientId, e)) return dead(d, "link_off", opts.owner);
  if (d.eventType === "call.analyzed") {
    const [completed] = await db.select({ state: fennecDeliveries.state }).from(fennecDeliveries)
      .where(and(eq(fennecDeliveries.interactionId, d.interactionId), eq(fennecDeliveries.eventType, "call.completed")));
    if (completed?.state !== "delivered") return opts.lastAttempt ? dead(d, "waiting_completed", opts.owner) : { kind: "retry", code: "waiting_completed" };
  }
  const sent = await askPeer(callTell, d.body, {
    from: "cape", to: "fennec", peer, timeoutMs: opts.timeoutMs ?? FENNEC_TIMEOUT_MS, fetchImpl: opts.fetchImpl,
  });
  const code = sent.ok || sent.why === "status" ? String(sent.status) : sent.why;
  await db.update(fennecDeliveries).set({ attempts: sql`${fennecDeliveries.attempts} + 1`, attemptedAt: sql`clock_timestamp()`, lastCode: code })
    .where(eq(fennecDeliveries.id, d.id));
  const status = Number(code);
  if (status >= 200 && status < 300) {
    await db.update(fennecDeliveries).set({ state: "delivered", deliveredAt: sql`clock_timestamp()` })
      .where(and(eq(fennecDeliveries.id, d.id), eq(fennecDeliveries.state, "pending")));
    return { kind: "done" };
  }
  if (status >= 400 && status < 500 && status !== 408 && status !== 429) return dead(d, code, opts.owner);
  return opts.lastAttempt ? dead(d, code, opts.owner) : { kind: "retry", code };
}

/** A delivery that will not go by itself: said on the delivery, and to the leads (one alert an hour at most). */
async function dead(d: typeof fennecDeliveries.$inferSelect, code: string, owner: EngineLease | null | undefined): Promise<AttemptOutcome> {
  const [changed] = await db.update(fennecDeliveries).set({ state: "dead", lastCode: code, deadAt: sql`clock_timestamp()` })
    .where(and(eq(fennecDeliveries.id, d.id), eq(fennecDeliveries.state, "pending"))).returning({ id: fennecDeliveries.id });
  if (changed && owner) await alertLeads(owner, d.tenantId, d.clientId);
  return { kind: "done" };
}

async function alertLeads(owner: EngineLease, tenantId: string, clientId: string): Promise<void> {
  await decide(owner, async dx => {
    const [recent] = await dx.tx.execute(sql`SELECT 1 FROM call_events WHERE type = 'alert.raised' AND client_id = ${clientId}
      AND payload->>'kind' = 'fennec_undelivered' AND recorded_at > clock_timestamp() - interval '1 hour' LIMIT 1`);
    if (recent) return;
    const [n] = await dx.tx.execute<{ calls: number }>(sql`SELECT count(DISTINCT interaction_id)::int AS calls FROM fennec_deliveries
      WHERE client_id = ${clientId} AND state = 'dead'`);
    await dx.event("alert.raised", { kind: "fennec_undelivered", calls: n?.calls ?? 1 }, { tenantId, clientId });
  });
}

/** A pending delivery whose job is gone or dead (reaped on its last attempt by a crash) ends dead too, visibly. */
async function closeOrphans(owner: EngineLease | null): Promise<void> {
  const rows = await db.execute<{ id: string }>(sql`SELECT d.id FROM fennec_deliveries d LEFT JOIN job_outbox j ON j.id = d.job_id
    WHERE d.state = 'pending' AND (j.id IS NULL OR j.status IN ('dead', 'done')) AND d.created_at < clock_timestamp() - interval '1 minute' LIMIT 50`);
  for (const r of rows) {
    const [d] = await db.select().from(fennecDeliveries).where(eq(fennecDeliveries.id, r.id));
    if (d) await dead(d, d.lastCode ?? "worker_crashed", owner);
  }
}

export interface FennecRunner { pass(stopped: () => boolean): Promise<void> }

/**
 * The deliveries' own worker over `job_outbox`, beside the tick (`lib/engine/main.ts`): it leases only `fennec.deliver`
 * jobs (the AI runner leases only its own kinds), so neither takes a job it cannot run. The do-not-call entries Fennec
 * has not taken go first (`./refusals.ts`); a Fennec that does not take one is left alone for a while.
 */
export function fennecRunner(owner: EngineLease | null, opts: { storageDir: string; fetchImpl?: Fetch; env?: Env; workerId?: string; now?: () => Date;
  timeoutMs?: number }): FennecRunner {
  const workerId = opts.workerId ?? `${hostname()}:${process.pid}:engine-fennec`;
  let lastPrune = "";
  let refusalsAfter = 0;
  return {
    async pass(stopped) {
      if (!fennecPeer(opts.env ?? env())) return;
      const hour = (opts.now?.() ?? new Date()).toISOString().slice(0, 13);
      if (hour !== lastPrune) { await pruneMatches(); lastPrune = hour; }
      if (Date.now() >= refusalsAfter) {
        const { refused } = await tellRefusals({ env: opts.env, fetchImpl: opts.fetchImpl, timeoutMs: opts.timeoutMs, stopped });
        if (refused) refusalsAfter = Date.now() + REFUSALS_PAUSE_MS;
      }
      await exportCalls({ storageDir: opts.storageDir, env: opts.env, now: opts.now, owner });
      await fennecOutbox.reapStuckJobs(db);
      await closeOrphans(owner);
      if (stopped()) return;
      const jobs = await fennecOutbox.leaseJobs(db, workerId, 5, undefined, [FENNEC_DELIVER_KIND]);
      for (const job of jobs) await runJob(job);
    },
  };
  async function runJob(job: JobRow): Promise<void> {
    const deliveryId = typeof job.payload.deliveryId === "string" ? job.payload.deliveryId : null;
    try {
      const outcome = deliveryId ? await attemptDelivery(deliveryId, { fetchImpl: opts.fetchImpl, env: opts.env, owner, timeoutMs: opts.timeoutMs,
        lastAttempt: job.attempts >= job.maxAttempts }) : { kind: "done" as const };
      if (outcome.kind === "done") await fennecOutbox.completeJob(db, job);
      else await fennecOutbox.failJob(db, job, outcome.code);
    } catch (error) {
      await fennecOutbox.failJob(db, job, `internal_error: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/** Settings → Recording and AI's Send again: a dead delivery goes again, its attempts fresh. */
export async function sendAgain(tx: Tx, tenantId: string, deliveryId: string): Promise<"queued" | "not_found" | "not_dead" | "gone"> {
  const [d] = await tx.select().from(fennecDeliveries).where(and(eq(fennecDeliveries.id, deliveryId), eq(fennecDeliveries.tenantId, tenantId))).for("update");
  if (!d) return "not_found";
  if (d.state !== "dead") return "not_dead";
  if (!d.body) return "gone";
  const jobId = await fennecOutbox.enqueueJob(tx, FENNEC_DELIVER_KIND, { deliveryId: d.id },
    { idempotencyKey: `fennec.deliver:${d.id}:again:${Date.now()}`, maxAttempts: FENNEC_MAX_ATTEMPTS });
  await tx.update(fennecDeliveries).set({ state: "pending", attempts: 0, lastCode: null, deadAt: null, jobId }).where(eq(fennecDeliveries.id, d.id));
  return "queued";
}
