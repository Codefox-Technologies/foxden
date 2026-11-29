import "server-only";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import type { Role } from "@codefox/shared/access";
import type {
  AutoJoinRule,
  AutoShareRule,
  BotUsage,
  CalendarProvider,
  Meeting,
  MeetingChatMessage,
  MeetingFailureCode,
  TranscriptSegment,
} from "./types";
import {
  ACTIVE_STATUSES,
  AUTO_JOIN_RULES,
  AUTO_SHARE_RULES,
  CALENDAR_PROVIDERS,
  canViewMeeting,
  ORG_CALENDAR_OPTED_OUT,
  normalizeRecordings,
  normalizeTranscriptSource,
} from "./types";
import { CURRENT_KEY_VERSION, decryptSecret, encryptSecret } from "./crypto";
import {
  openTranscriptText,
  PLAIN_KEY_ID,
  sealTranscriptText,
  targetKeyId,
  TranscriptKeyError,
  transcriptIndexTerms,
} from "./transcript-crypto";
import type { TranscriptProtectionCounts } from "./transcript-protection";
import { TRANSCRIPT_CHUNK_SEC } from "./transcript-turns";
import { calendarJoinSlot } from "./join-slot";
import { KNOCK_GRACE_MS, KNOCKING_STATUSES } from "./knock-guard";
import { readEnabledFeatureSchemas } from "./feature-schema";
import { bareEventId, deletedJoinSlot, FINISHED, type DeletedCalRow } from "./sync-plan";

/**
 * Persistence for meetings + transcripts.
 *
 * Each meeting is stored as a single JSON document (`data jsonb`) keyed by id,
 * with a few promoted columns (status, started_at, bot_id, org_id,
 * calendar_event_id, join_slot) for indexing and webhook lookups. Transcript
 * segments live in their own table so appends are atomic + idempotent under
 * concurrent webhooks.
 *
 * Backed by Postgres at DATABASE_URL (the stack's `db` service in production,
 * lib/schema.pg.sql). When DATABASE_URL is unset an in-memory Map is used
 * instead — the app runs end-to-end with no DB. (Non-persistent; single-process
 * only.)
 */

export type Sql = postgres.Sql;

/**
 * One pool per process, on globalThis. Next compiles route handlers and
 * instrumentation into separate bundles, each with its own copy of this module;
 * a module-level pool would open one per bundle and walk the server toward its
 * connection limit. Keyed by URL so a test that points DATABASE_URL at a fresh
 * database gets a fresh pool.
 */
const globalForDb = globalThis as unknown as {
  __arcticDb?: { url: string; sql: Sql };
  __arcticSecrets?: Map<string, { value: string; keyVersion: number | null }>;
};

function openDb(url: string): Sql {
  return postgres(url, {
    max: 10,
    // Every boot re-applies the schema, and each `if not exists` is a NOTICE.
    onnotice: () => {},
    // A missing optional field binds as NULL, as it did under better-sqlite3's
    // explicit `?? null`s — never as a driver error mid-webhook.
    transform: { undefined: null },
    // int8 as a JS number: `seq`, epoch-second columns and every count(*).
    // Values here are row counts and sequence numbers, far below 2^53.
    types: {
      bigint: { to: 20, from: [20], serialize: (x: number) => String(x), parse: (x: string) => Number(x) },
    },
  });
}

/**
 * The pool, opened on first use — NOT at module import, so `next build` (which
 * imports this module in parallel page-data workers) never connects. Callers
 * capture `const db = getDb()` and keep the existing `if (!db)` fallbacks.
 */
export function getDb(): Sql | null {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) return null;
  const held = globalForDb.__arcticDb;
  if (held?.url === url) return held.sql;
  const sql = openDb(url);
  globalForDb.__arcticDb = { url, sql };
  return sql;
}

/** Close the pool (tests, and scripts that must exit). */
export async function closeDb(): Promise<void> {
  const held = globalForDb.__arcticDb;
  globalForDb.__arcticDb = undefined;
  globalForDb.__arcticSecrets = undefined;
  // A reclaim pass still running would otherwise fail on the closed pool.
  await vacuumRunning;
  if (held) await held.sql.end({ timeout: 5 });
}

/**
 * Whether a database is configured (DATABASE_URL set). Deliberately checks the
 * env, NOT `getDb()`, so a liveness/config probe never opens a connection.
 */
export function dbConfigured(): boolean {
  return !!process.env.DATABASE_URL?.trim();
}

/** True for a Postgres unique-constraint violation (SQLSTATE 23505), however many wrappers deep. */
export { isUniqueViolation } from "@codefox/shared/http/action";

/**
 * Apply the schema file and the enabled features' schemas. Idempotent (every
 * `create ... if not exists`, `create or replace function`), and in one
 * transaction under an advisory lock, so two processes booting at once cannot
 * interleave their DDL. Production applies it through scripts/migrate.mjs;
 * tests call this directly.
 */
export async function applySchema(): Promise<void> {
  const db = getDb();
  if (!db) return;
  const core = readFileSync(join(process.cwd(), "lib", "schema.pg.sql"), "utf8");
  const features = readEnabledFeatureSchemas();
  await db.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(${SCHEMA_LOCK})`;
    await tx.unsafe(core);
    for (const feature of features) await tx.unsafe(feature.sql);
  });
}
/** Advisory-lock key for schema application; scripts/migrate.mjs uses the same. */
const SCHEMA_LOCK = 7_301_990_001;

/**
 * Reclaim the space deleted content occupied. Postgres leaves a deleted row's
 * bytes in the table file until VACUUM marks them reusable and later writes
 * cover them — there is no equivalent of SQLite's `secure_delete`, which
 * zeroed freed pages on the spot. A plain VACUUM (no exclusive lock; the
 * database is megabytes) removes the dead rows and their index entries, so
 * nothing can read them back through the database. It does not overwrite the
 * bytes on disk, and the write-ahead log keeps them until it recycles its
 * segments. Best effort and off the request path: logged, never thrown — the
 * delete itself has already committed. Calls that land while one runs fold
 * into a single follow-up pass.
 */
let vacuumRunning: Promise<void> | null = null;
let vacuumAgain = false;
function reclaimDeleted(db: Sql): void {
  if (vacuumRunning) {
    vacuumAgain = true;
    return;
  }
  vacuumRunning = (async () => {
    do {
      vacuumAgain = false;
      try {
        await db`vacuum`;
      } catch (err) {
        console.warn(`[db] vacuum after delete failed: ${err instanceof Error ? err.message : err}`);
      }
    } while (vacuumAgain);
  })().finally(() => {
    vacuumRunning = null;
  });
}

// ---- In-memory fallback ------------------------------------------------------
// Stored on globalThis so the Map is shared across route bundles and survives
// HMR reloads in dev. (Non-persistent; single process only — real deployments
// set DATABASE_URL.)

const globalForMem = globalThis as unknown as {
  __recallMem?: Map<string, Meeting>;
  __recallDeletedEvents?: Map<string, MemDeletedEvent>;
};
type MemDeletedEvent = DeletedCalRow & { orgId: string; deletedAt: string };
const mem: Map<string, Meeting> = globalForMem.__recallMem ?? (globalForMem.__recallMem = new Map());
/** deleted_calendar_events, keyed by owner user id and bare event id (its primary key). */
const memDeletedEvents: Map<string, MemDeletedEvent> =
  globalForMem.__recallDeletedEvents ?? (globalForMem.__recallDeletedEvents = new Map());

/**
 * The admin rung, as a bind value. The visibility predicate tests `${flag} = 1`
 * rather than binding a boolean, so there is exactly one place for the
 * polarity to be wrong, and it is named after what it means.
 */
function adminFlag(role: Role): 0 | 1 {
  return role === "admin" ? 1 : 0;
}

/**
 * Who may read a meeting, as a where-clause over `meetings`: in the viewer's
 * org AND (shared with the org, shared with admins and the viewer is one,
 * created by the viewer, or naming the viewer as an invited attendee or a
 * per-person share). One fragment for listMeetings, getMeeting,
 * canViewMeetingById and getMeetingAccessById, so they cannot drift into
 * disagreeing about who may read a meeting. `lib/types.ts` canViewMeeting is
 * the same rule for the in-memory store. Exported for the suite graph's find
 * and may-see (`lib/suite-read.ts`), which must agree with all four.
 */
export function visibleTo(
  db: Sql,
  orgId: string,
  viewerUserId: string,
  viewerEmail: string | undefined,
  viewerRole: Role,
) {
  const email = (viewerEmail ?? "").toLowerCase();
  return db`meetings.org_id = ${orgId}
    and ((meetings.visibility = 'org' or (meetings.visibility = 'admins' and ${adminFlag(viewerRole)}::int = 1))
      or meetings.created_by = ${viewerUserId}
      or exists (select 1 from jsonb_array_elements(arctic_arr(meetings.data->'invitedAttendees')) je
                  where lower(je->>'email') = ${email})
      or exists (select 1 from jsonb_array_elements_text(arctic_arr(meetings.data->'sharedWith')) se
                  where lower(se) = ${email}))`;
}

/** Drop the heavy fields the list view never shows; the detail fetch loads them. */
function stripHeavy(m: Meeting): Meeting {
  // chatMessages set to undefined (not []) — the field is optional, and in
  // mem-mode the stored object may carry the full chat.
  return { ...m, transcript: [], enhancedNotes: null, chatMessages: undefined };
}

function parseMeeting(data: Meeting): Meeting {
  // normalizeRecordings lifts a legacy single `recording` into `recordings[]`,
  // so every read (list/detail/webhook RMW) sees one shape and old rows still play.
  const m = normalizeRecordings(data);
  // `transcript` can be ABSENT from the doc, not merely empty: the SQLite-era
  // migration that moved transcripts into transcript_segments removed the key
  // outright, and listMeetings / listCalendarMeetingsForOwner strip it
  // per-query. Callers — and
  // `withSegments` — treat it as a definite array, so normalize here rather
  // than making each read site defensive.
  if (!Array.isArray(m.transcript)) m.transcript = [];
  return m;
}

/**
 * List meetings the viewer may see in their org: everything shared with members,
 * everything shared with admins when the viewer is one, plus the viewer's own
 * meetings and any they are named on. Private meetings never leak to other
 * members — not even admins.
 *
 * Transcripts and enhanced notes are omitted — the list never renders them and
 * they can be large. Crucially we skip the transcript_segments scan entirely
 * (the poll runs every few seconds); the detail view fetches the full meeting
 * with segments via getMeeting.
 */
export async function listMeetings(
  orgId: string,
  viewerUserId: string,
  viewerEmail?: string,
  viewerRole: Role = "member"
): Promise<Meeting[]> {
  const db = getDb();
  if (!db) {
    return [...mem.values()]
      .filter((m) => m.orgId === orgId && canViewMeeting(m, viewerUserId, viewerEmail, viewerRole))
      .sort((a, b) => +new Date(b.startedAt) - +new Date(a.startedAt))
      .map((m) => stripHeavy(normalizeRecordings(m)));
  }
  // Strip the heavy fields in SQL, not after the parse: a legacy meeting can
  // still carry its whole transcript inside `data`, and this query runs on
  // every list poll (every few seconds, per open client).
  const rows = await db<{ data: Meeting }[]>`
    select data - 'transcript' - 'enhancedNotes' as data from meetings
     where ${visibleTo(db, orgId, viewerUserId, viewerEmail, viewerRole)}
     order by started_at desc`;
  return rows.map((r) => stripHeavy(parseMeeting(r.data)));
}

export async function getMeeting(
  id: string,
  orgId: string,
  viewerUserId: string,
  viewerEmail?: string,
  viewerRole: Role = "member"
): Promise<Meeting | null> {
  const db = getDb();
  if (!db) {
    const m = mem.get(id);
    return m && m.orgId === orgId && canViewMeeting(m, viewerUserId, viewerEmail, viewerRole)
      ? normalizeRecordings(m)
      : null;
  }
  const [row] = await db<{ data: Meeting }[]>`
    select data from meetings
     where id = ${id} and ${visibleTo(db, orgId, viewerUserId, viewerEmail, viewerRole)}
     limit 1`;
  const m = row ? parseMeeting(row.data) : null;
  if (!m) return null;
  return withChatMessages(
    withSegments(m, (await loadSegments([m.id])).get(m.id)),
    (await loadChatMessages([m.id])).get(m.id)
  );
}

/**
 * Unscoped meeting fetch for SERVER-INTERNAL workers (the enhancement queue),
 * which run with no viewer context. Never expose through a request handler —
 * user-facing reads go through `getMeeting`'s visibility rule.
 */
export async function getMeetingById(id: string): Promise<Meeting | null> {
  const db = getDb();
  if (!db) {
    const m = mem.get(id);
    return m ? normalizeRecordings(m) : null;
  }
  const [row] = await db<{ data: Meeting }[]>`select data from meetings where id = ${id} limit 1`;
  const m = row ? parseMeeting(row.data) : null;
  if (!m) return null;
  return withChatMessages(
    withSegments(m, (await loadSegments([m.id])).get(m.id)),
    (await loadChatMessages([m.id])).get(m.id)
  );
}

/**
 * Minimal unscoped context for SERVER-INTERNAL extension workers. Unlike
 * getMeetingById this never hydrates the transcript: the observer reads its
 * own bounded high-water window, so loading the growing full transcript here
 * would quietly defeat that cost invariant.
 */
export async function getMeetingWorkerContextById(
  id: string,
): Promise<{ id: string; orgId: string | null; title: string; createdBy: string | null } | null> {
  const db = getDb();
  if (!db) {
    const m = mem.get(id);
    return m ? { id: m.id, orgId: m.orgId ?? null, title: m.title, createdBy: m.createdBy ?? null } : null;
  }
  const [row] = await db<{ id: string; org_id: string | null; title: string; created_by: string | null }[]>`
    select id, org_id, coalesce(data->>'title', 'Untitled meeting') as title, created_by
      from meetings where id = ${id} limit 1`;
  return row ? { id: row.id, orgId: row.org_id, title: row.title, createdBy: row.created_by } : null;
}

/**
 * Ids of meetings whose enhancement job never finished (queued/running) — the
 * boot-recovery scan for the in-process queue, which loses its memory of
 * in-flight work on every restart/deploy.
 */
export async function listPendingEnhancementIds(): Promise<string[]> {
  const db = getDb();
  if (!db) {
    return [...mem.values()]
      .filter((m) => m.enhancement && m.enhancement.state !== "failed")
      .map((m) => m.id);
  }
  const rows = await db<{ id: string }[]>`
    select id from meetings where data->'enhancement'->>'state' in ('queued', 'running')`;
  return rows.map((r) => r.id);
}

/**
 * The org's finished meetings, newest first, ids only: what the glossary's
 * "learn from recent meetings" walks (lib/glossary-scan.ts). Every meeting in
 * the org, whoever can see it: the scan reads transcripts server-side and
 * shows nobody a meeting.
 */
export async function listMeetingIdsForOrg(orgId: string, limit: number): Promise<string[]> {
  const db = getDb();
  if (!db) {
    return [...mem.values()]
      .filter((m) => m.orgId === orgId && m.status === "done")
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, limit)
      .map((m) => m.id);
  }
  const rows = await db<{ id: string }[]>`
    select id from meetings where org_id = ${orgId} and status = 'done'
     order by started_at desc limit ${limit}`;
  return rows.map((r) => r.id);
}

export async function getMeetingByBotId(botId: string): Promise<Meeting | null> {
  const db = getDb();
  if (!db) {
    for (const m of mem.values()) if (m.botId === botId) return normalizeRecordings(m);
    return null;
  }
  const [row] = await db<{ data: Meeting }[]>`select data from meetings where bot_id = ${botId} limit 1`;
  const m = row ? parseMeeting(row.data) : null;
  if (!m) return null;
  return withChatMessages(
    withSegments(m, (await loadSegments([m.id])).get(m.id)),
    (await loadChatMessages([m.id])).get(m.id)
  );
}

/**
 * Resolve a bot's meeting to just `{ id, orgId }` — a promoted-column lookup
 * with no JSON parse and no segment load, so the realtime webhook path can
 * publish an org event per callback without the cost of a full read. Returns
 * null when no meeting carries this botId.
 */
export async function getMeetingRefByBotId(
  botId: string,
): Promise<{ id: string; orgId: string } | null> {
  const db = getDb();
  if (!db) {
    for (const m of mem.values()) {
      // orgId is optional on the type only for legacy/manual rows; a bot-bearing
      // meeting always has one. No orgId → nothing to route a publish to.
      if (m.botId === botId) return m.orgId ? { id: m.id, orgId: m.orgId } : null;
    }
    return null;
  }
  const [row] = await db<{ id: string; org_id: string }[]>`
    select id, org_id from meetings where bot_id = ${botId} limit 1`;
  return row ? { id: row.id, orgId: row.org_id } : null;
}

/**
 * May this viewer read this meeting? The `getMeeting` visibility rule as a bare
 * existence check — promoted columns only, no JSON parse, no segment load.
 *
 * Exists for the incremental transcript endpoint, which must authorize the
 * viewer *before* calling `listTranscriptAfter`: routing that through
 * `getMeeting` would hydrate the entire transcript via `withSegments` on every
 * poll, which is exactly the cost the delta path exists to avoid.
 *
 * The rule (identical to `getMeeting`, and asserted against it in
 * db.transcript.test.ts): the meeting must be in the viewer's org AND either be
 * org-visible or created by the viewer. A private meeting never leaks to
 * another member — not even an admin — and a cross-org viewer is always false,
 * since `org_id` is matched before visibility is even considered. Returns false
 * for an unknown id.
 */
export async function canViewMeetingById(
  id: string,
  orgId: string,
  viewerUserId: string,
  viewerEmail?: string,
  viewerRole: Role = "member"
): Promise<boolean> {
  const db = getDb();
  if (!db) {
    const m = mem.get(id);
    return !!m && m.orgId === orgId && canViewMeeting(m, viewerUserId, viewerEmail, viewerRole);
  }
  // Selects a literal, never `data`: no JSON parse, no segment load.
  const rows = await db`
    select 1 from meetings
     where id = ${id} and ${visibleTo(db, orgId, viewerUserId, viewerEmail, viewerRole)}
     limit 1`;
  return rows.length > 0;
}

/**
 * Lightweight extension/authz projection under the exact meeting visibility
 * predicate. Returns null for unknown, cross-org, and invisible ids; otherwise
 * returns the promoted owner id without parsing Meeting.data or loading a
 * transcript segment.
 */
export async function getMeetingAccessById(
  id: string,
  orgId: string,
  viewerUserId: string,
  viewerEmail?: string,
  viewerRole: Role = "member",
): Promise<{ createdBy: string | null } | null> {
  const db = getDb();
  if (!db) {
    const m = mem.get(id);
    return m && m.orgId === orgId && canViewMeeting(m, viewerUserId, viewerEmail, viewerRole)
      ? { createdBy: m.createdBy ?? null }
      : null;
  }
  const [row] = await db<{ created_by: string | null }[]>`
    select created_by from meetings
     where id = ${id} and ${visibleTo(db, orgId, viewerUserId, viewerEmail, viewerRole)}
     limit 1`;
  return row ? { createdBy: row.created_by } : null;
}

export async function upsertMeeting(m: Meeting): Promise<Meeting> {
  const db = getDb();
  if (!db) {
    mem.set(m.id, m);
    return m;
  }
  // Materialize the org-wide join-slot only for calendar-sourced rows; the
  // partial unique index enforces one bot per (org, link, start-bucket). A
  // racing INSERT with a different id but the same slot raises a unique
  // violation — callers on the calendar path treat that as "already claimed"
  // (see lib/sync.ts, isUniqueViolation).
  const joinSlot =
    m.calendarEventId && m.orgId ? calendarJoinSlot(m.orgId, m.meetingUrl, m.startedAt) : null;
  // Promoted alongside the doc's own `failureCode`, the way `status` is: the
  // two are written in one statement so they can never disagree.
  const failureCode = m.status === "failed" ? m.failureCode ?? null : null;
    // The transcript is NEVER persisted into the JSON doc — `transcript_segments`
    // is its sole source of truth, and every read path rehydrates it via
    // `withSegments`. Writing it here is what made the doc explode: reads
    // (`getMeeting` / `getMeetingByBotId`) hand back a HYDRATED meeting, so any
    // read-modify-write — `patchMeetingByBotId` on an ordinary `status: done`
    // webhook, a roster update, an auto-title — round-tripped the whole
    // transcript back into `data`. Measured: 329 B → 127 KB from ONE status
    // patch, after which `listMeetings` had to json_remove (i.e. fully parse)
    // that doc on every SSE-triggered poll, for every connected client.
    // Persisting an empty array (rather than omitting the key) keeps `data` a
    // well-formed `Meeting` for any reader that parses it without hydrating.
    // chatMessages gets the same treatment for the same reason (its child
    // table is `meeting_chat_messages`), except omitted outright — the field
    // is optional on `Meeting`, so absence is already well-formed.
  const data = db.json({ ...m, transcript: [], chatMessages: undefined } as unknown as postgres.JSONValue);
  await db`
    insert into meetings (id, bot_id, status, started_at, org_id, created_by, visibility, calendar_event_id, join_slot, failure_code, data)
    values (${m.id}, ${m.botId ?? null}, ${m.status}, ${m.startedAt}, ${m.orgId ?? null}, ${m.createdBy ?? null},
            ${m.visibility ?? "org"}, ${m.calendarEventId ?? null}, ${joinSlot}, ${failureCode}, ${data})
    on conflict (id) do update
      set bot_id            = excluded.bot_id,
          status            = excluded.status,
          started_at        = excluded.started_at,
          org_id            = excluded.org_id,
          created_by        = excluded.created_by,
          visibility        = excluded.visibility,
          calendar_event_id = excluded.calendar_event_id,
          join_slot         = excluded.join_slot,
          failure_code      = excluded.failure_code,
          data              = excluded.data`;
  return m;
}

/**
 * How long a deleted calendar meeting's tombstone outlives the delete: past
 * the sync's 90-day look-behind plus its 7-day look-ahead, so an event deleted
 * while still ahead has left the fetched window before its tombstone goes.
 */
const DELETED_EVENT_KEEP_MS = 120 * 24 * 60 * 60_000;

/**
 * Delete a meeting. A calendar meeting leaves a tombstone
 * (deleted_calendar_events: ids, its start, whether it had finished, and its
 * hashed join slot) in the same transaction, or the next sync tick would
 * import the event again; tombstones past DELETED_EVENT_KEEP_MS are pruned
 * here, the only writer. One tombstone per owner and event: a later delete
 * replaces it, except that a finished row never replaces a "no bot for this"
 * (a row deleted before it finished), which holds wherever the event moves.
 */
export async function deleteMeeting(id: string, orgId: string): Promise<void> {
  const cutoff = new Date(Date.now() - DELETED_EVENT_KEEP_MS).toISOString();
  const db = getDb();
  if (!db) {
    const m = mem.get(id);
    if (m && m.orgId === orgId) {
      mem.delete(id);
      if (m.createdBy && m.calendarEventId) {
        const eventId = bareEventId(m.calendarEventId);
        const key = `${m.createdBy}\n${eventId}`;
        const finished = FINISHED.has(m.status);
        if (memDeletedEvents.get(key)?.finished !== false || !finished) {
          memDeletedEvents.set(key, {
            ownerUserId: m.createdBy,
            eventId,
            orgId,
            startedAt: m.startedAt,
            finished,
            joinSlotHash: deletedJoinSlot(orgId, m.meetingUrl, m.startedAt),
            deletedAt: new Date().toISOString(),
          });
        }
      }
      for (const [key, t] of memDeletedEvents) if (t.deletedAt < cutoff) memDeletedEvents.delete(key);
    }
    return;
  }
  await db.begin(async (tx) => {
    const [gone] = await tx<
      {
        created_by: string | null;
        calendar_event_id: string | null;
        status: Meeting["status"];
        started_at: string;
        meeting_url: string | null;
      }[]
    >`
      delete from meetings where id = ${id} and org_id = ${orgId}
      returning created_by, calendar_event_id, status, started_at, data->>'meetingUrl' as meeting_url`;
    if (gone?.created_by && gone.calendar_event_id) {
      await tx`
        insert into deleted_calendar_events
          (owner_user_id, event_id, org_id, started_at, finished, join_slot_hash)
        values (${gone.created_by}, ${bareEventId(gone.calendar_event_id)}, ${orgId},
                ${gone.started_at}, ${FINISHED.has(gone.status)},
                ${deletedJoinSlot(orgId, gone.meeting_url ?? "", gone.started_at)})
        on conflict (owner_user_id, event_id) do update set
          org_id = excluded.org_id, started_at = excluded.started_at, finished = excluded.finished,
          join_slot_hash = excluded.join_slot_hash, deleted_at = arctic_now()
        where deleted_calendar_events.finished or not excluded.finished`;
    }
    await tx`delete from deleted_calendar_events where deleted_at < ${cutoff}`;
    // A deleted meeting stops counting toward the glossary's "said in".
    if (gone) {
      await tx`delete from org_glossary_sightings where meeting_id = ${id}`;
      await tx`delete from glossary_scans where meeting_id = ${id}`;
    }
  });
  reclaimDeleted(db);
}

/**
 * Remove transcript segments from one meeting, for good (the owner's "remove
 * this part" action). Returns how many rows went. Scoped by meeting id, so a
 * segment id from another meeting can never be reached through this one.
 */
export async function deleteTranscriptSegments(meetingId: string, segIds: string[]): Promise<number> {
  if (segIds.length === 0) return 0;
  const db = getDb();
  if (!db) {
    const m = mem.get(meetingId);
    if (!m) return 0;
    const drop = new Set(segIds);
    const before = m.transcript.length;
    m.transcript = m.transcript.filter((s) => !drop.has(s.id));
    return before - m.transcript.length;
  }
  // A tombstone per removed line, so a late redelivery of the same segment
  // cannot bring it back (see transcript_redactions in the schema). The line's
  // span rides along (ARC-165): the re-transcribe pass re-reads the whole
  // recording and would otherwise resurrect the same words under a new
  // segment id, which no id tombstone can stop.
  const removed = await db.begin(async (tx) => {
    const gone = await tx<{ seg_id: string; t: number; t_end: number | null }[]>`
      delete from transcript_segments where meeting_id = ${meetingId} and seg_id in ${tx(segIds)}
      returning seg_id, t, t_end`;
    if (gone.length) {
      await tx`
        insert into transcript_redactions ${tx(
          gone.map((r) => ({ meeting_id: meetingId, seg_id: r.seg_id, t: Number(r.t), t_end: r.t_end })),
        )}
        on conflict do nothing`;
    }
    return gone.length;
  });
  reclaimDeleted(db);
  return removed;
}

/**
 * Replace a meeting's whole transcript with the re-transcribed generation, in
 * ONE transaction under the same per-meeting lock the live appends take
 * (ARC-165). The old rows go and the new ones land together, so a reader never
 * sees a gap; the new rows take fresh identity `seq` values, which is what the
 * live delta listeners consume. Returns how many rows now hold the transcript,
 * or 0 when the meeting is gone.
 *
 * A redacted span survives the pass: the new generation is re-transcribed from
 * the same audio, so a line someone removed would come back under a new id,
 * which no id tombstone stops. Before deleting anything this reads every
 * redaction's span (recorded at removal time; older removals still covered
 * through their row while it exists) and drops any new segment overlapping
 * it. The tombstones themselves stay, still guarding late redeliveries of the
 * old ids.
 */
export async function swapTranscriptSegments(meetingId: string, segments: TranscriptSegment[]): Promise<number> {
  const db = getDb();
  if (!db) {
    const m = mem.get(meetingId);
    if (!m) return 0;
    m.transcript = [...segments].sort((a, b) => a.t - b.t);
    return m.transcript.length;
  }
  return db.begin(async (tx) => {
    // Held to commit, exactly as appendTranscriptSegment holds it: a live
    // append racing the swap waits, then lands after it, never inside the gap.
    await tx`select pg_advisory_xact_lock(hashtext(${meetingId}))`;
    const [alive] = await tx<{ id: string }[]>`select id from meetings where id = ${meetingId}`;
    if (!alive) return 0;
    const redacted = await tx<{ t: number | null; t_end: number | null }[]>`
      select t, t_end from transcript_redactions where meeting_id = ${meetingId}`;
    const spans = redacted
      .map((r) =>
        r.t == null ? null : [Number(r.t), Number(r.t_end ?? Number(r.t) + TRANSCRIPT_CHUNK_SEC)] as const,
      )
      .filter((s): s is readonly [number, number] => s !== null);
    const kept = segments.filter(
      (s) => !spans.some(([from, to]) => s.t < to && (s.tEnd ?? s.t) > from),
    );
    await tx`delete from transcript_segments where meeting_id = ${meetingId}`;
    for (const seg of [...kept].sort((a, b) => a.t - b.t)) {
      const sealed = sealTranscriptText(seg.text, { meetingId, segId: seg.id });
      await tx`
        insert into transcript_segments (meeting_id, seg_id, t, t_end, speaker, speaker_id, text, key_id, bi_terms)
        values (${meetingId}, ${seg.id}, ${seg.t}, ${seg.tEnd ?? null}, ${seg.speaker ?? null}, ${seg.speakerId ?? null},
                ${sealed.text}, ${sealed.keyId}, ${indexTerms(seg.text, sealed.keyId)}::text[])`;
    }
    return kept.length;
  });
}

/**
 * Meetings a previous process left queued or running on the re-transcribe
 * queue (ARC-165), the boot-recovery scan, same shape as
 * `listPendingEnhancementIds`. A stamped `failed` is terminal: the live
 * transcript is intact and nothing is pending.
 */
export async function listPendingRetranscribeIds(): Promise<string[]> {
  const db = getDb();
  if (!db) return [];
  const rows = await db<{ id: string }[]>`
    select id from meetings
     where data->'retranscribe'->>'state' in ('queued', 'running')`;
  return rows.map((r) => r.id);
}

/**
 * Every bot id a meeting row still names — what the orphan-recording sweep
 * checks a video's owner against. Returns null with no database: in-memory
 * mode cannot say which meetings exist, and "none" would read every video as
 * an orphan.
 */
export async function listMeetingBotRefs(): Promise<{
  botIds: Set<string>;
  recordingIds: Set<string>;
  origins: string[];
} | null> {
  const db = getDb();
  if (!db) return null;
  const rows = await db<{ bot_id: string; origin: string | null }[]>`
    select bot_id, data->>'botOrigin' as origin from meetings where bot_id is not null`;
  // Every recording a meeting still lists, with the bot and instance that
  // wrote it. A rejoined meeting's earlier bot appears only here, not in
  // `bot_id` — and for recordings written before the per-recording stamp, the
  // recording id is the only link left, so the sweep protects by that too.
  // The full-call audio captures (ARC-165) ride the same list: their files
  // share the stems and the sweep with the videos.
  const recs = await db<{ id: string | null; bot_id: string | null; origin: string | null }[]>`
    select r->>'id' as id, r->>'botId' as bot_id, r->>'botOrigin' as origin
      from meetings, jsonb_array_elements(
        arctic_arr(meetings.data->'recordings') || arctic_arr(meetings.data->'fullAudio')
      ) r`;
  const origins = [...rows.map((r) => r.origin), ...recs.map((r) => r.origin)];
  return {
    botIds: new Set([...rows.map((r) => r.bot_id), ...recs.map((r) => r.bot_id).filter((b): b is string => !!b)]),
    recordingIds: new Set(recs.map((r) => r.id).filter((i): i is string => !!i)),
    origins: [...new Set(origins.filter((o): o is string => !!o))],
  };
}

/** Same reclaim, for a caller that just rewrote a meeting's notes to drop text. */
export function scrubDeletedContent(): void {
  const db = getDb();
  if (db) reclaimDeleted(db);
}

/**
 * Read-modify-write helper. Loads a meeting by bot id, applies `mutate`, and
 * persists the result. Used by the webhook to fold in status changes and
 * transcript utterances. Returns the updated meeting, or null if not found.
 */
export async function patchMeetingByBotId(
  botId: string,
  mutate: (m: Meeting) => Meeting
): Promise<Meeting | null> {
  const current = await getMeetingByBotId(botId);
  if (!current) return null;
  const next = mutate(current);
  await upsertMeeting(next);
  return next;
}

/**
 * Append one transcript segment ATOMICALLY. In DB mode this is a single
 * insert keyed by (meeting_id, seg_id) with `on conflict do nothing` — no
 * read-modify-write, so concurrent webhooks can't clobber each other, and a
 * redelivered segment (same seg_id) is a no-op. Falls back to an in-memory
 * dedup+append with no DB.
 */
export async function appendTranscriptSegment(botId: string, seg: TranscriptSegment): Promise<void> {
  const db = getDb();
  if (!db) {
    for (const m of mem.values()) {
      if (m.botId === botId) {
        if (!m.transcript.some((s) => s.id === seg.id)) m.transcript = [...m.transcript, seg];
        return;
      }
    }
    return;
  }
  // The meeting id is resolved first because it is part of what the sealed
  // text is bound to (lib/transcript-crypto.ts); the insert still re-checks
  // bot_id, so a bot rotated off the meeting in between inserts nothing.
  const [ref] = await db<{ id: string }[]>`select id from meetings where bot_id = ${botId} limit 1`;
  if (!ref) return;
  const sealed = sealTranscriptText(seg.text, { meetingId: ref.id, segId: seg.id });
  const terms = indexTerms(seg.text, sealed.keyId);
  await db.begin(async (tx) => {
    // Per-meeting insert order = `seq` order = commit order. `seq` is taken at
    // insert, not at commit, so without this two concurrent appends to one
    // meeting could become visible out of order and a live client polling
    // `seq > cursor` would step over the lower one for good (schema comment on
    // transcript_segments). Held to commit; other meetings do not wait.
    await tx`select pg_advisory_xact_lock(hashtext(${ref.id}))`;
    await tx`
      insert into transcript_segments (meeting_id, seg_id, t, t_end, speaker, speaker_id, text, key_id, bi_terms, source)
      select id, ${seg.id}, ${seg.t}, ${seg.tEnd ?? null}, ${seg.speaker ?? null}, ${seg.speakerId ?? null},
             ${sealed.text}, ${sealed.keyId}, ${terms}::text[], ${seg.source ?? null}
        from meetings
       where bot_id = ${botId} and id = ${ref.id}
         and not exists (select 1 from transcript_redactions r
                          where r.meeting_id = meetings.id and r.seg_id = ${seg.id})
      on conflict (meeting_id, seg_id) do nothing`;
  });
}

/** One segment's blind-index terms (schema: transcript_segments.bi_terms). */
function indexTerms(plain: string, keyId: string): string[] {
  return transcriptIndexTerms(plain, keyId).split(" ").filter(Boolean);
}

/**
 * Bring up to `limit` transcript rows onto the current key: plaintext rows
 * written before encryption (key_id NULL), rows written with no key ('plain')
 * once one is configured, and rows sealed under CALENDAR_TOKEN_KEY_PREVIOUS
 * after a rotation. Each row is re-sealed and re-indexed in one transaction.
 * Rows already on the current key but missing from the blind index (imported
 * from SQLite, whose index could not be read back) are indexed and counted the
 * same way. A row no configured key can open is left exactly as it is and
 * counted, so a wrong key never destroys anything. `more` = call again for the
 * next batch.
 */
export async function sealTranscriptBatch(
  limit = 500,
): Promise<{ sealed: number; unreadable: number; more: boolean }> {
  const db = getDb();
  if (!db) return { sealed: 0, unreadable: 0, more: false };
  const target = targetKeyId();
  const rows = await db<{ seq: number; meeting_id: string; seg_id: string; text: string; key_id: string | null }[]>`
    select seq, meeting_id, seg_id, text, key_id from transcript_segments
     where (key_id is null or key_id <> ${target} or bi_terms is null) and seq > ${sealCursor}
     order by seq limit ${limit}`;
  let sealed = 0;
  let unreadable = 0;
  await db.begin(async (tx) => {
    for (const r of rows) {
      const where = { meetingId: r.meeting_id, segId: r.seg_id };
      let plain: string;
      try {
        plain = openTranscriptText(r.text, r.key_id, where);
      } catch (err) {
        if (!(err instanceof TranscriptKeyError)) throw err;
        unreadable++;
        continue;
      }
      const next = r.key_id === target ? { text: r.text, keyId: target } : sealTranscriptText(plain, where);
      await tx`
        update transcript_segments
           set text = ${next.text}, key_id = ${next.keyId}, bi_terms = ${indexTerms(plain, next.keyId)}::text[]
         where meeting_id = ${r.meeting_id} and seg_id = ${r.seg_id}`;
      sealed++;
    }
  });
  // Unreadable rows stay behind the cursor so the next batch moves on; the
  // next pass (a later tick, or a new process once the key is fixed) starts
  // from 0 and retries them.
  const more = rows.length === limit;
  sealCursor = more ? rows[rows.length - 1].seq : 0;
  // The old plaintext was overwritten by an UPDATE, which leaves the previous
  // row version behind until VACUUM; reclaim once the pass is over. Tracked
  // across batches: a pass can end on a batch that sealed nothing (the row
  // count was a multiple of `limit`, or the tail was unreadable).
  if (sealed) sealedSinceScrub = true;
  if (!more && sealedSinceScrub) {
    reclaimDeleted(db);
    sealedSinceScrub = false;
  }
  return { sealed, unreadable, more };
}
let sealCursor = 0;
let sealedSinceScrub = false;

/** What the webhook hands `appendChatMessage` — `t` is derived at insert
 * (from `at` minus the meeting's started_at), never trusted off the wire. */
export type NewChatMessage = Omit<MeetingChatMessage, "t">;

/**
 * Append one in-call chat message ATOMICALLY (#502). Same contract as
 * `appendTranscriptSegment`: a single insert keyed by (meeting_id, msg_id)
 * with `on conflict do nothing`, so a redelivered message is a no-op. Falls
 * back to an in-memory dedup+append with no DB.
 */
export async function appendChatMessage(botId: string, msg: NewChatMessage): Promise<void> {
  const db = getDb();
  if (!db) {
    for (const m of mem.values()) {
      if (m.botId === botId) {
        const existing = m.chatMessages ?? [];
        if (!existing.some((c) => c.id === msg.id)) {
          const startedMs = Date.parse(m.startedAt);
          const atMs = msg.at ? Date.parse(msg.at) : NaN;
          const t =
            Number.isFinite(startedMs) && Number.isFinite(atMs)
              ? Math.max(0, (atMs - startedMs) / 1000)
              : 0;
          m.chatMessages = [...existing, { ...msg, t }];
        }
        return;
      }
    }
    return;
  }
  // `t` is derived here rather than shipped: the bot sends its wall-clock
  // `at`, and (at − started_at) gives the in-meeting offset without a doc
  // read. A missing or unparseable `at` lands on 0 — checked here, because a
  // bad timestamp cast would fail the statement rather than yield null.
  const at = msg.at && Number.isFinite(Date.parse(msg.at)) ? msg.at : null;
  await db`
    insert into meeting_chat_messages (meeting_id, msg_id, t, at, sender, text)
    select id, ${msg.id},
           greatest(0, coalesce(extract(epoch from (${at}::timestamptz - started_at::timestamptz)), 0)),
           ${msg.at ?? null}, ${msg.sender ?? null}, ${msg.text}
      from meetings where bot_id = ${botId}
    on conflict (meeting_id, msg_id) do nothing`;
}

/**
 * Advance a meeting to "in_call" on its first transcript, WITHOUT rewriting
 * the whole doc (so it never races the atomic segment insert). Idempotent;
 * only promotes from pre-call states (scheduled/joining/waiting_admission) —
 * a caption segment proves the bot is in the call, not that video is
 * recording, so "recording" is never set here (the bot-service emits it only
 * once ffmpeg is actually running).
 */
/**
 * Returns whether the status actually moved. The transcript webhook uses this
 * to decide if it also needs to announce a `meeting` change: a segment arrives
 * every ~15s but promotes the status exactly once, so publishing a full-meeting
 * signal on every utterance would undo the whole point of the transcript topic.
 */
export async function markInCallByBotId(botId: string): Promise<boolean> {
  const db = getDb();
  const PRE_CALL: Meeting["status"][] = ["scheduled", "joining", "waiting_admission"];
  if (!db) {
    for (const m of mem.values()) {
      if (m.botId === botId) {
        if (!PRE_CALL.includes(m.status)) return false;
        m.status = "in_call";
        m.inCallAt ??= new Date().toISOString();
        return true;
      }
    }
    return false;
  }
  // First transcript segment proves the bot is IN the call capturing captions
  // — it does NOT prove video recording (transcript-only mode has none).
  // Promote only from pre-call states; "recording" is set solely by the
  // bot-service once ffmpeg is actually running.
  const res = await db`
    update meetings
       set status = 'in_call',
           data = data || jsonb_build_object(
             'status', 'in_call',
             'inCallAt', coalesce(data->>'inCallAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
           )
     where bot_id = ${botId}
       and status in ('scheduled', 'joining', 'waiting_admission')`;
  return res.count > 0;
}

/** claimFinishByBotId's column, for the in-memory store: meeting id to bot id. */
const memFinished = new Map<string, string>();

/**
 * Claim the end-of-meeting work for this bot's "done": true for exactly one
 * caller per bot. The bot's callbacks are at-least-once, so the same "done"
 * can arrive twice, even concurrently; the UPDATE's row lock lets one win.
 * Keyed on the bot rather than on the status moving: the Stop button and
 * stop_meeting_bot settle the row to "done" themselves, and the bot's own
 * "done", minutes later after its final drain, must still start the work.
 * False when no meeting carries this bot id any more (a rejoin handed it to a
 * new bot) or the row is not "done".
 */
export async function claimFinishByBotId(botId: string): Promise<boolean> {
  const db = getDb();
  if (!db) {
    for (const m of mem.values()) {
      if (m.botId !== botId) continue;
      if (m.status !== "done" || memFinished.get(m.id) === botId) return false;
      memFinished.set(m.id, botId);
      return true;
    }
    return false;
  }
  const res = await db`
    update meetings
       set finished_bot_id = ${botId}
     where bot_id = ${botId}
       and status = 'done'
       and finished_bot_id is distinct from ${botId}`;
  return res.count > 0;
}

/** bot_usage, for the in-memory store: bot id to its report. */
const memBotUsage = new Map<string, BotUsage>();

/**
 * Store one bot's resource report (bot_usage): true when it was new. The
 * bot's callbacks are at-least-once, so the first report for a bot stands and
 * a redelivery changes nothing. The meeting and its platform are read off the
 * row that carries the bot now, and are null when none does (a rejoin moved
 * the meeting to a fresh bot first); the cost was paid either way.
 */
export async function insertBotUsage(botId: string, usage: BotUsage): Promise<boolean> {
  const db = getDb();
  if (!db) {
    if (memBotUsage.has(botId)) return false;
    memBotUsage.set(botId, usage);
    return true;
  }
  const res = await db`
    insert into bot_usage (bot_id, meeting_id, platform, wall_sec, cpu_sec, avg_cores,
                           peak_window_cores, peak_mem_mb, peak_anon_mb, samples)
    select ${botId}, m.id, m.data->>'platform', ${usage.wallSec}, ${usage.cpuSec}, ${usage.avgCores},
           ${usage.peakWindowCores}, ${usage.peakMemMb}, ${usage.peakAnonMb}, ${usage.samples}
      from (select 1) one
      left join meetings m on m.bot_id = ${botId}
    on conflict (bot_id) do nothing`;
  return res.count > 0;
}

/**
 * On-boot / periodic reconciliation sweep. The bot-service tracks its live bots
 * in an in-memory Map that's lost on restart, so an app-side meeting can sit in
 * an active status forever after a bot-service crash. This flips any still-active
 * meeting whose `started_at` is older than the hard cap (bot-service caps a
 * call at `maxMeetingSec`; the threshold adds grace, ~4h10m)
 * to `failed`, in ONE atomic UPDATE that keeps the promoted column and the JSON
 * doc in sync. Terminal rows (done/failed) are never touched. Returns the
 * number reconciled.
 */
/**
 * Mirrors bot-service `config.maxMeetingSec` (a constant there since #1009;
 * db.reconcile.test.ts pins the two together). This was 2h while the bot's cap
 * was 4h, so a bot still sitting in a call nobody joined was declared dead at
 * 2h10m — and nulling its bot_id dropped every callback it sent afterwards,
 * including the failure it reported at its own cap.
 */
export const BOT_MAX_MEETING_SEC = 4 * 3600;
/** The bot's cap + 10m grace for its teardown and final callbacks. */
export const STUCK_AFTER_SEC = BOT_MAX_MEETING_SEC + 600;

// User-facing: these land verbatim in the meeting's failure banner. The old
// text ("reconciled: no worker activity (bot-service likely restarted)") named
// three things the reader does not have — a reconcile pass, a worker, and a
// service — and contradicted the banner headline above it.
/** Some transcript survives: the banner's "saved below" is true. */
export const STUCK_REASON_PARTIAL =
  "Recording stopped unexpectedly. Anything captured before that is saved below.";
/** Nothing was ever written, so there is nothing below to point at. */
export const STUCK_REASON_EMPTY =
  "Nothing was recorded. The notetaker stopped responding before it captured anything.";

export async function markStuckMeetingsFailed(): Promise<number> {
  const db = getDb();
  const thresholdSec = STUCK_AFTER_SEC;
  const cutoffMs = Date.now() - thresholdSec * 1000;
  if (!db) {
    let n = 0;
    for (const m of mem.values()) {
      // ponytail: the mem store keeps no per-segment timestamp (TranscriptSegment
      // has no createdAt), so this path approximates the SQL liveness check with
      // "produced nothing at all". A dev-only fallback; if it ever needs real
      // recency, stamp segments on append rather than reconstructing it here.
      if (
        ACTIVE_STATUSES.includes(m.status) &&
        Date.parse(m.startedAt) < cutoffMs &&
        m.transcript.length === 0
      ) {
        m.status = "failed";
        // Only empty rows reach here (see the condition above).
        m.failureReason = STUCK_REASON_EMPTY;
        m.failureCode = "capture_interrupted";
        m.botId = null;
        n++;
      }
    }
    return n;
  }
  const cutoff = new Date(cutoffMs).toISOString();
  // Age alone is not evidence of a dead worker. This swept any call that
  // outran the threshold — a 3h all-hands included — stamping `failed` on a
  // meeting whose bot was still in the room. Because the old statement left
  // `bot_id` set, `appendTranscriptSegment` (which resolves by bot_id, not
  // status) kept inserting underneath it, and `markInCallByBotId` only
  // promotes from pre-call states so nothing could heal it back.
  //
  // So: reconcile only rows with no segment written since the cutoff, and
  // null `bot_id` (+ `botId`) on the way out, matching reapStaleDispatchClaims
  // — a row we declare dead must stop accepting appends, or it will silently
  // contradict its own status again.
  const res = await db`
    update meetings
       set status = 'failed',
           bot_id = null,
           failure_code = 'capture_interrupted',
           data = data || jsonb_build_object(
             'status', 'failed',
             'failureReason', case
               when exists (select 1 from transcript_segments s where s.meeting_id = meetings.id)
                 then ${STUCK_REASON_PARTIAL}::text
               else ${STUCK_REASON_EMPTY}::text
             end,
             'failureCode', 'capture_interrupted',
             'botId', null)
     where status in ${db([...ACTIVE_STATUSES])} and started_at < ${cutoff}
       and not exists (
         select 1 from transcript_segments s
          where s.meeting_id = meetings.id and s.created_at > ${cutoff}
       )`;
  return res.count;
}

/** One failed meeting, as the failure report lists it. */
export interface FailedMeetingRow {
  id: string;
  startedAt: string;
  platform: string;
  /** Null on a row that failed before the taxonomy existed (lib/types.ts). */
  code: MeetingFailureCode | null;
  /** The prose the failure was recorded with — what the owner reads in the app. */
  reason: string | null;
}

/**
 * The most recent failed meetings in one org, newest first.
 *
 * The whole point of promoting `failure_code`: this is the read that turns
 * "15% of meetings fail" into a list of named causes, and it needs neither a
 * container shell nor the JSON doc. Org-scoped like every other read here —
 * the caller is an admin of exactly one org.
 */
export async function listRecentFailures(orgId: string, limit = 50): Promise<FailedMeetingRow[]> {
  const db = getDb();
  const n = Math.min(Math.max(1, Math.trunc(limit)), 200);
  if (!db) {
    return [...mem.values()]
      .filter((m) => m.status === "failed" && m.orgId === orgId)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, n)
      .map((m) => ({
        id: m.id,
        startedAt: m.startedAt,
        platform: m.platform,
        code: m.failureCode ?? null,
        reason: m.failureReason ?? null,
      }));
  }
  const rows = await db<{
    id: string;
    started_at: string;
    failure_code: string | null;
    platform: string | null;
    reason: string | null;
  }[]>`
    select id, started_at, failure_code,
           data->>'platform'      as platform,
           data->>'failureReason' as reason
      from meetings
     where status = 'failed' and org_id = ${orgId}
     order by started_at desc
     limit ${n}`;
  return rows.map((r) => ({
    id: r.id,
    startedAt: r.started_at,
    platform: r.platform ?? "unknown",
    code: (r.failure_code as MeetingFailureCode | null) ?? null,
    reason: r.reason ?? null,
  }));
}

/** Load transcript segments for the given meeting ids, grouped + ordered. */
async function loadSegments(ids: string[]): Promise<Map<string, TranscriptSegment[]>> {
  const db = getDb();
  const out = new Map<string, TranscriptSegment[]>();
  if (!db || ids.length === 0) return out;
  const rows = await db<{
    meeting_id: string;
    seg_id: string;
    t: number;
    speaker: string | null;
    t_end: number | null;
    speaker_id: string | null;
    text: string;
    key_id: string | null;
    source: string | null;
  }[]>`
    select meeting_id, seg_id, t, t_end, speaker, speaker_id, text, key_id, source
      from transcript_segments
     where meeting_id in ${db(ids)}
     order by t asc, created_at asc`;
  for (const r of rows) {
    const arr = out.get(r.meeting_id) ?? [];
    arr.push({
      id: r.seg_id,
      t: Number(r.t),
      ...(r.t_end != null ? { tEnd: Number(r.t_end) } : {}),
    ...(r.speaker_id ? { speakerId: r.speaker_id } : {}),
      speaker: r.speaker ?? "Speaker",
      text: openTranscriptText(r.text, r.key_id, { meetingId: r.meeting_id, segId: r.seg_id }),
      ...(normalizeTranscriptSource(r.source) ? { source: normalizeTranscriptSource(r.source) } : {}),
    });
    out.set(r.meeting_id, arr);
  }
  return out;
}

/**
 * Overlay child-table segments onto a meeting. Dual-read that MERGES (not
 * replaces): a call mid-recording at deploy time has its earlier utterances in
 * `data.transcript` and newer ones in the child table — union them (dedup by id,
 * ordered by t) so neither half is lost. A meeting with no child rows keeps its
 * doc transcript untouched.
 */
function withSegments(m: Meeting, segs: TranscriptSegment[] | undefined): Meeting {
  if (!segs || !segs.length) return m;
  // Fast path, and the common one now that `upsertMeeting` never writes the
  // transcript into `data`: with nothing in the doc there is nothing to union,
  // and `loadSegments` already returned the rows ordered — the Map + sort below
  // would be pure work to reproduce an order we were handed. The merge branch
  // still runs for LEGACY docs (see below) and must not be simplified away.
  if (!m.transcript?.length) return { ...m, transcript: segs };
  // Legacy dual-read: a call that was mid-recording when the doc-writing build
  // was deployed has its earlier utterances in `data.transcript` and its newer
  // ones in the child table. Union them (dedup by id, ordered by t) so neither
  // half is lost. Rows migrated by scripts/migrate.mjs land in the child table,
  // so this branch shrinks to nothing once the migration has run.
  const byId = new Map<string, TranscriptSegment>();
  for (const s of m.transcript) byId.set(s.id, s); // doc segments first…
  for (const s of segs) byId.set(s.id, s); // …child table wins on an id collision
  const merged = [...byId.values()].sort((a, b) => a.t - b.t);
  return { ...m, transcript: merged };
}

/** Load in-call chat messages for the given meeting ids, grouped + ordered. */
async function loadChatMessages(ids: string[]): Promise<Map<string, MeetingChatMessage[]>> {
  const db = getDb();
  const out = new Map<string, MeetingChatMessage[]>();
  if (!db || ids.length === 0) return out;
  const rows = await db<{
    meeting_id: string;
    msg_id: string;
    t: number;
    at: string | null;
    sender: string | null;
    text: string;
  }[]>`
    select meeting_id, msg_id, t, at, sender, text
      from meeting_chat_messages
     where meeting_id in ${db(ids)}
     order by t asc, created_at asc`;
  for (const r of rows) {
    const arr = out.get(r.meeting_id) ?? [];
    arr.push({
      id: r.msg_id,
      t: Number(r.t),
      ...(r.at ? { at: r.at } : {}),
      ...(r.sender ? { sender: r.sender } : {}),
      text: r.text,
    });
    out.set(r.meeting_id, arr);
  }
  return out;
}

/**
 * Overlay child-table chat messages onto a meeting. Simpler than
 * `withSegments`: the field never lived in the JSON doc (the table shipped
 * with the feature), so there is no legacy merge — rows either exist or the
 * field stays absent.
 */
function withChatMessages(m: Meeting, msgs: MeetingChatMessage[] | undefined): Meeting {
  if (!msgs || !msgs.length) return m;
  return { ...m, chatMessages: msgs };
}

/** A transcript segment tagged with its cursor position. */
export type SeqTranscriptSegment = TranscriptSegment & { seq: number };

/**
 * Segments of `meetingId` newer than `afterSeq`, oldest first — the server half
 * of the live transcript delta. A client holding cursor `lastSeq` asks for the
 * next page instead of refetching the whole meeting on every utterance.
 *
 * `afterSeq = 0` returns from the beginning (seqs start at 1), so a cold
 * client and a resuming one use the same call.
 *
 * `lastSeq` is the cursor to pass back: the seq of the last returned segment,
 * or `afterSeq` unchanged when the page is empty (never rewind a caller's
 * cursor). When `segments.length === limit` there may be more — page again
 * from `lastSeq`.
 *
 * The cursor is the child table's `seq` (insertion order). `t` is the
 * utterance's offset inside the call and arrives out of order under retries,
 * and `created_at` ties for segments written in the same millisecond, so
 * neither is safe here; the schema comment on transcript_segments says why
 * `seq` order is commit order within a meeting.
 */
export async function listTranscriptAfter(
  meetingId: string,
  afterSeq: number,
  limit = 500
): Promise<{ segments: SeqTranscriptSegment[]; lastSeq: number }> {
  const db = getDb();
  // Clamp: a negative/NaN cursor from a client must read as "from the start",
  // never bind garbage into the query.
  const from = Number.isFinite(afterSeq) && afterSeq > 0 ? Math.floor(afterSeq) : 0;
  const take = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 500;
  if (!db) {
    // No DB: mem holds the transcript as a plain array appended in arrival
    // order, so 1-based array position IS the insertion sequence — the same
    // order `seq` gives us in Postgres. (Segments are only ever appended;
    // an existing seq never shifts.)
    const m = mem.get(meetingId);
    if (!m) return { segments: [], lastSeq: from };
    const segments = m.transcript
      .map((s, i) => ({ ...s, seq: i + 1 }))
      .filter((s) => s.seq > from)
      .slice(0, take);
    return { segments, lastSeq: segments.length ? segments[segments.length - 1].seq : from };
  }
  const rows = await db<{
    seq: number;
    seg_id: string;
    t: number;
    speaker: string | null;
    t_end: number | null;
    speaker_id: string | null;
    text: string;
    key_id: string | null;
    source: string | null;
  }[]>`
    select seq, seg_id, t, t_end, speaker, speaker_id, text, key_id, source
      from transcript_segments
     where meeting_id = ${meetingId} and seq > ${from}
     order by seq
     limit ${take}`;
  const segments: SeqTranscriptSegment[] = rows.map((r) => ({
    seq: Number(r.seq),
    id: r.seg_id,
    t: Number(r.t),
    ...(r.t_end != null ? { tEnd: Number(r.t_end) } : {}),
    ...(r.speaker_id ? { speakerId: r.speaker_id } : {}),
    speaker: r.speaker ?? "Speaker",
    text: openTranscriptText(r.text, r.key_id, { meetingId, segId: r.seg_id }),
    ...(normalizeTranscriptSource(r.source) ? { source: normalizeTranscriptSource(r.source) } : {}),
  }));
  return { segments, lastSeq: segments.length ? segments[segments.length - 1].seq : from };
}

/**
 * Up to `limit` most-recent segments at or before a captured seq high-water,
 * returned oldest-first. Server-internal extension workers use this bounded
 * snapshot so one pass never rereads an ever-growing transcript. Unlike
 * `targetSeq - limit`, this remains correct when other meetings' globally
 * allocated seqs are interleaved between this meeting's rows.
 */
export async function listTranscriptWindow(
  meetingId: string,
  throughSeq: number,
  limit = 500,
): Promise<SeqTranscriptSegment[]> {
  const db = getDb();
  const through = Number.isFinite(throughSeq) && throughSeq > 0 ? Math.floor(throughSeq) : 0;
  const take = Number.isFinite(limit) && limit > 0 ? Math.min(1000, Math.floor(limit)) : 500;
  if (!db) {
    const m = mem.get(meetingId);
    if (!m || through === 0) return [];
    return m.transcript
      .map((segment, index) => ({ ...segment, seq: index + 1 }))
      .filter((segment) => segment.seq <= through)
      .slice(-take);
  }
  // DESC+LIMIT finds the recent rows cheaply; reversed below back into
  // conversational order.
  const rows = await db<{
    seq: number;
    seg_id: string;
    t: number;
    speaker: string | null;
    t_end: number | null;
    speaker_id: string | null;
    text: string;
    key_id: string | null;
    source: string | null;
  }[]>`
    select seq, seg_id, t, t_end, speaker, speaker_id, text, key_id, source
      from transcript_segments
     where meeting_id = ${meetingId} and seq <= ${through}
     order by seq desc
     limit ${take}`;
  return rows.reverse().map((r) => ({
    seq: Number(r.seq),
    id: r.seg_id,
    t: Number(r.t),
    ...(r.t_end != null ? { tEnd: Number(r.t_end) } : {}),
    ...(r.speaker_id ? { speakerId: r.speaker_id } : {}),
    speaker: r.speaker ?? "Speaker",
    text: openTranscriptText(r.text, r.key_id, { meetingId, segId: r.seg_id }),
    ...(normalizeTranscriptSource(r.source) ? { source: normalizeTranscriptSource(r.source) } : {}),
  }));
}

/**
 * Current transcript high-water mark for a meeting, or 0 when it has none.
 * The webhook stamps this onto the event it publishes so a listening client
 * knows whether it is behind; a client opening a meeting seeds its cursor from
 * it. Same sequence space as `listTranscriptAfter`'s `seq` / `lastSeq`.
 */
export async function getMaxTranscriptSeq(meetingId: string): Promise<number> {
  const db = getDb();
  if (!db) return mem.get(meetingId)?.transcript.length ?? 0;
  const [row] = await db<{ seq: number }[]>`
    select coalesce(max(seq), 0) as seq from transcript_segments where meeting_id = ${meetingId}`;
  return Number(row?.seq ?? 0);
}

/**
 * How many of a meeting's transcript lines are sealed, still waiting for the
 * sweep, or stored plain. Null without a database (in-memory dev mode), where
 * nothing is at rest to speak of. Counts only; key_id is read, the text never is.
 */
export async function getTranscriptProtection(meetingId: string): Promise<TranscriptProtectionCounts | null> {
  const db = getDb();
  if (!db) return null;
  const [r] = await db<{ lines: number; sealed: number; pending: number }[]>`
    select count(*) as lines,
           count(*) filter (where key_id is not null and key_id <> ${PLAIN_KEY_ID}) as sealed,
           count(*) filter (where key_id is null) as pending
      from transcript_segments where meeting_id = ${meetingId}`;
  return { lines: Number(r.lines), sealed: Number(r.sealed), pending: Number(r.pending) };
}

/** A user's calendar connection, with tokens DECRYPTED for app use. */
export interface CalendarConnection {
  userId: string;
  orgId: string;
  /**
   * Which identity provider this connection authenticates against.
   *
   * Optional at the call site (like `autoJoinRule` and `grantedScopes`) so a
   * caller written before Microsoft existed still typechecks and still stores
   * the right thing — omitted persists as `"google"`, which is what every such
   * caller means. Always populated on read, in both branches. A caller that
   * connects a NON-Google provider must pass it; storing a Microsoft
   * connection as Google would point every later refresh at the wrong token
   * endpoint.
   */
  provider?: CalendarProvider;
  /**
   * The connected account's address. Named for Google because it predates
   * `provider`; on a `provider: "microsoft"` connection this holds the
   * Microsoft 365 address. Renaming it would touch 20 production call sites
   * and is not worth a bespoke column rename — see the plan's Approach.
   */
  googleEmail: string;
  refreshToken: string;
  accessToken: string | null;
  /** ISO timestamp the access token expires, if known. */
  tokenExpiry: string | null;
  /**
   * @deprecated Legacy boolean, superseded by `autoJoinRule`. Derived on
   * decode as `autoJoinRule !== "none"` — kept only so untouched read sites
   * (and a rollback to an older app image) keep compiling/working during the
   * transition. Writes should go through `autoJoinRule` / `setCalendarAutoJoinRule`;
   * `auto_join` is dual-written from the rule, never from this field directly.
   */
  autoJoin: boolean;
  /**
   * Connection-level policy for which calendar meetings the bot auto-joins
   * (see `AutoJoinRule`). Optional at the call site (like `grantedScopes`) so
   * a fresh connect that doesn't specify one starts at `"none"`; a reconnect
   * NEVER overwrites an existing rule (`upsertCalendarConnection`'s conflict
   * clause omits it on purpose).
   */
  autoJoinRule?: AutoJoinRule;
  /**
   * Connection-level policy for which imported meetings are shared with the org
   * (see `AutoShareRule`). `null` means the user has never answered — the
   * first-run card is still owed, and every rule evaluation reads it as
   * `"none"` in the meantime.
   *
   * Unlike `autoJoinRule` this is **output-only**: `upsertCalendarConnection`
   * ignores whatever a caller puts here and never writes the column, on either
   * branch, so a fresh connect always starts at `null` and a reconnect always
   * preserves the existing answer. `setCalendarAutoShareRule` is the sole
   * writer. Optional at the call site so the OAuth callback (which has no
   * opinion) still typechecks; always present after a read.
   */
  autoShareRule?: AutoShareRule | null;
  /**
   * ISO timestamp of the last successful sync of this connection, or `null`
   * if it has never synced. Server-side (unlike the client's localStorage
   * last-synced, which is per-browser). Optional at the call site for the
   * same reason as `autoJoinRule`; a reconnect preserves the existing value.
   */
  lastSyncedAt?: string | null;
  /**
   * ISO timestamp the provider refused this connection's refresh token for
   * good, or `null` while healthy. Output-only like `autoShareRule`:
   * `markCalendarNeedsReconnect` sets it, and a successful refresh
   * (`updateCalendarAccessToken`) or any reconnect (`upsertCalendarConnection`)
   * clears it.
   */
  needsReconnectAt?: string | null;
  /**
   * OAuth scopes the user actually consented to on their most recent connect
   * (e.g. calendar, plus optionally directory.readonly / contacts.readonly).
   * Persisted as a JSON array string in the `granted_scopes` TEXT column.
   * Empty array on legacy rows that predate the field — callers on the photo
   * import path treat "directory scope missing" as a re-consent prompt.
   *
   * Optional at the call site so pre-existing callers (calendar OAuth callback)
   * that don't record scopes yet still typecheck; missing → persisted as `[]`.
   */
  grantedScopes?: string[];
}

const globalForCal = globalThis as unknown as {
  __recallCal?: Map<string, CalendarConnection>;
};
const calMem: Map<string, CalendarConnection> =
  globalForCal.__recallCal ?? (globalForCal.__recallCal = new Map());

interface CalRow {
  user_id: string;
  org_id: string;
  provider: string; // CalendarProvider; app-validated TEXT (see lib/schema.pg.sql)
  google_email: string;
  refresh_token: string;
  access_token: string | null;
  token_expiry: string | null;
  auto_join: number; // 0/1 — legacy, dual-written from auto_join_rule
  auto_join_rule: string; // AutoJoinRule; app-validated TEXT (see lib/schema.pg.sql)
  auto_share_rule: string | null; // AutoShareRule; NULL = never answered (no column default)
  key_version: number | null;
  granted_scopes: string | null; // JSON array string, e.g. '["cal","directory"]'
  last_synced_at: string | null; // ISO, or null if never synced
  needs_reconnect_at: string | null; // ISO, or null while healthy
}

/** Parse the JSON-array string persisted in granted_scopes; safe-fallback to []. */
function parseGrantedScopes(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((s) => typeof s === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Validate the TEXT `auto_join_rule` column against the closed `AutoJoinRule`
 * set. Never throws (matching `parseGrantedScopes`'s safe-fallback style);
 * anything off the set reads as `"none"`.
 */
function toAutoJoinRule(raw: string | null | undefined): AutoJoinRule {
  if (raw && (AUTO_JOIN_RULES as readonly string[]).includes(raw)) {
    return raw as AutoJoinRule;
  }
  // Missing or unrecognized (corrupt, or from a newer schema): fail CLOSED.
  // Bad data must never be the reason a bot records someone. The column is
  // NOT NULL, so a missing value is not a state a row can be in.
  return "none";
}

/**
 * Validate the TEXT `auto_share_rule` column against the closed `AutoShareRule`
 * set. Never throws. Every off-set value — NULL, empty string, a rule from a
 * newer schema, corruption — collapses to `null`, which callers read as
 * `"none"`: the one direction where being wrong costs nothing, because it can
 * only ever result in a meeting staying private.
 *
 * The two failure modes are deliberately NOT distinguished the way
 * `toAutoJoinRule` distinguishes them. There is no faithful reading to recover
 * for a missing value here — a missing value IS the answer ("never asked").
 */
function toAutoShareRule(raw: string | null | undefined): AutoShareRule | null {
  if (raw && (AUTO_SHARE_RULES as readonly string[]).includes(raw)) {
    return raw as AutoShareRule;
  }
  return null;
}

/**
 * Validate the TEXT `provider` column against the closed `CalendarProvider`
 * set. Never throws, and fails closed to `"google"` in BOTH directions.
 *
 * NULL/missing means a row written by an image that predates the column — and
 * every such row is a Google connection, so `"google"` is the faithful
 * reading. An unrecognised value is either corruption or a provider from a
 * newer schema; reading it as Google is the safe wrong answer, because the
 * Google paths fail on a token they cannot refresh rather than doing anything
 * with someone's calendar. This is also what keeps a ROLLBACK sane: an older
 * image that never wrote the column still reads every row as Google.
 */
function toCalendarProvider(raw: string | null | undefined): CalendarProvider {
  if (raw === "ics" || (raw && (CALENDAR_PROVIDERS as readonly string[]).includes(raw))) {
    return raw as CalendarProvider;
  }
  return "google";
}

function decryptRow(r: CalRow): CalendarConnection {
  const kv = r.key_version ?? undefined;
  const autoJoinRule = toAutoJoinRule(r.auto_join_rule);
  return {
    userId: r.user_id,
    orgId: r.org_id,
    provider: toCalendarProvider(r.provider),
    googleEmail: r.google_email,
    refreshToken: decryptSecret(r.refresh_token, kv),
    accessToken: r.access_token ? decryptSecret(r.access_token, kv) : null,
    tokenExpiry: r.token_expiry ? new Date(r.token_expiry).toISOString() : null,
    // @deprecated derived from the rule, not read from the stored column, so a
    // rule change always keeps this in sync without a second write path.
    autoJoin: autoJoinRule !== "none",
    autoJoinRule,
    autoShareRule: toAutoShareRule(r.auto_share_rule),
    lastSyncedAt: r.last_synced_at ? new Date(r.last_synced_at).toISOString() : null,
    needsReconnectAt: r.needs_reconnect_at
      ? new Date(r.needs_reconnect_at).toISOString()
      : null,
    grantedScopes: parseGrantedScopes(r.granted_scopes),
  };
}

/**
 * Create/replace a user's calendar connection (tokens encrypted at rest).
 *
 * `autoJoinRule` (defaults to `"none"`) and `lastSyncedAt` only take effect on
 * a genuinely NEW connection: the underlying SQL `on conflict ... do update`
 * clause deliberately omits `auto_join_rule`, `auto_join`, and
 * `last_synced_at`, so re-running this on an existing row (e.g. the OAuth
 * callback re-consenting a token) can never clobber a user's chosen rule or
 * wipe their last-synced timestamp. This is the fix for a prior bug where the
 * callback route hardcoded `autoJoin: true` on every reconnect, silently
 * re-enabling auto-join for someone who had turned it off — with zero changes
 * needed at that call site. `auto_join` is dual-written from the *rule*
 * (never from the caller's deprecated `autoJoin` field) so a rollback to an
 * image that only understands the boolean still behaves sanely.
 *
 * `autoShareRule` is stricter still: this function NEVER writes it. A fresh
 * connection lands on `null` (the column has no default and is omitted from the
 * insert list) and a reconnect keeps whatever the user last answered, including
 * `null`. Delete-and-reconnect therefore returns to "never asked" and the
 * first-run card comes back, rather than silently re-applying a default.
 *
 * `provider` (defaults to `"google"`) IS overwritten on conflict — there is one
 * connection per user, so connecting Microsoft replaces a Google connection on
 * the same row. That switch splits the preserved fields in two:
 *
 * - `auto_join_rule` / `auto_join` / `auto_share_rule` keep their preserve
 *   semantics across it. They are statements about which meetings the bot joins
 *   and who gets to see them — provider-independent user policy — and resetting
 *   them would silently re-enable auto-join for someone who had turned it off.
 * - `last_synced_at` is the opposite: it is a claim about *this provider's*
 *   feed, is rendered to the user as "Last synced …", and is stale by
 *   construction the moment the feed changes. It is preserved on a
 *   same-provider reconnect and nulled on a provider switch.
 */
export async function upsertCalendarConnection(conn: CalendarConnection): Promise<void> {
  const db = getDb();
  if (!db) {
    // Mirror the SQL conflict-preserve behavior: an existing mem row keeps its
    // rule + last-synced timestamp across a reconnect.
    const existing = calMem.get(conn.userId);
    const autoJoinRule = existing?.autoJoinRule ?? conn.autoJoinRule ?? "none";
    const provider = conn.provider ?? "google";
    // Mirrors the SQL `case` on last_synced_at: a provider switch invalidates
    // the timestamp, a same-provider reconnect preserves it.
    const lastSyncedAt =
      existing && (existing.provider ?? "google") !== provider
        ? null
        : existing?.lastSyncedAt ?? conn.lastSyncedAt ?? null;
    calMem.set(conn.userId, {
      ...conn,
      provider,
      autoJoinRule,
      autoJoin: autoJoinRule !== "none",
      // Mirrors the SQL branch writing no auto_share_rule at all: the caller's
      // value is ignored on insert AND on reconnect, so fresh => null and an
      // existing answer survives.
      autoShareRule: existing?.autoShareRule ?? null,
      lastSyncedAt,
      // A reconnect is the fix for a refused token, so it always clears it.
      needsReconnectAt: null,
    });
    return;
  }
  const refresh = encryptSecret(conn.refreshToken);
  const access = conn.accessToken ? encryptSecret(conn.accessToken) : null;
  const autoJoinRule = conn.autoJoinRule ?? "none";
  // auto_join_rule / auto_join are deliberately absent from the `on conflict
  // ... do update` set — a reconnect (OAuth re-consent) must NOT reset a
  // user's rule, even across a provider switch. auto_share_rule is absent from
  // the insert list too, so a fresh connection stores NULL ("never answered").
  // last_synced_at is preserved on a same-provider reconnect and nulled on a
  // provider switch: every RHS reads the ORIGINAL row (standard UPDATE
  // semantics), so the `case` compares the OLD provider with the new one.
  await db`
    insert into calendar_connections
      (user_id, org_id, provider, google_email, refresh_token, access_token, token_expiry,
       auto_join, auto_join_rule, key_version, granted_scopes, last_synced_at, updated_at)
    values (${conn.userId}, ${conn.orgId}, ${conn.provider ?? "google"}, ${conn.googleEmail}, ${refresh},
            ${access}, ${conn.tokenExpiry}, ${autoJoinRule !== "none" ? 1 : 0}, ${autoJoinRule},
            ${CURRENT_KEY_VERSION}, ${JSON.stringify(conn.grantedScopes ?? [])}, ${conn.lastSyncedAt ?? null},
            arctic_now())
    on conflict (user_id) do update
      set org_id         = excluded.org_id,
          provider       = excluded.provider,
          google_email   = excluded.google_email,
          refresh_token  = excluded.refresh_token,
          access_token   = excluded.access_token,
          token_expiry   = excluded.token_expiry,
          key_version    = excluded.key_version,
          granted_scopes = excluded.granted_scopes,
          last_synced_at = case
                             when calendar_connections.provider = excluded.provider
                             then calendar_connections.last_synced_at
                             else null
                           end,
          needs_reconnect_at = null,
          updated_at     = arctic_now()`;
}

/**
 * Refresh the cached access token after a token refresh.
 *
 * `refreshToken` is optional because only some providers rotate: Entra returns
 * a NEW refresh token on every refresh and retires the one that was sent, so
 * dropping it leaves the connection dead once the original token's ~90-day
 * inactivity window closes. Google keeps issuing the same token and passes
 * nothing here. Absent means "don't touch the stored one" — never "clear it".
 */
export async function updateCalendarAccessToken(
  userId: string,
  accessToken: string,
  tokenExpiry: string,
  refreshToken?: string
): Promise<void> {
  const db = getDb();
  if (!db) {
    const c = calMem.get(userId);
    if (c) {
      calMem.set(userId, {
        ...c,
        accessToken,
        tokenExpiry,
        refreshToken: refreshToken ?? c.refreshToken,
        needsReconnectAt: null,
      });
    }
    return;
  }
  // A refresh token that is absent because the provider did not rotate one
  // must never overwrite the working token on the row. `key_version` is left
  // alone: both columns are re-encrypted with the CURRENT key, and
  // `decryptSecret` falls back across the whole ring. A refresh that worked
  // proves the connection is alive, so both branches clear needs_reconnect_at.
  if (refreshToken) {
    await db`
      update calendar_connections
         set access_token = ${encryptSecret(accessToken)}, token_expiry = ${tokenExpiry},
             refresh_token = ${encryptSecret(refreshToken)}, needs_reconnect_at = null,
             updated_at = arctic_now()
       where user_id = ${userId}`;
    return;
  }
  await db`
    update calendar_connections
       set access_token = ${encryptSecret(accessToken)}, token_expiry = ${tokenExpiry},
           needs_reconnect_at = null, updated_at = arctic_now()
     where user_id = ${userId}`;
}

/**
 * Record that the provider refused this connection's refresh token for good
 * (`refreshNeedsReconnect` in `lib/calendar-shared.ts`). Keeps the FIRST
 * timestamp: a later failure says nothing new about when it died.
 */
export async function markCalendarNeedsReconnect(userId: string): Promise<void> {
  const db = getDb();
  if (!db) {
    const c = calMem.get(userId);
    if (c) {
      calMem.set(userId, { ...c, needsReconnectAt: c.needsReconnectAt ?? new Date().toISOString() });
    }
    return;
  }
  await db`
    update calendar_connections
       set needs_reconnect_at = coalesce(needs_reconnect_at, arctic_now()), updated_at = arctic_now()
     where user_id = ${userId}`;
}

/**
 * Set a user's connection-level auto-join rule (replaces the old boolean
 * `setCalendarAutoJoin`). Dual-writes the legacy `auto_join` column
 * (`rule !== "none"`) so a rollback to an image that only reads the boolean
 * still behaves sanely.
 */
export async function setCalendarAutoJoinRule(userId: string, rule: AutoJoinRule): Promise<void> {
  const db = getDb();
  if (!db) {
    const c = calMem.get(userId);
    if (c) calMem.set(userId, { ...c, autoJoinRule: rule, autoJoin: rule !== "none" });
    return;
  }
  await db`
    update calendar_connections
       set auto_join_rule = ${rule}, auto_join = ${rule !== "none" ? 1 : 0}, updated_at = arctic_now()
     where user_id = ${userId}`;
}

/**
 * Set a user's connection-level auto-share rule. The ONLY writer of
 * `auto_share_rule` — connecting a calendar deliberately doesn't write it (see
 * `upsertCalendarConnection`), so a stored non-null value always means the
 * question was put to this user and they answered it, `"none"` included.
 *
 * No legacy boolean to dual-write (unlike auto-join): sharing is new.
 */
export async function setCalendarAutoShareRule(
  userId: string,
  rule: AutoShareRule
): Promise<void> {
  const db = getDb();
  if (!db) {
    const c = calMem.get(userId);
    if (c) calMem.set(userId, { ...c, autoShareRule: rule });
    return;
  }
  await db`
    update calendar_connections set auto_share_rule = ${rule}, updated_at = arctic_now()
     where user_id = ${userId}`;
}

/**
 * Record the server-side "last synced" timestamp for a connection, stamped
 * after each successful sync tick (cron or sync-now). Unlike the client's
 * localStorage-only last-synced (per-browser), this is authoritative and
 * survives across devices/reloads.
 */
export async function setCalendarLastSyncedAt(userId: string, iso: string): Promise<void> {
  const db = getDb();
  if (!db) {
    const c = calMem.get(userId);
    if (c) calMem.set(userId, { ...c, lastSyncedAt: iso });
    return;
  }
  await db`
    update calendar_connections set last_synced_at = ${iso}, updated_at = arctic_now()
     where user_id = ${userId}`;
}

/** A row that only records "turned the org calendar off" — see `ORG_CALENDAR_OPTED_OUT`. */
function isOptedOut(conn: CalendarConnection): boolean {
  return conn.grantedScopes?.includes(ORG_CALENDAR_OPTED_OUT) ?? false;
}

export async function getCalendarConnection(userId: string): Promise<CalendarConnection | null> {
  const db = getDb();
  if (!db) {
    const mem = calMem.get(userId);
    return mem && !isOptedOut(mem) ? mem : null;
  }
  const [row] = await db<CalRow[]>`
    select user_id, org_id, provider, google_email, refresh_token, access_token, token_expiry, auto_join,
           auto_join_rule, auto_share_rule, key_version, granted_scopes, last_synced_at,
           needs_reconnect_at
      from calendar_connections where user_id = ${userId} limit 1`;
  const conn = row ? decryptRow(row) : null;
  return conn && !isOptedOut(conn) ? conn : null;
}

/**
 * Active people with no `calendar_connections` row at all — not even an
 * opted-out one — which is exactly who the org calendar may provision.
 */
export async function listUsersWithoutCalendar(): Promise<
  Array<{ id: string; orgId: string; email: string }>
> {
  const db = getDb();
  if (!db) return [];
  const rows = await db<Array<{ id: string; org_id: string; email: string }>>`
    select u.id, u.org_id, u.email
      from users u
      left join calendar_connections c on c.user_id = u.id
     where c.user_id is null and u.deactivated_at is null`;
  return rows.map((r) => ({ id: r.id, orgId: r.org_id, email: r.email }));
}

export async function deleteCalendarConnection(userId: string): Promise<void> {
  const db = getDb();
  if (!db) {
    calMem.delete(userId);
    return;
  }
  await db`delete from calendar_connections where user_id = ${userId}`;
}

/**
 * ALL calendar connections — the sync engine imports events for every
 * connection regardless of rule (replaces `listAutoJoinConnections`, which
 * only returned `auto_join = 1` rows). Importing unconditionally lets a
 * `"none"`-rule user still see upcoming meetings and opt one in per-event;
 * only *dispatch* consults the rule (see `lib/auto-join.ts` `shouldDispatch`).
 *
 * Ordered so `"none"`-rule connections sort LAST: when two teammates' syncs
 * race to materialize the same org-wide meeting (`orgCalendarMeetingExists`),
 * an opt-in connection should win the claim over an opted-out one.
 */
export async function listSyncConnections(): Promise<CalendarConnection[]> {
  const db = getDb();
  if (!db) {
    return [...calMem.values()].filter((c) => !isOptedOut(c)).sort((a, b) => {
      const aLast = a.autoJoinRule === "none" ? 1 : 0;
      const bLast = b.autoJoinRule === "none" ? 1 : 0;
      return aLast - bLast;
    });
  }
  const rows = await db<CalRow[]>`
    select user_id, org_id, provider, google_email, refresh_token, access_token, token_expiry, auto_join,
           auto_join_rule, auto_share_rule, key_version, granted_scopes, last_synced_at,
           needs_reconnect_at
      from calendar_connections
     order by case when auto_join_rule = 'none' then 1 else 0 end`;
  // Per-row decrypt isolation: one undecryptable row (corrupt blob, or a key
  // rotated out of the ring) must not abort the whole sweep — log its user id
  // (never the token/key) and skip it so every other connection still syncs.
  const out: CalendarConnection[] = [];
  for (const r of rows) {
    try {
      const conn = decryptRow(r);
      if (!isOptedOut(conn)) out.push(conn);
    } catch {
      console.error(`[sync] skipping calendar_connection ${r.user_id}: token decrypt failed`);
    }
  }
  return out;
}

/** Dedup lookup: has this calendar event instance already been turned into a meeting? */
export async function meetingExistsForEvent(
  createdBy: string,
  calendarEventId: string
): Promise<boolean> {
  const db = getDb();
  if (!db) {
    for (const m of mem.values()) {
      if (m.createdBy === createdBy && m.calendarEventId === calendarEventId) return true;
    }
    return false;
  }
  const rows = await db`
    select 1 from meetings where created_by = ${createdBy} and calendar_event_id = ${calendarEventId} limit 1`;
  return rows.length > 0;
}

/**
 * One-bot-per-meeting dedup, org-wide. Auto-join materializes a private meeting
 * per attendee, so two teammates in the same call would otherwise each dispatch
 * a bot to the same link. This asks: has *anyone* in the org already created a
 * calendar meeting for this link at this start time? Recurring calls reuse a
 * link across different start times, so we key on (org, url, start ±2 min) to
 * merge the same instance without suppressing next week's.
 */
export async function orgCalendarMeetingExists(
  orgId: string,
  meetingUrl: string,
  startIso: string,
  /** A row moving to this slot: it does not count against itself. */
  exceptId?: string
): Promise<boolean> {
  const db = getDb();
  const startMs = Date.parse(startIso);
  const within = (other: string) => Math.abs(Date.parse(other) - startMs) <= 120_000;
  if (!db) {
    for (const m of mem.values()) {
      if (
        m.orgId === orgId &&
        m.id !== exceptId &&
        m.source === "calendar" &&
        m.meetingUrl === meetingUrl &&
        within(m.startedAt)
      ) {
        return true;
      }
    }
    return false;
  }
  const lo = new Date(startMs - 120_000).toISOString();
  const hi = new Date(startMs + 120_000).toISOString();
  const rows = await db`
    select 1 from meetings
     where org_id = ${orgId}
       and calendar_event_id is not null
       and data->>'meetingUrl' = ${meetingUrl}
       and started_at between ${lo} and ${hi}
       and id <> ${exceptId ?? ""}
     limit 1`;
  return rows.length > 0;
}

/**
 * The `upcoming` calendar meeting in this org that already holds this call's
 * slot (same link, start within ±2 min, as `orgCalendarMeetingExists`), or
 * null. The sync reads it when the organizer's own calendar reaches a call a
 * teammate's sync imported first, to hand the row to the organizer.
 */
export async function upcomingOrgCalendarMeeting(
  orgId: string,
  meetingUrl: string,
  startIso: string
): Promise<Meeting | null> {
  const db = getDb();
  const startMs = Date.parse(startIso);
  if (!db) {
    for (const m of mem.values()) {
      if (
        m.orgId === orgId &&
        m.source === "calendar" &&
        m.status === "upcoming" &&
        m.meetingUrl === meetingUrl &&
        Math.abs(Date.parse(m.startedAt) - startMs) <= 120_000
      ) {
        return m;
      }
    }
    return null;
  }
  const lo = new Date(startMs - 120_000).toISOString();
  const hi = new Date(startMs + 120_000).toISOString();
  const rows = await db<{ data: Meeting }[]>`
    select data from meetings
     where org_id = ${orgId}
       and calendar_event_id is not null
       and status = 'upcoming'
       and data->>'meetingUrl' = ${meetingUrl}
       and started_at between ${lo} and ${hi}
     limit 1`;
  return rows[0] ? parseMeeting(rows[0].data) : null;
}

/**
 * A meeting in this org whose bot is still knocking on `meetingUrl` — sent
 * within KNOCK_GRACE_MS and not yet in the call (lib/knock-guard.ts). Org-wide
 * and visibility-blind on purpose: what matters is the knock Meet sees, not
 * whose row it is, and the caller only learns the title of a meeting whose bot
 * is in the same call they are trying to reach. Rows without
 * `botDispatchedAt` predate it and are not counted.
 */
export async function findKnockingBotOnLink(
  orgId: string,
  meetingUrl: string,
  nowMs: number,
  /** The meeting being re-sent: its own knock is knock-guard's business, not this query's. */
  excludeId: string | null = null
): Promise<{ id: string; title: string } | null> {
  const since = new Date(nowMs - KNOCK_GRACE_MS).toISOString();
  const db = getDb();
  if (!db) {
    for (const m of mem.values()) {
      if (
        m.id !== excludeId &&
        m.orgId === orgId &&
        m.meetingUrl === meetingUrl &&
        m.botId &&
        KNOCKING_STATUSES.includes(m.status) &&
        m.botDispatchedAt &&
        m.botDispatchedAt >= since
      ) {
        return { id: m.id, title: m.title };
      }
    }
    return null;
  }
  const rows = await db<{ id: string; title: string }[]>`
    select id, data->>'title' as title from meetings
     where org_id = ${orgId}
       and id <> ${excludeId ?? ""}
       and data->>'meetingUrl' = ${meetingUrl}
       and bot_id is not null
       and status in ${db([...KNOCKING_STATUSES])}
       and data->>'botDispatchedAt' >= ${since}
     limit 1`;
  return rows[0] ?? null;
}

/**
 * This owner's calendar-sourced meetings in a start-time window — the input
 * the sync diff planner (`lib/sync-plan.ts`) matches incoming Google events
 * against to decide create/update/cancel. Returns full `Meeting` rows (via
 * the existing `parseMeeting` decode, heavy fields stripped) rather than a
 * hand-rolled slim projection: the planner only reads a handful of top-level
 * fields (`id`, `calendarEventId`, `status`, `botId`, `startedAt`, `title`,
 * `selfResponseStatus`), all of which already exist on `Meeting`, and the
 * `data` column is fetched whole for every other reader anyway (`listMeetings`
 * strips the same heavy fields) — a second projection would just be
 * more SQL to maintain for no cheaper read.
 */
export async function listCalendarMeetingsForOwner(
  createdBy: string,
  fromISO: string,
  toISO: string
): Promise<Meeting[]> {
  const db = getDb();
  if (!db) {
    const fromMs = Date.parse(fromISO);
    const toMs = Date.parse(toISO);
    return [...mem.values()].filter((m) => {
      if (m.createdBy !== createdBy || !m.calendarEventId) return false;
      const startMs = Date.parse(m.startedAt);
      return startMs >= fromMs && startMs <= toMs;
    });
  }
  const rows = await db<{ data: Meeting }[]>`
    select data - 'transcript' - 'enhancedNotes' as data from meetings
     where calendar_event_id is not null
       and created_by = ${createdBy}
       and started_at between ${fromISO} and ${toISO}
     order by started_at asc`;
  return rows.map((r) => stripHeavy(parseMeeting(r.data)));
}

/**
 * Every calendar meeting deleted in this org (deleted_calendar_events), for
 * the sync: the owner's own feed the planner's rule 7, everyone's the
 * org-wide check beside the dedupe (`deletedInOrg`).
 */
export async function listDeletedCalendarEvents(orgId: string): Promise<DeletedCalRow[]> {
  const db = getDb();
  if (!db) {
    return [...memDeletedEvents.values()]
      .filter((t) => t.orgId === orgId)
      .map(({ ownerUserId, eventId, startedAt, finished, joinSlotHash }) => ({
        ownerUserId,
        eventId,
        startedAt,
        finished,
        joinSlotHash,
      }));
  }
  const rows = await db<DeletedCalRow[]>`
    select owner_user_id as "ownerUserId", event_id as "eventId", started_at as "startedAt",
           finished, join_slot_hash as "joinSlotHash"
      from deleted_calendar_events where org_id = ${orgId}`;
  return [...rows];
}

/**
 * Batched cross-reference: given a set of attendee emails, return the matching
 * users rows so callers (calendar-events route, calendar dispatch paths) can
 * hydrate `userId` + display name + avatar without an N+1 loop. Emails are
 * matched case-insensitively. Only the given org's users are returned: a name
 * or photo of an account in another tenant is never an answer, so the lookup
 * is not an existence oracle across orgs. The in-memory (no-db) path has no
 * users table — return `[]` so the feature degrades to Google-only fields.
 */
export async function getUsersByEmails(
  emails: string[],
  orgId: string,
): Promise<Array<{ id: string; email: string; name: string | null; image: string | null }>> {
  const db = getDb();
  if (emails.length === 0) return [];
  if (!db) return [];
  const lower = Array.from(new Set(emails.map((e) => e.toLowerCase())));
  const rows = await db<Array<{ id: string; email: string; name: string | null; image: string | null }>>`
    select id, email, name, image from users where org_id = ${orgId} and lower(email) in ${db(lower)}`;
  return [...rows];
}

/**
 * When was this org's people-image cache last refreshed from the People API?
 * Stamped by every refresh, including one that found no photos, so the weekly
 * gate in lib/sync.ts holds for an org whose cache stays empty. Null when the
 * org has never been refreshed, or when the in-memory (no-db) fallback is
 * active.
 */
export async function getPeopleImagesRefreshedAt(orgId: string): Promise<Date | null> {
  const db = getDb();
  if (!db) return null;
  const [row] = await db<{ refreshed_at: string }[]>`
    select refreshed_at from people_images_refreshes where org_id = ${orgId}`;
  if (!row?.refreshed_at) return null;
  const d = new Date(row.refreshed_at);
  return Number.isFinite(d.getTime()) ? d : null;
}

/** Record that this org's people-image cache was just refreshed. */
export async function markPeopleImagesRefreshed(orgId: string): Promise<void> {
  const db = getDb();
  if (!db) return;
  await db`
    insert into people_images_refreshes (org_id) values (${orgId})
    on conflict (org_id) do update set refreshed_at = arctic_now()`;
}

/**
 * Calendar meetings imported but not yet dispatched (`status: "upcoming"`,
 * `botId: null`) whose start is at or before `dueBeforeISO`. Replaces
 * `listUndispatchedCalendarMeetings`, which retried anything `scheduled` with
 * a null bot id regardless of start time — a correctness bug once meetings
 * are imported up to 7 days ahead (it would have dispatched bots instantly to
 * far-future meetings). The global due-sweep is now the ONLY path that
 * promotes an `upcoming` row; callers pass `now + DISPATCH_LEAD_MS` (see
 * `lib/auto-join.ts`) so "due" matches `dispatchTiming`'s window.
 */
export async function listDueUpcomingMeetings(dueBeforeISO: string): Promise<Meeting[]> {
  const db = getDb();
  if (!db) {
    const dueMs = Date.parse(dueBeforeISO);
    return [...mem.values()].filter(
      (m) =>
        m.source === "calendar" &&
        !m.botId &&
        m.status === "upcoming" &&
        Date.parse(m.startedAt) <= dueMs
    );
  }
  const rows = await db<{ data: Meeting }[]>`
    select data from meetings
     where calendar_event_id is not null
       and bot_id is null
       and status = 'upcoming'
       and started_at <= ${dueBeforeISO}
     order by started_at asc`;
  return rows.map((r) => parseMeeting(r.data));
}

/** Sentinel written into `bot_id` while a dispatch claim is held (pre-createBot). */
function dispatchSentinel(id: string): string {
  return `pending:${id}`;
}

/**
 * Atomically claim a meeting for dispatch. The cron sweep and an on-demand
 * `/api/calendar/sync-now` can race to `createBot` the same due row (the
 * in-process `running` flag only covers cron-vs-cron); this makes the winner
 * explicit: ONE conditional UPDATE flips `bot_id` from null to a
 * `pending:<id>` sentinel, guarded by `status = 'upcoming' AND bot_id IS
 * NULL`. Exactly one racer sees `changes === 1`. A claimed row naturally
 * drops out of `listDueUpcomingMeetings` (its `bot_id is null` filter) and
 * out of `shouldDispatch` (`botId !== null`), so nothing else can dispatch it
 * while the claim is held. On createBot success the caller upserts the full
 * row with the real botId + `status: "scheduled"`; on failure it calls
 * `releaseDispatchClaim` so the row is retried next tick within grace.
 */
/** A notetaker is on its way into, or inside, the call. */
const LIVE_STATUSES: Meeting["status"][] = ["scheduled", "joining", "waiting_admission", "in_call", "recording"];

export async function claimUpcomingDispatch(id: string): Promise<boolean> {
  const db = getDb();
  const sentinel = dispatchSentinel(id);
  if (!db) {
    const m = mem.get(id);
    if (!m || m.status !== "upcoming" || m.botId !== null) return false;
    const busy = [...mem.values()].some(
      (o) => o.id !== m.id && o.orgId === m.orgId && o.meetingUrl === m.meetingUrl && LIVE_STATUSES.includes(o.status),
    );
    if (busy) return false;
    m.botId = sentinel;
    return true;
  }
  // Promoted column + JSON doc updated in ONE statement (the markInCall
  // precedent) so the two can never disagree. Refused while another row of the
  // org has a notetaker on the same link: two colleagues' copies of one call can
  // disagree on its start (a moved instance, a row frozen once its bot joined),
  // which puts them in different join slots, and the second copy used to send a
  // second notetaker into a call that already had one. The row
  // stays upcoming and is tried again next tick, so a later call on the same
  // link still gets its notetaker once the earlier one has left.
  const res = await db`
    update meetings
       set bot_id = ${sentinel},
           data = data || jsonb_build_object('botId', ${sentinel}::text)
     where id = ${id}
       and status = 'upcoming'
       and bot_id is null
       and not exists (
         select 1 from meetings o
          where o.id <> meetings.id
            and o.org_id is not distinct from meetings.org_id
            and o.data->>'meetingUrl' = meetings.data->>'meetingUrl'
            and o.status in ${db(LIVE_STATUSES)}
       )`;
  return res.count === 1;
}

/** Revert a dispatch claim after a failed `createBot` — the row goes back to
 *  `bot_id: null` so the next tick retries it (only if our sentinel still holds). */
export async function releaseDispatchClaim(
  id: string,
  reason?: Meeting["dispatchError"],
): Promise<void> {
  const db = getDb();
  const sentinel = dispatchSentinel(id);
  if (!db) {
    const m = mem.get(id);
    if (m && m.botId === sentinel) {
      m.botId = null;
      if (reason) m.dispatchError = reason;
      else delete m.dispatchError;
    }
    return;
  }
  if (reason) {
    await db`
      update meetings
         set bot_id = null,
             data = data || jsonb_build_object('botId', null, 'dispatchError', ${reason}::text)
       where id = ${id}
         and bot_id = ${sentinel}`;
    return;
  }
  await db`
    update meetings
       set bot_id = null,
           data = (data - 'dispatchError') || jsonb_build_object('botId', null)
     where id = ${id}
       and bot_id = ${sentinel}`;
}

/**
 * Crash-recovery reap for dispatch claims. A process that dies between
 * `claimUpcomingDispatch` and its follow-up write leaves a row with
 * `status: 'upcoming'` + a `pending:` sentinel bot_id — invisible to
 * `listDueUpcomingMeetings` (bot_id not null) and to `markStuckMeetingsFailed`
 * (not an active status), i.e. wedged forever. Called once per cron tick with
 * `now - DISPATCH_GRACE_MS`: any pending-claim row whose start is already past
 * grace is flipped to `failed: "missed join window"` (a bot MAY have been
 * created just before the crash, but with no botId recorded there is nothing
 * to reconcile against — the miss label is the honest outcome). YAGNI
 * ceiling: a claim timestamp column would let us reap a crashed claim before
 * its meeting's grace expires; not worth a schema change for a
 * process-crash-in-a-2s-window edge case. Returns the number reaped.
 */
export async function reapStaleDispatchClaims(graceCutoffISO: string): Promise<number> {
  const db = getDb();
  if (!db) {
    const cutoffMs = Date.parse(graceCutoffISO);
    let n = 0;
    for (const m of mem.values()) {
      if (
        m.status === "upcoming" &&
        typeof m.botId === "string" &&
        m.botId.startsWith("pending:") &&
        Date.parse(m.startedAt) < cutoffMs
      ) {
        m.status = "failed";
        m.failureReason = "missed join window";
        m.failureCode = "missed_join_window";
        m.botId = null;
        n++;
      }
    }
    return n;
  }
  // TEXT comparison against a Z bound — sound because started_at is
  // Z-normalized at ingestion (lib/calendar.ts toUtcIso).
  const res = await db`
    update meetings
       set status = 'failed',
           bot_id = null,
           failure_code = 'missed_join_window',
           data = data || jsonb_build_object(
             'status', 'failed',
             'failureReason', 'missed join window',
             'failureCode', 'missed_join_window',
             'botId', null)
     where status = 'upcoming'
       and bot_id like 'pending:%'
       and started_at < ${graceCutoffISO}`;
  return res.count;
}

// ---- App-level secrets (encrypted at rest) ----------------------------------
// Cold-path key/value store for server-side credentials that must survive
// restarts. Same AES-256-GCM + key_version scheme as calendar_connections. No
// in-memory fallback: with no DB the caller keeps its own process-local state.
//
// Settings-backed config is read from synchronous call sites (`config()`,
// `activeAiProvider`), and a Postgres read cannot be synchronous. So the table
// — a handful of rows — is held in memory: loaded by `loadAppSecrets` at boot
// (instrumentation.ts, before anything reads config), and kept current by
// `setAppSecret` / `deleteAppSecret`, the only writers. On globalThis for the
// same reason as the pool: every bundle must see the one copy. The values stay
// encrypted in the cache; decryption happens per read, as before.

/** Load every app secret into the process cache. Call before any sync read. */
export async function loadAppSecrets(): Promise<void> {
  const db = getDb();
  if (!db) return;
  const rows = await db<{ key: string; value: string; key_version: number | null }[]>`
    select key, value, key_version from app_secrets`;
  globalForDb.__arcticSecrets = new Map(rows.map((r) => [r.key, { value: r.value, keyVersion: r.key_version }]));
}

export async function getAppSecret(key: string): Promise<string | null> {
  const db = getDb();
  if (!db) return null;
  const [row] = await db<{ value: string; key_version: number | null }[]>`
    select value, key_version from app_secrets where key = ${key}`;
  if (!row) return null;
  return decryptSecret(row.value, row.key_version ?? undefined);
}

/**
 * Read a secret synchronously, from the cache `loadAppSecrets` filled.
 *
 * Returns null when there is no row, and also when the row cannot be decrypted
 * — a key rotated without CALENDAR_TOKEN_KEY_PREVIOUS leaves rows no key can
 * open, and a config read must degrade to the env fallback rather than throw
 * on a page render. Before the cache is loaded it reads as empty, i.e. env
 * only — which is why instrumentation.ts loads it before validating config.
 */
export function getAppSecretSync(key: string): string | null {
  if (!getDb()) return null;
  const row = globalForDb.__arcticSecrets?.get(key);
  if (!row) return null;
  try {
    return decryptSecret(row.value, row.keyVersion ?? undefined);
  } catch {
    return null;
  }
}

export async function deleteAppSecret(key: string): Promise<void> {
  const db = getDb();
  if (!db) return;
  await db`delete from app_secrets where key = ${key}`;
  globalForDb.__arcticSecrets?.delete(key);
}

export async function setAppSecret(key: string, value: string): Promise<void> {
  const db = getDb();
  if (!db) return;
  const sealed = encryptSecret(value);
  await db`
    insert into app_secrets (key, value, key_version, updated_at)
    values (${key}, ${sealed}, ${CURRENT_KEY_VERSION}, arctic_now())
    on conflict (key) do update set
      value       = excluded.value,
      key_version = excluded.key_version,
      updated_at  = excluded.updated_at`;
  (globalForDb.__arcticSecrets ??= new Map()).set(key, { value: sealed, keyVersion: CURRENT_KEY_VERSION });
}

// ---- Recording import (lib/import/) ----

/** A person's Google Drive grant for the recording import, tokens DECRYPTED for app use. */
export interface DriveConnection {
  userId: string;
  orgId: string;
  googleEmail: string;
  refreshToken: string;
  accessToken: string | null;
  tokenExpiry: string | null;
  needsReconnectAt?: string | null;
  grantedScopes: string[];
}

const globalForDrive = globalThis as unknown as { __arcticDriveConnections?: Map<string, DriveConnection> };
const driveMem: Map<string, DriveConnection> =
  globalForDrive.__arcticDriveConnections ?? (globalForDrive.__arcticDriveConnections = new Map());

interface DriveRow {
  user_id: string;
  org_id: string;
  google_email: string;
  refresh_token: string;
  access_token: string | null;
  token_expiry: string | null;
  key_version: number | null;
  granted_scopes: string | null;
  needs_reconnect_at: string | null;
}

function decryptDriveRow(r: DriveRow): DriveConnection {
  const kv = r.key_version ?? undefined;
  return {
    userId: r.user_id,
    orgId: r.org_id,
    googleEmail: r.google_email,
    refreshToken: decryptSecret(r.refresh_token, kv),
    accessToken: r.access_token ? decryptSecret(r.access_token, kv) : null,
    tokenExpiry: r.token_expiry ? new Date(r.token_expiry).toISOString() : null,
    needsReconnectAt: r.needs_reconnect_at ? new Date(r.needs_reconnect_at).toISOString() : null,
    grantedScopes: parseGrantedScopes(r.granted_scopes),
  };
}

export async function getDriveConnection(userId: string): Promise<DriveConnection | null> {
  const db = getDb();
  if (!db) return driveMem.get(userId) ?? null;
  const [row] = await db<DriveRow[]>`
    select user_id, org_id, google_email, refresh_token, access_token, token_expiry, key_version,
           granted_scopes, needs_reconnect_at
      from drive_connections where user_id = ${userId} limit 1`;
  return row ? decryptDriveRow(row) : null;
}

/** Create or replace the grant (tokens encrypted at rest). A new consent always clears `needs_reconnect_at`. */
export async function upsertDriveConnection(conn: DriveConnection): Promise<void> {
  const db = getDb();
  if (!db) {
    driveMem.set(conn.userId, { ...conn, needsReconnectAt: null });
    return;
  }
  const refresh = encryptSecret(conn.refreshToken);
  const access = conn.accessToken ? encryptSecret(conn.accessToken) : null;
  await db`
    insert into drive_connections
      (user_id, org_id, google_email, refresh_token, access_token, token_expiry, key_version, granted_scopes, updated_at)
    values (${conn.userId}, ${conn.orgId}, ${conn.googleEmail}, ${refresh}, ${access}, ${conn.tokenExpiry},
            ${CURRENT_KEY_VERSION}, ${JSON.stringify(conn.grantedScopes)}, arctic_now())
    on conflict (user_id) do update
      set org_id             = excluded.org_id,
          google_email       = excluded.google_email,
          refresh_token      = excluded.refresh_token,
          access_token       = excluded.access_token,
          token_expiry       = excluded.token_expiry,
          key_version        = excluded.key_version,
          granted_scopes     = excluded.granted_scopes,
          needs_reconnect_at = null,
          updated_at         = arctic_now()`;
}

/** Cache a refreshed access token. Google does not rotate, so the refresh token stays unless one is given. */
export async function updateDriveAccessToken(
  userId: string,
  accessToken: string,
  tokenExpiry: string,
  refreshToken?: string,
): Promise<void> {
  const db = getDb();
  if (!db) {
    const c = driveMem.get(userId);
    if (c) driveMem.set(userId, { ...c, accessToken, tokenExpiry, refreshToken: refreshToken ?? c.refreshToken, needsReconnectAt: null });
    return;
  }
  if (refreshToken) {
    await db`
      update drive_connections
         set access_token = ${encryptSecret(accessToken)}, token_expiry = ${tokenExpiry},
             refresh_token = ${encryptSecret(refreshToken)}, needs_reconnect_at = null, updated_at = arctic_now()
       where user_id = ${userId}`;
    return;
  }
  await db`
    update drive_connections
       set access_token = ${encryptSecret(accessToken)}, token_expiry = ${tokenExpiry},
           needs_reconnect_at = null, updated_at = arctic_now()
     where user_id = ${userId}`;
}

/** The provider refused the refresh token for good. Keeps the first timestamp. */
export async function markDriveNeedsReconnect(userId: string): Promise<void> {
  const db = getDb();
  if (!db) {
    const c = driveMem.get(userId);
    if (c) driveMem.set(userId, { ...c, needsReconnectAt: c.needsReconnectAt ?? new Date().toISOString() });
    return;
  }
  await db`
    update drive_connections
       set needs_reconnect_at = coalesce(needs_reconnect_at, arctic_now()), updated_at = arctic_now()
     where user_id = ${userId}`;
}

export async function deleteDriveConnection(userId: string): Promise<void> {
  const db = getDb();
  if (!db) {
    driveMem.delete(userId);
    return;
  }
  await db`delete from drive_connections where user_id = ${userId}`;
}

/** This person's imports requested since `sinceIso`, newest first. Transcripts are not loaded. */
export async function listImportsForUser(userId: string, orgId: string, sinceIso: string, limit = 200): Promise<Meeting[]> {
  const db = getDb();
  if (!db) {
    return [...mem.values()]
      .filter((m) => m.createdBy === userId && m.orgId === orgId && m.import && m.import.requestedAt >= sinceIso)
      .sort((a, b) => (a.import!.requestedAt < b.import!.requestedAt ? 1 : -1))
      .slice(0, limit);
  }
  const rows = await db<{ data: Meeting }[]>`
    select data from meetings
     where created_by = ${userId} and org_id = ${orgId} and data ? 'import'
       and data->'import'->>'requestedAt' >= ${sinceIso}
     order by data->'import'->>'requestedAt' desc
     limit ${limit}`;
  return rows.map((r) => parseMeeting(r.data));
}

const PENDING_IMPORT_STATES = ["queued", "fetching", "converting", "transcribing"];

/** Imports a previous process left on the queue: the boot-recovery scan (`uploading` is not here, it waits on a browser). */
export async function listPendingImportIds(): Promise<string[]> {
  const db = getDb();
  if (!db) return [];
  const rows = await db<{ id: string }[]>`
    select id from meetings
     where data->'import'->>'state' in ${db(PENDING_IMPORT_STATES)}`;
  return rows.map((r) => r.id);
}

/** Imports still waiting on the browser's chunks, with when they were last touched. */
export async function listUploadingImports(): Promise<{ id: string; updatedAt: string }[]> {
  const db = getDb();
  if (!db) return [];
  const rows = await db<{ id: string; updated_at: string | null }[]>`
    select id, data->'import'->>'updatedAt' as updated_at from meetings
     where data->'import'->>'state' = 'uploading'`;
  return rows.map((r) => ({ id: r.id, updatedAt: r.updated_at ?? "" }));
}

/** The import state of each id that is an import (the scratch sweep asks who is still alive). */
export async function importStatesByIds(ids: string[]): Promise<Map<string, { state: string; updatedAt: string }>> {
  const out = new Map<string, { state: string; updatedAt: string }>();
  if (ids.length === 0) return out;
  const db = getDb();
  if (!db) return out;
  const rows = await db<{ id: string; state: string | null; updated_at: string | null }[]>`
    select id, data->'import'->>'state' as state, data->'import'->>'updatedAt' as updated_at
      from meetings where id in ${db(ids)} and data ? 'import'`;
  for (const r of rows) if (r.state) out.set(r.id, { state: r.state, updatedAt: r.updated_at ?? "" });
  return out;
}

/** Which of these source keys this person imported already: source key to meeting id. One query. */
export async function existingImportsByKeys(createdBy: string, keys: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (keys.length === 0) return out;
  const db = getDb();
  if (!db) {
    for (const m of mem.values()) {
      const k = m.import?.sourceKey;
      if (m.createdBy === createdBy && k && keys.includes(k)) out.set(k, m.id);
    }
    return out;
  }
  const rows = await db<{ id: string; key: string }[]>`
    select id, data->'import'->>'sourceKey' as key from meetings
     where created_by = ${createdBy} and data->'import'->>'sourceKey' in ${db(keys)}`;
  for (const r of rows) out.set(r.key, r.id);
  return out;
}
