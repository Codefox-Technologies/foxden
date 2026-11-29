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
import { getDb, type Sql } from "./db";

/**
 * Arctic's producer half of the suite event feed (the twin of the MCP audit
 * rail in `lib/mcp-directives.ts`, and wired the same way).
 *
 * Storage is `suite_event_outbox` in `lib/schema.pg.sql`. {@link emitSuiteEvent}
 * writes a row with the handle it is given, so a caller inside a transaction
 * gets the row or loses it with the domain write. A flush
 * ({@link flushSuiteEvents}, run every minute by {@link startSuiteEventLoop},
 * never on a request path) POSTs pending rows to Admin through the shared
 * producer.
 *
 * Everything here is a no-op while Codefox Admin is not connected (the same
 * `adminFeed()` pair the MCP rail uses), so a self-hosted box with no Admin
 * never grows the table.
 *
 * The one event today is `arctic.meeting.ended`; see {@link announceMeetingEnded}
 * for where it is emitted and why.
 */

/** The feed's app id for Arctic (`arctic` in an event type, `recall` in the grant and feed vocabulary). */
const APP = "recall" as const;
const FLUSH_BATCH_SIZE = 100;
const LOOP_EVERY_MS = 60_000;
const LOOP_FIRST_RUN_MS = 20_000;
/** Posted rows are kept this long (a look at what was sent), then pruned by the flush. */
const POSTED_RETENTION = "24 hours";

interface EmitInput {
  type: SuiteEventType;
  subject: Record<string, string>;
  data: Record<string, unknown>;
  /** Arctic's tenant: the meeting's org. Null for a single-tenant install. */
  orgId?: string | null;
  /** Defaults to a random id. A caller whose transition can run twice passes a stable one. */
  eventId?: string;
}

/**
 * Write one event to the outbox with the caller's postgres.js handle (a
 * transaction, or the pool). Returns true when a row was written.
 *
 * Never throws for a non-database reason: a build or validation failure is
 * logged (type only) and dropped, because an event must not fail the domain
 * write it describes. A database error is the caller's own (it is the same
 * handle as the domain write). A repeated `eventId` writes nothing.
 */
export async function emitSuiteEvent(sql: Sql, input: EmitInput): Promise<boolean> {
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

/** Event ids are 8 to 64 of `[A-Za-z0-9_-]`; a meeting id is hashed so its shape never matters. */
export function meetingEndedEventId(meetingId: string): string {
  return `mend_${createHash("sha256").update(meetingId).digest("hex").slice(0, 32)}`;
}

/**
 * Announce that a meeting ended, once. `arctic.meeting.ended` means: the
 * meeting is over AND its notes have been settled (written, or not coming).
 *
 * Why not at the "done" webhook: the notes do not exist yet there. The webhook
 * (`app/api/webhooks/bot/route.ts`) only queues enhancement, which is minutes
 * of model calls (`lib/enhance-queue.ts`), so an event emitted at "done" would
 * always say `notesReady: false`, and an agent woken by it would find nothing
 * to read. Notes are also not guaranteed (no AI configured, a transcript under
 * the floor, a failed run), so the notes-ready transition alone is not
 * enough either. The chokepoint is therefore "the end-of-meeting work has
 * settled", and it has exactly three exits, each calling this function:
 *
 *  1. the webhook, when `enqueueEnhance` queued nothing (no notes to wait for);
 *  2. `runJob` writing the first enhanced notes (`notesReady: true`);
 *  3. `runJob` failing for good (`notesReady: false`).
 *
 * Exactly once per meeting: the event id is derived from the meeting id and
 * the outbox has a unique index on it, so a second exit (a retry that later
 * succeeds, a re-enhance) writes nothing. The reads happen here, so the
 * caller passes only the id. Only a meeting that is `done` announces (a
 * manual enhance on a live or failed meeting does not).
 *
 * Best effort and off the domain path: it never throws, and it is a no-op
 * without Admin. It runs after the meeting row is written rather than in the
 * same transaction (the enhancement write is `upsertMeeting`'s own statement),
 * so a process death in that gap drops the event; the unique id makes the
 * retry side safe.
 */
export async function announceMeetingEnded(meetingId: string): Promise<void> {
  try {
    if (!adminFeed()) return;
    const db = getDb();
    if (!db) return;
    const [row] = await db<{ org_id: string | null; status: string; notes: boolean }[]>`
      select org_id, status, coalesce(data->>'enhancedNotes', '') <> '' as notes
        from meetings where id = ${meetingId}`;
    if (!row || row.status !== "done") return;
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

export async function readPendingSuiteEvents(db: Sql, limit: number): Promise<SuiteEventOutboxRow[]> {
  const rows = await db<{ id: string; event: unknown }[]>`
    select id, event from suite_event_outbox
     where posted_at is null
     order by created_at asc, id asc
     limit ${limit}`;
  const out: SuiteEventOutboxRow[] = [];
  for (const r of rows) {
    const checked = validateSuiteEvent(r.event);
    if (!checked.ok) {
      // Written by an incompatible build: it can never be dispatched, so drain
      // it rather than let it block every newer row.
      await db`update suite_event_outbox set posted_at = now(), last_error = 'invalid event' where id = ${r.id}`;
      continue;
    }
    out.push({ id: r.id, event: checked.event });
  }
  return out;
}

export async function markSuiteEventsPosted(db: Sql, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await db`update suite_event_outbox set posted_at = now() where id in ${db(ids)}`;
}

export async function recordSuiteEventFailure(db: Sql, ids: string[], error: string): Promise<void> {
  if (ids.length === 0) return;
  await db`
    update suite_event_outbox
       set attempts = attempts + 1, last_error = ${error.slice(0, 500)}
     where id in ${db(ids)}`;
}

/** Drop rows Admin has had for a day. */
export async function pruneSuiteEvents(db: Sql): Promise<void> {
  await db`
    delete from suite_event_outbox
     where posted_at is not null and posted_at < now() - ${POSTED_RETENTION}::interval`;
}

/** Single-flight, pinned to globalThis like the MCP poll (dev hot reload, route-bundle duplication). */
function flightBag(): { inFlight: Promise<void> | null } {
  const bag = globalThis as unknown as { __arcticSuiteEventFlush?: { inFlight: Promise<void> | null } };
  return (bag.__arcticSuiteEventFlush ??= { inFlight: null });
}

/** Post pending events to Admin and prune. Idle and silent when Admin is not connected; never throws. */
export function flushSuiteEvents(fetchImpl?: typeof fetch): Promise<void> {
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

/**
 * Flush every minute from the process itself (instrumentation.ts), as the CRM
 * outbox does: the MCP rail's flush only rides MCP requests, and a meeting
 * ending should not wait for someone to call a tool. Quiet while Admin is off.
 */
export function startSuiteEventLoop(): void {
  if (loopStarted) return;
  loopStarted = true;
  const tick = () => {
    if (adminFeed()) void flushSuiteEvents();
  };
  setTimeout(tick, LOOP_FIRST_RUN_MS).unref();
  setInterval(tick, LOOP_EVERY_MS).unref();
}
