import "server-only";
import { probeBot, type BotEnded, type BotProbe } from "./bot";
import { BOT_MAX_MEETING_SEC, getDb, getMeetingById, listMeetingsWithoutTheirEnd, STUCK_REASON_EMPTY } from "./db";
import { enqueueEnhance } from "./enhance-queue";
import { publish } from "./live";
import { notifyBotsLost } from "./notifications";
import { enqueueRetranscribe } from "./retranscribe-queue";
import { announceMeetingEnded } from "./suite-events";
import { ACTIVE_STATUSES } from "./types";
import { playgroundMaxMeetingSec } from "./playground-limits";
import { applyStatus, autoTitleByBotId } from "./webhook-handlers";

/**
 * Settles a meeting whose bot has gone without reporting its end, by asking the bot's own instance each tick.
 * With a transcript the row becomes `done` and gets its notes, without one `failed`; when the instance
 * remembers the bot's own report, that decides instead.
 * A false reap closes a live meeting and writes its notes from half a transcript. So only a registry 404 from
 * the owning instance counts as "gone", and it takes two, at least CONFIRM_AFTER_MS apart. "unknown" never
 * reaps and never clears a sighting; "alive" clears it. A bot id never re-enters a registry.
 * A bot near its hard cap is never asked: its instance can drop it while the worker is still sending the
 * transcript. markStuckMeetingsFailed (lib/db.ts) stays as the fallback for whatever this cannot prove.
 */

/** A row just dispatched may not carry its bot id yet. */
const MIN_AGE_MS = 2 * 60_000;
/** The least time between the first "gone" coming back and the second being asked for. */
const CONFIRM_AFTER_MS = 60_000;
/**
 * Not asked this long before its cap. The cap's clock starts on the bot-service, earlier than our
 * `botDispatchedAt` or a calendar row's `started_at` by up to DISPATCH_LEAD_MS.
 */
export const CAP_MARGIN_MS = 5 * 60_000;
/** So a hung instance cannot hold the tick for long. */
const PROBE_CONCURRENCY = 4;

interface Candidate {
  id: string;
  org_id: string | null;
  bot_id: string;
  origin: string;
}

interface Sighting {
  botId: string;
  at: number;
  ended?: BotEnded;
}

interface Probe extends BotProbe {
  /** The earliest the answer can describe. */
  askedAt: number;
  /** The latest it can describe. */
  at: number;
}

// globalThis, so dev hot reload and duplicated route bundles share one map. A restart only costs a minute.
const globalForReaper = globalThis as unknown as { __lostBotSightings?: Map<string, Sighting> };
function sightings(): Map<string, Sighting> {
  return (globalForReaper.__lostBotSightings ??= new Map());
}

/** Returns how many it settled. Does nothing without a database. */
export async function reconcileLostBots(): Promise<number> {
  const db = getDb();
  if (!db) return 0;
  const cutoff = new Date(Date.now() - MIN_AGE_MS).toISOString();
  // The playground ends a call sooner, so the margin counts from that cap.
  const capSec = Math.min(BOT_MAX_MEETING_SEC, playgroundMaxMeetingSec() ?? BOT_MAX_MEETING_SEC);
  const capCutoff = new Date(Date.now() - (capSec * 1000 - CAP_MARGIN_MS)).toISOString();
  // TEXT comparisons against Z bounds, as in markStuckMeetingsFailed and findKnockingBotOnLink.
  const rows = await db<Candidate[]>`
    select id, org_id, bot_id, data->>'botOrigin' as origin
      from meetings
     where status in ${db([...ACTIVE_STATUSES])}
       and bot_id is not null and bot_id not like 'pending:%'
       and coalesce(data->>'botOrigin', '') <> ''
       and started_at < ${cutoff}
       and coalesce(data->>'botDispatchedAt', started_at) > ${capCutoff}`;

  const seen = sightings();
  // A meeting that settled, or whose bot was stopped, takes its sighting with it.
  const current = new Set(rows.map((r) => r.id));
  for (const id of seen.keys()) if (!current.has(id)) seen.delete(id);

  const probes: Probe[] = [];
  for (let i = 0; i < rows.length; i += PROBE_CONCURRENCY) {
    const batch = rows.slice(i, i + PROBE_CONCURRENCY);
    probes.push(
      ...(await Promise.all(
        batch.map(async (r) => {
          const askedAt = Date.now();
          const probe = await probeBot(r.bot_id, r.origin);
          return { ...probe, askedAt, at: Date.now() };
        }),
      )),
    );
  }

  let settled = 0;
  for (const [i, row] of rows.entries()) {
    const { answer, ended, askedAt, at } = probes[i];
    // A sighting of the old bot says nothing about a new one.
    const prior = seen.get(row.id);
    const first = prior?.botId === row.bot_id ? prior : undefined;
    if (answer === "alive") {
      // Impossible after a genuine 404, so it is logged: the two-404 rule just stopped a false reap.
      if (first) {
        console.warn(`[reaper] meeting=${row.id} bot=${row.bot_id}: answered again after a 404; sighting cleared`);
      }
      seen.delete(row.id);
      continue;
    }
    if (answer !== "gone") continue;
    if (!first) {
      seen.set(row.id, { botId: row.bot_id, at, ...(ended ? { ended } : {}) });
      console.log(`[reaper] meeting=${row.id} bot=${row.bot_id}: not in its instance's registry; confirming`);
      continue;
    }
    // From the first answer's return to this request, so the two are far enough apart however long a probe took.
    if (askedAt - first.at < CONFIRM_AFTER_MS) continue;
    seen.delete(row.id);
    // The first 404's word if the instance has forgotten since: a restart empties its memory.
    const end = ended ?? first.ended;
    const outcome = await reap(row, end);
    if (!outcome) continue;
    settled++;
    const why = end
      ? `as its instance recorded${end.code ? ` (${end.code})` : ""}; its own report never landed`
      : "the bot never reported its end";
    console.log(`[reaper] meeting=${row.id} bot=${row.bot_id}: settled as ${outcome}, ${why}`);
    if (row.org_id) publish(row.org_id, { topic: "meeting", id: row.id });
    // Off the tick: a title is a model call, and the calendar dispatch must not wait on it.
    if (outcome === "done") void finish(row);
  }
  return settled;
}

/**
 * Guarded by its id, its bot and an active status, so a late "done" or a rejoin wins. The outcome is decided
 * inside each statement, so a segment that lands in between cannot fail a meeting that spoke.
 */
async function reap(row: Candidate, ended: BotEnded | undefined): Promise<"done" | "failed" | null> {
  const db = getDb()!;
  // jsonb_strip_nulls drops the key when capture never stopped by itself.
  const stoppedAt = ended?.captureStoppedAt ? new Date(ended.captureStoppedAt).toISOString() : null;
  const stopped = db`jsonb_strip_nulls(jsonb_build_object('captureStoppedAt', ${stoppedAt}::text))`;

  if (ended?.status === "failed") {
    // Claimed first under the same guard: applyStatus is keyed by bot id alone, so it must not run once the row
    // has settled otherwise.
    const claimed = await db`
      update meetings
         set data = data || jsonb_build_object('lostVia', 'registry_ended') || ${stopped}
       where id = ${row.id} and bot_id = ${row.bot_id}
         and status in ${db([...ACTIVE_STATUSES])}`;
    if (claimed.count === 0) return null;
    await applyStatus(row.bot_id, "failed", ended.reason, ended.code);
    return "failed";
  }

  const done = await db`
    update meetings
       set status = 'done',
           failure_code = null,
           data = data || jsonb_build_object(
             'status', 'done',
             'failureReason', null,
             'failureCode', null,
             'endedUnreported', true) || ${stopped}
     where id = ${row.id} and bot_id = ${row.bot_id}
       and status in ${db([...ACTIVE_STATUSES])}
       and (${ended?.status === "done"}
            or exists (select 1 from transcript_segments s where s.meeting_id = meetings.id))`;
  if (done.count > 0) return "done";
  if (ended) return null;
  // bot_id is nulled so a row declared dead stops accepting transcript.
  const failed = await db`
    update meetings
       set status = 'failed',
           bot_id = null,
           failure_code = 'capture_interrupted',
           data = data || jsonb_build_object(
             'status', 'failed',
             'failureReason', ${STUCK_REASON_EMPTY}::text,
             'failureCode', 'capture_interrupted',
             'botId', null,
             'lostVia', 'registry_404')
     where id = ${row.id} and bot_id = ${row.bot_id}
       and status in ${db([...ACTIVE_STATUSES])}
       and not exists (select 1 from transcript_segments s where s.meeting_id = meetings.id)`;
  if (failed.count === 0) return null;
  const lost = await getMeetingById(row.id);
  if (lost) await notifyBotsLost([lost]);
  return "failed";
}

/** The same steps and order as app/api/webhooks/bot/route.ts on "done". */
async function finish(row: Candidate): Promise<void> {
  try {
    // A title failure must not cost the meeting its notes.
    await autoTitleByBotId(row.bot_id).catch((err) =>
      console.warn(`[reaper] meeting=${row.id}: title failed: ${err instanceof Error ? err.message : String(err)}`),
    );
    if (row.org_id) publish(row.org_id, { topic: "meeting", id: row.id });
    await enqueueEnhance(row.id);
  } catch (err) {
    console.warn(`[reaper] meeting=${row.id}: finish failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

const UNFINISHED_AFTER_MS = 5 * 60_000;
const UNFINISHED_WITHIN_MS = 24 * 60 * 60_000;

/** Meetings that ended, had their end claimed, and never got notes. Returns how many. */
export async function finishInterruptedMeetings(now: Date = new Date()): Promise<number> {
  const ids = await listMeetingsWithoutTheirEnd(new Date(now.getTime() - UNFINISHED_WITHIN_MS).toISOString());
  let started = 0;
  for (const id of ids) {
    if (await enqueueRetranscribe(id)) started++;
    else await announceMeetingEnded(id);
  }
  if (started > 0) console.log(`[reaper] started the notes of ${started} meeting(s) a restart had left without`);
  return started;
}

/**
 * Once per start, a few minutes in, when the process this one replaced is certainly gone: the end is claimed
 * in the database but worked on in memory.
 */
export function startInterruptedMeetingRecovery(): void {
  setTimeout(() => {
    void finishInterruptedMeetings().catch((err) =>
      console.warn(`[reaper] looking for interrupted meetings failed: ${err instanceof Error ? err.message : String(err)}`),
    );
  }, UNFINISHED_AFTER_MS).unref();
}
