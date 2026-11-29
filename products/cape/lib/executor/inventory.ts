import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { commands } from "@/lib/db/schema/executor";
import { adapterBindings } from "@/lib/db/schema/observations";
import { executorInventories } from "@/lib/db/schema/reconciliation";
import { decide } from "@/lib/engine/decide";
import type { EngineLease } from "@/lib/engine/lease";
import { newId } from "@/lib/ids";
import { lockExecutorLease, type ExecutorLease } from "./lease";
import type { InventoryPage, ProviderReads } from "@/lib/driver/types";
import { applyLookup, lookUp, lookupContext, type LookupContext } from "./reconcile";
import { applyRoomFindings, readRoomEndsForInventory, type RoomFinding } from "@/lib/engine/room-ends";

/**
 * FX-6 / FX-7: what a new executor does before it dispatches anything. A stop
 * proof bounds nothing about what the previous process already sent, so every
 * takeover — a crash or a clean stop — runs, in this order:
 *
 *   1. read command state: the in-flight work is every `uncertain` command
 *      (the takeover itself turned the old epoch's `submitted` into these);
 *   2. provider inventory: in-progress calls and conferences for our account,
 *      paged and bounded, plus one targeted lookup per in-flight command (its
 *      call, its participant, its call's recordings);
 *   3. apply the buffered callbacks to the cut (the worker's own inbox
 *      normalisation and application, passed in as `applyBuffered`);
 *   4. reconcile each in-flight command against its lookup, which may only
 *      promote (found; or absent where absence is the desired end state) —
 *      never `never-executed`, never a re-send;
 *   5. only then clear `recoveryRequired`, which reopens the egress gate.
 *
 * Steps 1–2 are READS ONLY (`readInventory`): no decision, no lease. Steps 3–5
 * are the decisions (`applyInventory`), all database work. Telnyx slice 7
 * (review E7 C4, "not covered: the takeover inventory still makes provider
 * reads inside the tick") split them: the worker runs the reads BESIDE its
 * tick (`takeoverRecovery`, as the RN-8 reconciler's reads run, DB A4), and
 * applies their result IN the tick. So no provider read can outlast the
 * leases the tick renews, and the reads are no longer squeezed into what is
 * left of one 10 s lease. On TeXML the walk is longer than Twilio's (two
 * connections' `active_calls`, a conferences listing that names a next page
 * even when it is empty, a page size capped at 20) and every request may take
 * its full timeout; inside the tick it had 6 s, which a few slow reads and a
 * handful of in-flight commands exceed on every attempt — dispatch then never
 * reopened and a queued caller's max-wait redirect was never sent.
 *
 * Bounded in pages and in time (`deadlineMs`, 30 s by default: how long
 * dispatch may stay closed on one attempt, no longer a lease budget). A
 * listing cut short by the page bound is recorded `complete: false` and does
 * not block: nothing here synthesises an absence from a listing (OB-19), so the
 * listing is what the inventory SAW, for the record and a future sweeper
 * (CL-5), not what it concluded from. Any read that FAILS, or running out of
 * time, fails the inventory: the executor stays in recovery, says why
 * (`executor.inventory_failed`), and tries again later rather than
 * dispatching blind.
 */
export interface InventoryOptions { maxPages?: number; deadlineMs?: number; applyBuffered?: () => Promise<void>; seenCap?: number }
export type InventoryOutcome = { outcome: "completed"; inventoryId: string } | { outcome: "failed"; inventoryId: string; reason: string };

/** Steps 1–2: what the provider and the command table say, read without a decision. */
export interface InventoryRead {
  inFlight: Array<typeof commands.$inferSelect>;
  complete: Record<string, boolean>;
  pages: Record<string, number>;
  seen: Record<string, string[]>;
  lookups: Array<{ ctx: LookupContext; result: Awaited<ReturnType<typeof lookUp>> }>;
  /** Review F1b: the live calls' rooms (and roomless calls) the listing did not show, read; the ends found. */
  rooms: { read: number; findings: RoomFinding[] };
}

export const INVENTORY_DEADLINE_MS = 30_000;
const DEFAULTS = { maxPages: 10, deadlineMs: INVENTORY_DEADLINE_MS, seenCap: 200 };

async function startInventory(executor: ExecutorLease): Promise<string> {
  const inventoryId = newId("inv");
  await db.insert(executorInventories).values({ id: inventoryId, executorEpoch: executor.executorEpoch });
  return inventoryId;
}

/** Steps 1–2, raced against the time bound. Reads only: it may run outside the tick. Throws the failure reason. */
export async function readInventory(reads: ProviderReads, { maxPages = DEFAULTS.maxPages, deadlineMs = DEFAULTS.deadlineMs }: InventoryOptions = {}): Promise<InventoryRead> {
  let timer: NodeJS.Timeout | undefined;
  // Review EA C2: the race rejects at the deadline, but the walk beneath it would
  // read on, and overlap the next attempt. Every read below checks this first.
  let over = false;
  const live = () => { if (over) throw new Error("inventory_deadline_exceeded"); };
  const started = Date.now();
  const expired = new Promise<never>((_, reject) => { timer = setTimeout(() => { over = true; reject(new Error("inventory_deadline_exceeded")); }, deadlineMs); });
  try {
    return await Promise.race([(async () => {
      // 1. Command state.
      const inFlight = await db.select().from(commands).where(eq(commands.state, "uncertain")).orderBy(commands.decisionSeq, commands.decisionOrdinal);
      // 2. Provider inventory.
      const complete: Record<string, boolean> = {}, pages: Record<string, number> = {}, seen: Record<string, string[]> = {};
      for (const kind of ["calls", "conferences"] as const) {
        live();
        let page: InventoryPage | null = await reads.listInProgress(kind);
        const sids: string[] = [];
        pages[kind] = 0;
        while (page) {
          pages[kind]++;
          sids.push(...page.sids);
          if (!page.next || pages[kind] >= maxPages) break;
          live();
          page = await page.next();
        }
        complete[kind] = !page?.next;
        seen[kind] = sids;
      }
      const lookups: InventoryRead["lookups"] = [];
      for (const command of inFlight) {
        live();
        const ctx = await lookupContext(command, reads);
        const result = await lookUp(ctx);
        // A read that fails is not an inventory; do not reopen dispatch on it — unless the kind says its
        // failure leaves only its own command uncertain (review EA B1: a document join).
        if (result.found.result === "error" && result.kind?.inventoryErrorFails !== false) throw new Error(`inventory_lookup_failed:${String(command.desiredEffect.kind)}:${String(result.found.detail.error)}`);
        lookups.push({ ctx, result });
      }
      // Review F1b: a room or call the listing did not show, read — a lost `conference-end` (a deploy stops the app, and
      // a webhook nobody answers is not sent again) is closed before dispatch reopens. Only within the first half of the
      // time bound, and a failed read is skipped: these reads never fail an inventory.
      const rooms = await readRoomEndsForInventory(reads, { complete, seen }, { live, budgetLeft: () => Date.now() - started < deadlineMs / 2 });
      return { inFlight, complete, pages, seen, lookups, rooms };
    })(), expired]);
  } finally { clearTimeout(timer); }
}

/** Steps 3–5 for a completed read: database work only, run under both leases (the worker's tick). */
async function applyInventory(engine: EngineLease, executor: ExecutorLease, inventoryId: string, listed: InventoryRead,
  { applyBuffered = async () => {}, seenCap = DEFAULTS.seenCap }: InventoryOptions = {}): Promise<void> {
  // 3. Apply what was buffered up to the cut, then 4. reconcile against it.
  const [{ cut }] = await db.execute<{ cut: string | null }>(sql`SELECT max(id)::text AS cut FROM observation_inbox`);
  await applyBuffered();
  let accepted = 0;
  for (const { ctx, result } of listed.lookups) if (await applyLookup(engine, executor, ctx, result, null) === "accepted") accepted++;
  const roomsEnded = await applyRoomFindings(engine, executor, listed.rooms.findings);
  const ours = new Set((await db.select({ sid: adapterBindings.providerId }).from(adapterBindings).where(eq(adapterBindings.ourKind, "leg"))).map(r => r.sid));
  const seen = {
    calls: { count: listed.seen.calls.length, bound: listed.seen.calls.filter(s => ours.has(s)).length, sids: listed.seen.calls.slice(0, seenCap) },
    conferences: { count: listed.seen.conferences.length, sids: listed.seen.conferences.slice(0, seenCap) },
    inFlight: listed.lookups.map(({ ctx, result }) => ({ commandId: ctx.command.id, kind: ctx.command.desiredEffect.kind, result: result.found.result })),
  };
  await decide(engine, async d => {
    // Review EA C1: a deposed executor must not record a completed inventory for its dead epoch.
    await lockExecutorLease(d.tx, executor);
    await d.tx.update(executorInventories).set({ outcome: "completed", complete: listed.complete, pages: listed.pages, seen,
      inboxCut: cut === null ? null : BigInt(cut), commandsExamined: listed.inFlight.length, commandsAccepted: accepted, finishedAt: sql`clock_timestamp()` })
      .where(eq(executorInventories.id, inventoryId));
    await d.event("executor.inventory_completed", { executorEpoch: executor.executorEpoch, inventoryId, complete: listed.complete, pages: listed.pages,
      inFlight: listed.inFlight.length, accepted, callsSeen: seen.calls.count, conferencesSeen: seen.conferences.count,
      roomsRead: listed.rooms.read, roomsEnded });
  });
}

async function failInventory(engine: EngineLease, executor: ExecutorLease, inventoryId: string, reason: string): Promise<void> {
  await decide(engine, async d => {
    await d.tx.update(executorInventories).set({ outcome: "failed", failureReason: reason.slice(0, 500), finishedAt: sql`clock_timestamp()` })
      .where(eq(executorInventories.id, inventoryId));
    await d.event("executor.inventory_failed", { executorEpoch: executor.executorEpoch, inventoryId, reason: reason.slice(0, 500) });
  });
}

const reasonOf = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Steps 1–5 in one call (reads and decisions in sequence). */
export async function runTakeoverInventory(engine: EngineLease, executor: ExecutorLease, reads: ProviderReads,
  options: InventoryOptions = {}): Promise<InventoryOutcome> {
  const inventoryId = await startInventory(executor);
  try {
    await applyInventory(engine, executor, inventoryId, await readInventory(reads, options), options);
    return { outcome: "completed", inventoryId };
  } catch (error) {
    const reason = reasonOf(error);
    await failInventory(engine, executor, inventoryId, reason);
    return { outcome: "failed", inventoryId, reason };
  }
}

async function resume(engine: EngineLease, executor: ExecutorLease, result: InventoryOutcome): Promise<InventoryOutcome> {
  if (result.outcome === "completed") {
    await decide(engine, async d => {
      await lockExecutorLease(d.tx, executor); // review EA C1: nor reopen dispatch for it
      await d.event("executor.dispatch_resumed", { executorEpoch: executor.executorEpoch, inventoryId: result.inventoryId });
    });
    executor.recoveryRequired = false;
  }
  return result;
}

/** Run the inventory and, only on success, reopen dispatch (FX-7 step 5). */
export async function recoverExecutor(engine: EngineLease, executor: ExecutorLease, reads: ProviderReads, options?: InventoryOptions): Promise<InventoryOutcome> {
  if (!executor.recoveryRequired) throw new Error("executor_not_in_recovery");
  return resume(engine, executor, await runTakeoverInventory(engine, executor, reads, options));
}

/**
 * The worker's recovery, split across its serial tick (slice 7, review E7 C4).
 * `step()` is called once per tick while `recoveryRequired`:
 *  - with no attempt running and the retry time reached, it records the
 *    attempt and starts its READS beside the tick — not awaited, so the tick
 *    goes on renewing both leases, sweeping deadlines and max wait, and
 *    applying callbacks while the provider answers;
 *  - once those reads have settled, it applies them — steps 3–5, database
 *    only — inside the tick, and reopens dispatch; or records the failure and
 *    waits `retryMs` before the next attempt.
 * Stale results are harmless: anything that settled a command between the
 * reads and their application wins (`applyLookup` skips a settled command).
 */
export interface TakeoverRecovery { step(): Promise<InventoryOutcome | null>; stop(): Promise<void> }
export function takeoverRecovery(engine: EngineLease, executor: ExecutorLease, reads: ProviderReads,
  options: InventoryOptions & { retryMs?: number; now?: () => number } = {}): TakeoverRecovery {
  const { retryMs = 10_000, now = Date.now } = options;
  let retryAt = 0;
  type Attempt = { inventoryId: string; reading: Promise<void>; settled?: { ok: true; read: InventoryRead } | { ok: false; reason: string } };
  let attempt: Attempt | null = null;
  let stopped = false;
  return {
    async step() {
      if (!executor.recoveryRequired || stopped) return null;
      if (!attempt) {
        if (now() < retryAt) return null;
        const inventoryId = await startInventory(executor);
        const current: Attempt = { inventoryId, reading: Promise.resolve() };
        current.reading = readInventory(reads, options).then(read => { current.settled = { ok: true, read }; },
          error => { current.settled = { ok: false, reason: reasonOf(error) }; });
        attempt = current;
        return null;
      }
      if (!attempt.settled) return null; // still reading; the tick goes on
      const { inventoryId, settled } = attempt;
      attempt = null;
      let result: InventoryOutcome;
      if (settled.ok) {
        try { await applyInventory(engine, executor, inventoryId, settled.read, options); result = { outcome: "completed", inventoryId }; }
        catch (error) {
          // The leases themselves are the tick's to lose: that is not an inventory failure.
          if (/(engine|executor)_lease_lost/.test(reasonOf(error))) throw error;
          result = { outcome: "failed", inventoryId, reason: reasonOf(error) };
        }
      } else result = { outcome: "failed", inventoryId, reason: settled.reason };
      if (result.outcome === "failed") {
        await failInventory(engine, executor, inventoryId, result.reason);
        retryAt = now() + retryMs;
        return result;
      }
      return resume(engine, executor, result);
    },
    /** Shutdown: the reads hold no lease, but nothing should outlive the worker's pool. */
    async stop() { stopped = true; await attempt?.reading; },
  };
}
