import { and, eq, gte, inArray, lt, ne, sql } from "drizzle-orm";
import { mayGoToAiSql } from "./to-ai";
import { aiReady } from "@/lib/ai/client";
import type { Db, DbOrTx } from "@/lib/db/client";
import { env } from "@/lib/config/env";
import { listeningAiRuns, mentions } from "@/lib/db/schema";
import { enqueueJob } from "@/lib/jobs/service";
import { newId } from "@/lib/ids";
import { AI_LIMITS, ESTIMATE_PRICE, READ_INTENT, READ_SYSTEM } from "./ai-words";
import { getListeningSettings, type ListeningSettings } from "./settings";
import { dayShareGone, sampledIn, sampleRate, sampleU } from "./sample";
import { wordsGone } from "./sweep";

/**
 * A run is claimed under one advisory lock, after the month's spend is summed, so two ticks at once can never pass
 * the money limit between them. Only `./read.ts` reaches the model.
 */

const DAY_MS = 86_400_000;
/** Its mentions are tried once more in a later run. */
export const STALE_RUN_MS = 2 * 3_600_000;

const monthStart = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
const dayStart = (now: Date) => new Date(Math.floor(now.getTime() / DAY_MS) * DAY_MS);
const dayOf = (d: Date) => d.toISOString().slice(0, 10);

export const estimateMicro = (inputTokens: number, outputTokens: number) => inputTokens * ESTIMATE_PRICE.inMicroPerToken + outputTokens * ESTIMATE_PRICE.outMicroPerToken;

/** Room for a pretty-printed answer. */
export const answerTokens = (count: number, withIntent = false) => (withIntent ? 50 : 40) * count + 200;

export async function monthSpend(dbx: DbOrTx, now: Date = new Date()): Promise<{ micro: number; read: number; runs: number }> {
  const [row] = await dbx
    .select({
      micro: sql<string>`coalesce(sum(coalesce(${listeningAiRuns.costMicro}, ${listeningAiRuns.estimateMicro})), 0)`,
      read: sql<string>`coalesce(sum(${listeningAiRuns.mentions}) FILTER (WHERE ${listeningAiRuns.state} = 'read'), 0)`,
      runs: sql<string>`count(*)`,
    })
    .from(listeningAiRuns)
    .where(gte(listeningAiRuns.at, monthStart(now)));
  return { micro: Number(row?.micro ?? 0), read: Number(row?.read ?? 0), runs: Number(row?.runs ?? 0) };
}

export function aiStop(settings: Pick<ListeningSettings, "aiOn" | "aiMonthLimitMicro">, spentMicro: number): "off" | "limit" | null {
  if (!settings.aiOn) return "off";
  if (spentMicro >= settings.aiMonthLimitMicro) return "limit";
  return null;
}

export async function aiMonth(dbx: DbOrTx, now: Date = new Date()) {
  const [settings, spend] = await Promise.all([getListeningSettings(dbx), monthSpend(dbx, now)]);
  return { ...spend, limitMicro: settings.aiMonthLimitMicro, stop: aiStop(settings, spend.micro) };
}

/** The install's own secret, so nobody outside can write a mention that is always read. */
const sampleKey = () => `${env().APP_SECRET}:listening-sample`;

interface Candidate {
  id: string;
  source: string;
  remoteId: string;
  heardAt: Date;
  watchItemIds: string[];
  words: string | null;
  title: string | null;
}

/**
 * Fails closed on where they came from: the company's own channels, or a source whose row says its words may go to
 * the AI (`listening_sources.sends_to_ai`: never Reddit's, never a provider's until a manager ticks it). Nothing past
 * keeping, so nothing the sweep would clear tonight is sent today.
 */
function readable(now: Date) {
  return and(
    sql`${mentions.mood} IS NULL`,
    sql`(${mentions.words} IS NOT NULL OR ${mentions.title} IS NOT NULL)`,
    sql`${mentions.deletedAtSource} IS NULL`,
    sql`NOT ${wordsGone(now)}`,
    lt(mentions.aiTries, AI_LIMITS.tries),
    mayGoToAiSql(),
    sql`(${mentions.readRun} IS NULL OR NOT EXISTS (SELECT 1 FROM listening_ai_runs r WHERE r.id = ${mentions.readRun} AND r.state IN ('asked', 'read')))`,
  );
}

/** Read first, and after a shorter wait. */
const firstInLine = () => sql`(${mentions.inInbox} OR ${mentions.source} = 'own')`;

const PICK = {
  id: mentions.id,
  source: mentions.source,
  remoteId: mentions.remoteId,
  heardAt: mentions.heardAt,
  watchItemIds: mentions.watchItemIds,
  words: mentions.words,
  title: mentions.title,
} as const;

/**
 * Inbox items and the company's own channels always; the others only while the sample lets them. One left out is
 * `sampled_out` for good; a mention moved into the inbox later is read then, whatever the sample said.
 */
async function choose(tx: DbOrTx, settings: ListeningSettings, now: Date): Promise<Candidate[]> {
  // A mention whose run failed is asked again alone, so only the one that breaks a run ends "Not read".
  const [single] = await tx.select(PICK).from(mentions).where(and(readable(now), sql`${mentions.aiTries} > 0`)).orderBy(mentions.heardAt, mentions.id).limit(1);
  if (single) return [single];
  const first = await tx
    .select(PICK)
    .from(mentions)
    .where(and(readable(now), firstInLine()))
    .orderBy(mentions.heardAt, mentions.id)
    .limit(AI_LIMITS.perRun);
  if (first.length >= AI_LIMITS.perRun) return first;
  const rest = await tx
    .select(PICK)
    .from(mentions)
    .where(and(readable(now), eq(mentions.sampledOut, false), eq(mentions.inInbox, false), ne(mentions.source, "own")))
    .orderBy(sql`${mentions.heardAt} DESC`, sql`${mentions.id} DESC`)
    .limit(AI_LIMITS.perRun * 8);
  if (!rest.length) return first;
  const days = [...new Set(rest.map((m) => dayOf(m.heardAt)))].sort();
  const from = new Date(Date.parse(`${days[0]}T00:00:00Z`) - DAY_MS);
  const counted = await tx.execute<{ item: string; day: string; n: string }>(sql`
    SELECT w.id AS item, to_char((m.heard_at AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS day, count(*) AS n
      FROM mentions m CROSS JOIN LATERAL unnest(m.watch_item_ids) AS w(id)
     WHERE m.heard_at >= ${from.toISOString()}::timestamptz AND m.heard_at <= ${now.toISOString()}::timestamptz
     GROUP BY 1, 2`);
  const count = new Map(counted.map((r) => [`${r.item}|${r.day}`, Number(r.n)]));
  const key = sampleKey();
  const chosen = [...first];
  const left: string[] = [];
  for (const m of rest) {
    if (chosen.length >= AI_LIMITS.perRun) break;
    const day = dayOf(m.heardAt);
    const before = dayOf(new Date(Date.parse(`${day}T00:00:00Z`) - DAY_MS));
    const rates = m.watchItemIds.map((item) =>
      sampleRate({ perDay: settings.aiDailyPerItem, countSoFar: count.get(`${item}|${day}`) ?? 0, shareGone: dayShareGone(day, now), dayBefore: count.get(`${item}|${before}`) }),
    );
    if (!rates.length || sampledIn(sampleU(key, day, m.source, m.remoteId), rates)) chosen.push(m);
    else left.push(m.id);
  }
  if (left.length) await tx.update(mentions).set({ sampledOut: true }).where(inArray(mentions.id, left));
  return chosen;
}

/** The estimate counts until the answer says more. */
export function preEstimate(chosen: ReadonlyArray<Pick<Candidate, "words" | "title">>, intents: readonly string[] = []): { input: number; output: number; micro: number } {
  const sent = chosen.reduce((n, m) => n + Math.min(m.words?.length ?? 0, AI_LIMITS.wordsSent) + (m.title?.length ?? 0) + 60, READ_SYSTEM.length + 400);
  const extra = intents.length ? READ_INTENT.length + JSON.stringify(intents).length + intents.length * 20 : 0;
  const input = Math.ceil((sent + extra) / 4);
  const output = answerTokens(chosen.length, intents.length > 0);
  return { input, output, micro: estimateMicro(input, output) };
}

/** Their mentions count one try. */
export async function releaseStaleRuns(db: Db, now: Date): Promise<number> {
  return db.transaction(async (tx) => {
    const stale = await tx
      .update(listeningAiRuns)
      .set({ state: "failed" })
      .where(and(eq(listeningAiRuns.state, "asked"), lt(listeningAiRuns.at, new Date(now.getTime() - STALE_RUN_MS))))
      .returning({ id: listeningAiRuns.id });
    if (stale.length) {
      await tx
        .update(mentions)
        .set({ aiTries: sql`${mentions.aiTries} + 1` })
        .where(and(inArray(mentions.readRun, stale.map((r) => r.id)), sql`${mentions.mood} IS NULL`));
    }
    return stale.length;
  });
}

/** The run is written as `asked` with its estimate before the lock is let go, so the next tick sums it in. */
export async function startAiRun(db: Db, now: Date = new Date(), only?: readonly string[]): Promise<{ runId: string; mentions: number } | null> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('listening.ai'))`);
    const settings = await getListeningSettings(tx);
    const spend = await monthSpend(tx, now);
    if (aiStop(settings, spend.micro)) return null;
    const [today] = await tx
      .select({ n: sql<string>`count(*)` })
      .from(listeningAiRuns)
      .where(and(gte(listeningAiRuns.at, dayStart(now)), ne(listeningAiRuns.state, "refused")));
    if (Number(today?.n ?? 0) >= AI_LIMITS.runsPerDay) return null;
    const chosen = only ? await tx.select(PICK).from(mentions).where(and(readable(now), inArray(mentions.id, [...only]))).orderBy(mentions.id) : await choose(tx, settings, now);
    if (!chosen.length) return null;
    const runId = newId("ljr");
    const estimate = preEstimate(chosen, settings.intents);
    await tx.insert(listeningAiRuns).values({ id: runId, at: now, mentions: chosen.length, state: "asked", intents: settings.intents, estimateMicro: estimate.micro });
    await tx.update(mentions).set({ readRun: runId }).where(inArray(mentions.id, chosen.map((m) => m.id)));
    return { runId, mentions: chosen.length };
  });
}

/** In halves, each a run of its own, so the mention that breaks a run is found in a few asks and the others are read. */
export async function splitRun(db: Db, mentionIds: readonly string[], now: Date): Promise<string[]> {
  const half = Math.ceil(mentionIds.length / 2);
  const started: string[] = [];
  for (const part of [mentionIds.slice(0, half), mentionIds.slice(half)]) {
    if (!part.length) continue;
    const run = await startAiRun(db, now, part);
    if (!run) continue;
    await enqueueJob(db, "listening.ai", { run: run.runId }, { idempotencyKey: `listening.ai:${run.runId}:split` });
    started.push(run.runId);
  }
  return started;
}

export const RUN_WAIT_MS = { inLine: 2 * 60_000, rest: 10 * 60_000 } as const;

/**
 * Runs of one or two every minute would spend the day's 120 by mid-morning. A mention to be asked again alone is due
 * at once.
 */
async function runDue(db: Db, now: Date): Promise<boolean> {
  const [row] = await db
    .select({
      n: sql<string>`count(*)`,
      retry: sql<boolean>`bool_or(${mentions.aiTries} > 0)`,
      inLine: sql<boolean>`bool_or(${firstInLine()} AND coalesce(${mentions.inboxAt}, ${mentions.heardAt}) <= ${new Date(now.getTime() - RUN_WAIT_MS.inLine).toISOString()}::timestamptz)`,
      rest: sql<boolean>`bool_or(${mentions.heardAt} <= ${new Date(now.getTime() - RUN_WAIT_MS.rest).toISOString()}::timestamptz)`,
    })
    .from(sql`(SELECT * FROM ${mentions} WHERE ${and(readable(now), sql`(NOT ${mentions.sampledOut} OR ${firstInLine()})`)} LIMIT ${AI_LIMITS.perRun * 8}) AS mentions`);
  if (!row) return false;
  return Number(row.n) >= AI_LIMITS.perRun || !!row.retry || !!row.inLine || !!row.rest;
}

/** Nothing is locked or chosen while nothing can be read, and `ready` is asked only then. */
export async function queueDueAiWith(db: Db, now: Date, minute: string, ready: () => Promise<boolean>): Promise<number> {
  await releaseStaleRuns(db, now);
  const settings = await getListeningSettings(db);
  if (!settings.aiOn) return 0;
  if (!(await runDue(db, now)) || !(await ready())) return 0;
  const run = await startAiRun(db, now);
  if (!run) return 0;
  await enqueueJob(db, "listening.ai", { run: run.runId }, { idempotencyKey: `listening.ai:${run.runId}:${minute}` });
  return 1;
}

/** The gateway's readiness is cached by the AI client for 30 seconds. */
export const queueDueAi = (db: Db, now: Date, minute: string) => queueDueAiWith(db, now, minute, () => aiReady("fast"));

/** Kept 400 days: a month for the limit, a year for the record. */
export async function sweepAiRuns(db: Db, now: Date): Promise<number> {
  const gone = await db.delete(listeningAiRuns).where(lt(listeningAiRuns.at, new Date(now.getTime() - 400 * DAY_MS))).returning({ id: listeningAiRuns.id });
  return gone.length;
}
