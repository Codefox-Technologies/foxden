import "server-only";
import { onMeetingFinished } from "@/features/server";
import { probeBot, type BotEnded, type BotProbe } from "./bot";
import { BOT_MAX_MEETING_SEC, getDb, STUCK_REASON_EMPTY } from "./db";
import { enqueueEnhance } from "./enhance-queue";
import { publish } from "./live";
import { ACTIVE_STATUSES } from "./types";
import { playgroundMaxMeetingSec } from "./playground-limits";
import { applyStatus, autoTitleByBotId } from "./webhook-handlers";

/**
 * Lost-bot reaper: settle a meeting whose bot has gone without saying so.
 *
 * A bot reports its own end ("done" or "failed") through a callback. When that
 * callback never lands (the app was restarting, or the bot-service process died
 * with the bot inside it), the row stays active until markStuckMeetingsFailed
 * (lib/db.ts) gives up on it at the bot's 4h cap plus 10 minutes. Until then the
 * meeting shows a live bot, and a call that captured an hour of transcript ends
 * as `failed` with no notes.
 *
 * So ask. Every sync tick probes each active meeting's own instance (probeBot)
 * and settles the row once that instance has said "gone" twice, at least
 * CONFIRM_AFTER_MS apart:
 *
 *  - With transcript: `done`, as the bot's own "done" would have left it
 *    (bot_id kept, so recording playback and a late append still resolve), plus
 *    `endedUnreported`. Then the webhook's "done" tail: extensions, title, notes.
 *  - Without: `failed` / capture_interrupted, the row markStuckMeetingsFailed
 *    writes for an empty meeting, plus `lostVia: "registry_404"`.
 *
 * Both of those are guesses at an end nobody reported. An instance that still
 * remembers the bot (bot-service/src/finishedOutcomes.ts) answers the 404 with
 * how it ended, and then the guess gives way to the bot's own report:
 *
 *  - `failed`: the bot's code and reason, through the status webhook's own
 *    applyStatus, plus `lostVia: "registry_ended"`. A join that was blocked
 *    reads as join_blocked, not as a capture that was interrupted.
 *  - `done`: `done` and the done tail, as above, whether or not anyone spoke,
 *    since that is what the bot's "done" would have written.
 *
 * Either way `data.captureStoppedAt` records when audio capture stopped on its
 * own, mid-call, if it did.
 *
 * A false reap would close a live meeting and write its notes from half a
 * transcript, so every rule leans one way. Only a registry 404 from the owning
 * instance counts as "gone"; "unknown" (timeout, unreachable, any other answer)
 * never reaps and never clears a sighting; "alive" clears it. A bot id never
 * re-enters a registry once it has left (each dispatch mints a new one), so the
 * second 404 confirms the first rather than guessing again.
 *
 * All of this leans on the registry holding a bot until its worker has sent
 * its last callback (bot-service/src/server.ts `drop`, after `runWorker`
 * settles). The hard cap breaks that: it aborts the worker and drops the entry
 * on a fixed timer, which can run out while the worker is still draining the
 * transcript and has yet to report "done". A 404 there means "finishing", so a
 * bot near its cap is never asked (CAP_MARGIN_MS). markStuckMeetingsFailed
 * stays as the fallback for whatever this cannot prove: those bots, rows with
 * no recorded instance, and instances that stopped answering.
 */

/** A just-dispatched row may not carry its bot id yet; leave it alone. */
const MIN_AGE_MS = 2 * 60_000;
/**
 * The second "gone" must be asked for at least this long after the first one
 * came back. With a one-minute cron tick that settles a lost bot within about
 * two to three minutes of its registry entry going.
 */
export const CONFIRM_AFTER_MS = 60_000;
/**
 * How long before its hard cap a bot stops being asked, measured from the
 * current bot's `botDispatchedAt` (or `started_at` on a row without one). The
 * cap's clock starts on the bot-service, which can be earlier than either: by
 * the dispatch round trip for `botDispatchedAt`, by up to DISPATCH_LEAD_MS for
 * a calendar row's `started_at`. This covers both with room to spare.
 */
export const CAP_MARGIN_MS = 5 * 60_000;
/** Probes in flight at once, so a hung instance cannot hold the tick for long. */
const PROBE_CONCURRENCY = 4;

interface Candidate {
  id: string;
  org_id: string | null;
  bot_id: string;
  origin: string;
}

/** When each meeting's current bot was first reported gone. */
interface Sighting {
  botId: string;
  /** When that first 404 came back. */
  at: number;
  /** How the bot ended, if that 404 said. */
  ended?: BotEnded;
}

interface Probe extends BotProbe {
  /** When the request went out: the earliest the answer can describe. */
  askedAt: number;
  /** When it came back: the latest. */
  at: number;
}

// globalThis so dev hot-reload and route-bundle duplication share one map (same
// pattern as lib/enhance-queue.ts). Lost on restart, which only costs a minute.
const globalForReaper = globalThis as unknown as { __lostBotSightings?: Map<string, Sighting> };
function sightings(): Map<string, Sighting> {
  return (globalForReaper.__lostBotSightings ??= new Map());
}

/**
 * One pass. Returns how many meetings it settled. A no-op without a database:
 * the in-memory store is a dev fallback, and markStuckMeetingsFailed covers it.
 */
export async function reconcileLostBots(): Promise<number> {
  const db = getDb();
  if (!db) return 0;
  const cutoff = new Date(Date.now() - MIN_AGE_MS).toISOString();
  // The playground ends a call sooner (lib/playground.ts), so its bots near
  // THAT cap are the ones draining, and are left alone the same way.
  const capSec = Math.min(BOT_MAX_MEETING_SEC, playgroundMaxMeetingSec() ?? BOT_MAX_MEETING_SEC);
  const capCutoff = new Date(Date.now() - (capSec * 1000 - CAP_MARGIN_MS)).toISOString();
  // TEXT comparisons against Z bounds, as in markStuckMeetingsFailed and
  // findKnockingBotOnLink.
  const rows = await db<Candidate[]>`
    select id, org_id, bot_id, data->>'botOrigin' as origin
      from meetings
     where status in ${db([...ACTIVE_STATUSES])}
       and bot_id is not null and bot_id not like 'pending:%'
       and coalesce(data->>'botOrigin', '') <> ''
       and started_at < ${cutoff}
       and coalesce(data->>'botDispatchedAt', started_at) > ${capCutoff}`;

  const seen = sightings();
  // A meeting that left the candidate set (settled, or its bot was stopped)
  // takes its sighting with it.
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
    // A rejoin gives the meeting a new bot, and a sighting of the old one says
    // nothing about it.
    const prior = seen.get(row.id);
    const first = prior?.botId === row.bot_id ? prior : undefined;
    if (answer === "alive") {
      // Impossible after a genuine 404, so worth a line: the two-404 rule just
      // stopped a false reap.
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
    // From the first answer's return to this one's request, so the two 404s are
    // at least CONFIRM_AFTER_MS apart however long either probe took.
    if (askedAt - first.at < CONFIRM_AFTER_MS) continue;
    seen.delete(row.id);
    // The latest word on the end, or the first 404's if the instance has
    // forgotten since (a restart empties its memory).
    const end = ended ?? first.ended;
    const outcome = await reap(row, end);
    if (!outcome) continue;
    settled++;
    const why = end
      ? `as its instance recorded${end.code ? ` (${end.code})` : ""}; its own report never landed`
      : "the bot never reported its end";
    console.log(`[reaper] meeting=${row.id} bot=${row.bot_id}: settled as ${outcome}, ${why}`);
    if (row.org_id) publish(row.org_id, { topic: "meeting", id: row.id });
    // Off the tick: a title is a model call, and the calendar dispatch that
    // follows in this tick should not wait on it.
    if (outcome === "done") void finish(row);
  }
  return settled;
}

/**
 * Settle one row, guarded by its id, its bot and an active status, so a "done"
 * that arrived since the probe (or a rejoin that swapped the bot) wins. Which
 * of the two outcomes is decided inside each statement, not from an earlier
 * read, so a segment that lands in between cannot fail a meeting that spoke.
 * With the bot's own `ended`, that decides instead.
 */
async function reap(row: Candidate, ended: BotEnded | undefined): Promise<"done" | "failed" | null> {
  const db = getDb()!;
  // jsonb_strip_nulls drops the key, rather than writing a null, when capture
  // never stopped on its own (or the instance did not say).
  const stoppedAt = ended?.captureStoppedAt ? new Date(ended.captureStoppedAt).toISOString() : null;
  const stopped = db`jsonb_strip_nulls(jsonb_build_object('captureStoppedAt', ${stoppedAt}::text))`;

  if (ended?.status === "failed") {
    // Claim the row first, under the same guard as below; applyStatus is keyed
    // by bot id alone, so it must not run once the row has settled otherwise.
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
  // bot_id nulled as markStuckMeetingsFailed does: a row declared dead must
  // stop accepting appends, or it contradicts its own status.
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
  return failed.count > 0 ? "failed" : null;
}

/** The bot webhook's "done" tail (app/api/webhooks/bot/route.ts), in its order. */
async function finish(row: Candidate): Promise<void> {
  try {
    await onMeetingFinished({ botId: row.bot_id });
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
