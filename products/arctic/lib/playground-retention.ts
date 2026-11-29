import "server-only";
import { notifyCrmDeleted } from "./crm-notify";
import { deleteMeeting, getDb, getMeetingById } from "./db";
import { publish } from "./live";
import { aiDay } from "./playground-limits";
import { playgroundOn, requirePlaygroundSettings } from "./playground";
import { deleteMeetingRecordings } from "./recording-proxy";
import { ACTIVE_STATUSES, isActive } from "./types";

/**
 * The playground's retention (lib/playground.ts): every meeting that started
 * more than `PLAYGROUND_RETENTION_DAYS` ago is deleted, with everything that
 * hangs off it. Does nothing, and reads nothing, on any other box.
 *
 * It deletes the way a person's own Delete does (the meeting route's DELETE
 * and the `delete_meeting` tool), in the same order: `deleteMeeting` (the row;
 * transcript lines, redactions, chat, share link and Sidecar session go with
 * it by `on delete cascade`, and notes and summary live on the row; it also
 * leaves the calendar tombstone that stops the event being imported again),
 * then the meeting's videos on the bot instances (best-effort, as there: what
 * that misses belongs to no meeting and lib/recording-sweep.ts removes it),
 * then the live nudge and the CRM withdrawal. A meeting with a bot still in it
 * is left for the next pass, as Delete refuses it.
 *
 * The allowance counts (`playground_ai_calls`) are pruned here too, once
 * their day is long gone: they say nothing anybody needs after it.
 */

/** Meetings read per batch; each is loaded whole, transcript included, to delete its videos. */
const BATCH = 25;
/** At most this many batches a pass, so one pass cannot hold the process for long. */
const MAX_BATCHES = 40;
const FIRST_RUN_MS = 2 * 60_000;
const EVERY_MS = 60 * 60_000;
/** Allowance rows older than this are dropped (the counter only ever reads today). */
const AI_COUNT_KEEP_DAYS = 2;

export interface RetentionPass {
  deleted: number;
  failed: number;
}

export async function sweepExpiredPlaygroundMeetings(now = Date.now()): Promise<RetentionPass> {
  const pass: RetentionPass = { deleted: 0, failed: 0 };
  if (!playgroundOn()) return pass;
  const { retentionDays } = requirePlaygroundSettings();
  const db = getDb();
  if (!db) return pass;
  const cutoff = new Date(now - retentionDays * 24 * 60 * 60_000).toISOString();
  // Ids that failed this pass, so a meeting that cannot be deleted is not
  // fetched again and again until MAX_BATCHES runs out.
  const skip = new Set<string>();

  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    // TEXT comparison against a Z bound, as markStuckMeetingsFailed does.
    const rows = await db<{ id: string }[]>`
      select id from meetings
       where started_at < ${cutoff}
         and org_id is not null
         and status not in ${db([...ACTIVE_STATUSES])}
         and not (id = any(${[...skip]}::text[]))
       order by started_at
       limit ${BATCH}`;
    if (rows.length === 0) break;
    for (const { id } of rows) {
      try {
        const meeting = await getMeetingById(id);
        if (!meeting?.orgId || isActive(meeting.status)) {
          skip.add(id);
          continue;
        }
        await deleteMeeting(meeting.id, meeting.orgId);
        await deleteMeetingRecordings(meeting);
        publish(meeting.orgId, { topic: "meetings" });
        void notifyCrmDeleted(meeting).catch(() => {});
        pass.deleted++;
      } catch (err) {
        skip.add(id);
        pass.failed++;
        console.error(`[playground-retention] meeting=${id}: ${err instanceof Error ? err.message : "delete failed"}`);
      }
    }
    if (rows.length < BATCH) break;
  }

  const keepFrom = aiDay(new Date(now - AI_COUNT_KEEP_DAYS * 24 * 60 * 60_000));
  await db`delete from playground_ai_calls where day < ${keepFrom}`;

  if (pass.deleted || pass.failed) {
    console.log(`[playground-retention] older than ${retentionDays} days: deleted=${pass.deleted} failed=${pass.failed}`);
  }
  return pass;
}

let started = false;

/** Started once from instrumentation.ts; does nothing off the playground, and nothing on a later call. */
export function startPlaygroundRetentionLoop(): void {
  if (started || !playgroundOn()) return;
  started = true;
  const tick = () =>
    void sweepExpiredPlaygroundMeetings().catch((err) =>
      console.error(`[playground-retention] pass failed: ${err instanceof Error ? err.message : String(err)}`),
    );
  setTimeout(tick, FIRST_RUN_MS).unref();
  setInterval(tick, EVERY_MS).unref();
}
