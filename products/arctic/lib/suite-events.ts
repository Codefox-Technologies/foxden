import "server-only";
import { createHash, randomBytes } from "node:crypto";
import {
  createSuiteEventProducer,
  type SuiteEventOutboxRow,
} from "@codefox/shared/contracts/suite-events-client.ts";
import { emitSuiteEventVia } from "@codefox/shared/contracts/suite-events-emit.ts";
import {
  validateSuiteEvent,
  type SuiteEventType,
} from "@codefox/shared/contracts/suite-events.ts";
import { adminFeed } from "./admin-feed";
import type { TransactionSql } from "postgres";
import { getDb, hasNotesSql, type Sql } from "./db";

/**
 * {@link emitSuiteEvent} writes with the handle it is given, so the event commits or is lost with the change
 * it describes. The flush runs every minute, never on a request path. Everything does nothing while Admin is
 * not connected, so the table never grows there.
 */

/** `arctic` in an event type, `recall` in the grant and feed vocabulary. */
const APP = "recall" as const;
const FLUSH_BATCH_SIZE = 100;
const LOOP_EVERY_MS = 60_000;
const LOOP_FIRST_RUN_MS = 20_000;
const POSTED_RETENTION = "24 hours";

interface EmitInput {
  type: SuiteEventType;
  subject: Record<string, string>;
  data: Record<string, unknown>;
  /** Null for a single-tenant install. */
  orgId?: string | null;
  /** A random id by default. A caller whose transition can run twice passes a stable one. */
  eventId?: string;
}

/**
 * True when a row was written. A build or validation failure is logged (type only) and dropped, because an
 * event must not fail the write it describes. A repeated `eventId` writes nothing.
 */
async function emitSuiteEvent(sql: Sql | TransactionSql, input: EmitInput): Promise<boolean> {
  return emitSuiteEventVia(
    {
      enabled: () => Boolean(adminFeed()),
      newEventId: () => `sev_${randomBytes(12).toString("hex")}`,
      orgId: input.orgId ?? null,
      log: (m) => console.warn(m),
      insert: async (event) => {
        const rowId = `soe_${randomBytes(8).toString("hex")}`;
        const res = await sql`
          insert into suite_event_outbox (id, event)
          values (${rowId}, ${sql.json(event as unknown as Parameters<typeof sql.json>[0])})
          on conflict ((event->>'id')) do nothing`;
        return res.count > 0;
      },
    },
    input as Parameters<typeof emitSuiteEventVia>[1],
  );
}

/** Event ids are 8 to 64 of `[A-Za-z0-9_-]`, so the meeting id is hashed. */
function meetingEndedEventId(meetingId: string): string {
  return `mend_${createHash("sha256").update(meetingId).digest("hex").slice(0, 32)}`;
}

/**
 * Means the meeting is over and its notes are settled: written, or not coming. Never sent at the "done"
 * webhook, where the notes do not exist yet. The three exits that call this are the webhook with nothing to
 * enhance, the first notes written, and enhancing failed for good. The event id comes from the meeting id, so
 * only the first counts. Only a `done` meeting announces. Never throws.
 */
export async function announceMeetingEnded(meetingId: string): Promise<void> {
  try {
    if (!adminFeed()) return;
    const db = getDb();
    if (!db) return;
    const [row] = await db<{ org_id: string | null; status: string; visibility: string; notes: boolean }[]>`
      select org_id, status, visibility, ${hasNotesSql(db)} as notes
        from meetings where id = ${meetingId}`;
    if (!row || row.status !== "done") return;
    // People the meeting is not shared with read Admin's feed.
    if (row.visibility === "private") return;
    await emitSuiteEvent(db, {
      type: "arctic.meeting.ended",
      subject: { meetingId },
      data: { notesReady: row.notes },
      orgId: row.org_id,
      eventId: meetingEndedEventId(meetingId),
    });
  } catch (err) {
    console.warn(`[suite-events] meeting.ended not recorded: ${err instanceof Error ? err.message : err}`);
  }
}

/**
 * Written with the confirmation's own handle, so both commit together, once per booking. `ref` is the
 * reference the link carried, another product's own, or null. A failure to build it never fails the booking.
 */
export async function announceMeetingBooked(sql: Sql | TransactionSql, input: { bookingId: string; bookingTypeId: string; orgId: string | null; ref: string | null }): Promise<boolean> {
  return emitSuiteEvent(sql, {
    type: "arctic.meeting.booked",
    subject: { meetingId: input.bookingId, bookingTypeId: input.bookingTypeId },
    data: { ref: input.ref },
    orgId: input.orgId,
    eventId: `mbook_${createHash("sha256").update(input.bookingId).digest("hex").slice(0, 32)}`,
  });
}

/** The link is null once deleted. */
interface BookingChange {
  bookingId: string;
  bookingTypeId: string | null;
  orgId: string | null;
  ref: string | null;
}

/**
 * By the guest or the host. Written with the cancellation's own handle, once per booking. Never says who the
 * guest is.
 */
export async function announceMeetingCancelled(sql: Sql | TransactionSql, input: BookingChange & { by: "guest" | "host" }): Promise<boolean> {
  return emitSuiteEvent(sql, {
    type: "arctic.meeting.cancelled",
    subject: { meetingId: input.bookingId },
    data: { bookingTypeId: input.bookingTypeId, ref: input.ref, by: input.by },
    orgId: input.orgId,
    eventId: `mcanc_${createHash("sha256").update(input.bookingId).digest("hex").slice(0, 32)}`,
  });
}

/** Written with the move's own handle, once per booking and new start. */
export async function announceMeetingMoved(sql: Sql | TransactionSql, input: BookingChange & { startsAt: string }): Promise<boolean> {
  return emitSuiteEvent(sql, {
    type: "arctic.meeting.moved",
    subject: { meetingId: input.bookingId },
    data: { bookingTypeId: input.bookingTypeId, ref: input.ref, startsAt: input.startsAt },
    orgId: input.orgId,
    eventId: `mmove_${createHash("sha256").update(`${input.bookingId}|${input.startsAt}`).digest("hex").slice(0, 32)}`,
  });
}

async function readPendingSuiteEvents(db: Sql, limit: number): Promise<SuiteEventOutboxRow[]> {
  const rows = await db<{ id: string; event: unknown }[]>`
    select id, event from suite_event_outbox
     where posted_at is null
     order by created_at asc, id asc
     limit ${limit}`;
  const out: SuiteEventOutboxRow[] = [];
  for (const r of rows) {
    const checked = validateSuiteEvent(r.event);
    if (!checked.ok) {
      // Written by an incompatible build: drained, or it would block every newer row.
      await db`update suite_event_outbox set posted_at = now(), last_error = 'invalid event' where id = ${r.id}`;
      continue;
    }
    out.push({ id: r.id, event: checked.event });
  }
  return out;
}

async function markSuiteEventsPosted(db: Sql, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await db`update suite_event_outbox set posted_at = now() where id in ${db(ids)}`;
}

async function recordSuiteEventFailure(db: Sql, ids: string[], error: string): Promise<void> {
  if (ids.length === 0) return;
  await db`
    update suite_event_outbox
       set attempts = attempts + 1, last_error = ${error.slice(0, 500)}
     where id in ${db(ids)}`;
}

async function pruneSuiteEvents(db: Sql): Promise<void> {
  await db`
    delete from suite_event_outbox
     where posted_at is not null and posted_at < now() - ${POSTED_RETENTION}::interval`;
}

/** On globalThis, for hot reload and duplicated route bundles. */
function flightBag(): { inFlight: Promise<void> | null } {
  const bag = globalThis as unknown as { __arcticSuiteEventFlush?: { inFlight: Promise<void> | null } };
  return (bag.__arcticSuiteEventFlush ??= { inFlight: null });
}

/** Never throws; idle while Admin is not connected. */
function flushSuiteEvents(fetchImpl?: typeof fetch): Promise<void> {
  const cfg = adminFeed();
  if (!cfg) return Promise.resolve();
  const flight = flightBag();
  if (flight.inFlight) return flight.inFlight;
  flight.inFlight = (async () => {
    const db = getDb();
    if (!db) return;
    try {
      const producer = createSuiteEventProducer({
        adminOrigin: cfg.origin,
        secret: cfg.secret,
        app: APP,
        batchSize: FLUSH_BATCH_SIZE,
        ...(fetchImpl ? { fetchImpl } : {}),
        store: {
          readPending: (limit) => readPendingSuiteEvents(db, limit),
          markPosted: (ids) => markSuiteEventsPosted(db, ids),
          recordFailure: (ids, error) => recordSuiteEventFailure(db, ids, error),
        },
      });
      const result = await producer.flush();
      if (!result.ok) console.warn(`[suite-events] flush failed: ${result.error}`);
      await pruneSuiteEvents(db);
    } catch (err) {
      console.warn(`[suite-events] flush error: ${err instanceof Error ? err.message : err}`);
    }
  })().finally(() => {
    flight.inFlight = null;
  });
  return flight.inFlight;
}

let loopStarted = false;

/** From the process itself: a meeting's end should not wait for someone to call a tool. */
export function startSuiteEventLoop(): void {
  if (loopStarted) return;
  loopStarted = true;
  const tick = () => {
    if (adminFeed()) void flushSuiteEvents();
  };
  setTimeout(tick, LOOP_FIRST_RUN_MS).unref();
  setInterval(tick, LOOP_EVERY_MS).unref();
}
