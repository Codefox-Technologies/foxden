import { and, eq, sql, type SQL } from "drizzle-orm";
import type { RetryPolicy } from "@codefox/shared/jobs/retry.ts";
import { retryAtSql } from "@codefox/shared/jobs/retry-sql.ts";
import { db, type Tx } from "@/lib/db/client";
import { reportAgentBuckets, reportAgentFacts, reportArrivalBuckets, reportAttemptBuckets, reportAttemptFacts, reportClearedFacts, reportContactBuckets, reportContactFacts, reportDays, reportDirty,
  reportFirstContactBuckets, reportSlots, reportVisitBuckets, reportVisitFacts, reportWorklistBuckets, reportWorklistFacts } from "@/lib/db/schema/reports";
import { agentBucketsOf, agentFactsOf, type AgentFact, type ClearedFact } from "./agents";
import { ATTEMPT_SUM_COLUMNS, attemptBucketsOf, attemptFactsOf, counts, type AttemptFact } from "./outbound";
import { classifyVisit, firstContactOf, foldVisits, type Completeness, type VisitFact } from "./metrics";
import { reportingZone } from "./reporting-zone";
import { localDateOf, reportingDay, SLOT_MS, slotStart, ZoneRefused, type ReportDay } from "./zone";
import { logAccess, type RequestMeta } from "@/lib/admin/access-log";
import { logSafe } from "@/lib/log-safe";

/**
 * The Reports projector (plan 02 P3; `02` v4 §10.5, §11.1). It runs in the
 * worker beside the tick (`lib/engine/main.ts`), never inside it, and writes
 * only the `report_*` tables. Three steps, each crash-safe on its own:
 *
 *  1. **Intake.** Read `call_events` past the watermark (`report_cursor`; the
 *     log is the order — `log_position` is allocated under the engine lease's
 *     row lock, so it is commit order) and mark each event's interaction
 *     dirty. The watermark and the marks commit together.
 *  2. **Derive.** For each dirty interaction, re-derive its facts — every
 *     visit that left, the contact, its worklist item — from the rows the
 *     engine keeps with its events (MP-1: the log plus its projections; the
 *     visit row is authoritative for its wait, stage 2a), and replace the old
 *     facts whole. Every slot whose contribution changed, old or new, is
 *     marked stale. A late `queue.left_amended` therefore moves its visit out
 *     of the slot it was counted in and into the new one: both are restated.
 *     LF-3 is decided here, for the whole call: when any slot the change
 *     touches was published and ended more than 48 h before the change
 *     arrived, nothing of it is applied — the call's facts stay as published,
 *     its dirty row is *held* with the slots it would touch, and only an
 *     explicit restatement run (`releaseHeldCalls`) lets it through. Holding
 *     per slot instead (0026) counted a visit moved out of a held slot twice
 *     (review 4a I1); per call, facts and buckets always agree.
 *  3. **Rebucket.** Each stale slot's buckets are recomputed from the facts —
 *     never patched by a delta (LF-2 "re-evaluate, do not patch"). A slot
 *     whose figures changed, because of a fact that arrived after the slot
 *     ended and after they were last computed, is marked restated, with its
 *     version (LF-2 item 5).
 *  4. **Roll up** (0042, plan 02 P6). A slot whose buckets changed marks its
 *     local day (in the reporting zone) stale in the same transaction, and
 *     once the day has ended its rollup (`report_*_days`) is recomputed from
 *     the slot buckets — so a restated slot restates its day, and a report
 *     reads a current day from one row per line × queue instead of up to 100
 *     slots. A report reads a stale day from its slots, so a day not yet
 *     rolled up is slower, never wrong. A held call changes no bucket and so
 *     no day. When the zone changes, every day is redrawn in the new one.
 *  5. **Wake** (0045, plan 02 P5). Agent figures are facts of the call too
 *     (`./agents.ts`): each agent's part in it and the items she cleared. Her
 *     wrap ends at her wrap-up, her next call or the wrap-up grace — and the
 *     grace running out logs nothing, so a call whose wrap is still open is
 *     woken when it runs out (`report_wakes`) and derived again. Nothing else
 *     in the projector is driven by the clock.
 *
 * Failure isolation (review 4a I3). Every derivation and every slot runs in
 * its own transaction through `each` (a try/catch), so one bad call never
 * stops the rest; the watermark has already moved past its events, so nothing
 * is lost and nothing is counted twice. A failing call or slot retries with
 * backoff (2 s doubling to 15 min), never every pass. The projector takes no
 * engine lock of its own: the one way it reaches the lease is the alert sink
 * (`lib/reports/alerts.ts`), called at most once a minute with every failing
 * item not yet alerted — so each is alerted once, and however many fail, the
 * tick meets at most one projector decision a minute. A failing, quarantined
 * or held call is not lag: `projectorState` counts each separately ("N calls
 * not projected"), and an operator can quarantine a call or let it retry
 * (`scripts/reports-projector.ts`, access-logged).
 *
 * Projector transactions serialise on one advisory lock: two workers (or a
 * test and a worker) can never interleave a derivation with a recompute.
 */
export type EachItem = (sweep: string, itemId: string, work: () => Promise<unknown>) => Promise<boolean>;
/** One failing call or slot, as the alert sink is told of it. `interactionId` is set for a call. */
export interface ProjectorAlert { kind: "call" | "slot"; item: string; interactionId: string | null; reason: string | null; attempts: number }
/** Raises the alerts — in the worker, one engine decision (`projectorAlerts`). `more`: failing items alerted only as a count. */
export type AlertSink = (alerts: ProjectorAlert[], more: number) => Promise<void>;
/** LF-3: a late fact up to 48 h after the affected slot ended restates it automatically; later ones wait for an explicit run. */
export const LATE_FACT_WINDOW_MS = 48 * 3_600_000;
/** A failing call or slot is tried again after 2 s, then 4, 8 … up to 15 minutes — never on every pass. */
export const RETRY_BASE_SECONDS = 2;
export const RETRY_MAX_SECONDS = 15 * 60;
/** At most one alert decision this often, however many items fail; each item is alerted once. */
export const ALERT_EVERY_MS = 60_000;
/** Items named one by one in an alert decision; beyond this, the rest as a count. */
export const ALERT_ITEMS = 5;
const SWEEP = "report-projector";
const INTAKE_BATCH = 5_000;
const DERIVE_BATCH = 200;
const REBUCKET_BATCH = 500;
const ROLLUP_BATCH = 200;

const logEach: EachItem = async (sweep, itemId, work) => {
  try { await work(); return true; }
  catch (error) { console.error(`Cape ${sweep}: ${itemId} failed; retried after its backoff: ${logSafe(error)}`); return false; }
};
/** 2 s doubling to 15 minutes: the suite's shared retry policy (`@codefox/shared/jobs/retry.ts`). */
const PROJECTOR_RETRY: RetryPolicy = { baseMs: RETRY_BASE_SECONDS * 1_000, capMs: RETRY_MAX_SECONDS * 1_000 };
/** `attempts` as it was before this failure: 2 s × 2^attempts, at most 15 minutes. */
const backoff = (attempts: SQL) => retryAtSql(PROJECTOR_RETRY, sql`${attempts} + 1`, { from: sql`clock_timestamp()` });
/** An item is due when it has never failed or its backoff has run out. */
const due = (nextAttemptAt: SQL) => sql`(${nextAttemptAt} IS NULL OR ${nextAttemptAt} <= clock_timestamp())`;
const lock = (tx: Tx) => tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('cape/report-projector'))`);
const at = (v: unknown): Date => v instanceof Date ? v : new Date(String(v));
const num = (v: unknown): number | null => v === null || v === undefined ? null : Number(v);

/**
 * Step 5 (0045), taken with the intake: calls whose agent wrap-up grace has run out are marked dirty, as of when it ran
 * out, and derived again. Returns how many were woken.
 */
export async function wakeDue(): Promise<number> {
  return db.transaction(async tx => {
    await lock(tx);
    const [r] = await tx.execute<{ n: number }>(sql`
      WITH due AS (DELETE FROM report_wakes WHERE wake_at <= clock_timestamp() RETURNING interaction_id, wake_at),
        marked AS (INSERT INTO report_dirty (interaction_id, since_position, arrived_at)
          SELECT interaction_id, COALESCE((SELECT log_position FROM report_cursor WHERE id = 'projector'), 0), wake_at FROM due
          ON CONFLICT (interaction_id) DO NOTHING RETURNING 1)
      SELECT count(*)::int AS n FROM due`);
    return r.n;
  });
}

/** Step 1. Returns how many events were read (0 when caught up). */
export async function intakeEvents(limit = INTAKE_BATCH): Promise<number> {
  return db.transaction(async tx => {
    await lock(tx);
    await tx.execute(sql`INSERT INTO report_cursor (id) VALUES ('projector') ON CONFLICT DO NOTHING`);
    const [cursor] = await tx.execute<{ log_position: string }>(sql`SELECT log_position::text FROM report_cursor WHERE id = 'projector' FOR UPDATE`);
    const [read] = await tx.execute<{ through: string | null; n: number }>(sql`
      WITH batch AS (SELECT log_position, interaction_id, recorded_at FROM call_events
          WHERE log_position > ${cursor.log_position}::bigint ORDER BY log_position LIMIT ${limit}),
        marked AS (INSERT INTO report_dirty (interaction_id, since_position, arrived_at)
          SELECT DISTINCT ON (interaction_id) interaction_id, log_position, recorded_at FROM batch WHERE interaction_id IS NOT NULL
          ORDER BY interaction_id, log_position
          ON CONFLICT (interaction_id) DO NOTHING RETURNING 1)
      SELECT max(log_position)::text AS through, count(*)::int AS n FROM batch`);
    if (read.through !== null)
      await tx.execute(sql`UPDATE report_cursor SET log_position = ${read.through}::bigint, advanced_at = clock_timestamp() WHERE id = 'projector'`);
    return read.n;
  });
}

type VisitRow = VisitFact & { cause: string; enteredSlot: Date; class: string; slMet: boolean };
type ContactRow = typeof reportContactFacts.$inferSelect;
type WorklistRow = typeof reportWorklistFacts.$inferSelect;
interface Facts { visits: VisitRow[]; contact: ContactRow | null; worklist: WorklistRow | null; agents: AgentFact[]; cleared: ClearedFact[]; attempts: AttemptFact[] }

/** What one interaction's facts are now, from the engine's rows; `wakeAt`: when an agent's open wrap-up grace runs out. */
async function currentFacts(tx: Tx, interactionId: string): Promise<Facts & { wakeAt: number | null }> {
  const [i] = await tx.execute<{ tenant_id: string; client_id: string; direction: string; state: string; outcome: string | null; started_at: Date;
    number_id: string | null; closed_at: Date | null; closed_recorded_at: Date | null; treatment: string | null; end_cause: string | null;
    number_class: string | null; default_queue: string | null; now: Date }>(sql`
    SELECT i.tenant_id, i.client_id, i.direction, i.state, i.outcome, i.started_at, i.number_id, i.closed_at, clock_timestamp() AS now,
      (SELECT e.recorded_at FROM call_events e WHERE e.interaction_id = i.id AND e.type = 'interaction.closed' ORDER BY e.log_position LIMIT 1) AS closed_recorded_at,
      (SELECT e.payload->>'treatmentReason' FROM call_events e WHERE e.interaction_id = i.id AND e.type = 'inbound.plan_committed' ORDER BY e.log_position LIMIT 1) AS treatment,
      (SELECT l.end_cause FROM legs l WHERE l.interaction_id = i.id AND l.role = 'customer' ORDER BY l.started_at LIMIT 1) AS end_cause,
      (SELECT c.number_class FROM caller_numbers c WHERE c.interaction_id = i.id) AS number_class,
      (SELECT q.id FROM queues q WHERE q.client_id = i.client_id AND q.is_default ORDER BY q.created_at LIMIT 1) AS default_queue
    FROM interactions i WHERE i.id = ${interactionId}`);
  if (!i) return { visits: [], contact: null, worklist: null, agents: [], cleared: [], attempts: [], wakeAt: null }; // gone: whatever it contributed is withdrawn
  const scope = { tenantId: i.tenant_id, clientId: i.client_id, interactionId };
  const numberId = i.number_id ?? "";
  const visitRows = await tx.execute<{ id: string; queue_id: string | null; cause: string; state: string; exit_reason: string | null; entered_at: Date;
    exited_at: Date | null; wait_ms: number | null; wait_completeness: Completeness | null; t: number; s: number }>(sql`
    SELECT id, queue_id, cause, state, exit_reason, entered_at, exited_at, wait_ms::float8 AS wait_ms, wait_completeness,
      sl_threshold_seconds AS t, short_abandon_seconds AS s
    FROM queue_visits WHERE interaction_id = ${interactionId} ORDER BY entered_at, created_at, id`);
  const visits: VisitRow[] = [];
  for (const v of visitRows) {
    if (v.state !== "left") continue; // BK-4: a visit counts in the slot it left; one still waiting has not
    if (!v.exit_reason || !v.exited_at || !v.wait_completeness) throw new Error(`visit_left_incomplete: ${v.id}`);
    const fact: VisitFact = { visitId: v.id, ...scope, queueId: v.queue_id ?? i.default_queue ?? "", numberId,
      slotStart: new Date(slotStart(at(v.exited_at))), exitReason: v.exit_reason, waitMs: num(v.wait_ms), completeness: v.wait_completeness,
      slThresholdSeconds: Number(v.t), shortAbandonSeconds: Number(v.s) };
    const c = classifyVisit(fact);
    visits.push({ ...fact, cause: v.cause, enteredSlot: new Date(slotStart(at(v.entered_at))), class: c.class, slMet: c.slMet });
  }
  let contact: ContactRow | null = null;
  if (i.direction === "inbound") {
    // BK-4: a contact counts in the slot it closed — on our clock, when the engine recorded the close (CL-7: `closed_at` is the provider's).
    const closedAt = i.state === "closed" ? i.closed_recorded_at ?? i.closed_at : null;
    // QM-3: the contact once, against the queue it first entered (by entry instant), with all its visits' waits.
    const entered = new Map(visitRows.map(r => [r.id, at(r.entered_at)]));
    const first = closedAt ? firstContactOf(visits.map(v => ({ queueId: v.queueId, enteredAt: entered.get(v.visitId)!, exitReason: v.exitReason,
      waitMs: v.waitMs, completeness: v.completeness }))) : null;
    contact = { interactionId, tenantId: i.tenant_id, clientId: i.client_id, numberId, startSlot: new Date(slotStart(at(i.started_at))),
      outOfHours: i.treatment === "closed-hours",
      closeSlot: closedAt ? new Date(slotStart(at(closedAt))) : null,
      outcome: closedAt ? i.outcome ?? "unclassified" : null, endCause: closedAt ? i.end_cause ?? "unknown" : null,
      numberClass: i.number_class ?? "unknown",
      firstQueueId: first ? first.firstQueueId : null, served: first ? first.served : null, e2eWaitMs: first ? first.waitMs : null, e2eCompleteness: first ? first.completeness : null };
  }
  const [item] = await tx.execute<{ id: string; kind: string; number_id: string | null; created_at: Date; done_at: Date | null }>(sql`
    SELECT id, kind, number_id, created_at, done_at FROM worklist_items WHERE interaction_id = ${interactionId}`);
  const worklist: WorklistRow | null = item ? { itemId: item.id, interactionId, tenantId: i.tenant_id, clientId: i.client_id,
    numberId: i.number_id ?? item.number_id ?? "", kind: item.kind, createdSlot: new Date(slotStart(at(item.created_at))),
    doneSlot: item.done_at ? new Date(slotStart(at(item.done_at))) : null,
    clearMs: item.done_at ? Math.max(0, at(item.done_at).getTime() - at(item.created_at).getTime()) : null } : null;
  // Plan 02 P5: each agent's part in the call and the items cleared on it (`./agents.ts`), against the database's clock.
  const { agents, cleared, wakeAt } = await agentFactsOf(tx, interactionId, i, at(i.now).getTime());
  // Stage 10 P2: each outbound attempt of the call (`./outbound.ts`), its talk the dialling agent's own.
  const attempts = i.direction === "outbound" ? await attemptFactsOf(tx, interactionId, agents) : [];
  return { visits, contact, worklist, agents, cleared, attempts, wakeAt };
}

async function storedFacts(tx: Tx, interactionId: string): Promise<Facts> {
  const visits = (await tx.select().from(reportVisitFacts).where(eq(reportVisitFacts.interactionId, interactionId)))
    .map(v => ({ ...v, waitMs: num(v.waitMs) })) as VisitRow[];
  const [contact] = await tx.select().from(reportContactFacts).where(eq(reportContactFacts.interactionId, interactionId));
  const [worklist] = await tx.select().from(reportWorklistFacts).where(eq(reportWorklistFacts.interactionId, interactionId));
  const agents = (await tx.select().from(reportAgentFacts).where(eq(reportAgentFacts.interactionId, interactionId)))
    .map(a => ({ ...a, talkMs: num(a.talkMs), holdMs: num(a.holdMs), wrapMs: num(a.wrapMs) }));
  const cleared = (await tx.select().from(reportClearedFacts).where(eq(reportClearedFacts.interactionId, interactionId))) as ClearedFact[];
  const attempts = (await tx.select().from(reportAttemptFacts).where(eq(reportAttemptFacts.interactionId, interactionId)))
    .map(a => ({ ...a, talkMs: num(a.talkMs), holdMs: num(a.holdMs) }));
  return { attempts, visits, contact: contact ? { ...contact, e2eWaitMs: num(contact.e2eWaitMs) } : null,
    worklist: worklist ? { ...worklist, clearMs: num(worklist.clearMs) } : null, agents, cleared };
}

const ms = (d: Date | null) => d === null ? null : d.getTime();
/** Each slot this interaction's facts feed, and exactly what they feed it: equal maps mean equal buckets. */
function contributions(f: Facts): Map<string, { tenantId: string; clientId: string; slot: number; parts: string[] }> {
  const out = new Map<string, { tenantId: string; clientId: string; slot: number; parts: string[] }>();
  const add = (tenantId: string, clientId: string, slot: Date, part: unknown[]) => {
    const key = `${clientId}|${slot.getTime()}`;
    const entry = out.get(key) ?? { tenantId, clientId, slot: slot.getTime(), parts: [] };
    entry.parts.push(JSON.stringify(part));
    out.set(key, entry);
  };
  for (const v of f.visits) add(v.tenantId, v.clientId, v.slotStart, ["v", v.visitId, v.queueId, v.numberId, v.exitReason, v.waitMs, v.completeness,
    v.slThresholdSeconds, v.shortAbandonSeconds]);
  const c = f.contact;
  if (c) {
    add(c.tenantId, c.clientId, c.startSlot, ["a", c.numberId, c.outOfHours]);
    if (c.closeSlot) add(c.tenantId, c.clientId, c.closeSlot, ["c", c.numberId, c.outcome, c.endCause, c.numberClass, c.firstQueueId, c.served,
      c.e2eWaitMs, c.e2eCompleteness]);
  }
  const w = f.worklist;
  if (w) {
    add(w.tenantId, w.clientId, w.createdSlot, ["w+", w.itemId, w.numberId]);
    if (w.doneSlot) add(w.tenantId, w.clientId, w.doneSlot, ["w-", w.itemId, w.numberId, w.clearMs]);
  }
  // Plan 02 P5: a call an agent took counts where she left it, its wrap where the wrap ended, an item where it was cleared.
  for (const g of f.agents) {
    if (g.slotStart && g.connected) add(g.tenantId, g.clientId, g.slotStart, ["g", g.userId, g.numberId, g.segments, g.talkMs, g.holdMs]);
    if (g.wrapSlot) add(g.tenantId, g.clientId, g.wrapSlot, ["gw", g.userId, g.numberId, g.wrapMs, g.wrapInferred]);
  }
  for (const c of f.cleared) add(c.tenantId, c.clientId, c.slotStart, ["gc", c.itemId, c.userId, c.numberId]);
  // Stage 10 P2: an outbound attempt counts in the slot it was dialled (a pending one nowhere yet).
  for (const a of f.attempts) if (counts(a)) add(a.tenantId, a.clientId, a.slotStart, ["o", a.attemptId, a.userId, a.campaignId, a.outcome, a.placement,
    a.result, a.dialled, a.notDialled, a.abandoned, a.connected, a.contact, a.talkMs, a.holdMs]);
  for (const e of out.values()) e.parts.sort();
  return out;
}
const factsKey = (f: Facts) => JSON.stringify([
  [...f.visits].sort((a, b) => a.visitId.localeCompare(b.visitId)).map(v => [v.visitId, v.queueId, v.numberId, v.cause, ms(v.slotStart), ms(v.enteredSlot),
    v.exitReason, v.waitMs, v.completeness, v.slThresholdSeconds, v.shortAbandonSeconds, v.class, v.slMet]),
  f.contact && Object.entries(f.contact).map(([k, v]) => [k, v instanceof Date ? v.getTime() : v]).sort(),
  f.worklist && Object.entries(f.worklist).map(([k, v]) => [k, v instanceof Date ? v.getTime() : v]).sort(),
  // Every field of an agent's fact, open calls too ("my today" reads them); holds as pairs (jsonb reorders an object's keys).
  [...f.agents].sort((a, b) => a.userId.localeCompare(b.userId)).map(g => [g.userId, g.tenantId, g.clientId, g.numberId, g.direction, g.connected,
    g.segments, ms(g.at), ms(g.joinedAt), ms(g.leftAt), ms(g.slotStart), g.talkMs, g.holdMs, g.holds.map(h => [h.from, h.to]), g.wrapMs, ms(g.wrapSlot),
    g.wrapInferred, g.outcome]),
  [...f.cleared].sort((a, b) => a.itemId.localeCompare(b.itemId)).map(c => [c.itemId, c.tenantId, c.clientId, c.numberId, c.userId, c.kind, ms(c.slotStart)]),
  [...f.attempts].sort((a, b) => a.attemptId.localeCompare(b.attemptId)).map(a => [a.attemptId, a.tenantId, a.clientId, a.userId, a.campaignId, a.listId,
    a.numberId, ms(a.slotStart), a.placement, a.result, a.dialled, a.notDialled, a.abandoned, a.connected, a.contact, a.talkMs, a.holdMs, a.disposition, a.outcome,
    a.refusal])]);

/** Re-derive one dirty interaction; mark the slots whose contribution changed — or hold the whole change (LF-3). */
async function deriveOne(interactionId: string, sincePosition: string): Promise<"derived" | "held" | "skipped"> {
  return db.transaction(async tx => {
    await lock(tx);
    const [dirty] = await tx.select().from(reportDirty).where(eq(reportDirty.interactionId, interactionId)).for("update");
    // Already derived by another pass, or held or quarantined since this pass read its batch.
    if (!dirty || String(dirty.sincePosition) !== sincePosition || dirty.heldSince || dirty.quarantinedAt) return "skipped";
    const before = await storedFacts(tx, interactionId);
    const after = await currentFacts(tx, interactionId);
    if (factsKey(before) !== factsKey(after)) {
      const old = contributions(before), now = contributions(after);
      const changed = [...new Set([...old.keys(), ...now.keys()])]
        .filter(k => JSON.stringify(old.get(k)?.parts ?? []) !== JSON.stringify(now.get(k)?.parts ?? []))
        .map(k => (now.get(k) ?? old.get(k))!);
      // LF-3, for the whole call: a change that reaches a slot published more than 48 h before the change arrived waits
      // for an explicit run — none of it is applied, so no slot can count the call's old facts while another counts its new ones.
      if (!dirty.release && changed.length) {
        const published = await tx.execute<{ slot_start: Date }>(sql`SELECT slot_start FROM report_slots
          WHERE (client_id, slot_start) IN (${sql.join(changed.map(c => sql`(${c.clientId}, ${new Date(c.slot).toISOString()}::timestamptz)`), sql`, `)})
            AND computed_at IS NOT NULL
            AND slot_start + ${SLOT_MS} * interval '1 millisecond' + ${LATE_FACT_WINDOW_MS} * interval '1 millisecond' < ${dirty.arrivedAt.toISOString()}::timestamptz`);
        if (published.length) {
          const slots = sql.join([...new Set(changed.map(c => c.slot))].sort((a, b) => a - b).map(t => sql`${new Date(t).toISOString()}::timestamptz`), sql`, `);
          await tx.execute(sql`UPDATE report_dirty SET held_since = clock_timestamp(), held_slots = ARRAY[${slots}]
            WHERE interaction_id = ${interactionId}`);
          return "held";
        }
      }
      await tx.delete(reportVisitFacts).where(eq(reportVisitFacts.interactionId, interactionId));
      await tx.delete(reportContactFacts).where(eq(reportContactFacts.interactionId, interactionId));
      await tx.delete(reportWorklistFacts).where(eq(reportWorklistFacts.interactionId, interactionId));
      await tx.delete(reportAgentFacts).where(eq(reportAgentFacts.interactionId, interactionId));
      await tx.delete(reportClearedFacts).where(eq(reportClearedFacts.interactionId, interactionId));
      await tx.delete(reportAttemptFacts).where(eq(reportAttemptFacts.interactionId, interactionId));
      if (after.visits.length) await tx.insert(reportVisitFacts).values(after.visits.map(v => ({ visitId: v.visitId, interactionId: v.interactionId,
        tenantId: v.tenantId, clientId: v.clientId, queueId: v.queueId, numberId: v.numberId, cause: v.cause, slotStart: v.slotStart, enteredSlot: v.enteredSlot,
        exitReason: v.exitReason, waitMs: v.waitMs, completeness: v.completeness, slThresholdSeconds: v.slThresholdSeconds,
        shortAbandonSeconds: v.shortAbandonSeconds, class: v.class, slMet: v.slMet })));
      if (after.contact) await tx.insert(reportContactFacts).values(after.contact);
      if (after.worklist) await tx.insert(reportWorklistFacts).values(after.worklist);
      if (after.agents.length) await tx.insert(reportAgentFacts).values(after.agents);
      if (after.cleared.length) await tx.insert(reportClearedFacts).values(after.cleared);
      if (after.attempts.length) await tx.insert(reportAttemptFacts).values(after.attempts);
      // A released hold is applied now, after whatever was computed meanwhile: it restates every published slot it touches.
      const since = dirty.release ? sql`clock_timestamp()` : sql`${dirty.arrivedAt.toISOString()}::timestamptz`;
      for (const s of changed) await tx.execute(sql`
        INSERT INTO report_slots (client_id, slot_start, tenant_id, stale, stale_since)
        VALUES (${s.clientId}, ${new Date(s.slot).toISOString()}::timestamptz, ${s.tenantId}, true, ${since})
        ON CONFLICT (client_id, slot_start) DO UPDATE SET stale = true,
          stale_since = LEAST(report_slots.stale_since, EXCLUDED.stale_since)`);
    }
    // An agent's wrap still open: derive the call again when her wrap-up grace runs out (nothing will be logged then).
    await tx.execute(sql`DELETE FROM report_wakes WHERE interaction_id = ${interactionId}`);
    if (after.wakeAt !== null) await tx.execute(sql`INSERT INTO report_wakes (interaction_id, wake_at)
      VALUES (${interactionId}, ${new Date(after.wakeAt).toISOString()}::timestamptz)`);
    await tx.delete(reportDirty).where(eq(reportDirty.interactionId, interactionId));
    return "derived";
  });
}

/**
 * Step 2. Only calls that are due: not held, not quarantined, and past their
 * backoff. Failing ones go to the back of the line (by attempts), so they
 * never starve the rest.
 */
export async function deriveDirty(each: EachItem = logEach, limit = DERIVE_BATCH, stopped = () => false):
  Promise<{ derived: number; held: number; failed: number }> {
  const batch = await db.select({ id: reportDirty.interactionId, since: sql<string>`${reportDirty.sincePosition}::text` }).from(reportDirty)
    .where(sql`${reportDirty.heldSince} IS NULL AND ${reportDirty.quarantinedAt} IS NULL AND ${due(sql`${reportDirty.nextAttemptAt}`)}`)
    .orderBy(reportDirty.attempts, reportDirty.sincePosition).limit(limit);
  let derived = 0, held = 0, failed = 0;
  for (const item of batch) {
    if (stopped()) break;
    let reason = "";
    const out: { result?: Awaited<ReturnType<typeof deriveOne>> } = {};
    const ok = await each(SWEEP, item.id, async () => {
      try { out.result = await deriveOne(item.id, item.since); } catch (error) { reason = reasonOf(error); throw error; }
    });
    if (!ok) {
      failed++;
      await db.update(reportDirty).set({ attempts: sql`${reportDirty.attempts} + 1`, lastError: (reason || "failed").slice(0, 500),
        nextAttemptAt: backoff(sql`${reportDirty.attempts}`) }).where(eq(reportDirty.interactionId, item.id)).catch(() => {});
    } else if (out.result === "derived") derived++;
    else if (out.result === "held") held++;
  }
  return { derived, held, failed };
}
const reasonOf = (error: unknown) => (error instanceof Error && error.cause instanceof Error ? error.cause.message : error instanceof Error ? error.message : String(error));

/** Rows as a comparable string: keys sorted, dates as instants, row order ignored. */
const canon = (rows: Record<string, unknown>[]) => JSON.stringify(rows.map(r => JSON.stringify(Object.keys(r).sort()
  .map(k => [k, r[k] instanceof Date ? (r[k] as Date).getTime() : r[k]]))).sort());

/** One slot's six bucket sets, recomputed from the facts alone. */
async function bucketsOf(tx: Tx, tenantId: string, clientId: string, slot: Date) {
  const visitFacts = await tx.select().from(reportVisitFacts).where(and(eq(reportVisitFacts.clientId, clientId), eq(reportVisitFacts.slotStart, slot)));
  const visits = foldVisits(visitFacts.map(v => ({ ...v, waitMs: num(v.waitMs) })));
  const started = await tx.select().from(reportContactFacts).where(and(eq(reportContactFacts.clientId, clientId), eq(reportContactFacts.startSlot, slot)));
  const closed = await tx.select().from(reportContactFacts).where(and(eq(reportContactFacts.clientId, clientId), eq(reportContactFacts.closeSlot, slot)));
  const created = await tx.select().from(reportWorklistFacts).where(and(eq(reportWorklistFacts.clientId, clientId), eq(reportWorklistFacts.createdSlot, slot)));
  const done = await tx.select().from(reportWorklistFacts).where(and(eq(reportWorklistFacts.clientId, clientId), eq(reportWorklistFacts.doneSlot, slot)));
  const group = <T, R>(rows: T[], key: (r: T) => unknown[], init: (r: T) => R, add: (acc: R, r: T) => void): R[] => {
    const m = new Map<string, R>();
    for (const r of rows) { const k = JSON.stringify(key(r)); let acc = m.get(k); if (!acc) m.set(k, acc = init(r)); add(acc, r); }
    return [...m.values()];
  };
  const base = { tenantId, clientId, slotStart: slot };
  const arrivals = group(started, r => [r.numberId], r => ({ ...base, numberId: r.numberId, arrivals: 0, outOfHours: 0 }),
    (a, r) => { a.arrivals++; if (r.outOfHours) a.outOfHours++; });
  const contacts = group(closed, r => [r.numberId, r.outcome, r.endCause, r.numberClass],
    r => ({ ...base, numberId: r.numberId, outcome: r.outcome!, endCause: r.endCause!, numberClass: r.numberClass, contacts: 0 }), a => { a.contacts++; });
  const firstContacts = group(closed.filter(r => r.firstQueueId !== null), r => [r.firstQueueId, r.numberId],
    r => ({ ...base, queueId: r.firstQueueId!, numberId: r.numberId, contacts: 0, served: 0, sumServedWaitMs: 0, servedWaitN: 0, servedBoundedN: 0, unknownN: 0 }),
    (a, r) => {
      a.contacts++;
      if (r.e2eCompleteness === "unknown") a.unknownN++;
      if (!r.served) return;
      a.served++;
      if (r.e2eWaitMs !== null) { a.sumServedWaitMs += Number(r.e2eWaitMs); a.servedWaitN++; }
      if (r.e2eCompleteness === "bounded") a.servedBoundedN++;
    });
  const worklistRows = new Map<string, typeof reportWorklistBuckets.$inferInsert & { created: number; done: number; sumClearMs: number }>();
  const wl = (numberId: string) => worklistRows.get(numberId) ?? worklistRows.set(numberId, { ...base, numberId, created: 0, done: 0, sumClearMs: 0, maxClearMs: null })
    .get(numberId)!;
  for (const r of created) wl(r.numberId).created++;
  for (const r of done) {
    const w = wl(r.numberId), clear = Number(r.clearMs);
    w.done++; w.sumClearMs += clear; w.maxClearMs = w.maxClearMs === null || w.maxClearMs === undefined ? clear : Math.max(Number(w.maxClearMs), clear);
  }
  const agents = await agentBucketsOf(tx, tenantId, clientId, slot);
  const attempts = await attemptBucketsOf(tx, tenantId, clientId, slot);
  return { visits, arrivals, contacts, firstContacts, worklist: [...worklistRows.values()], agents, attempts };
}

const BUCKET_TABLES = [reportVisitBuckets, reportArrivalBuckets, reportContactBuckets, reportFirstContactBuckets, reportWorklistBuckets,
  reportAgentBuckets, reportAttemptBuckets] as const;

/** The local day of the reporting zone a slot belongs to, or null on a date the zone is refused (BK-1: no report reads it). */
const days = new Map<string, ReportDay | null>();
function dayOf(slot: number, zone: string): ReportDay | null {
  const date = localDateOf(slot, zone), key = `${zone}|${date}`;
  if (!days.has(key)) {
    try { days.set(key, reportingDay(date, zone)); } catch (error) { if (error instanceof ZoneRefused) days.set(key, null); else throw error; }
  }
  return days.get(key)!;
}
const isoOf = (t: number) => new Date(t).toISOString();

/** Mark a client's local day stale: its rollup is no longer the fold of its slots (0042). */
async function dayStale(tx: Tx, tenantId: string, clientId: string, d: ReportDay, zone: string) {
  await tx.execute(sql`INSERT INTO report_days (client_id, day_start, tenant_id, day_end, zone, stale)
    VALUES (${clientId}, ${isoOf(d.start)}::timestamptz, ${tenantId}, ${isoOf(d.end)}::timestamptz, ${zone}, true)
    ON CONFLICT (client_id, day_start) DO UPDATE SET stale = true, day_end = EXCLUDED.day_end, zone = EXCLUDED.zone`);
}

/** Recompute one stale slot; when its buckets changed, its day is stale too. */
async function rebucketOne(clientId: string, slot: Date): Promise<"computed" | "skipped"> {
  return db.transaction(async tx => {
    await lock(tx);
    const [s] = await tx.select().from(reportSlots).where(and(eq(reportSlots.clientId, clientId), eq(reportSlots.slotStart, slot))).for("update");
    if (!s || !s.stale) return "skipped";
    const end = slot.getTime() + SLOT_MS;
    const next = await bucketsOf(tx, s.tenantId, clientId, slot);
    const nextRows = [next.visits, next.arrivals, next.contacts, next.firstContacts, next.worklist, next.agents, next.attempts] as Record<string, unknown>[][];
    let changed = false;
    for (const [n, table] of BUCKET_TABLES.entries()) {
      const where = and(eq(table.clientId, clientId), eq(table.slotStart, slot));
      const old = await tx.select().from(table).where(where);
      if (canon(old) === canon(nextRows[n])) continue;
      changed = true;
      await tx.delete(table).where(where);
      if (nextRows[n].length) await tx.insert(table).values(nextRows[n] as never);
    }
    // LF-2 item 5: figures computed for a slot — even while it was live, as the worker does every 2 s and a lead may
    // have seen (review 4a M1) — changed by a fact that arrived after the slot ended and after they were computed, are
    // a restatement. A catch-up that reaches older facts in a later round is not: they were always there.
    const restated = changed && !!s.computedAt && !!s.staleSince && s.staleSince.getTime() >= end && s.staleSince.getTime() > s.computedAt.getTime();
    // A restated slot restates its day: the day is read from its slots until it is rolled up again (0042). The day is
    // the one in the zone the day rows are drawn in, read under the lock `redrawDays` takes — never a zone this pass
    // assumed — so no slot change can miss its day row. No zone yet: there are no day rows to keep, and the next pass draws them.
    if (changed) {
      const [c] = await tx.execute<{ day_zone: string | null }>(sql`SELECT day_zone FROM report_cursor WHERE id = 'projector'`);
      const day = c?.day_zone ? dayOf(slot.getTime(), c.day_zone) : null;
      if (day) await dayStale(tx, s.tenantId, clientId, day, c.day_zone!);
    }
    await tx.update(reportSlots).set({ stale: false, staleSince: null, computedAt: sql`clock_timestamp()`,
      attempts: 0, nextAttemptAt: null, lastError: null, alertedAt: null,
      version: changed ? sql`${reportSlots.version} + 1` : reportSlots.version, ...(restated ? { restatedAt: sql`clock_timestamp()` } : {}) })
      .where(and(eq(reportSlots.clientId, clientId), eq(reportSlots.slotStart, slot)));
    return "computed";
  });
}

/** Step 3. Only slots that are due: a slot that failed waits out its backoff. */
export async function rebucketStale(each: EachItem = logEach, limit = REBUCKET_BATCH, stopped = () => false): Promise<{ computed: number; failed: number }> {
  const batch = await db.select({ clientId: reportSlots.clientId, slotStart: reportSlots.slotStart }).from(reportSlots)
    .where(sql`${reportSlots.stale} AND ${due(sql`${reportSlots.nextAttemptAt}`)}`).orderBy(reportSlots.attempts, reportSlots.slotStart).limit(limit);
  let computed = 0, failed = 0;
  for (const s of batch) {
    if (stopped()) break;
    let reason = "";
    const out: { result?: Awaited<ReturnType<typeof rebucketOne>> } = {};
    const ok = await each(SWEEP, `${s.clientId}@${s.slotStart.toISOString()}`, async () => {
      try { out.result = await rebucketOne(s.clientId, s.slotStart); } catch (error) { reason = reasonOf(error); throw error; }
    });
    if (!ok) {
      failed++;
      await db.update(reportSlots).set({ attempts: sql`${reportSlots.attempts} + 1`, lastError: (reason || "failed").slice(0, 500),
        nextAttemptAt: backoff(sql`${reportSlots.attempts}`) })
        .where(and(eq(reportSlots.clientId, s.clientId), eq(reportSlots.slotStart, s.slotStart))).catch(() => {});
    } else if (out.result === "computed") computed++;
  }
  return { computed, failed };
}

/**
 * The rollup tables and the columns they sum: each is its bucket table (`from`, when it is not the table's own) with
 * `day_start` for `slot_start` (0042). An agent's day is rolled up twice (0045): by line, for a report narrowed to one,
 * and over every line (`agent_user`), so a year without a line filter reads one row per agent per day — a BPO year by
 * line was ~314 k rows and ~330 ms on its own.
 */
export const ROLLUPS = [
  { table: "visit", keys: ["queue_id", "number_id", "sl_threshold_s", "short_s"],
    sums: ["entered", "answered", "sl_met", "abandoned", "short_abandoned", "timed_out", "rejected_empty", "unknown_exit", "failure", "sum_wait_answered_ms",
      "answered_wait_n", "answered_bounded_n", "sl_uncertain_n", "sum_wait_abandoned_ms", "abandoned_wait_n", "abandoned_bounded_n", "abandoned_uncertain_n",
      "bounded_n", "unknown_n"], maxes: ["max_observed_wait_ms", "max_bounded_wait_ms"] },
  { table: "arrival", keys: ["number_id"], sums: ["arrivals", "out_of_hours"], maxes: [] },
  { table: "contact", keys: ["number_id", "outcome", "end_cause", "number_class"], sums: ["contacts"], maxes: [] },
  { table: "worklist", keys: ["number_id"], sums: ["created", "done", "sum_clear_ms"], maxes: ["max_clear_ms"] },
  { table: "first_contact", keys: ["queue_id", "number_id"], sums: ["contacts", "served", "sum_served_wait_ms", "served_wait_n", "served_bounded_n", "unknown_n"],
    maxes: [] },
  { table: "agent", keys: ["user_id", "number_id"], sums: ["calls", "segments", "talk_ms", "talk_n", "unknown_n", "hold_ms", "wrap_ms", "wrap_n",
    "wrap_inferred_n", "cleared"], maxes: [] },
  { table: "agent_user", from: "agent", keys: ["user_id"], sums: ["calls", "segments", "talk_ms", "talk_n", "unknown_n", "hold_ms", "wrap_ms", "wrap_n",
    "wrap_inferred_n", "cleared"], maxes: [] },
  // Stage 10 P2 (0064): the outbound report's day per agent × campaign × outcome.
  { table: "attempt", keys: ["user_id", "campaign_id", "outcome"], sums: ATTEMPT_SUM_COLUMNS, maxes: [] },
  // 0066: the same day per campaign, per agent, per agent × campaign (every sum), and per campaign × outcome — what a year's report reads.
  { table: "attempt_campaign", from: "attempt", keys: ["campaign_id"], sums: ATTEMPT_SUM_COLUMNS, maxes: [] },
  { table: "attempt_user", from: "attempt", keys: ["user_id"], sums: ATTEMPT_SUM_COLUMNS, maxes: [] },
  { table: "attempt_user_campaign", from: "attempt", keys: ["user_id", "campaign_id"], sums: ATTEMPT_SUM_COLUMNS, maxes: [] },
  { table: "attempt_outcome", from: "attempt", keys: ["campaign_id", "outcome"], sums: ["connects", "contacts"], maxes: [] },
] as { table: string; from?: string; keys: string[]; sums: string[]; maxes: string[] }[];
const ROLLUP_SQL = ROLLUPS.map(r => ({ days: sql.raw(`report_${r.table}_days`), buckets: sql.raw(`report_${r.from ?? r.table}_buckets`),
  keys: sql.raw(r.keys.join(", ")), columns: sql.raw([...r.keys, ...r.sums, ...r.maxes].join(", ")),
  folds: sql.raw([...r.sums.map(c => `sum(${c})`), ...r.maxes.map(c => `max(${c})`)].join(", ")) }));

/** Roll up one stale day that has ended: its day rows become the fold of its slots' buckets, never patched. */
async function rollupOne(clientId: string, dayStart: Date): Promise<"rolled" | "skipped"> {
  return db.transaction(async tx => {
    await lock(tx);
    const [d] = await tx.select().from(reportDays).where(and(eq(reportDays.clientId, clientId), eq(reportDays.dayStart, dayStart))).for("update");
    if (!d || !d.stale) return "skipped";
    const start = d.dayStart.toISOString(), end = d.dayEnd.toISOString();
    for (const r of ROLLUP_SQL) {
      await tx.execute(sql`DELETE FROM ${r.days} WHERE client_id = ${clientId} AND day_start = ${start}::timestamptz`);
      await tx.execute(sql`INSERT INTO ${r.days} (tenant_id, client_id, day_start, ${r.columns})
        SELECT min(tenant_id), client_id, ${start}::timestamptz, ${r.keys}, ${r.folds} FROM ${r.buckets}
        WHERE client_id = ${clientId} AND slot_start >= ${start}::timestamptz AND slot_start < ${end}::timestamptz GROUP BY client_id, ${r.keys}`);
    }
    await tx.update(reportDays).set({ stale: false, computedAt: sql`clock_timestamp()`, attempts: 0, nextAttemptAt: null, lastError: null })
      .where(and(eq(reportDays.clientId, clientId), eq(reportDays.dayStart, dayStart)));
    return "rolled";
  });
}

/**
 * Step 4. Stale days that have ended and are due. The day in progress is not
 * rolled up: a report reads it from its slots (at most 100), and rolling it
 * up on every pass would only redo it every 2 s.
 */
export async function rollupDays(each: EachItem = logEach, limit = ROLLUP_BATCH, stopped = () => false): Promise<{ rolled: number; failed: number }> {
  const batch = await db.select({ clientId: reportDays.clientId, dayStart: reportDays.dayStart }).from(reportDays)
    .where(sql`${reportDays.stale} AND ${reportDays.dayEnd} <= clock_timestamp() AND ${due(sql`${reportDays.nextAttemptAt}`)}`)
    .orderBy(reportDays.attempts, reportDays.dayEnd).limit(limit);
  let rolled = 0, failed = 0;
  for (const d of batch) {
    if (stopped()) break;
    let reason = "";
    const out: { result?: Awaited<ReturnType<typeof rollupOne>> } = {};
    const ok = await each(SWEEP, `${d.clientId}#${d.dayStart.toISOString()}`, async () => {
      try { out.result = await rollupOne(d.clientId, d.dayStart); } catch (error) { reason = reasonOf(error); throw error; }
    });
    if (!ok) {
      // A day that fails is read from its slots meanwhile: slower, never wrong. Logged by `each`, retried after its backoff.
      failed++;
      await db.update(reportDays).set({ attempts: sql`${reportDays.attempts} + 1`, lastError: (reason || "failed").slice(0, 500),
        nextAttemptAt: backoff(sql`${reportDays.attempts}`) })
        .where(and(eq(reportDays.clientId, d.clientId), eq(reportDays.dayStart, d.dayStart))).catch(() => {});
    } else if (out.result === "rolled") rolled++;
  }
  return { rolled, failed };
}

/**
 * The day rows are drawn in the reporting zone. When it is not the zone they
 * were drawn in (a calendar's zone changed, or the first pass after 0042),
 * every day that has a computed slot is drawn again in this zone, stale, and
 * rolled up on the passes that follow. Reports read those days from their
 * slots meanwhile. Returns whether it redrew.
 */
export async function redrawDays(zone: string): Promise<boolean> {
  return db.transaction(async tx => {
    await lock(tx);
    await tx.execute(sql`INSERT INTO report_cursor (id) VALUES ('projector') ON CONFLICT DO NOTHING`);
    const [c] = await tx.execute<{ day_zone: string | null }>(sql`SELECT day_zone FROM report_cursor WHERE id = 'projector' FOR UPDATE`);
    if (c.day_zone === zone) return false;
    await tx.execute(sql`TRUNCATE report_days, report_visit_days, report_arrival_days, report_contact_days, report_worklist_days, report_first_contact_days,
      report_agent_days, report_agent_user_days, report_attempt_days, report_attempt_campaign_days, report_attempt_user_days,
      report_attempt_user_campaign_days, report_attempt_outcome_days`);
    const dates = await tx.execute<{ client_id: string; tenant_id: string; date: string }>(sql`
      SELECT client_id, min(tenant_id) AS tenant_id, to_char(slot_start AT TIME ZONE ${zone}, 'YYYY-MM-DD') AS date
      FROM report_slots WHERE computed_at IS NOT NULL GROUP BY 1, 3`);
    const rows = [...dates].flatMap(r => {
      let d: ReportDay;
      try { d = reportingDay(r.date, zone); } catch (error) { if (error instanceof ZoneRefused) return []; throw error; }
      return [{ clientId: r.client_id, tenantId: r.tenant_id, dayStart: new Date(d.start), dayEnd: new Date(d.end), zone, stale: true }];
    });
    for (let i = 0; i < rows.length; i += 1000) await tx.insert(reportDays).values(rows.slice(i, i + 1000));
    await tx.execute(sql`UPDATE report_cursor SET day_zone = ${zone} WHERE id = 'projector'`);
    return true;
  });
}

export interface ProjectorPass { events: number; derived: number; computed: number; held: number; failed: number; alerted: number; rolled: number }

/**
 * One pass: intake to the head of the log, derive, rebucket — repeated while
 * there is work, a bounded number of rounds — then, with an `alert` sink,
 * the failing items not yet alerted (at most one call of the sink a minute).
 */
export async function projectReports(opts: { each?: EachItem; alert?: AlertSink; stopped?: () => boolean; maxRounds?: number } = {}): Promise<ProjectorPass> {
  const each = opts.each ?? logEach, stopped = opts.stopped ?? (() => false);
  const pass: ProjectorPass = { events: 0, derived: 0, computed: 0, held: 0, failed: 0, alerted: 0, rolled: 0 };
  // Days are drawn in the reporting zone; a pass that finds it changed redraws them first. A zone the tz database does not
  // know is not drawn (reports refuse it anyway): the days stay in the zone they were drawn in, kept current there.
  const zone = await reportingZone();
  let known = true;
  try { localDateOf(Date.now(), zone); } catch (error) { if (error instanceof RangeError) known = false; else throw error; }
  if (known && !stopped()) await redrawDays(zone);
  for (let round = 0; round < (opts.maxRounds ?? 20) && !stopped(); round++) {
    let read = 0, n: number;
    do { n = await intakeEvents(); read += n; } while (n === INTAKE_BATCH && !stopped());
    read += await wakeDue();
    const d = await deriveDirty(each, DERIVE_BATCH, stopped);
    const r = await rebucketStale(each, REBUCKET_BATCH, stopped);
    const u = await rollupDays(each, ROLLUP_BATCH, stopped);
    pass.events += read; pass.derived += d.derived; pass.computed += r.computed; pass.held += d.held; pass.failed += d.failed + r.failed + u.failed;
    pass.rolled += u.rolled;
    // Another round only while this one moved something; a failing item waits out its backoff.
    if (!read && !d.derived && !r.computed && !d.held && !u.rolled) break;
  }
  if (opts.alert && !stopped()) pass.alerted = await alertFailures(opts.alert);
  return pass;
}

/**
 * Hand the failing calls and slots not yet alerted to the sink — at most once
 * every `ALERT_EVERY_MS`, the first `ALERT_ITEMS` by name and the rest as a
 * count. The minute is claimed before the sink runs, so a sink that fails
 * (lost lease, say) is tried again a minute later, not on every pass; an item
 * is marked alerted only once the sink has succeeded. Returns the items alerted.
 */
export async function alertFailures(sink: AlertSink): Promise<number> {
  const claimed = await db.transaction(async tx => {
    await lock(tx);
    const [c] = await tx.execute<{ due: boolean }>(sql`SELECT (alerted_at IS NULL OR alerted_at + ${ALERT_EVERY_MS} * interval '1 millisecond' <= clock_timestamp()) AS due
      FROM report_cursor WHERE id = 'projector'`);
    if (!c?.due) return null;
    const items = [...await tx.execute<{ kind: "call" | "slot"; item: string; interaction_id: string | null; reason: string | null; attempts: number; client_id: string | null; slot: Date | null }>(sql`
      SELECT 'call' AS kind, interaction_id AS item, interaction_id, last_error AS reason, attempts, NULL AS client_id, NULL::timestamptz AS slot
        FROM report_dirty WHERE attempts > 0 AND alerted_at IS NULL AND quarantined_at IS NULL
      UNION ALL
      SELECT 'slot', client_id || '@' || to_char(slot_start AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI"Z"'), NULL, last_error, attempts, client_id, slot_start
        FROM report_slots WHERE stale AND attempts > 0 AND alerted_at IS NULL
      ORDER BY 1, 2 LIMIT 1000`)];
    if (!items.length) return null;
    await tx.execute(sql`UPDATE report_cursor SET alerted_at = clock_timestamp() WHERE id = 'projector'`);
    return items;
  });
  if (!claimed) return 0;
  const alerts = claimed.map(i => ({ kind: i.kind, item: i.item, interactionId: i.interaction_id, reason: i.reason, attempts: Number(i.attempts) }));
  await sink(alerts.slice(0, ALERT_ITEMS), Math.max(0, alerts.length - ALERT_ITEMS));
  const calls = claimed.filter(i => i.kind === "call").map(i => i.item), slots = claimed.filter(i => i.kind === "slot");
  if (calls.length) await db.execute(sql`UPDATE report_dirty SET alerted_at = clock_timestamp() WHERE interaction_id IN (${sql.join(calls.map(c => sql`${c}`), sql`, `)})`);
  for (const s of slots) await db.update(reportSlots).set({ alertedAt: sql`clock_timestamp()` })
    .where(and(eq(reportSlots.clientId, s.client_id!), eq(reportSlots.slotStart, at(s.slot))));
  return claimed.length;
}

/** Who did it, for the access log: every operator act on the projector is logged in the same transaction. */
export interface Operator { userId: string; meta?: RequestMeta }

/**
 * LF-3's explicit restatement run [M5]: let held calls' changes through
 * despite the 48 h window — every held call, or only a client's. The next
 * pass derives them and restates the slots they touch. Logged as
 * `report.restate`. Returns the calls released.
 */
export async function releaseHeldCalls(by: Operator, filter: { clientId?: string } = {}): Promise<number> {
  return db.transaction(async tx => {
    await lock(tx);
    const rows = await tx.execute<{ n: number }>(sql`WITH r AS (UPDATE report_dirty d SET held_since = NULL, held_slots = NULL, release = true
      WHERE d.held_since IS NOT NULL
        ${filter.clientId ? sql`AND EXISTS (SELECT 1 FROM interactions i WHERE i.id = d.interaction_id AND i.client_id = ${filter.clientId})` : sql``}
      RETURNING 1) SELECT count(*)::int AS n FROM r`);
    await logAccess(tx, { userId: by.userId, action: "report.restate", subject: `reports:${filter.clientId ?? "all"}`, meta: by.meta,
      detail: { released: rows[0].n, clientId: filter.clientId ?? null } });
    return rows[0].n;
  });
}

/**
 * Take one unprojected call out of the projector's way (review 4a I3): it is
 * never tried again until `retryCall`, and is counted as quarantined — not
 * lag, not failing. Logged as `report.quarantine`. False when the call is not
 * waiting to be projected (or is already quarantined).
 */
export async function quarantineCall(interactionId: string, reason: string, by: Operator): Promise<boolean> {
  return db.transaction(async tx => {
    await lock(tx);
    const done = await tx.update(reportDirty).set({ quarantinedAt: sql`clock_timestamp()`, quarantineReason: reason.slice(0, 500) })
      .where(and(eq(reportDirty.interactionId, interactionId), sql`${reportDirty.quarantinedAt} IS NULL`)).returning({ id: reportDirty.interactionId });
    if (!done.length) return false;
    await logAccess(tx, { userId: by.userId, action: "report.quarantine", subject: `call:${interactionId}`, meta: by.meta, detail: { reason } });
    return true;
  });
}

/** Put a quarantined or failing call back in line now, its attempts and backoff cleared. Logged as `report.retry`. */
export async function retryCall(interactionId: string, by: Operator): Promise<boolean> {
  return db.transaction(async tx => {
    await lock(tx);
    const done = await tx.update(reportDirty).set({ quarantinedAt: null, quarantineReason: null, attempts: 0, nextAttemptAt: null, alertedAt: null })
      .where(and(eq(reportDirty.interactionId, interactionId), sql`(${reportDirty.quarantinedAt} IS NOT NULL OR ${reportDirty.attempts} > 0)`))
      .returning({ id: reportDirty.interactionId });
    if (!done.length) return false;
    await logAccess(tx, { userId: by.userId, action: "report.retry", subject: `call:${interactionId}`, meta: by.meta });
    return true;
  });
}

/** The calls the figures do not include yet for a reason a person may need to act on: failing, quarantined or held. */
export async function unprojectedCalls(): Promise<{ interactionId: string; state: "failing" | "quarantined" | "held"; since: Date; attempts: number;
  lastError: string | null; nextAttemptAt: Date | null; reason: string | null; heldSlots: Date[] | null }[]> {
  const rows = await db.select().from(reportDirty)
    .where(sql`${reportDirty.attempts} > 0 OR ${reportDirty.quarantinedAt} IS NOT NULL OR ${reportDirty.heldSince} IS NOT NULL`)
    .orderBy(reportDirty.sincePosition);
  return rows.map(r => ({ interactionId: r.interactionId, state: r.quarantinedAt ? "quarantined" as const : r.heldSince ? "held" as const : "failing" as const,
    since: r.quarantinedAt ?? r.heldSince ?? r.arrivedAt, attempts: r.attempts, lastError: r.lastError, nextAttemptAt: r.nextAttemptAt,
    reason: r.quarantineReason, heldSlots: r.heldSlots ? r.heldSlots.map(at) : null }));
}

/**
 * RP-1's replay: forget every projection and rebuild (the next pass reads the
 * log from position 0 and re-derives every call from the engine's rows). It
 * performs any held restatement — a rebuild is an explicit run — but keeps a
 * quarantined call quarantined: it would only fail again.
 */
export async function rebuildReports(): Promise<void> {
  await db.transaction(async tx => {
    await lock(tx);
    await tx.execute(sql`DELETE FROM report_dirty WHERE quarantined_at IS NULL`);
    await tx.execute(sql`TRUNCATE report_slots, report_visit_facts, report_contact_facts, report_worklist_facts, report_agent_facts, report_cleared_facts,
      report_visit_buckets, report_arrival_buckets, report_contact_buckets, report_worklist_buckets, report_first_contact_buckets, report_agent_buckets,
      report_days, report_visit_days, report_arrival_days, report_contact_days, report_worklist_days, report_first_contact_days, report_agent_days,
      report_agent_user_days, report_wakes, report_attempt_facts, report_attempt_buckets, report_attempt_days,
      report_attempt_campaign_days, report_attempt_user_days, report_attempt_user_campaign_days, report_attempt_outcome_days`);
    await tx.execute(sql`INSERT INTO report_cursor (id, log_position) VALUES ('projector', 0)
      ON CONFLICT (id) DO UPDATE SET log_position = 0, advanced_at = clock_timestamp(), day_zone = NULL`);
  });
}

export interface ProjectorState {
  through: number; head: number; lagMs: number;
  /** Calls waiting to be derived, and stale slots, that the projector will get to on its own. */
  dirty: number; stale: number;
  /** Calls and slots whose last attempt failed (retrying with backoff); quarantined and held calls. None of these is lag. */
  failing: number; failingSlots: number; quarantined: number; held: number;
}
/**
 * How far behind the figures are: from the oldest fact the projector still
 * has to fold in on its own to now (0 when caught up). A failing, quarantined
 * or held call — and a failing slot — is not in it: one poison call would
 * otherwise pin the lag forever (review 4a I3). They are counted instead.
 */
export async function projectorState(): Promise<ProjectorState> {
  const [r] = await db.execute<{ through: string | null; head: string | null; oldest: Date | null; now: Date; dirty: number; failing: number;
    quarantined: number; held: number; stale: number; failing_slots: number }>(sql`
    WITH d AS (SELECT arrived_at, attempts, quarantined_at, held_since FROM report_dirty),
      s AS (SELECT stale_since, attempts FROM report_slots WHERE stale)
    SELECT c.through::text, (SELECT max(log_position) FROM call_events)::text AS head,
      LEAST((SELECT e.recorded_at FROM call_events e WHERE e.log_position > COALESCE(c.through, 0) ORDER BY e.log_position LIMIT 1),
        (SELECT min(arrived_at) FROM d WHERE attempts = 0 AND quarantined_at IS NULL AND held_since IS NULL),
        (SELECT min(stale_since) FROM s WHERE attempts = 0)) AS oldest,
      clock_timestamp() AS now,
      (SELECT count(*)::int FROM d WHERE attempts = 0 AND quarantined_at IS NULL AND held_since IS NULL) AS dirty,
      (SELECT count(*)::int FROM d WHERE attempts > 0 AND quarantined_at IS NULL AND held_since IS NULL) AS failing,
      (SELECT count(*)::int FROM d WHERE quarantined_at IS NOT NULL) AS quarantined,
      (SELECT count(*)::int FROM d WHERE held_since IS NOT NULL AND quarantined_at IS NULL) AS held,
      (SELECT count(*)::int FROM s WHERE attempts = 0) AS stale,
      (SELECT count(*)::int FROM s WHERE attempts > 0) AS failing_slots
    FROM (SELECT (SELECT log_position FROM report_cursor WHERE id = 'projector') AS through) c`);
  const now = at(r.now).getTime();
  return { through: Number(r.through ?? 0), head: Number(r.head ?? 0), lagMs: r.oldest ? Math.max(0, now - at(r.oldest).getTime()) : 0,
    dirty: r.dirty, stale: r.stale, failing: r.failing, failingSlots: r.failing_slots, quarantined: r.quarantined, held: r.held };
}

/**
 * Stage 4c: wait (at most `budgetMs`) until the projector has folded in everything logged before this call — every
 * event up to the log's head now, every call it marked, every slot it made stale — so a read made right after an
 * action sees it: the console reads "my today" just after a wrap-up is saved. The worker projects every 2 s, so this
 * is normally one short wait. False when the budget ran out first (the read then shows the figures as they stand; a
 * failing, quarantined or held call is never waited for).
 */
export async function awaitProjection(budgetMs = 3_000, pollMs = 150): Promise<boolean> {
  const until = Date.now() + budgetMs;
  const [h] = await db.execute<{ head: string | null }>(sql`SELECT max(log_position)::text AS head FROM call_events`);
  const head = h.head ?? "0";
  for (;;) {
    const [r] = await db.execute<{ done: boolean }>(sql`SELECT
      COALESCE((SELECT log_position FROM report_cursor WHERE id = 'projector'), 0) >= ${head}::bigint
      AND NOT EXISTS (SELECT 1 FROM report_dirty WHERE since_position <= ${head}::bigint AND attempts = 0 AND quarantined_at IS NULL AND held_since IS NULL)
      AND NOT EXISTS (SELECT 1 FROM report_slots WHERE stale AND attempts = 0) AS done`);
    if (r.done) return true;
    if (Date.now() + pollMs > until) return false;
    await new Promise(resolve => setTimeout(resolve, pollMs));
  }
}
