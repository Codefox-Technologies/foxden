import "server-only";
import type { CodefoxEvent, DeliveryResult } from "@codefox/shared/contracts";
import { VISIBILITY_ORDER } from "@codefox/shared/access";
import { defaultOrgId, policyFromEnv } from "@codefox/shared/tenancy";
import { getDb, getMeetingById, hasSummarySql, type Sql } from "./db";
import {
  buildCrmEnhanced,
  buildCrmWithdrawn,
  buildLibraryEnhanced,
  crmDestination,
  crmPostsToFennec,
  followsVisibility,
  hasOutsider,
  libraryDestination,
  scopedExportEnabled,
  sendCrmEvent,
  sendLibraryEvent,
  viewerEmailsFor,
} from "./crm-notify";
import { filedInAnswer, keepLibraryFiled } from "./library-filed";
import { visibilityOf, type Meeting } from "./types";

/**
 * Rules: a row holds ids, a kind and times, never content, because transcripts are encrypted at rest. A retry
 * is the same event: it carries the row's `emitted_at`, not the attempt's time. The latest intent wins per
 * meeting, with a strictly later `emitted_at`, and a row settles only while it still carries the one that was
 * sent. After twenty failures (about 3.7 days) it gives up loudly; `POST /api/cron/crm-backfill` queues it
 * again. Drains are single-flight and bounded in rows and time.
 */

export type CrmOutboxKind = "enhanced" | "deleted";

/** Each lane is its own table, so one receiver being down never holds the other's pushes back. */
export type OutboxLane = "crm" | "library";
const LANES: readonly OutboxLane[] = ["crm", "library"];
const TABLE: Record<OutboxLane, string> = { crm: "crm_outbox", library: "library_outbox" };

/**
 * Six hours after the last step. Not the suite's shared job queue, on purpose: here the latest intent replaces
 * the queued one.
 */
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 3 * 60 * 60_000];
const RETRY_DELAY_CAP_MS = 6 * 60 * 60_000;
export const CRM_OUTBOX_MAX_ATTEMPTS = 20;

/**
 * Library files a call after it answers the push, so its first answer names no page. A push answered "nothing
 * filed yet" is sent again after these waits, then let go. Never for a Library that answers without `filed`.
 */
const LIBRARY_LOOK_DELAYS_MS = [60_000, 10 * 60_000, 60 * 60_000];

/** A send that died with its process is tried again after this. */
const CLAIM_LEASE_MS = 2 * 60_000;
const DRAIN_LIMIT = 25;
/** So a tick that awaits a pass is not held for long. */
const DRAIN_BUDGET_MS = 20_000;

/** 1-based. */
export function crmRetryDelayMs(failures: number): number {
  return RETRY_DELAYS_MS[failures - 1] ?? RETRY_DELAY_CAP_MS;
}

/**
 * The new intent's time, or one millisecond past the old one. Strictly later is what tells "the intent I sent"
 * from "one queued while I was sending".
 */
function laterEmittedAt(db: Sql, lane: OutboxLane = "crm") {
  const t = db(TABLE[lane]);
  return db`case when excluded.emitted_at > ${t}.emitted_at then excluded.emitted_at
    else to_char((${t}.emitted_at::timestamptz + interval '1 millisecond') at time zone 'utc',
                 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end`;
}

/**
 * `delayMs` holds the row back, so a burst of edits is one push. It never puts off a row that was due sooner,
 * such as a redaction.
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
      ${lane === "library" ? db`looks = 0,` : db``}
      next_attempt_at = ${nextAttempt},
      last_error = null,
      failed_at = null,
      updated_at = excluded.updated_at`;
}

/**
 * Every meeting the CRM should hold, across orgs, from `since` (YYYY-MM-DD) on. Rows that gave up start again;
 * withdrawals do so whatever `since`, because their meeting is gone or no longer shared.
 */
/**
 * Excluded, rather than selecting `= 'org'`, so NULL or an unknown value counts as org, as it does for the
 * live push.
 */
const NOT_ORG_WIDE = VISIBILITY_ORDER.filter((v) => visibilityOf({ visibility: v }) !== "org");

export async function enqueueCrmBackfill(opts: { since?: string | null; now?: Date } = {}): Promise<number> {
  const db = getDb();
  if (!db) throw new Error("the CRM outbox needs a database");
  const at = (opts.now ?? new Date()).toISOString();
  // lib/crm-notify.ts orgIdFor, in SQL.
  const fallbackOrg = defaultOrgId(policyFromEnv());
  const result = await db`
    insert into crm_outbox (meeting_id, org_id, kind, emitted_at, attempts, next_attempt_at, created_at, updated_at)
    select id, coalesce(nullif(org_id, ''), ${fallbackOrg}), 'enhanced', ${at}, 0, ${at}, ${at}, ${at}
      from meetings
     where ${scopedExportEnabled() ? (crmPostsToFennec() ? db`coalesce(visibility, '') <> 'private'` : db`true`) : db`coalesce(visibility, '') not in ${db([...NOT_ORG_WIDE])}`}
       and ${hasSummarySql(db)}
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
  /** Library's lane only: how often this delivered push was already sent again. */
  looks?: number;
}

/** Held for {@link CLAIM_LEASE_MS}, so a second process takes a different row. */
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
    returning meeting_id, org_id, kind, emitted_at, attempts${lane === "library" ? db`, looks` : db``}`;
  return row ?? null;
}

/** `lookAgain`: delivered to Library, which has filed nothing yet and may still. */
type Outcome = (DeliveryResult & { lookAgain?: boolean }) | { status: "dropped" };

/**
 * Keeps where Library filed the call: the pages an answer names, nothing after a withdrawal, no change when
 * the answer does not say.
 */
async function postToLibrary(row: OutboxRow, event: CodefoxEvent): Promise<Outcome> {
  const result = await sendLibraryEvent(event);
  if (result.status !== "delivered") return result;
  if (event.type !== "meeting.enhanced") {
    await keepLibraryFiled(row.meeting_id, []);
    return result;
  }
  const said = filedInAnswer(result.answer);
  if (!said) return result;
  await keepLibraryFiled(row.meeting_id, said.filed);
  const mayStillFile = said.filed.length === 0 && (said.outcome === "taken" || said.outcome === "duplicate");
  return mayStillFile ? { ...result, lookAgain: true } : result;
}

/** The meeting as it is now, while it has notes and Library asked for it; otherwise its withdrawal, always. */
async function sendToLibrary(row: OutboxRow): Promise<Outcome> {
  const ref = { id: row.meeting_id, orgId: row.org_id };
  if (row.kind === "deleted") return postToLibrary(row, buildCrmWithdrawn(ref, row.emitted_at));
  let meeting;
  try {
    meeting = await getMeetingById(row.meeting_id);
  } catch (err) {
    console.error(`[crm-outbox] could not load meeting ${row.meeting_id}: ${err instanceof Error ? err.message : "failed"}`);
    return { status: "failed", reason: "load_failed" };
  }
  if (!meeting || !meeting.summary) return postToLibrary(row, buildCrmWithdrawn(ref, row.emitted_at));
  // Never Library's, in any mode.
  if (visibilityOf(meeting) === "private" || meeting.organizerPrivate === true) return postToLibrary(row, buildCrmWithdrawn(ref, row.emitted_at));
  let viewers: string[] | undefined;
  if (visibilityOf(meeting) !== "org") {
    const { libraryWants } = await import("./library-pairing");
    if (!hasOutsider(meeting) || (await libraryWants(row.org_id)) !== "matched") return postToLibrary(row, buildCrmWithdrawn(ref, row.emitted_at));
    // The contract names a scoped meeting's readers; Library keeps none of them.
    try {
      viewers = await viewerEmailsFor(meeting);
    } catch (err) {
      console.error(`[crm-outbox] could not resolve viewers for meeting ${row.meeting_id}: ${err instanceof Error ? err.message : "failed"}`);
      viewers = [];
    }
    if (viewers.length === 0) return postToLibrary(row, buildCrmWithdrawn(ref, row.emitted_at));
  }
  let event: CodefoxEvent;
  try {
    event = buildLibraryEnhanced(meeting, row.emitted_at, viewers);
  } catch (err) {
    console.error(`[crm-outbox] could not build Library's event for meeting ${row.meeting_id}: ${err instanceof Error ? err.message : "failed"}`);
    return { status: "failed", reason: "build_failed" };
  }
  return postToLibrary(row, event);
}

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
    // Fennec enforces no per-person access: a private meeting is withdrawn there, never built, however it was
    // queued.
    const toFennecPrivate = !!meeting && visibilityOf(meeting) === "private" && crmPostsToFennec() !== null;
    let viewers: string[] | undefined;
    if (meeting && !orgWide && !toFennecPrivate && scopedExportEnabled()) {
      try {
        viewers = await viewerEmailsFor(meeting);
      } catch (err) {
        console.error(
          `[crm-outbox] could not resolve viewers for meeting ${row.meeting_id}: ${err instanceof Error ? err.message : "failed"}`,
        );
        viewers = [];
      }
      if (viewers.length === 0) {
        // The receiver may hold a wider list. With nobody to name, it lets go; the next push brings the meeting back.
        return sendCrmEvent(buildCrmWithdrawn(ref, row.emitted_at));
      }
    }
    if (meeting && !toFennecPrivate && (orgWide || viewers)) {
      try {
        event = buildCrmEnhanced(meeting, row.emitted_at, viewers, await bookingOf(meeting));
      } catch (err) {
        // Only the id is logged, never the meeting's content.
        console.error(
          `[crm-outbox] could not build the event for meeting ${row.meeting_id}: ${err instanceof Error ? err.message : "failed"}`,
        );
        // The receiver may hold a wider list than the current one.
        if (viewers) return sendCrmEvent(buildCrmWithdrawn(ref, row.emitted_at));
        return { status: "failed", reason: "build_failed" };
      }
    } else if (followsVisibility() || scopedExportEnabled()) {
      // Deleted, or taken away from the org, since it was queued: the CRM may already hold it.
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

/** Only if the row still holds the intent that was sent. */
async function settle(db: Sql, row: OutboxRow, outcome: Outcome, now: Date, tally: PassResult, lane: OutboxLane): Promise<void> {
  const t = db(TABLE[lane]);
  const sent = db`meeting_id = ${row.meeting_id} and emitted_at = ${row.emitted_at}`;
  if (outcome.status !== "failed") {
    const looks = row.looks ?? 0;
    if (lane === "library" && outcome.status === "delivered" && outcome.lookAgain && looks < LIBRARY_LOOK_DELAYS_MS.length) {
      const again = new Date(now.getTime() + LIBRARY_LOOK_DELAYS_MS[looks]!).toISOString();
      await db`
        update ${t} set looks = ${looks + 1}, attempts = 0, last_error = null, next_attempt_at = ${again}, updated_at = ${now.toISOString()}
         where ${sent}`;
      tally.delivered++;
      return;
    }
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
  // A newer intent replaced the row while this one was on the wire: this failure is not one of its attempts.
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
        // Counted as an attempt, so a row that always throws still reaches its limit.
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

/** On globalThis: Next bundles route handlers and instrumentation separately. */
const globalForDrain = globalThis as unknown as {
  __arcticCrmDrain?: { running: Promise<PassResult> | null; again: boolean };
};

/**
 * A call while one runs joins it, and another pass follows when that one ran out of room or something was
 * queued meanwhile. A caller that passes `now` drives every pass itself.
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

/** A failure is logged, never thrown. */
export function kickCrmDrain(): void {
  void drainCrmOutbox().catch((err) => {
    console.error(`[crm-outbox] drain failed: ${err instanceof Error ? err.message : "failed"}`);
  });
}

const LOOP_FIRST_RUN_MS = 30_000;
const LOOP_EVERY_MS = 60_000;
let loopStarted = false;

/** Not every install runs the calendar-sync cron, so no retry may depend on one. Safe to call twice. */
export function startCrmOutboxLoop(): void {
  if (loopStarted) return;
  loopStarted = true;
  const tick = () => {
    if (crmDestination() || libraryDestination()) kickCrmDrain();
    // Loaded here, not at the top: that module reads the calendar layer.
    if (crmDestination()) void import("./booking").then((m) => m.kickBookingLeads());
    if (crmDestination()) {
      void import("./booking-fennec").then((m) => m.kickFennecBookings());
      void import("./booking")
        .then((m) => m.followBookedCalendars())
        .catch((err) => console.error(`[booking] following calendars failed: ${err instanceof Error ? err.message : "failed"}`));
    }
  };
  setTimeout(tick, LOOP_FIRST_RUN_MS).unref();
  setInterval(tick, LOOP_EVERY_MS).unref();
}

/**
 * By the calendar event it was written as (the sync keys a meeting `<event id>:<start>`), else by its video
 * link, which each booking has to itself.
 */
export async function bookingOf(meeting: Pick<Meeting, "orgId" | "calendarEventId" | "meetingUrl">): Promise<string | null> {
  const db = getDb();
  const event = meeting.calendarEventId?.split(":")[0] || null;
  const url = meeting.meetingUrl || null;
  if (!db || !meeting.orgId || (!event && !url)) return null;
  const [row] = await db<{ id: string }[]>`
    select id from bookings
     where org_id = ${meeting.orgId} and status <> 'held' and (event_id = ${event} or meeting_url = ${url})
     order by (event_id is not distinct from ${event}) desc, created_at desc limit 1`;
  return row?.id ?? null;
}
