import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { stripCopies } from "./copies";
import { headlineStaysSql } from "./keeping";
import type { Db, DbOrTx } from "@/lib/db/client";
import { getDb } from "@/lib/db/client";
import { listeningSources, mentions } from "@/lib/db/schema";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";
import { isSocialError, redact } from "@/lib/social/errors";
import { capWait, SLOW_DOWN_MS } from "./sources/request";
import { OPEN_SOURCES } from "./sources";
import type { ReadCtx } from "./sources/types";
import { retryOnDeadlock } from "@/lib/db/deadlock";

/**
 * A mention gone at its source loses its words, names and handles at once; the row and its counts stay. Within each
 * source's pace: a source asking to slow down waits.
 */
export const RECHECK_EVERY_MS = 60 * 60_000;
export const RECHECK_BATCH = 200;
const DEADLINE_MS = 60_000;

export async function enqueueRecheckOnBoot(dbx: DbOrTx = getDb()): Promise<void> {
  await enqueueChainOnBoot(dbx, "listening.recheck", "listening.recheck:boot");
}

interface Mark {
  at: string;
  id: string;
}

export async function clearWords(db: DbOrTx, ids: readonly string[], now: Date): Promise<number> {
  if (!ids.length) return 0;
  // The copies and the words go together, or neither does.
  return db.transaction(async (dbx) => {
    await stripCopies(dbx, await dbx.select({ id: mentions.id, title: mentions.title, words: mentions.words, authorName: mentions.authorName, authorHandle: mentions.authorHandle }).from(mentions).where(inArray(mentions.id, [...ids])).for("update"));
    const done = await dbx
      .update(mentions)
      .set({
        words: null,
        authorName: null,
        authorHandle: null,
        authorUrl: null,
        // A story's headline is its outlet's, not a person's: it stays. Any other title goes.
        title: sql`CASE WHEN ${headlineStaysSql()} THEN ${mentions.title} ELSE NULL END`,
        parent: sql`CASE WHEN ${mentions.parent} IS NULL THEN NULL ELSE ${mentions.parent} - 'words' - 'author_name' END`,
        deletedAtSource: now,
      })
      .where(inArray(mentions.id, [...ids]))
      .returning({ id: mentions.id });
    return done.length;
  });
}

export async function recheckSource(db: Db, id: string, now: Date = new Date()): Promise<{ asked: number; gone: number; skipped?: "waiting" | "none" }> {
  const source = OPEN_SOURCES.find((s) => s.id === id);
  const [row] = await db.select().from(listeningSources).where(eq(listeningSources.id, id));
  if (!source?.gone || !row) return { asked: 0, gone: 0, skipped: "none" };
  if (row.slowedUntil && row.slowedUntil > now) return { asked: 0, gone: 0, skipped: "waiting" };
  const mark = (row.cursors as Record<string, unknown>).__recheck as Mark | undefined;
  const batch = await db
    .select({ id: mentions.id, remoteId: mentions.remoteId, heardAt: mentions.heardAt })
    .from(mentions)
    .where(
      and(
        eq(mentions.source, id),
        isNotNull(mentions.words),
        isNull(mentions.deletedAtSource),
        mark ? sql`(${mentions.heardAt}, ${mentions.id}) > (${mark.at}::timestamptz, ${mark.id})` : undefined,
      ),
    )
    .orderBy(asc(mentions.heardAt), asc(mentions.id))
    .limit(RECHECK_BATCH);
  let calls = 0;
  const started = Date.now();
  const ctx: ReadCtx = {
    db,
    now,
    deadline: new Date(now.getTime() + DEADLINE_MS),
    config: row.config,
    cursors: {},
    call: () => (calls < RECHECK_BATCH && Date.now() - started < DEADLINE_MS ? (calls++, true) : false),
  };
  let answer: { gone: Set<string>; asked: string[] };
  try {
    answer = await source.gone(ctx, batch.map((m) => m.remoteId));
  } catch (err) {
    if (isSocialError(err) && err.kind === "rate_limited") {
      const until = capWait(err.retryAfter && err.retryAfter > now ? err.retryAfter : new Date(now.getTime() + SLOW_DOWN_MS), now);
      await db.update(listeningSources).set({ state: "slowed", stateDetail: redact(err.detail), slowedUntil: until, nextReadAt: until }).where(eq(listeningSources.id, id));
      return { asked: 0, gone: 0 };
    }
    // Noted and stepped past, so one bad answer never holds the recheck still.
    const last = batch.at(-1);
    await db
      .update(listeningSources)
      .set({ cursors: sql`${listeningSources.cursors} || jsonb_build_object('__recheck', ${JSON.stringify(last ? { at: last.heardAt.toISOString(), id: last.id } : null)}::jsonb, '__recheck_failed', ${JSON.stringify({ at: now.toISOString(), said: redact(isSocialError(err) ? err.detail : err) })}::jsonb)` })
      .where(eq(listeningSources.id, id));
    return { asked: 0, gone: 0 };
  }
  const goneIds = batch.filter((m) => answer.gone.has(m.remoteId)).map((m) => m.id);
  // One more try if a deadlock aborted it.
  await retryOnDeadlock(() => clearWords(db, goneIds, now));
  // The last mention really asked about: a run cut short asks fewer. A short batch read to its end was the end, so the
  // next run starts over.
  const askedSet = new Set(answer.asked);
  const lastAsked = [...batch].reverse().find((m) => askedSet.has(m.remoteId));
  const wholeBatch = answer.asked.length >= batch.length;
  const next = wholeBatch && batch.length < RECHECK_BATCH ? null : lastAsked ? ({ at: lastAsked.heardAt.toISOString(), id: lastAsked.id } satisfies Mark) : mark ?? null;
  await db
    .update(listeningSources)
    .set({ cursors: next ? sql`jsonb_set(${listeningSources.cursors} - '__recheck_failed', '{__recheck}', ${JSON.stringify(next)}::jsonb)` : sql`${listeningSources.cursors} - '__recheck' - '__recheck_failed'` })
    .where(eq(listeningSources.id, id));
  return { asked: answer.asked.length, gone: goneIds.length };
}

export async function runRecheck(db: Db, jobId: string, now: Date = new Date()): Promise<number> {
  await enqueueNextRun(db, "listening.recheck", jobId, new Date(now.getTime() + RECHECK_EVERY_MS));
  let gone = 0;
  for (const s of OPEN_SOURCES) if (s.gone) gone += (await recheckSource(db, s.id, now)).gone;
  return gone;
}
