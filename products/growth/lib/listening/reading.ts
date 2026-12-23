import { and, count, eq, gte, isNull, lte, or, sql } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import type { Db, DbOrTx } from "@/lib/db/client";
import { listeningSources, mentions, watchItems } from "@/lib/db/schema";
import type { StoredTerm } from "@/lib/db/schema/listening";
import { enqueueJob } from "@/lib/jobs/service";
import { isSocialError, redact } from "@/lib/social/errors";
import { DAILY_STORE_LIMIT, itemsFor, storeHeard } from "./intake";
import { normalise } from "./match";
import { SOURCE_REFUSE } from "./sources/words";
import { capWait, SLOW_DOWN_MS } from "./sources/request";
import { OPEN_SOURCES, sourceOf } from "./sources";
import type { Cursor, ListeningSource, ReadCtx, SourceSetup, TermQuery } from "./sources/types";

/**
 * The source's row is claimed so no two runs read it at once. A source that asks Growth to slow down waits, and
 * nothing is asked before then. A run stops at `callsPerRun` and a minute's deadline, and the next carries on from
 * the cursors.
 */

export const READ_DEADLINE_MS = 60_000;
/** A worker that dies mid-run frees it after this. */
export const READ_LEASE_MS = 2 * 60_000;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

export type SourceRow = typeof listeningSources.$inferSelect;
export const STOPPED_TODAY = "stopped_today";

const dayOf = (d: Date) => d.toISOString().slice(0, 10);
const nextMidnight = (d: Date) => new Date(Math.floor(d.getTime() / DAY_MS) * DAY_MS + DAY_MS);

export const termKey = (t: StoredTerm): string => `${t.t}:${normalise(t.v)}${t.network ? `@${t.network}` : ""}`;

export function queriesFor(
  source: Pick<ListeningSource, "searches" | "queryBy">,
  items: ReadonlyArray<{ id: string; terms: readonly StoredTerm[]; exclude: ReadonlyArray<{ v: string }> }>,
  cursors: Readonly<Record<string, unknown>>,
): TermQuery[] {
  const cursorOf = (key: string) => (cursors[key] && typeof cursors[key] === "object" ? (cursors[key] as Cursor) : null);
  const searchable = (t: StoredTerm) => source.searches.includes(t.t);
  let out: TermQuery[];
  if (source.queryBy === "item") {
    out = items.flatMap((i) => {
      const terms = i.terms.filter(searchable);
      if (!terms.length) return [];
      const key = `item:${i.id}`;
      return [{ key, term: terms[0]!, terms, itemIds: [i.id], ruleOut: i.exclude.map((e) => e.v), cursor: cursorOf(key) }];
    });
  } else {
    const byKey = new Map<string, TermQuery & { itemIds: string[]; ruleOut: string[] }>();
    for (const i of items) {
      for (const t of i.terms.filter(searchable)) {
        const key = termKey(t);
        const q = byKey.get(key) ?? { key, term: t, itemIds: [], ruleOut: [], cursor: cursorOf(key) };
        if (!q.itemIds.includes(i.id)) q.itemIds.push(i.id);
        for (const e of i.exclude) if (!q.ruleOut.includes(e.v)) q.ruleOut.push(e.v);
        byKey.set(key, q);
      }
    }
    out = [...byKey.values()];
  }
  // Least recently first, so a run cut short by its calls carries on where it stopped.
  return out.sort((a, b) => (a.cursor?.at ?? "").localeCompare(b.cursor?.at ?? "") || a.key.localeCompare(b.key));
}

/** Feeds match locally. Other sources need at least one term they can actually search. */
export async function watchedSources(db: DbOrTx): Promise<Set<string>> {
  const items = await db.select({ sources: watchItems.sources, terms: watchItems.terms, accounts: watchItems.accountIds })
    .from(watchItems).where(eq(watchItems.state, "on"));
  const watched = new Set<string>();
  for (const source of OPEN_SOURCES) {
    const relevant = items.filter((item) => !item.sources.length || item.sources.includes(source.id));
    if (!relevant.length) continue;
    const terms = relevant.flatMap((item) => item.terms).filter((t) => source.searches.includes(t.t));
    const applies = source.watches ? await source.watches(db, terms, relevant.some((item) => item.accounts.length)) : terms.length > 0;
    if (applies) watched.add(source.id);
  }
  return watched;
}

/** One reason for the switch, the reader and Read now. Pushed providers have their own setup. */
export async function setupProblem(db: DbOrTx, row: SourceSetup & { id: string }): Promise<string | null> {
  const source = sourceOf(row.id);
  if (source?.setupProblem) return source.setupProblem(db, row);
  return source?.needs === "setup" ? SOURCE_REFUSE.notHere : null;
}

export async function setUpEnough(db: DbOrTx, row: SourceSetup & { id: string }): Promise<boolean> {
  return (await setupProblem(db, row)) === null;
}

async function storedToday(db: Db, id: string, now: Date): Promise<number> {
  const [r] = await db.select({ n: count() }).from(mentions).where(and(eq(mentions.source, id), gte(mentions.heardAt, new Date(Math.floor(now.getTime() / DAY_MS) * DAY_MS))));
  return r?.n ?? 0;
}

export interface ReadResult {
  skipped?: "unknown" | "not_due" | "no_items" | "not_set_up" | "stopped_today";
  stored: number;
  calls: number;
  state?: SourceRow["state"];
}

/** Null when another run has it or it is not due. The day's calls reset at the UTC day's turn. */
async function claim(db: Db, id: string, now: Date, gapMs?: number): Promise<SourceRow | null> {
  const today = dayOf(now);
  const at = now.toISOString();
  const [row] = await db
    .update(listeningSources)
    .set({
      nextReadAt: new Date(now.getTime() + READ_LEASE_MS),
      callsToday: sql`CASE WHEN ${listeningSources.callsDay} = ${today}::date THEN ${listeningSources.callsToday} ELSE 0 END`,
      callsDay: today,
      // For a paced source this also books its request slot, which Try these words shares.
      cursors: gapMs
        ? sql`${listeningSources.cursors} || jsonb_build_object('__running', ${at}::text, '__tried', ${at}::text, '__slot', ${at}::text)`
        : sql`${listeningSources.cursors} || jsonb_build_object('__running', ${at}::text, '__tried', ${at}::text)`,
    })
    .where(
      and(
        eq(listeningSources.id, id),
        eq(listeningSources.isOn, true),
        or(isNull(listeningSources.nextReadAt), lte(listeningSources.nextReadAt, now)),
        or(isNull(listeningSources.slowedUntil), lte(listeningSources.slowedUntil, now)),
        gapMs ? slotFree(now, gapMs) : undefined,
      ),
    )
    .returning();
  return row ?? null;
}

/** The last request, the reader's or a Try's, was at least `gapMs` ago. */
export const slotFree = (now: Date, gapMs: number) =>
  sql`coalesce((${listeningSources.cursors}->>'__slot')::timestamptz, 'epoch'::timestamptz) <= ${new Date(now.getTime() - gapMs).toISOString()}::timestamptz`;

interface Pass {
  started: string;
  done: string[];
  found: number;
}

export async function runSourceRead(db: Db, id: string, now: Date = new Date()): Promise<ReadResult> {
  const source = sourceOf(id);
  if (!source) return { skipped: "unknown", stored: 0, calls: 0 };
  const row = await claim(db, id, now, source.gapMs);
  if (!row) return { skipped: "not_due", stored: 0, calls: 0 };
  // Every way out ends the run's mark.
  const later = (at: Date, set: PgUpdateSetSource<typeof listeningSources> = {}) =>
    db.update(listeningSources).set({ nextReadAt: at, cursors: sql`${listeningSources.cursors} - '__running'`, ...set }).where(eq(listeningSources.id, id));
  const every = new Date(now.getTime() + Math.max(row.everyMinutes, source.everyMinutes) * MINUTE_MS);

  const items = (await itemsFor(db, id)).items.filter((i) => i.terms.length);
  if (!items.length) {
    await later(every);
    return { skipped: "no_items", stored: 0, calls: 0 };
  }
  if (!(await setUpEnough(db, row))) {
    await later(every);
    return { skipped: "not_set_up", stored: 0, calls: 0 };
  }
  if ((source.callsPerDay !== undefined && row.callsToday >= source.callsPerDay) || (await storedToday(db, id, now)) >= DAILY_STORE_LIMIT) {
    await later(nextMidnight(now), { state: "slowed", stateDetail: STOPPED_TODAY, slowedUntil: nextMidnight(now) });
    return { skipped: "stopped_today", stored: 0, calls: 0 };
  }

  const cursors = row.cursors as Record<string, unknown>;
  const queries = queriesFor(source, items, cursors);
  const pass = source.gapMs ? ((cursors.__pass as Pass | undefined) ?? { started: now.toISOString(), done: [], found: 0 }) : null;
  const pending = pass ? queries.filter((q) => !pass.done.includes(q.key)) : queries;
  const asked = pass ? pending.slice(0, 1) : pending;

  let calls = 0;
  const started = Date.now();
  const ctx: ReadCtx = {
    db,
    now,
    deadline: new Date(now.getTime() + READ_DEADLINE_MS),
    config: row.config,
    cursors: Object.fromEntries(Object.entries(cursors).filter(([k]) => !k.startsWith("__"))) as Record<string, Cursor>,
    call() {
      if (calls >= source.callsPerRun) return false;
      if (source.callsPerDay !== undefined && row.callsToday + calls >= source.callsPerDay) return false;
      if (Date.now() - started > READ_DEADLINE_MS) return false;
      calls++;
      return true;
    },
  };

  let read: Awaited<ReturnType<ListeningSource["read"]>>;
  try {
    read = await source.read(ctx, asked);
  } catch (err) {
    const callsToday = sql`${listeningSources.callsToday} + ${calls}`;
    if (isSocialError(err) && err.kind === "rate_limited") {
      const until = capWait(err.retryAfter && err.retryAfter > now ? err.retryAfter : new Date(now.getTime() + SLOW_DOWN_MS), now);
      await later(until, { state: "slowed", stateDetail: redact(err.detail), slowedUntil: until, callsToday });
      return { stored: 0, calls, state: "slowed" };
    }
    await later(every, { state: "failing", stateDetail: redact(isSocialError(err) ? err.detail : err), callsToday });
    return { stored: 0, calls, state: "failing" };
  }

  const waitUntil = read.waitUntil && read.waitUntil > now ? capWait(read.waitUntil, now) : null;
  const stored = await storeHeard(db, id, read.candidates, now);
  // Do not advance past a page that did not fit. Intake will recognize the items already stored.
  if (stored.stopped || stored.skipped.failed) {
    const until = new Date(Math.max(+(stored.stopped ? nextMidnight(now) : every), +(waitUntil ?? now)));
    const state = stored.stopped ? "slowed" : "failing";
    await later(until, {
      state, stateDetail: stored.stopped ? STOPPED_TODAY : "Some items could not be saved. This read will resume on the next pass.",
      slowedUntil: stored.stopped ? until : waitUntil, callsToday: sql`${listeningSources.callsToday} + ${calls}`,
    });
    return { stored: stored.stored.length, calls, state };
  }
  // A feed's validators are written only once what it found is stored.
  await read.onStored?.();
  const at = now.toISOString();
  const nextCursors: Record<string, unknown> = { ...cursors };
  delete nextCursors.__running;
  for (const [key, c] of Object.entries(read.cursors)) nextCursors[key] = { ...c, at };
  // A term's cursor on one server (`<term>|<server>`) goes with its term; a feed's own cursors and a server's notes
  // stay.
  const live = new Set(queries.map((q) => q.key));
  for (const key of Object.keys(nextCursors)) if (!key.startsWith("__") && !key.startsWith("feed:") && !key.startsWith("host:") && !live.has(key.split("|")[0]!)) delete nextCursors[key];

  let next = every;
  let found = stored.stored.length;
  if (pass && source.gapMs) {
    const done = [...pass.done, ...asked.map((q) => q.key)];
    found += pass.found;
    if (pending.length > asked.length) {
      nextCursors.__pass = { started: pass.started, done, found } satisfies Pass;
      next = new Date(Math.max(now.getTime() + source.gapMs, +(waitUntil ?? now)));
      await enqueueJob(db, "listening.read", { source: id }, { runAt: next, idempotencyKey: `listening.read:${id}:pass:${pass.started}:${done.length}` });
    } else delete nextCursors.__pass;
  }
  // The source is not answering, though no query stops the others.
  const allFailed = !!read.failed && read.failed.asked > 0 && read.failed.failed === read.failed.asked;
  const failing = allFailed || !!(read.warnOnPartialFailure && read.failed?.failed);
  if (waitUntil) {
    await later(waitUntil, { cursors: nextCursors, state: "slowed", stateDetail: "The service asked to wait.",
      slowedUntil: waitUntil, lastReadAt: now, lastFound: found, callsToday: sql`${listeningSources.callsToday} + ${calls}` });
    return { stored: stored.stored.length, calls, state: "slowed" };
  }
  await later(next, {
    cursors: nextCursors,
    state: failing ? "failing" : "ok",
    stateDetail: failing ? read.failed!.last : null,
    slowedUntil: null,
    ...(allFailed ? {} : { lastReadAt: now }),
    lastFound: found,
    callsToday: sql`${listeningSources.callsToday} + ${calls}`,
  });
  return { stored: stored.stored.length, calls, state: failing ? "failing" : "ok" };
}
