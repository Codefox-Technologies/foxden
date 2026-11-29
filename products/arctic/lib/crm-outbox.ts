import "server-only";
import type { CodefoxEvent, DeliveryResult } from "@codefox/shared/contracts";
import { VISIBILITY_ORDER } from "@codefox/shared/access";
import { defaultOrgId, policyFromEnv } from "@codefox/shared/tenancy";
import { getDb, getMeetingById, type Sql } from "./db";
import {
  buildCrmEnhanced,
  buildCrmWithdrawn,
  buildLibraryEnhanced,
  crmDestination,
  followsVisibility,
  hasOutsider,
  libraryDestination,
  scopedExportEnabled,
  sendCrmEvent,
  sendLibraryEvent,
  viewerEmailsFor,
} from "./crm-notify";
import { visibilityOf } from "./types";

/**
 * The CRM bridge's outbox (`crm_outbox`, lib/schema.pg.sql): what the CRM
 * still has to hear, retried until it answers.
 *
 * `lib/crm-notify.ts` decides what the CRM should hear and queues it here;
 * nothing else writes a row. The push it replaced was one POST of five
 * seconds, so a receiver that was down, deploying or slow lost the meeting
 * for good, and nothing said so.
 *
 * Four rules hold it together:
 *
 *  - **No content at rest.** A row is ids, a kind and times. Transcripts are
 *    encrypted at rest (lib/transcript-crypto.ts), and a queue of plaintext
 *    events would be a second, unencrypted copy of every meeting. The event is
 *    rebuilt from the meeting when it is sent.
 *  - **A retry is the same event.** `emittedAt` is the row's `emitted_at`, not
 *    the time of the attempt, so the receiver (which dedupes on content and
 *    ignores anything older than what it holds) sees one event however many
 *    attempts it takes.
 *  - **The latest intent wins, per meeting.** A new intent replaces the row and
 *    starts its attempts again with a later `emitted_at` (never an equal one),
 *    which is also what keeps one meeting's events in order. A row is settled
 *    only while it still carries the `emitted_at` that was sent, so an intent
 *    queued during a send is never lost to that send's outcome.
 *  - **Bounded.** Six tries in the first four and a half hours, then every six
 *    hours, and after twenty (about 3.7 days) it gives up loudly (`failed_at`,
 *    one error line). `POST /api/cron/crm-backfill` queues it again.
 *
 * Drains run after each queued intent that is due at once (not awaited by the
 * request that queued it) and every minute from the process itself
 * ({@link startCrmOutboxLoop}). They are single-flight, so the two never send
 * twice. A pass is bounded in rows and time, so a tick never waits on a slow
 * receiver for long; a backlog (a backfill) continues in passes of its own.
 */

export type CrmOutboxKind = "enhanced" | "deleted";

/**
 * Who a row is for: the CRM (`crm_outbox`), or Library (`library_outbox`, its
 * brain's call notes). Each lane is its own table with the same four rules, so
 * one receiver being down never holds the other's pushes back. What each hears
 * is lib/crm-notify.ts's; how a row becomes an event is {@link send}'s.
 */
export type OutboxLane = "crm" | "library";
const LANES: readonly OutboxLane[] = ["crm", "library"];
const TABLE: Record<OutboxLane, string> = { crm: "crm_outbox", library: "library_outbox" };

/**
 * Wait after the first, second, ... fifth failure; every six hours after that.
 *
 * Not the suite's shared outbox or retry policy (`@codefox/shared/jobs`), on
 * purpose: this table is raw postgres.js, one row per meeting where the latest
 * intent replaces the queued one (a job queue keeps every job), and this is a
 * stepped table, not a formula `RetryPolicy` describes.
 */
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 3 * 60 * 60_000];
const RETRY_DELAY_CAP_MS = 6 * 60 * 60_000;
const CRM_OUTBOX_MAX_ATTEMPTS = 20;

/** How long a claimed row is held. A send that died with its process is tried again after it. */
const CLAIM_LEASE_MS = 2 * 60_000;
const DRAIN_LIMIT = 25;
/** A pass stops claiming after this, so a tick that awaits one is not held for long. */
const DRAIN_BUDGET_MS = 20_000;

/** How long to wait after the `failures`th failed attempt (1-based). */
function crmRetryDelayMs(failures: number): number {
  return RETRY_DELAYS_MS[failures - 1] ?? RETRY_DELAY_CAP_MS;
}

/**
 * The `emitted_at` a replaced row takes: the new intent's time, or one
 * millisecond past the old one when the clock has not moved on (two intents in
 * one millisecond, or a test's fixed clock). Strictly later is what lets a
 * settle tell "the intent I sent" from "one queued while I was sending".
 */
function laterEmittedAt(db: Sql, lane: OutboxLane = "crm") {
  const t = db(TABLE[lane]);
  return db`case when excluded.emitted_at > ${t}.emitted_at then excluded.emitted_at
    else to_char((${t}.emitted_at::timestamptz + interval '1 millisecond') at time zone 'utc',
                 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end`;
}

/**
 * Queue an intent for one meeting, replacing whatever was queued for it. Needs
 * the database; lib/crm-notify.ts queues nothing when there is none.
 *
 * `delayMs` holds the row back that long: an edit's push waits a minute
 * (lib/crm-notify.ts notifyCrmEdited), so a burst of renames is one push. A
 * held-back intent never puts off a row that was due sooner (a redaction's
 * push, queued a moment before a rename, still goes at once), so editing
 * without pause sends at most one push a minute rather than none.
 */
export async function enqueueCrm(
  meetingId: string,
  orgId: string,
  kind: CrmOutboxKind,
  now: Date = new Date(),
  delayMs = 0,
  lane: OutboxLane = "crm",
): Promise<void> {
  const db = getDb();
  if (!db) throw new Error("the CRM outbox needs a database");
  const at = now.toISOString();
  const held = delayMs > 0;
  const due = held ? new Date(now.getTime() + delayMs).toISOString() : at;
  const t = db(TABLE[lane]);
  // ISO text in one format, so least() is the earlier time.
  const nextAttempt = held
    ? db`case when ${t}.failed_at is null then least(${t}.next_attempt_at, excluded.next_attempt_at)
         else excluded.next_attempt_at end`
    : db`excluded.next_attempt_at`;
  await db`
    insert into ${t} (meeting_id, org_id, kind, emitted_at, attempts, next_attempt_at, created_at, updated_at)
    values (${meetingId}, ${orgId}, ${kind}, ${at}, 0, ${due}, ${at}, ${at})
    on conflict (meeting_id) do update set
      org_id = excluded.org_id,
      kind = excluded.kind,
      emitted_at = ${laterEmittedAt(db, lane)},
      attempts = 0,
      next_attempt_at = ${nextAttempt},
      last_error = null,
      failed_at = null,
      updated_at = excluded.updated_at`;
}

/**
 * Queue `meeting.enhanced` for every meeting the CRM should hold: shared with
 * the org and with notes written (a summary object; a key holding `null` is a
 * meeting that was never enhanced), across orgs, optionally only those that
 * started on or after `since` (YYYY-MM-DD). Rows that gave up start again,
 * a withdrawal (`deleted`) included whatever `since`: its meeting is gone or
 * no longer shared, so the selection cannot find it. Only queues: two
 * statements, whatever the history's size.
 */
/**
 * The rungs {@link visibilityOf} does not read as `org`. The backfill excludes
 * these rather than selecting `= 'org'`, so a NULL or a value off the ladder
 * counts as org here exactly as it does for the live push (lib/crm-notify.ts).
 */
const NOT_ORG_WIDE = VISIBILITY_ORDER.filter((v) => visibilityOf({ visibility: v }) !== "org");

export async function enqueueCrmBackfill(opts: { since?: string | null; now?: Date } = {}): Promise<number> {
  const db = getDb();
  if (!db) throw new Error("the CRM outbox needs a database");
  const at = (opts.now ?? new Date()).toISOString();
  // lib/crm-notify.ts orgIdFor, in SQL: a row from before org_id is the
  // policy's default org's.
  const fallbackOrg = defaultOrgId(policyFromEnv());
  const result = await db`
    insert into crm_outbox (meeting_id, org_id, kind, emitted_at, attempts, next_attempt_at, created_at, updated_at)
    select id, coalesce(nullif(org_id, ''), ${fallbackOrg}), 'enhanced', ${at}, 0, ${at}, ${at}, ${at}
      from meetings
     where ${scopedExportEnabled() ? db`true` : db`coalesce(visibility, '') not in ${db([...NOT_ORG_WIDE])}`}
       and jsonb_typeof(data->'summary') = 'object'
       ${opts.since ? db`and started_at >= ${opts.since}` : db``}
    on conflict (meeting_id) do update set
      org_id = excluded.org_id,
      kind = excluded.kind,
      emitted_at = ${laterEmittedAt(db)},
      attempts = 0,
      next_attempt_at = excluded.next_attempt_at,
      last_error = null,
      failed_at = null,
      updated_at = excluded.updated_at`;
  const rearmed = await db`
    update crm_outbox
       set attempts = 0, next_attempt_at = ${at}, last_error = null, failed_at = null, updated_at = ${at}
     where kind = 'deleted' and failed_at is not null`;
  return result.count + rearmed.count;
}

interface OutboxRow {
  meeting_id: string;
  org_id: string;
  kind: CrmOutboxKind;
  emitted_at: string;
  attempts: number;
}

/**
 * Take the next due row, holding it for {@link CLAIM_LEASE_MS} so a second
 * process draining at the same moment takes a different one.
 */
async function claimNext(db: Sql, now: Date, lane: OutboxLane): Promise<OutboxRow | null> {
  const at = now.toISOString();
  const lease = new Date(now.getTime() + CLAIM_LEASE_MS).toISOString();
  const t = db(TABLE[lane]);
  const [row] = await db<OutboxRow[]>`
    update ${t} set next_attempt_at = ${lease}, updated_at = ${at}
     where meeting_id = (
       select meeting_id from ${t}
        where failed_at is null and next_attempt_at <= ${at}
        order by next_attempt_at, meeting_id
        limit 1
        for update skip locked)
    returning meeting_id, org_id, kind, emitted_at, attempts`;
  return row ?? null;
}

type Outcome = DeliveryResult | { status: "dropped" };

/**
 * Library's row, as Library hears it: the meeting as it is now while it has
 * notes and Library asked for it (shared with the org; or, while Library's
 * admin asked for every call matched to a company, one not shared with someone
 * from outside on it, lib/library-pairing.ts), else its withdrawal (always: a
 * meeting deleted or no longer asked for since it was queued must leave
 * Library too).
 */
async function sendToLibrary(row: OutboxRow): Promise<Outcome> {
  const ref = { id: row.meeting_id, orgId: row.org_id };
  if (row.kind === "deleted") return sendLibraryEvent(buildCrmWithdrawn(ref, row.emitted_at));
  let meeting;
  try {
    meeting = await getMeetingById(row.meeting_id);
  } catch (err) {
    console.error(`[crm-outbox] could not load meeting ${row.meeting_id}: ${err instanceof Error ? err.message : "failed"}`);
    return { status: "failed", reason: "load_failed" };
  }
  if (!meeting || !meeting.summary) return sendLibraryEvent(buildCrmWithdrawn(ref, row.emitted_at));
  // Never Library's, in any mode: only the owner can read it, or its organizer marked it private in the calendar.
  if (visibilityOf(meeting) === "private" || meeting.organizerPrivate === true) return sendLibraryEvent(buildCrmWithdrawn(ref, row.emitted_at));
  let viewers: string[] | undefined;
  if (visibilityOf(meeting) !== "org") {
    const { libraryWants } = await import("./library-pairing");
    if (!hasOutsider(meeting) || (await libraryWants(row.org_id)) !== "matched") return sendLibraryEvent(buildCrmWithdrawn(ref, row.emitted_at));
    // The contract names a scoped meeting's readers; Library keeps none of them.
    try {
      viewers = await viewerEmailsFor(meeting);
    } catch (err) {
      console.error(`[crm-outbox] could not resolve viewers for meeting ${row.meeting_id}: ${err instanceof Error ? err.message : "failed"}`);
      viewers = [];
    }
    if (viewers.length === 0) return sendLibraryEvent(buildCrmWithdrawn(ref, row.emitted_at));
  }
  let event: CodefoxEvent;
  try {
    event = buildLibraryEnhanced(meeting, row.emitted_at, viewers);
  } catch (err) {
    console.error(`[crm-outbox] could not build Library's event for meeting ${row.meeting_id}: ${err instanceof Error ? err.message : "failed"}`);
    return { status: "failed", reason: "build_failed" };
  }
  return sendLibraryEvent(event);
}

/** Build the row's event from the meeting as it is now, and send it once. */
async function send(row: OutboxRow, lane: OutboxLane = "crm"): Promise<Outcome> {
  if (lane === "library") return sendToLibrary(row);
  const ref = { id: row.meeting_id, orgId: row.org_id };
  let event: CodefoxEvent;
  if (row.kind === "deleted") {
    event = buildCrmWithdrawn(ref, row.emitted_at);
  } else {
    let meeting;
    try {
      meeting = await getMeetingById(row.meeting_id);
    } catch (err) {
      console.error(
        `[crm-outbox] could not load meeting ${row.meeting_id}: ${err instanceof Error ? err.message : "failed"}`,
      );
      return { status: "failed", reason: "load_failed" };
    }
    const orgWide = !!meeting && visibilityOf(meeting) === "org";
    let viewers: string[] | undefined;
    if (meeting && !orgWide && scopedExportEnabled()) {
      try {
        viewers = await viewerEmailsFor(meeting);
      } catch (err) {
        console.error(
          `[crm-outbox] could not resolve viewers for meeting ${row.meeting_id}: ${err instanceof Error ? err.message : "failed"}`,
        );
        viewers = [];
      }
      if (viewers.length === 0) {
        // The receiver may hold a wider list. With nobody to name, it lets go
        // rather than keep it; the next push brings the meeting back.
        return sendCrmEvent(buildCrmWithdrawn(ref, row.emitted_at));
      }
    }
    if (meeting && (orgWide || viewers)) {
      try {
        event = buildCrmEnhanced(meeting, row.emitted_at, viewers);
      } catch (err) {
        // A mapping bug, or production with no public URL. Only the id is
        // logged with the message; the meeting's content never is.
        console.error(
          `[crm-outbox] could not build the event for meeting ${row.meeting_id}: ${err instanceof Error ? err.message : "failed"}`,
        );
        // A scoped meeting's receiver may hold a wider list than the current one.
        if (viewers) return sendCrmEvent(buildCrmWithdrawn(ref, row.emitted_at));
        return { status: "failed", reason: "build_failed" };
      }
    } else if (followsVisibility() || scopedExportEnabled()) {
      // Deleted, or taken away from the org, since it was queued: the CRM may
      // already hold it, so it is told to let go.
      event = buildCrmWithdrawn(ref, row.emitted_at);
    } else {
      return { status: "dropped" };
    }
  }
  return sendCrmEvent(event);
}

interface PassResult {
  delivered: number;
  failed: number;
  gaveUp: number;
  dropped: number;
}

/** Record one attempt's outcome on its row, if the row still holds the intent that was sent. */
async function settle(db: Sql, row: OutboxRow, outcome: Outcome, now: Date, tally: PassResult, lane: OutboxLane): Promise<void> {
  const t = db(TABLE[lane]);
  const sent = db`meeting_id = ${row.meeting_id} and emitted_at = ${row.emitted_at}`;
  if (outcome.status !== "failed") {
    await db`delete from ${t} where ${sent}`;
    if (outcome.status === "dropped") tally.dropped++;
    else tally.delivered++;
    return;
  }
  const attempts = row.attempts + 1;
  const at = now.toISOString();
  if (attempts >= CRM_OUTBOX_MAX_ATTEMPTS) {
    const done = await db`
      update ${t} set attempts = ${attempts}, last_error = ${outcome.reason}, failed_at = ${at}, updated_at = ${at}
       where ${sent}`;
    if (done.count > 0) {
      tally.gaveUp++;
      console.error(
        `[crm-outbox] gave up on meeting ${row.meeting_id} (${row.kind}${lane === "library" ? ", Library" : ""}) after ${attempts} attempts: ${outcome.reason}`,
      );
    }
    return;
  }
  const next = new Date(now.getTime() + crmRetryDelayMs(attempts)).toISOString();
  const retried = await db`
    update ${t} set attempts = ${attempts}, last_error = ${outcome.reason}, next_attempt_at = ${next}, updated_at = ${at}
     where ${sent}`;
  // A newer intent replaced the row while this one was on the wire: it starts
  // its own attempts, and this failure is not one of them.
  if (retried.count > 0) {
    tally.failed++;
    console.warn(
      `[crm-outbox] meeting ${row.meeting_id} (${row.kind}) not delivered: ${outcome.reason}; attempt ${attempts} of ${CRM_OUTBOX_MAX_ATTEMPTS}, next ${next}`,
    );
  }
}

async function drainPass(opts: { now?: Date; limit?: number }): Promise<PassResult & { more: boolean }> {
  const tally = { delivered: 0, failed: 0, gaveUp: 0, dropped: 0, more: false };
  const db = getDb();
  if (!db) return tally;
  const limit = opts.limit ?? DRAIN_LIMIT;
  const deadline = Date.now() + DRAIN_BUDGET_MS;
  let sent = 0;
  // Each lane in turn, within the one pass's budget: a lane with nothing due is a single empty claim.
  for (const lane of LANES) {
    for (;;) {
      if (sent >= limit || Date.now() > deadline) {
        tally.more = true;
        return tally;
      }
      const now = opts.now ?? new Date();
      const row = await claimNext(db, now, lane);
      if (!row) break;
      sent++;
      let outcome: Outcome;
      try {
        outcome = await send(row, lane);
      } catch (err) {
        // Counted as an attempt, so a row that always throws still reaches its
        // limit instead of coming back every time its claim lapses.
        console.error(
          `[crm-outbox] could not send for meeting ${row.meeting_id}: ${err instanceof Error ? err.message : "failed"}`,
        );
        outcome = { status: "failed", reason: "send_failed" };
      }
      await settle(db, row, outcome, now, tally, lane);
    }
  }
  return tally;
}

/**
 * One drain at a time per process, on globalThis: Next bundles route handlers
 * and instrumentation separately, each with its own copy of this module.
 */
const globalForDrain = globalThis as unknown as {
  __arcticCrmDrain?: { running: Promise<PassResult> | null; again: boolean };
};

/**
 * Send what is due: rows not given up on whose `next_attempt_at` has come.
 * One bounded pass ({@link DRAIN_LIMIT} rows, {@link DRAIN_BUDGET_MS}). A call
 * while one runs joins it, and a further pass follows in the background when
 * that one ran out of room or something was queued meanwhile. A caller that
 * passes `now` (a test driving the clock) drives every pass itself.
 */
export function drainCrmOutbox(opts: { now?: Date; limit?: number } = {}): Promise<PassResult> {
  const state = (globalForDrain.__arcticCrmDrain ??= { running: null, again: false });
  if (state.running) {
    state.again = true;
    return state.running;
  }
  state.again = false;
  const running = (async (): Promise<PassResult> => {
    let pass: PassResult & { more: boolean };
    try {
      pass = await drainPass(opts);
    } finally {
      state.running = null;
    }
    // Cleared first, so the follow-up starts a pass rather than joining this one.
    if (opts.now === undefined && (pass.more || state.again)) kickCrmDrain();
    return { delivered: pass.delivered, failed: pass.failed, gaveUp: pass.gaveUp, dropped: pass.dropped };
  })();
  state.running = running;
  return running;
}

/** Start a drain and do not wait for it. A failure is logged, never thrown. */
export function kickCrmDrain(): void {
  void drainCrmOutbox().catch((err) => {
    console.error(`[crm-outbox] drain failed: ${err instanceof Error ? err.message : "failed"}`);
  });
}

const LOOP_FIRST_RUN_MS = 30_000;
const LOOP_EVERY_MS = 60_000;
let loopStarted = false;

/**
 * Started once from instrumentation.ts; a no-op on every later call. Not
 * every install runs the calendar-sync cron (scripts/install.sh does not add
 * it), so neither a retry nor an edit's held-back push may depend on a cron.
 * Quiet while the bridge is off.
 */
export function startCrmOutboxLoop(): void {
  if (loopStarted) return;
  loopStarted = true;
  const tick = () => {
    if (crmDestination() || libraryDestination()) kickCrmDrain();
    // Bookings the CRM is owed ride the same minute (lib/booking.ts). Loaded here, not at the
    // top: that module reads the calendar layer, which this outbox has no other reason to load.
    if (crmDestination()) void import("./booking").then((m) => m.kickBookingLeads());
  };
  setTimeout(tick, LOOP_FIRST_RUN_MS).unref();
  setInterval(tick, LOOP_EVERY_MS).unref();
}
