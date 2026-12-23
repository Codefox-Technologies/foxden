import "server-only";
import { notifyCrmDeleted } from "./crm-notify";
import { deleteMeeting, getDb, getMeetingById } from "./db";
import { publish } from "./live";
import { aiDay } from "./playground-limits";
import { playgroundOn, requirePlaygroundSettings } from "./playground";
import { deleteMeetingRecordings } from "./recording-proxy";
import { ACTIVE_STATUSES, isActive } from "./types";

/**
 * Deletes the way a person's own Delete does, in the same order: the row with its transcript, chat and link
 * (and the calendar tombstone that stops a new import), the videos, the live signal, the CRM withdrawal. A
 * meeting with a bot still in it waits for the next pass.
 */

const BATCH = 25;
/** So one pass cannot hold the process for long. */
const MAX_BATCHES = 40;
const FIRST_RUN_MS = 2 * 60_000;
const EVERY_MS = 60 * 60_000;
/** The counter only ever reads today. */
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
  // Ids that failed, so one that cannot be deleted is not fetched again and again.
  const skip = new Set<string>();

  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    // TEXT comparison against a Z bound, as markStuckMeetingsFailed.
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

/** Does nothing off the playground, or on a second call. */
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
