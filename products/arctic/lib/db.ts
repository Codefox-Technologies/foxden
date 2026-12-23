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
  TranscriptSegment,
} from "./types";
import {
  ACTIVE_STATUSES,
  AUTO_JOIN_RULES,
  AUTO_SHARE_RULES,
  CALENDAR_PROVIDERS,
  canViewMeeting,
  isActive,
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
import {
  contentIndexTerms,
  knownSealKeyIds,
  openContent,
  sealContent,
  SealedContentError,
  sealTargetKeyId,
} from "./sealed-content";
import {
  decodeListedRow,
  decodeMeetingRow,
  meetingTargetKeyId,
  openMeetingContent,
  sealMeetingContent,
  SEALED_FIELDS,
  splitContent,
  type SealedMeetingRow,
} from "./meeting-seal";
import { calendarJoinSlot } from "./join-slot";
import { KNOCK_GRACE_MS, KNOCKING_STATUSES } from "./knock-guard";
import { bareEventId, deletedJoinSlot, FINISHED, type DeletedCalRow } from "./sync-plan";

/**
 * A meeting is one JSON document (`data`) with a few promoted columns for indexes and webhook lookups.
 * Transcript segments have their own table, so appends are atomic and idempotent. Without DATABASE_URL an
 * in-memory Map is used.
 */

export type Sql = postgres.Sql;

/**
 * On globalThis: Next bundles route handlers and instrumentation separately, and a pool per bundle would walk
 * the server toward its connection limit. Keyed by URL so a test pointing at a fresh database gets a fresh
 * pool.
 */
const globalForDb = globalThis as unknown as {
  __arcticDb?: { url: string; sql: Sql };
  __arcticSecrets?: Map<string, { value: string; keyVersion: number | null }>;
};

function openDb(url: string): Sql {
  return postgres(url, {
    max: 10,
    // Every boot applies the schema again, and each `if not exists` is a NOTICE.
    onnotice: () => {},
    // A missing optional field binds as NULL, never as a driver error in the middle of a webhook.
    transform: { undefined: null },
    // int8 as a JS number: values here are far below 2^53.
    types: {
      bigint: { to: 20, from: [20], serialize: (x: number) => String(x), parse: (x: string) => Number(x) },
    },
  });
}

/**
 * Opened on first use, never at import: `next build` imports this module and must not connect. Null without a
 * database.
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

export async function closeDb(): Promise<void> {
  const held = globalForDb.__arcticDb;
  globalForDb.__arcticDb = undefined;
  globalForDb.__arcticSecrets = undefined;
  // A reclaim pass still running would fail on the closed pool.
  await vacuumRunning;
  if (held) await held.sql.end({ timeout: 5 });
}

/** Checks the env, not `getDb()`, so a probe never opens a connection. */
export function dbConfigured(): boolean {
  return !!process.env.DATABASE_URL?.trim();
}

export { isUniqueViolation } from "@codefox/shared/http/action";

/**
 * Idempotent, and one transaction under an advisory lock, so two processes booting at once cannot interleave
 * their DDL. Production goes through scripts/migrate.mjs.
 */
export async function applySchema(): Promise<void> {
  const db = getDb();
  if (!db) return;
  const core = readFileSync(join(process.cwd(), "lib", "schema.pg.sql"), "utf8");
  await db.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(${SCHEMA_LOCK})`;
    await tx.unsafe(core);
  });
}
/** scripts/migrate.mjs uses the same key. */
const SCHEMA_LOCK = 7_301_990_001;

/**
 * A plain VACUUM, so deleted rows cannot be read back through the database. It does not overwrite the bytes on
 * disk, and the write-ahead log keeps them until it recycles its segments. Best effort: logged, never thrown,
 * because the delete has already committed. Calls that land while one runs fold into one more pass.
 */
let vacuumRunning: Promise<void> | null = null;
let vacuumAgain = false;
export function reclaimDeleted(db: Sql): void {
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

// On globalThis so route bundles share it and it survives hot reloads. Single process only.

const globalForMem = globalThis as unknown as {
  __recallMem?: Map<string, Meeting>;
  __recallDeletedEvents?: Map<string, MemDeletedEvent>;
};
type MemDeletedEvent = DeletedCalRow & { orgId: string; deletedAt: string };
const mem: Map<string, Meeting> = globalForMem.__recallMem ?? (globalForMem.__recallMem = new Map());
/** Keyed by owner user id and bare event id, as the table's primary key is. */
const memDeletedEvents: Map<string, MemDeletedEvent> =
  globalForMem.__recallDeletedEvents ?? (globalForMem.__recallDeletedEvents = new Map());

/** `1` for an admin: the visibility predicate tests `${flag} = 1`. */
function adminFlag(role: Role): 0 | 1 {
  return role === "admin" ? 1 : 0;
}

/**
 * Who may read a meeting: in the viewer's org, and shared with the org, shared with admins and the viewer is
 * one, created by the viewer, named in the owner's shares, or, above `private` only, invited. At `private` an
 * invitation is not a grant. Every read uses this one fragment; `canViewMeeting` in `lib/types.ts` is the same
 * rule for the in-memory store, and `lib/suite-read.ts` must agree too.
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
      or (meetings.visibility <> 'private'
          and exists (select 1 from jsonb_array_elements(arctic_arr(meetings.data->'invitedAttendees')) je
                       where lower(je->>'email') = ${email}))
      or exists (select 1 from jsonb_array_elements_text(arctic_arr(meetings.data->'sharedWith')) se
                  where lower(se) = ${email}))`;
}

/** The detail fetch loads them. */
function stripHeavy(m: Meeting): Meeting {
  // undefined, not []: in the in-memory store the object may carry the full chat.
  return { ...m, transcript: [], enhancedNotes: null, chatMessages: undefined };
}

/** The doc, and the sealed content of a private meeting. */
type MeetingRow = SealedMeetingRow;

const rowToMeeting = decodeMeetingRow;

/**
 * From a row that selected `id, data->>'title', sealed, sealed_key_id`. The clear title wins, because it is
 * the later write; else a private meeting's sealed one.
 */
export function openTitle(row: {
  id: string;
  title: string | null;
  sealed: string | null;
  sealed_key_id: string | null;
}): string | null {
  if (row.title != null) return row.title;
  if (row.sealed == null) return null;
  const content = openMeetingContent(row.id, row.sealed, row.sealed_key_id ?? "");
  return typeof content.title === "string" ? content.title : null;
}

/**
 * A private meeting's summary and notes are sealed, so its row keeps a clear marker that they exist
 * (PRESENCE_KEY in lib/meeting-seal.ts, spelled out here and pinned by a test); this asks both. `col` is the
 * doc column, qualified if needed.
 */
export function hasSummarySql(db: Sql, col: string = "data") {
  const d = db(col);
  return db`(jsonb_typeof(${d}->'summary') = 'object' or ${d}->'sealedHas'->>'summary' = 'true')`;
}
export function hasNotesSql(db: Sql, col: string = "data") {
  const d = db(col);
  return db`(coalesce(${d}->>'enhancedNotes', '') <> '' or ${d}->'sealedHas'->>'enhancedNotes' = 'true')`;
}

/**
 * Only what the viewer may see: a private meeting never leaks to another member, not even an admin.
 * Transcripts and enhanced notes are left out, because this is polled every few seconds.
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
  // Stripped in SQL: an old meeting can still carry its whole transcript in `data`, and this runs on every list
  // poll.
  const rows = await db<MeetingRow[]>`
    select data - 'transcript' - 'enhancedNotes' as data, sealed, sealed_key_id from meetings
     where ${visibleTo(db, orgId, viewerUserId, viewerEmail, viewerRole)}
     order by started_at desc`;
  return rows.map((r) => stripHeavy(decodeListedRow(r)));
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
  const [row] = await db<MeetingRow[]>`
    select data, sealed, sealed_key_id from meetings
     where id = ${id} and ${visibleTo(db, orgId, viewerUserId, viewerEmail, viewerRole)}
     limit 1`;
  const m = row ? rowToMeeting(row) : null;
  if (!m) return null;
  return withChatMessages(
    withSegments(m, (await loadSegments([m.id])).get(m.id)),
    (await loadChatMessages([m.id])).get(m.id)
  );
}

/**
 * No visibility rule: for server-internal workers only, never through a request handler. User-facing reads go
 * through `getMeeting`.
 */
export async function getMeetingById(id: string): Promise<Meeting | null> {
  const db = getDb();
  if (!db) {
    const m = mem.get(id);
    return m ? normalizeRecordings(m) : null;
  }
  const [row] = await db<MeetingRow[]>`select data, sealed, sealed_key_id from meetings where id = ${id} limit 1`;
  const m = row ? rowToMeeting(row) : null;
  if (!m) return null;
  return withChatMessages(
    withSegments(m, (await loadSegments([m.id])).get(m.id)),
    (await loadChatMessages([m.id])).get(m.id)
  );
}

/** Queued or running when a restart lost the in-process queue. */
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
 * Ended in the last day with their end claimed, but no notes and none being written: the process that claimed
 * them went down first.
 */
export async function listMeetingsWithoutTheirEnd(sinceIso: string): Promise<string[]> {
  const db = getDb();
  if (!db) return [];
  const rows = await db<{ id: string }[]>`
    select id from meetings
     where status = 'done' and bot_id is not null and started_at > ${sinceIso}
       and (finished_bot_id = bot_id or data->>'endedUnreported' = 'true')
       and data->'enhancement' is null and data->'retranscribe' is null and ${hasNotesSql(db)} is not true`;
  return rows.map((r) => r.id);
}

export async function getMeetingByBotId(botId: string): Promise<Meeting | null> {
  const db = getDb();
  if (!db) {
    for (const m of mem.values()) if (m.botId === botId) return normalizeRecordings(m);
    return null;
  }
  const [row] = await db<MeetingRow[]>`select data, sealed, sealed_key_id from meetings where bot_id = ${botId} limit 1`;
  const m = row ? rowToMeeting(row) : null;
  if (!m) return null;
  return withChatMessages(
    withSegments(m, (await loadSegments([m.id])).get(m.id)),
    (await loadChatMessages([m.id])).get(m.id)
  );
}

/**
 * No JSON parse and no segment load, so a webhook can publish cheaply. Null when no meeting carries this
 * botId.
 */
export async function getMeetingRefByBotId(
  botId: string,
): Promise<{ id: string; orgId: string } | null> {
  const db = getDb();
  if (!db) {
    for (const m of mem.values()) {
      // A meeting with a bot always has an org; without one there is nowhere to publish.
      if (m.botId === botId) return m.orgId ? { id: m.id, orgId: m.orgId } : null;
    }
    return null;
  }
  const [row] = await db<{ id: string; org_id: string }[]>`
    select id, org_id from meetings where bot_id = ${botId} limit 1`;
  return row ? { id: row.id, orgId: row.org_id } : null;
}

/**
 * The `getMeeting` rule from promoted columns only. The transcript endpoint must authorize the viewer without
 * loading the transcript. False for an unknown id.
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
  // Never selects `data`: no JSON parse, no segment load.
  const rows = await db`
    select 1 from meetings
     where id = ${id} and ${visibleTo(db, orgId, viewerUserId, viewerEmail, viewerRole)}
     limit 1`;
  return rows.length > 0;
}

export async function upsertMeeting(m: Meeting): Promise<Meeting> {
  const db = getDb();
  if (!db) {
    mem.set(m.id, m);
    return m;
  }
  // Only calendar rows hold a slot; the unique index gives one bot per (org, link, start bucket). A racing
  // insert for the same slot raises a unique violation, which the calendar path reads as "already claimed"
  // (lib/sync.ts). A cancelled row holds none: the call may be on again.
  const joinSlot =
    m.calendarEventId && m.orgId && m.status !== "cancelled" ? calendarJoinSlot(m.orgId, m.meetingUrl, m.startedAt) : null;
  // Written in the same statement as the doc's own `failureCode`, so the two can never disagree.
  const failureCode = m.status === "failed" ? m.failureCode ?? null : null;
    // The transcript is never written into the doc: `transcript_segments` is its only source. Reads return a
    // hydrated meeting, so any read-modify-write would put the whole transcript back into `data` and make every
    // list poll parse it. An empty array keeps `data` a valid `Meeting`; chatMessages is optional, so it is left
    // out.
  const doc = { ...m, transcript: [], chatMessages: undefined } as Meeting;
  // A private meeting's content is sealed (lib/meeting-seal.ts). One statement writes the doc and the sealed
  // columns, so visibility and content can never disagree, in either direction of a change.
  const priv = (m.visibility ?? "org") === "private";
  let stored: Meeting | Record<string, unknown> = doc;
  let sealed: string | null = null;
  let sealedKeyId: string | null = null;
  let terms: string[] | null = null;
  if (priv) {
    const { rest, content } = splitContent(doc);
    const box = sealMeetingContent(m.id, content);
    stored = rest;
    sealed = box.sealed;
    sealedKeyId = box.keyId;
    terms = box.terms;
  }
  const data = db.json(stored as unknown as postgres.JSONValue);
  // Refuses to replace a sealed row whose key is not configured: its content would be gone for good. The `where`
  // skips the update, and the empty answer is the refusal. `had_clear`: the previous version held this content
  // in the clear, so its dead row needs a vacuum.
  const written = await db.begin(async (tx) => {
    const rows = await tx<{ had_clear: boolean | null; prev_visibility: string | null }[]>`
    with prev as (
      select jsonb_exists_any(data, ${[...SEALED_FIELDS]}::text[]) as clear, visibility as prev_visibility
        from meetings where id = ${m.id})
    insert into meetings (id, bot_id, status, started_at, org_id, created_by, visibility, calendar_event_id, join_slot, failure_code, data, sealed, sealed_key_id, bi_terms)
    values (${m.id}, ${m.botId ?? null}, ${m.status}, ${m.startedAt}, ${m.orgId ?? null}, ${m.createdBy ?? null},
            ${m.visibility ?? "org"}, ${m.calendarEventId ?? null}, ${joinSlot}, ${failureCode}, ${data},
            ${sealed}, ${sealedKeyId}, ${terms}::text[])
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
          data              = excluded.data,
          sealed            = excluded.sealed,
          sealed_key_id     = excluded.sealed_key_id,
          bi_terms          = excluded.bi_terms
      where meetings.sealed is null or meetings.sealed_key_id = any(${knownSealKeyIds("meeting")}::text[])
    returning (select clear from prev) as had_clear, (select prev_visibility from prev) as prev_visibility`;
    // In the same transaction, a meeting that becomes private loses its live share link (its owner may make a new
    // one) and what the org glossary learned from it.
    const becamePrivate = rows.length > 0 && priv && rows[0].prev_visibility != null && rows[0].prev_visibility !== "private";
    if (becamePrivate) {
      await tx`delete from meeting_share_links where meeting_id = ${m.id}`;
      await purgePrivateGlossary(tx, m.id);
    }
    return rows;
  });
  if (written.length === 0) {
    throw new SealedContentError(
      `meeting ${m.id} is sealed with a key that is not configured, so it was not overwritten: ` +
        `CALENDAR_TOKEN_KEY/AUTH_SECRET changed without CALENDAR_TOKEN_KEY_PREVIOUS set to the old value`,
    );
  }
  if (priv && written[0].had_clear) reclaimDeleted(db);
  return m;
}

/**
 * Takes private meetings out of what the org glossary learned: sightings, scan ledger rows, and pending `new`
 * suggestions whose only evidence was such a meeting. Accepted terms and decided suggestions stay: a dismissal
 * is what stops a re-proposal. Without `meetingId`, every private meeting. Run it inside the caller's
 * transaction when there is one.
 */
export async function purgePrivateGlossary(handle: Sql | postgres.TransactionSql, meetingId?: string): Promise<void> {
  const tx = handle as Sql;
  const only = meetingId ?? null;
  await tx`
    with priv as (
      select id from meetings where visibility = 'private' and (${only}::text is null or id = ${only}))
    delete from org_glossary_suggestions s
     where s.status = 'pending' and s.kind = 'new'
       and exists (select 1 from org_glossary_sightings g
                    where g.org_id = s.org_id and g.term_key = lower(s.term)
                      and g.meeting_id in (select id from priv))
       and not exists (select 1 from org_glossary_sightings g
                        where g.org_id = s.org_id and g.term_key = lower(s.term)
                          and g.meeting_id not in (select id from priv))`;
  await tx`
    delete from org_glossary_sightings
     where meeting_id in (select id from meetings where visibility = 'private' and (${only}::text is null or id = ${only}))`;
  await tx`
    delete from glossary_scans
     where meeting_id in (select id from meetings where visibility = 'private' and (${only}::text is null or id = ${only}))`;
}

/** Null when there is no such meeting. */
export async function getMeetingVisibility(id: string): Promise<string | null> {
  const db = getDb();
  if (!db) return mem.get(id)?.visibility ?? (mem.has(id) ? "org" : null);
  const [row] = await db<{ visibility: string }[]>`select visibility from meetings where id = ${id}`;
  return row?.visibility ?? null;
}

/**
 * Past the sync's 90-day look-behind plus its 7-day look-ahead, so the event has left the fetched window
 * before its tombstone goes.
 */
const DELETED_EVENT_KEEP_MS = 120 * 24 * 60 * 60_000;

/**
 * A calendar meeting leaves a tombstone in the same transaction, or the next sync would import the event
 * again. One per owner and event: a later delete replaces it, except that a finished row never replaces a "no
 * bot for this" (deleted before it finished), which holds wherever the event moves.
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
    // It stops counting toward the glossary's "said in".
    if (gone) {
      await tx`delete from org_glossary_sightings where meeting_id = ${id}`;
      await tx`delete from glossary_scans where meeting_id = ${id}`;
    }
  });
  reclaimDeleted(db);
}

/**
 * For good. Returns how many rows went. Scoped by meeting id, so another meeting's segment can never be
 * reached.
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
  // A tombstone per line, so a late redelivery cannot bring it back. The line's span is kept too:
  // re-transcribing the recording would bring the same words back under a new id.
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
 * One transaction under the lock the live appends take, so a reader never sees a gap. New rows take fresh
 * `seq` values, which the live listeners consume. Returns how many rows hold the transcript, or 0 when the
 * meeting is gone.
 * Before deleting anything it reads every redaction's span and drops any new segment that overlaps one: the
 * same audio would bring a removed line back under a new id. The tombstones stay.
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
    // Held to commit, as in appendTranscriptSegment: a live append waits and lands after the swap.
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

/** Queued or running when a restart lost the queue. `failed` is final: the live transcript is intact. */
export async function listPendingRetranscribeIds(): Promise<string[]> {
  const db = getDb();
  if (!db) return [];
  const rows = await db<{ id: string }[]>`
    select id from meetings
     where data->'retranscribe'->>'state' in ('queued', 'running')`;
  return rows.map((r) => r.id);
}

/** `before` is ISO. Their call audio is still listed. */
export async function listKeptAudioIds(before: string): Promise<string[]> {
  const db = getDb();
  if (!db) return [];
  const rows = await db<{ id: string }[]>`
    select id from meetings
     where data->'retranscribe'->>'state' = 'done'
       and data->'retranscribe'->>'updatedAt' < ${before}
       and jsonb_array_length(arctic_arr(data->'fullAudio')) > 0`;
  return rows.map((r) => r.id);
}

/** For the orphan-recording sweep. Null with no database: "none" would read every video as an orphan. */
export async function listMeetingBotRefs(): Promise<{
  botIds: Set<string>;
  recordingIds: Set<string>;
  origins: string[];
} | null> {
  const db = getDb();
  if (!db) return null;
  const rows = await db<{ bot_id: string; origin: string | null }[]>`
    select bot_id, data->>'botOrigin' as origin from meetings where bot_id is not null`;
  // A rejoined meeting's earlier bot appears only here, not in `bot_id`; for old recordings the recording id is
  // the only link left, so the sweep protects by that too. The full-call audio is swept with the videos.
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

/** For a caller that just rewrote a meeting's notes to drop text. */
export function scrubDeletedContent(): void {
  const db = getDb();
  if (db) reclaimDeleted(db);
}

/** Null when no meeting carries this bot id. */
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
 * One insert with `on conflict do nothing`, so concurrent webhooks cannot overwrite each other and a
 * redelivered segment changes nothing. True when the line was new.
 */
export async function appendTranscriptSegment(botId: string, seg: TranscriptSegment): Promise<boolean> {
  const db = getDb();
  if (!db) {
    for (const m of mem.values()) {
      if (m.botId === botId) {
        if (m.transcript.some((s) => s.id === seg.id)) return false;
        m.transcript = [...m.transcript, seg];
        return true;
      }
    }
    return false;
  }
  // The sealed text is bound to the meeting id, so that is read first; the insert checks bot_id again, so a bot
  // moved off the meeting in between inserts nothing.
  const [ref] = await db<{ id: string }[]>`select id from meetings where bot_id = ${botId} limit 1`;
  if (!ref) return false;
  const sealed = sealTranscriptText(seg.text, { meetingId: ref.id, segId: seg.id });
  const terms = indexTerms(seg.text, sealed.keyId);
  return db.begin(async (tx) => {
    // Makes `seq` order the commit order within a meeting: without it a live client polling `seq > cursor` could
    // step over a row for good. Held to commit; other meetings do not wait.
    await tx`select pg_advisory_xact_lock(hashtext(${ref.id}))`;
    const inserted = await tx`
      insert into transcript_segments (meeting_id, seg_id, t, t_end, speaker, speaker_id, text, key_id, bi_terms, source)
      select id, ${seg.id}, ${seg.t}, ${seg.tEnd ?? null}, ${seg.speaker ?? null}, ${seg.speakerId ?? null},
             ${sealed.text}, ${sealed.keyId}, ${terms}::text[], ${seg.source ?? null}
        from meetings
       where bot_id = ${botId} and id = ${ref.id}
         and not exists (select 1 from transcript_redactions r
                          where r.meeting_id = meetings.id and r.seg_id = ${seg.id})
      on conflict (meeting_id, seg_id) do nothing`;
    return inserted.count > 0;
  });
}

function indexTerms(plain: string, keyId: string): string[] {
  return transcriptIndexTerms(plain, keyId).split(" ").filter(Boolean);
}

/**
 * Takes plaintext rows (key_id NULL, or 'plain' once a key is configured), rows under
 * CALENDAR_TOKEN_KEY_PREVIOUS, and rows missing from the blind index. A row no key can open is left as it is
 * and counted, so a wrong key never destroys anything. `more`: call again.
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
  // Unreadable rows stay behind the cursor, so the next batch moves on; the next pass starts from 0 and tries
  // them again.
  const more = rows.length === limit;
  sealCursor = more ? rows[rows.length - 1].seq : 0;
  // The UPDATE leaves the old plaintext version behind until VACUUM. Tracked across batches: a pass can end on a
  // batch that sealed nothing.
  if (sealed) sealedSinceScrub = true;
  if (!more && sealedSinceScrub) {
    reclaimDeleted(db);
    sealedSinceScrub = false;
  }
  return { sealed, unreadable, more };
}
let sealCursor = 0;
let sealedSinceScrub = false;

/** Plaintext rows pass through; a sealed one that cannot be opened throws SealedContentError. */
function openChatText(r: { meeting_id: string; msg_id: string; text: string; key_id: string | null }): string {
  if (r.key_id == null) return r.text;
  return openContent("chat", r.text, r.key_id, [r.meeting_id, r.msg_id]);
}

/**
 * As `sealTranscriptBatch`, and it clears the retired plaintext `search_tsv`. A row is written only if it is
 * still what was read, so a concurrent writer is never overwritten; one no key can open is left and counted.
 */
export async function sealChatBatch(limit = 500): Promise<{ sealed: number; unreadable: number; more: boolean }> {
  const db = getDb();
  if (!db) return { sealed: 0, unreadable: 0, more: false };
  const target = sealTargetKeyId("chat");
  const rows = await db<{ meeting_id: string; msg_id: string; text: string; key_id: string | null }[]>`
    select meeting_id, msg_id, text, key_id
      from meeting_chat_messages
     where (key_id is null or key_id <> ${target} or bi_terms is null or search_tsv is not null)
       and (meeting_id, msg_id) > (${chatCursor.meetingId}, ${chatCursor.msgId})
     order by meeting_id, msg_id limit ${limit}`;
  let sealed = 0;
  let unreadable = 0;
  await db.begin(async (tx) => {
    for (const r of rows) {
      let plain: string;
      try {
        plain = openChatText(r);
      } catch (err) {
        if (!(err instanceof SealedContentError)) throw err;
        unreadable++;
        continue;
      }
      const next = r.key_id === target ? { text: r.text, keyId: target } : sealContent("chat", plain, [r.meeting_id, r.msg_id]);
      const done = await tx`
        update meeting_chat_messages
           set text = ${next.text}, key_id = ${next.keyId},
               bi_terms = ${contentIndexTerms("chat", plain, next.keyId)}::text[], search_tsv = null
         where meeting_id = ${r.meeting_id} and msg_id = ${r.msg_id}
           and text = ${r.text} and key_id is not distinct from ${r.key_id}`;
      sealed += done.count;
    }
  });
  const more = rows.length === limit;
  chatCursor = more ? { meetingId: rows[rows.length - 1].meeting_id, msgId: rows[rows.length - 1].msg_id } : { meetingId: "", msgId: "" };
  if (sealed) chatSealedSinceScrub = true;
  if (!more && chatSealedSinceScrub) {
    reclaimDeleted(db);
    chatSealedSinceScrub = false;
  }
  return { sealed, unreadable, more };
}
let chatCursor = { meetingId: "", msgId: "" };
let chatSealedSinceScrub = false;

/**
 * Three kinds of row move: private with plaintext content (sealed, indexed, removed from `data`; the clear
 * `data` wins over an older blob); private and sealed under another key or missing its terms (sealed again);
 * not private with stale sealed columns (content folded back, columns cleared).
 * A row is written only if it is still exactly what was read, so an edit in between is never overwritten. A
 * pass that sealed anything ends with a VACUUM. A row no key can open is left and counted.
 */
export async function sealMeetingBatch(limit = 200): Promise<{ sealed: number; unreadable: number; more: boolean }> {
  const db = getDb();
  if (!db) return { sealed: 0, unreadable: 0, more: false };
  const target = meetingTargetKeyId();
  const rows = await db<(MeetingRow & { id: string; visibility: string })[]>`
    select id, visibility, data, sealed, sealed_key_id from meetings
     where id > ${meetingCursor}
       and ((visibility = 'private'
             and (sealed is null or sealed_key_id <> ${target} or bi_terms is null
                  or jsonb_exists_any(data, ${[...SEALED_FIELDS]}::text[])))
         or (visibility <> 'private' and sealed is not null))
     order by id limit ${limit}`;
  let sealed = 0;
  let unreadable = 0;
  for (const r of rows) {
    let meeting: Meeting;
    try {
      meeting = rowToMeeting(r);
    } catch (err) {
      if (!(err instanceof SealedContentError)) throw err;
      unreadable++;
      continue;
    }
    let cols: { data: Record<string, unknown>; sealed: string | null; keyId: string | null; terms: string[] | null };
    if (r.visibility === "private") {
      const { rest, content } = splitContent({ ...meeting, transcript: [], chatMessages: undefined });
      const box = sealMeetingContent(r.id, content);
      cols = { data: rest, sealed: box.sealed, keyId: box.keyId, terms: box.terms };
    } else {
      cols = { data: { ...meeting, transcript: [], chatMessages: undefined } as unknown as Record<string, unknown>, sealed: null, keyId: null, terms: null };
    }
    // The doc by value, the blob and the visibility by value.
    const done = await db`
      update meetings
         set data = ${db.json(cols.data as unknown as postgres.JSONValue)},
             sealed = ${cols.sealed}, sealed_key_id = ${cols.keyId}, bi_terms = ${cols.terms}::text[]
       where id = ${r.id} and visibility = ${r.visibility}
         and data = ${db.json(r.data as unknown as postgres.JSONValue)}
         and sealed is not distinct from ${r.sealed ?? null}`;
    sealed += done.count;
  }
  const more = rows.length === limit;
  meetingCursor = more ? rows[rows.length - 1].id : "";
  if (sealed) meetingsSealedSinceScrub = true;
  if (!more && meetingsSealedSinceScrub) {
    reclaimDeleted(db);
    meetingsSealedSinceScrub = false;
  }
  return { sealed, unreadable, more };
}
let meetingCursor = "";
let meetingsSealedSinceScrub = false;

/** `t` is derived at insert, never taken from the request. */
export type NewChatMessage = Omit<MeetingChatMessage, "t">;

/** One insert with `on conflict do nothing`: a redelivered message changes nothing. */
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
  // `t` is `at` minus started_at. A bad `at` gives 0, checked here because a bad cast would fail the statement.
  const at = msg.at && Number.isFinite(Date.parse(msg.at)) ? msg.at : null;
  // Sealed whatever the meeting's visibility, and bound to the meeting and message id, so the meeting id is read
  // first; the insert checks bot_id again.
  const [ref] = await db<{ id: string }[]>`select id from meetings where bot_id = ${botId} limit 1`;
  if (!ref) return;
  const box = sealContent("chat", msg.text, [ref.id, msg.id]);
  await db`
    insert into meeting_chat_messages (meeting_id, msg_id, t, at, sender, text, key_id, bi_terms)
    select id, ${msg.id},
           greatest(0, coalesce(extract(epoch from (${at}::timestamptz - started_at::timestamptz)), 0)),
           ${msg.at ?? null}, ${msg.sender ?? null}, ${box.text}, ${box.keyId},
           ${contentIndexTerms("chat", msg.text, box.keyId)}::text[]
      from meetings where bot_id = ${botId} and id = ${ref.id}
    on conflict (meeting_id, msg_id) do nothing`;
}

/**
 * Does not rewrite the doc, so it never races the segment insert. Only from a pre-call status, and never to
 * "recording": a caption proves the bot is in the call, not that video is recording.
 */
/**
 * True when the status moved: the webhook then announces the meeting. A segment arrives every ~15s but moves
 * the status once.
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

/** Meeting id to bot id, for the in-memory store. */
const memFinished = new Map<string, string>();

/**
 * True for exactly one caller per bot: the same "done" can arrive twice, and the row lock lets one win. Keyed
 * on the bot, not on the status moving, because Stop settles the row before the bot's own "done" arrives.
 * False when a rejoin moved the meeting to another bot, or the row is not "done".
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

/**
 * One atomic jsonb update, never a read-modify-write: it runs every few seconds beside title and notes edits.
 * Keeps the longest length heard. Only while the meeting is live.
 */
export async function touchTabCapture(id: string, durationSec: number): Promise<void> {
  const now = new Date().toISOString();
  const sec = Math.max(0, Math.round(durationSec));
  const db = getDb();
  if (!db) {
    const m = mem.get(id);
    if (m?.source === "tab" && isActive(m.status)) {
      m.durationSec = Math.max(m.durationSec, sec);
      m.tabCapture = { ...m.tabCapture, lastSeenAt: now };
    }
    return;
  }
  await db`
    update meetings
       set data = data || jsonb_build_object(
             'durationSec', greatest(coalesce((data->>'durationSec')::int, 0), ${sec}::int),
             'tabCapture', coalesce(data->'tabCapture', '{}'::jsonb) || jsonb_build_object('lastSeenAt', ${now}::text))
     where id = ${id} and status in ${db([...ACTIVE_STATUSES])} and data->>'source' = 'tab'`;
}

/** `done` when anything was heard, else `failed`. Null when it was not live, so exactly one caller settles it. */
export async function settleTabCapture(
  id: string,
  endedBy: "person" | "lost",
  emptyReason: string,
): Promise<"done" | "failed" | null> {
  const db = getDb();
  if (!db) {
    const m = mem.get(id);
    if (m?.source !== "tab" || !isActive(m.status)) return null;
    const heard = m.transcript.length > 0;
    m.status = heard ? "done" : "failed";
    m.tabCapture = { lastSeenAt: m.startedAt, ...m.tabCapture, endedBy };
    if (!heard) {
      m.failureReason = emptyReason;
      m.failureCode = "capture_failed";
    }
    return m.status;
  }
  const [row] = await db<{ status: "done" | "failed" }[]>`
    with t as (
      select id, exists (select 1 from transcript_segments s where s.meeting_id = meetings.id) as heard
        from meetings
       where id = ${id} and status in ${db([...ACTIVE_STATUSES])} and data->>'source' = 'tab'
       for update)
    update meetings m
       set status = case when t.heard then 'done' else 'failed' end,
           failure_code = case when t.heard then null else 'capture_failed' end,
           data = m.data || jsonb_build_object(
             'status', case when t.heard then 'done' else 'failed' end,
             'failureReason', case when t.heard then null else ${emptyReason}::text end,
             'failureCode', case when t.heard then null else 'capture_failed' end,
             'tabCapture', coalesce(m.data->'tabCapture', '{}'::jsonb) || jsonb_build_object('endedBy', ${endedBy}::text))
      from t
     where m.id = t.id
    returning m.status`;
  return row?.status ?? null;
}

/**
 * For a tab meeting that ended `lost` with nothing heard and then got its backlog: it becomes `done`. False
 * otherwise.
 */
export async function reviveLostTabCapture(id: string): Promise<boolean> {
  const db = getDb();
  if (!db) {
    const m = mem.get(id);
    if (m?.source !== "tab" || m.status !== "failed" || m.tabCapture?.endedBy !== "lost" || m.transcript.length === 0) {
      return false;
    }
    m.status = "done";
    m.failureReason = null;
    m.failureCode = null;
    return true;
  }
  const res = await db`
    update meetings
       set status = 'done', failure_code = null,
           data = data || jsonb_build_object('status', 'done', 'failureReason', null, 'failureCode', null)
     where id = ${id} and status = 'failed' and data->>'source' = 'tab' and data->'tabCapture'->>'endedBy' = 'lost'
       and exists (select 1 from transcript_segments s where s.meeting_id = meetings.id)`;
  return res.count > 0;
}

/** The page came back and sent the rest. True once. */
export async function closeLostTabCapture(id: string): Promise<boolean> {
  const db = getDb();
  if (!db) {
    const m = mem.get(id);
    if (m?.source !== "tab" || m.status !== "done" || m.tabCapture?.endedBy !== "lost") return false;
    m.tabCapture = { ...m.tabCapture, endedBy: "person" };
    return true;
  }
  const res = await db`
    update meetings set data = jsonb_set(data, '{tabCapture,endedBy}', '"person"')
     where id = ${id} and status = 'done' and data->>'source' = 'tab' and data->'tabCapture'->>'endedBy' = 'lost'`;
  return res.count > 0;
}

export interface TabCaptureRow {
  id: string;
  orgId: string | undefined;
  createdBy: string | undefined;
  status: Meeting["status"];
  botId: string | null;
  /** The start of the meeting before the first one. */
  lastSeenAt: string;
  endedBy?: "person" | "lost";
}

const tabRow = (m: Meeting): TabCaptureRow => ({
  id: m.id,
  orgId: m.orgId,
  createdBy: m.createdBy,
  status: m.status,
  botId: m.botId,
  lastSeenAt: m.tabCapture?.lastSeenAt ?? m.startedAt,
  ...(m.tabCapture?.endedBy ? { endedBy: m.tabCapture.endedBy } : {}),
});

interface TabCaptureSqlRow {
  id: string;
  org_id: string | null;
  created_by: string | null;
  status: Meeting["status"];
  bot_id: string | null;
  last_seen_at: string;
  ended_by: "person" | "lost" | null;
}

const fromTabSql = (r: TabCaptureSqlRow): TabCaptureRow => ({
  id: r.id,
  orgId: r.org_id ?? undefined,
  createdBy: r.created_by ?? undefined,
  status: r.status,
  botId: r.bot_id,
  lastSeenAt: r.last_seen_at,
  ...(r.ended_by ? { endedBy: r.ended_by } : {}),
});

/** Never loads the transcript: the page's heartbeat reads this every few seconds. */
export async function getTabCaptureRow(id: string): Promise<TabCaptureRow | null> {
  const db = getDb();
  if (!db) {
    const m = mem.get(id);
    return m?.source === "tab" ? tabRow(m) : null;
  }
  const [row] = await db<TabCaptureSqlRow[]>`
    select id, org_id, created_by, status, bot_id,
           coalesce(data->'tabCapture'->>'lastSeenAt', started_at) as last_seen_at,
           data->'tabCapture'->>'endedBy' as ended_by
      from meetings where id = ${id} and data->>'source' = 'tab'`;
  return row ? fromTabSql(row) : null;
}

/** Live, and not heard from since `cutoffIso`. */
export async function listLostTabCaptures(cutoffIso: string): Promise<TabCaptureRow[]> {
  const db = getDb();
  if (!db) {
    return [...mem.values()]
      .filter((m) => m.source === "tab" && isActive(m.status))
      .map(tabRow)
      .filter((r) => r.lastSeenAt < cutoffIso);
  }
  // TEXT comparison against a Z bound, as in markStuckMeetingsFailed.
  const rows = await db<TabCaptureSqlRow[]>`
    select id, org_id, created_by, status, bot_id,
           coalesce(data->'tabCapture'->>'lastSeenAt', started_at) as last_seen_at,
           data->'tabCapture'->>'endedBy' as ended_by
      from meetings
     where status in ${db([...ACTIVE_STATUSES])} and data->>'source' = 'tab'
       and coalesce(data->'tabCapture'->>'lastSeenAt', started_at) < ${cutoffIso}`;
  return rows.map(fromTabSql);
}

/** Ended `done` but never claimed, past `cutoffIso`: the server went down in between. */
export async function listUnfinishedTabCaptures(cutoffIso: string): Promise<TabCaptureRow[]> {
  const db = getDb();
  if (!db) {
    return [...mem.values()]
      .filter((m) => m.source === "tab" && m.status === "done" && !memFinished.has(m.id))
      .map(tabRow)
      .filter((r) => r.lastSeenAt < cutoffIso);
  }
  const rows = await db<TabCaptureSqlRow[]>`
    select id, org_id, created_by, status, bot_id,
           coalesce(data->'tabCapture'->>'lastSeenAt', started_at) as last_seen_at,
           data->'tabCapture'->>'endedBy' as ended_by
      from meetings
     where status = 'done' and data->>'source' = 'tab' and bot_id is not null
       and finished_bot_id is distinct from bot_id
       and coalesce(data->'tabCapture'->>'lastSeenAt', started_at) < ${cutoffIso}`;
  return rows.map(fromTabSql);
}

/** Bot id to its report, for the in-memory store. */
const memBotUsage = new Map<string, BotUsage>();

/**
 * True when it was new: the first report for a bot stands, and a redelivery changes nothing. The meeting and
 * platform are null when no row carries the bot any more.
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
 * The bot-service loses its live bots on a restart, so a meeting can stay active for ever. This fails any
 * still active past the hard cap plus grace, in one UPDATE that keeps the column and the doc in step. Never
 * touches a finished row. Returns the rows it settled.
 */
/**
 * Must match the bot-service's `config.maxMeetingSec`: shorter, and a bot still in its call is declared dead
 * and every later callback is dropped.
 */
export const BOT_MAX_MEETING_SEC = 4 * 3600;
/** 10 minutes for teardown and the final callbacks. */
export const STUCK_AFTER_SEC = BOT_MAX_MEETING_SEC + 600;

// Shown as they are in the meeting's failure banner.
/** Some transcript survives. */
export const STUCK_REASON_PARTIAL =
  "Recording stopped unexpectedly. Anything captured before that is saved below.";
/** Nothing was ever written. */
export const STUCK_REASON_EMPTY =
  "Nothing was recorded. The notetaker stopped responding before it captured anything.";

export interface LostBotMeeting {
  id: string;
  title: string;
  createdBy: string | undefined;
  /** Something was said before the notetaker went. */
  spoken: boolean;
}

type LostBotRow = { id: string; created_by: string | null; title: string | null; sealed: string | null; sealed_key_id: string | null; spoken: boolean };

const toLostBot = (r: LostBotRow): LostBotMeeting => ({ id: r.id, title: openTitle(r) ?? "", createdBy: r.created_by ?? undefined, spoken: r.spoken });

const returningLostBot = (db: Sql) => db`
  returning id, created_by, data->>'title' as title, sealed, sealed_key_id,
            exists (select 1 from transcript_segments s where s.meeting_id = meetings.id) as spoken`;

export async function markStuckMeetingsFailed(): Promise<LostBotMeeting[]> {
  const db = getDb();
  const thresholdSec = STUCK_AFTER_SEC;
  const cutoffMs = Date.now() - thresholdSec * 1000;
  if (!db) {
    const lost: LostBotMeeting[] = [];
    for (const m of mem.values()) {
      // The in-memory store has no time per segment, so this only asks whether anything was produced at all.
      if (
        m.source !== "tab" &&
        ACTIVE_STATUSES.includes(m.status) &&
        Date.parse(m.startedAt) < cutoffMs &&
        m.transcript.length === 0
      ) {
        m.status = "failed";
        m.failureReason = STUCK_REASON_EMPTY;
        m.failureCode = "capture_interrupted";
        m.botId = null;
        lost.push({ id: m.id, title: m.title, createdBy: m.createdBy, spoken: false });
      }
    }
    return lost;
  }
  const cutoff = new Date(cutoffMs).toISOString();
  // Age alone does not prove a dead worker, so only rows with no segment since the cutoff. `bot_id` is nulled
  // too: a row declared dead must stop accepting appends, or it contradicts its own status.
  const rows = await db<LostBotRow[]>`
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
       and coalesce(data->>'source', '') <> 'tab'
       and not exists (
         select 1 from transcript_segments s
          where s.meeting_id = meetings.id and s.created_at > ${cutoff}
       )
    ${returningLostBot(db)}`;
  return rows.map(toLostBot);
}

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

/** Merges, never replaces: an old call can have earlier lines in `data.transcript` and later ones in the table. */
function withSegments(m: Meeting, segs: TranscriptSegment[] | undefined): Meeting {
  if (!segs || !segs.length) return m;
  // The usual case, already ordered. The merge below is still needed for old docs.
  if (!m.transcript?.length) return { ...m, transcript: segs };
  // Old docs: union by id, ordered by t.
  const byId = new Map<string, TranscriptSegment>();
  for (const s of m.transcript) byId.set(s.id, s); // doc segments first…
  for (const s of segs) byId.set(s.id, s); // …child table wins on an id collision
  const merged = [...byId.values()].sort((a, b) => a.t - b.t);
  return { ...m, transcript: merged };
}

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
    key_id: string | null;
  }[]>`
    select meeting_id, msg_id, t, at, sender, text, key_id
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
      text: openChatText(r),
    });
    out.set(r.meeting_id, arr);
  }
  return out;
}

/** No merge: chat never lived in the doc. */
function withChatMessages(m: Meeting, msgs: MeetingChatMessage[] | undefined): Meeting {
  if (!msgs || !msgs.length) return m;
  return { ...m, chatMessages: msgs };
}

export type SeqTranscriptSegment = TranscriptSegment & { seq: number };

/**
 * Oldest first. `afterSeq = 0` is from the beginning. `lastSeq` is the cursor to pass back, unchanged when the
 * page is empty; a full page may have more behind it. The cursor is `seq`: `t` arrives out of order under
 * retries and `created_at` ties, so neither is safe.
 */
export async function listTranscriptAfter(
  meetingId: string,
  afterSeq: number,
  limit = 500
): Promise<{ segments: SeqTranscriptSegment[]; lastSeq: number }> {
  const db = getDb();
  // A negative or NaN cursor reads as "from the start".
  const from = Number.isFinite(afterSeq) && afterSeq > 0 ? Math.floor(afterSeq) : 0;
  const take = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 500;
  if (!db) {
    // In memory, segments are only appended, so the 1-based position is the `seq`.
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
 * Oldest first. Bounded, so a live pass never rereads a growing transcript. Not `targetSeq - limit`: other
 * meetings' seqs are interleaved.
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
  // Newest first is cheap; reversed below.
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

/** Counts only: key_id is read, the text never is. Null without a database. */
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

export interface CalendarConnection {
  userId: string;
  orgId: string;
  /**
   * Omitted means `"google"`; always set on read. A caller that connects another provider must pass it, or every
   * refresh goes to the wrong token endpoint.
   */
  provider?: CalendarProvider;
  /** The connected account's address, a Microsoft one on a `provider: "microsoft"` connection. */
  googleEmail: string;
  refreshToken: string;
  accessToken: string | null;
  /** ISO, if known. */
  tokenExpiry: string | null;
  /**
   * @deprecated Use `autoJoinRule`. Derived from the rule on read; `auto_join` is written from the rule, never
   * from this.
   */
  autoJoin: boolean;
  /** A fresh connection starts at `"none"`; a reconnect never overwrites the stored rule. */
  autoJoinRule?: AutoJoinRule;
  /**
   * `null`: never answered, read as `"none"` meanwhile. Output only: `upsertCalendarConnection` never writes it,
   * `setCalendarAutoShareRule` is the only writer.
   */
  autoShareRule?: AutoShareRule | null;
  /** ISO, or `null` when never synced. A reconnect to the same provider keeps it. */
  lastSyncedAt?: string | null;
  /**
   * ISO time the provider refused the refresh token for good, `null` while healthy. Output only:
   * `markCalendarNeedsReconnect` sets it; a successful refresh or a reconnect clears it.
   */
  needsReconnectAt?: string | null;
  /**
   * What the user actually consented to on the latest connect. Empty on old rows; a missing scope prompts for
   * consent again.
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
  auto_join: number; // 0 or 1; the old column, written from auto_join_rule
  auto_join_rule: string; // AutoJoinRule; app-validated TEXT (see lib/schema.pg.sql)
  auto_share_rule: string | null; // AutoShareRule; NULL = never answered (no column default)
  key_version: number | null;
  granted_scopes: string | null; // JSON array string, e.g. '["cal","directory"]'
  last_synced_at: string | null; // ISO, or null if never synced
  needs_reconnect_at: string | null; // ISO, or null while healthy
}

function parseGrantedScopes(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((s) => typeof s === "string") : [];
  } catch {
    return [];
  }
}

/** Never throws; anything unknown reads as `"none"`. */
function toAutoJoinRule(raw: string | null | undefined): AutoJoinRule {
  if (raw && (AUTO_JOIN_RULES as readonly string[]).includes(raw)) {
    return raw as AutoJoinRule;
  }
  // Fails closed: bad data must never be the reason a bot records someone.
  return "none";
}

/**
 * Never throws. Anything unknown reads as `null`, which callers treat as `"none"`: being wrong can only keep a
 * meeting private.
 */
function toAutoShareRule(raw: string | null | undefined): AutoShareRule | null {
  if (raw && (AUTO_SHARE_RULES as readonly string[]).includes(raw)) {
    return raw as AutoShareRule;
  }
  return null;
}

/**
 * Never throws. NULL is a row from before the column, so Google. An unknown value also reads as Google, which
 * fails on a token it cannot refresh rather than doing anything with someone's calendar.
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
    // Derived from the rule, not from the stored column.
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
 * Tokens are encrypted at rest. On an existing row the auto-join rule is never touched, even when the provider
 * changes, so a reconnect cannot turn auto-join back on. `autoShareRule` is never written here: a fresh
 * connection is `null`. There is one connection per user, so `provider` is overwritten; `last_synced_at` is
 * about that provider's feed, so it is kept for the same provider and nulled on a switch.
 */
export async function upsertCalendarConnection(conn: CalendarConnection): Promise<void> {
  const db = getDb();
  if (!db) {
    // As the SQL conflict clause: an existing row keeps its rule and last sync.
    const existing = calMem.get(conn.userId);
    const autoJoinRule = existing?.autoJoinRule ?? conn.autoJoinRule ?? "none";
    const provider = conn.provider ?? "google";
    // As the SQL `case`: a provider switch clears the timestamp.
    const lastSyncedAt =
      existing && (existing.provider ?? "google") !== provider
        ? null
        : existing?.lastSyncedAt ?? conn.lastSyncedAt ?? null;
    calMem.set(conn.userId, {
      ...conn,
      provider,
      autoJoinRule,
      autoJoin: autoJoinRule !== "none",
      // As the SQL: the caller's value is ignored on insert and on reconnect.
      autoShareRule: existing?.autoShareRule ?? null,
      lastSyncedAt,
      // A reconnect is the fix for a refused token.
      needsReconnectAt: null,
    });
    return;
  }
  const refresh = encryptSecret(conn.refreshToken);
  const access = conn.accessToken ? encryptSecret(conn.accessToken) : null;
  const autoJoinRule = conn.autoJoinRule ?? "none";
  // auto_join_rule and auto_join are left out of the update set on purpose, and auto_share_rule out of the
  // insert too. The `case` reads the original row, so it compares the old provider with the new one.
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
  // The tokens and the push channel were the old grant's, perhaps another account's.
  await db`delete from calendar_watches where user_id = ${conn.userId}`;
  // So were these events; a connection that stays fills them again on its first sync.
  await db`delete from calendar_events where user_id = ${conn.userId}`;
}

/**
 * Entra returns a new refresh token on every refresh and retires the old one; Google passes none. Absent means
 * "leave the stored one", never "clear it".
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
  // An absent refresh token must never overwrite the working one. `key_version` stays: `decryptSecret` falls
  // back across the ring. A refresh that worked clears needs_reconnect_at.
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

/** Keeps the first timestamp. True when this call marked it, so its person is told once. */
export async function markCalendarNeedsReconnect(userId: string): Promise<boolean> {
  const db = getDb();
  if (!db) {
    const c = calMem.get(userId);
    if (!c || c.needsReconnectAt) return false;
    calMem.set(userId, { ...c, needsReconnectAt: new Date().toISOString() });
    return true;
  }
  const marked = await db`
    update calendar_connections
       set needs_reconnect_at = arctic_now(), updated_at = arctic_now()
     where user_id = ${userId} and needs_reconnect_at is null`;
  return marked.count > 0;
}

/** Also writes the old `auto_join` column, for a rollback to an image that reads only that. */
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
 * The only writer of `auto_share_rule`, so a non-null value means the user answered, `"none"` included. One exception:
 * a calendar copied from Fennec starts at `"none"`, because its person was asked nothing (lib/calendar-copy.ts).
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

/** A row that only records "turned the org calendar off". */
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

/** Active people with no row at all, not even an opted-out one: exactly who the org calendar may provision. */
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

/** Fennec's copy of this person's calendar is not to be taken from now on. True the first time. */
export async function noteCalendarSettled(userId: string): Promise<boolean> {
  const db = getDb();
  if (!db) return false;
  return (await db`insert into calendar_copies (user_id) values (${userId}) on conflict do nothing`).count > 0;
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
 * Every connection, whatever its rule, so a `"none"` user still sees meetings and can opt one in; only
 * dispatch consults the rule. `"none"` connections sort last, so an opted-in teammate wins the claim on a
 * shared meeting. Never the connection of a person who is switched off.
 */
export async function listSyncConnections(
  userId?: string
): Promise<CalendarConnection[]> {
  const db = getDb();
  if (!db) {
    return [...calMem.values()].filter((c) => !isOptedOut(c) && (!userId || c.userId === userId)).sort((a, b) => {
      const aLast = a.autoJoinRule === "none" ? 1 : 0;
      const bLast = b.autoJoinRule === "none" ? 1 : 0;
      return aLast - bLast;
    });
  }
  const rows = await db<CalRow[]>`
    select user_id, org_id, provider, google_email, refresh_token, access_token, token_expiry, auto_join,
           auto_join_rule, auto_share_rule, key_version, granted_scopes, last_synced_at,
           needs_reconnect_at
      from calendar_connections c
     -- A person switched off keeps the row for the day they are back; their calendar is not read and no bot is sent.
     where not exists (select 1 from users u where u.id = c.user_id and u.deactivated_at is not null)
       and (${userId ?? null}::text is null or c.user_id = ${userId ?? null})
     order by case when auto_join_rule = 'none' then 1 else 0 end`;
  // One row that cannot be decrypted must not stop the sweep: log its user id, never the token or key, and skip
  // it.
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

export interface CalendarWatch {
  changeToken: string | null;
  tokenMadeAt: Date | null;
  readAt: Date | null;
  readDue: boolean;
  channelId: string | null;
  channelRef: string | null;
  channelUntil: Date | null;
  pushRefusedAt: Date | null;
}

export async function getCalendarWatch(userId: string): Promise<CalendarWatch | null> {
  const db = getDb();
  if (!db) return null;
  const [row] = await db<CalendarWatch[]>`
    select change_token as "changeToken", token_made_at as "tokenMadeAt", read_at as "readAt", read_due as "readDue",
           channel_id as "channelId", channel_ref as "channelRef", channel_until as "channelUntil", push_refused_at as "pushRefusedAt"
      from calendar_watches where user_id = ${userId}`;
  return row ?? null;
}

/** The rest stays. Does nothing for a connection that is gone. */
export async function saveCalendarWatch(userId: string, patch: Partial<CalendarWatch>): Promise<void> {
  const db = getDb();
  if (!db) return;
  const columns: Record<keyof CalendarWatch, string> = {
    changeToken: "change_token",
    tokenMadeAt: "token_made_at",
    readAt: "read_at",
    readDue: "read_due",
    channelId: "channel_id",
    channelRef: "channel_ref",
    channelUntil: "channel_until",
    pushRefusedAt: "push_refused_at",
  };
  const set = Object.fromEntries(Object.entries(patch).map(([k, v]) => [columns[k as keyof CalendarWatch], v]));
  await db`insert into calendar_watches (user_id) select user_id from calendar_connections where user_id = ${userId} on conflict do nothing`;
  await db`update calendar_watches set ${db(set)} where user_id = ${userId}`;
}

/** A call here was cancelled or moved, so a teammate may have it now: their calendars are read whole next time. */
export async function markTeammatesReadDue(orgId: string, userId: string): Promise<void> {
  const db = getDb();
  if (!db) return;
  await db`
    update calendar_watches w set read_due = true from calendar_connections c
     where c.user_id = w.user_id and c.org_id = ${orgId} and w.user_id <> ${userId} and not w.read_due`;
}

export async function userOfPushChannel(channelId: string): Promise<string | null> {
  const db = getDb();
  if (!db) return null;
  const [row] = await db<{ user_id: string }[]>`select user_id from calendar_watches where channel_id = ${channelId}`;
  return row?.user_id ?? null;
}

/**
 * One bot per meeting across the org: has anyone already made a meeting for this link at this start? Within 2
 * minutes, because recurring calls reuse a link.
 */
export async function orgCalendarMeetingExists(
  orgId: string,
  meetingUrl: string,
  startIso: string,
  /** The row moving to this slot, and those about to leave it. */
  except: readonly string[] = []
): Promise<boolean> {
  const db = getDb();
  const startMs = Date.parse(startIso);
  const within = (other: string) => Math.abs(Date.parse(other) - startMs) <= 120_000;
  if (!db) {
    for (const m of mem.values()) {
      if (
        m.orgId === orgId &&
        !except.includes(m.id) &&
        m.source === "calendar" &&
        m.status !== "cancelled" &&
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
       and status <> 'cancelled'
       and id <> all(${[...except]}::text[])
     limit 1`;
  return rows.length > 0;
}

/**
 * Two rows that swap times would otherwise refuse each other. The sync gives each its new slot right after; a
 * row it never reached is planned again next time.
 */
export async function releaseJoinSlots(ids: readonly string[]): Promise<void> {
  const db = getDb();
  if (!db || ids.length === 0) return;
  await db`update meetings set join_slot = null where id = any(${[...ids]}::text[]) and join_slot is not null and status in ('upcoming', 'cancelled')`;
}

/** Only where the teammate's own sync is alive and will move them. */
export async function teammatesUpcomingStarts(orgId: string, meetingUrl: string, userId: string, syncedSince: string): Promise<string[]> {
  const db = getDb();
  if (!db) return [];
  const rows = await db<{ started_at: string }[]>`
    select m.started_at from meetings m join calendar_connections c on c.user_id = m.created_by
     where m.org_id = ${orgId} and m.created_by <> ${userId} and m.calendar_event_id is not null
       and m.status = 'upcoming' and m.data->>'meetingUrl' = ${meetingUrl}
       and c.needs_reconnect_at is null and c.last_synced_at > ${syncedSince}`;
  return rows.map((r) => r.started_at);
}

/**
 * The `upcoming` meeting that already holds this slot, or null. The sync hands it to the organizer when a
 * teammate's sync imported it first.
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
  const rows = await db<MeetingRow[]>`
    select data, sealed, sealed_key_id from meetings
     where org_id = ${orgId}
       and calendar_event_id is not null
       and status = 'upcoming'
       and data->>'meetingUrl' = ${meetingUrl}
       and started_at between ${lo} and ${hi}
     limit 1`;
  return rows[0] ? rowToMeeting(rows[0]) : null;
}

/**
 * Sent within KNOCK_GRACE_MS and not yet in the call. Whether one exists ignores visibility on purpose: what
 * matters is the knock Meet sees. Its id and title are returned only when `viewer` may open that meeting, else
 * both are null.
 */
export async function findKnockingBotOnLink(
  orgId: string,
  meetingUrl: string,
  nowMs: number,
  /** The meeting being sent again: its own knock is knock-guard's business. */
  excludeId: string | null = null,
  viewer?: { userId: string; email?: string; role?: Role },
): Promise<{ id: string | null; title: string | null } | null> {
  const since = new Date(nowMs - KNOCK_GRACE_MS).toISOString();
  const db = getDb();
  const named = async (found: { id: string; title: string }) =>
    viewer && (await canViewMeetingById(found.id, orgId, viewer.userId, viewer.email, viewer.role ?? "member"))
      ? found
      : { id: null, title: null };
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
        return named({ id: m.id, title: m.title });
      }
    }
    return null;
  }
  const rows = await db<{ id: string; title: string | null; sealed: string | null; sealed_key_id: string | null }[]>`
    select id, data->>'title' as title, sealed, sealed_key_id from meetings
     where org_id = ${orgId}
       and id <> ${excludeId ?? ""}
       and data->>'meetingUrl' = ${meetingUrl}
       and bot_id is not null
       and status in ${db([...KNOCKING_STATUSES])}
       and data->>'botDispatchedAt' >= ${since}
     limit 1`;
  return rows[0] ? named({ id: rows[0].id, title: openTitle(rows[0]) ?? "" }) : null;
}

/** What the sync planner (`lib/sync-plan.ts`) compares the owner's events with. Heavy fields stripped. */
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
      return startMs >= fromMs && (startMs <= toMs || m.status === "upcoming");
    });
  }
  const rows = await db<MeetingRow[]>`
    select data - 'transcript' - 'enhancedNotes' as data, sealed, sealed_key_id from meetings
     where calendar_event_id is not null
       and created_by = ${createdBy}
       and started_at >= ${fromISO}
       -- An upcoming one moved past the window is still that event's row when the event comes back.
       and (started_at <= ${toISO} or status = 'upcoming')
     order by started_at asc`;
  return rows.map((r) => stripHeavy(rowToMeeting(r)));
}

/** Deleted calendar meetings: the owner's own feed the planner, everyone's the org-wide check (`deletedInOrg`). */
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
 * Case-insensitive, and only the given org's users: the lookup must not tell anyone who has an account in
 * another tenant. Without a database, `[]`.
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
 * `upcoming` with no bot. Callers pass `now + DISPATCH_LEAD_MS`, to match `dispatchTiming`. This sweep is the
 * only path that promotes an `upcoming` row.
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
  const rows = await db<MeetingRow[]>`
    select data, sealed, sealed_key_id from meetings
     where calendar_event_id is not null
       and bot_id is null
       and status = 'upcoming'
       and started_at <= ${dueBeforeISO}
     order by started_at asc`;
  // A row no key can open is left out and logged, so it cannot keep everyone else's bots from going out.
  return rows.flatMap((r) => {
    try {
      return [rowToMeeting(r)];
    } catch (err) {
      if (!(err instanceof SealedContentError)) throw err;
      console.error(`[dispatch] skipping a due meeting: ${err.message}`);
      return [];
    }
  });
}

/** Held in `bot_id` while a dispatch claim is open. */
function dispatchSentinel(id: string): string {
  return `pending:${id}`;
}

/**
 * One conditional UPDATE sets `bot_id` from null to a sentinel, so exactly one of two racing sweeps wins, and
 * nothing else can dispatch the row meanwhile. On success the caller writes the real botId; on failure it
 * calls `releaseDispatchClaim` and the row is tried again next tick.
 */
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
  // The column and the doc in one statement, so they can never disagree. Refused while another row of the org
  // has a notetaker on the same link: two colleagues' copies of one call can disagree on its start. The row
  // stays upcoming and is tried again next tick.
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

/** Only if our sentinel still holds. */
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
 * A process that died between the claim and the next write leaves a row no other sweep can see. Past the grace
 * cutoff it becomes `failed: "missed join window"`. Returns the rows reaped.
 */
export async function reapStaleDispatchClaims(graceCutoffISO: string): Promise<LostBotMeeting[]> {
  const db = getDb();
  if (!db) {
    const cutoffMs = Date.parse(graceCutoffISO);
    const lost: LostBotMeeting[] = [];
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
        lost.push({ id: m.id, title: m.title, createdBy: m.createdBy, spoken: false });
      }
    }
    return lost;
  }
  // TEXT comparison against a Z bound: started_at is normalized to Z on the way in.
  const rows = await db<LostBotRow[]>`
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
       and started_at < ${graceCutoffISO}
    ${returningLostBot(db)}`;
  return rows.map(toLostBot);
}

// Config is read synchronously, which Postgres cannot do, so the table is held in memory: loaded at boot, kept
// current by `setAppSecret` and `deleteAppSecret`, the only writers. On globalThis so every bundle sees one
// copy. Values stay encrypted in the cache.

/** Call it before any synchronous read. */
export async function loadAppSecrets(): Promise<void> {
  const db = getDb();
  if (!db) return;
  const rows = await db<{ key: string; value: string; key_version: number | null }[]>`
    select key, value, key_version from app_secrets`;
  globalForDb.__arcticSecrets = new Map(rows.map((r) => [r.key, { value: r.value, keyVersion: r.key_version }]));
}

/**
 * Null when there is no row, and when no key can open it: a config read must fall back to env, not throw.
 * Before the cache is loaded it reads as empty.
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

export async function listImportsForUser(userId: string, orgId: string, sinceIso: string, limit = 200): Promise<Meeting[]> {
  const db = getDb();
  if (!db) {
    return [...mem.values()]
      .filter((m) => m.createdBy === userId && m.orgId === orgId && m.import && m.import.requestedAt >= sinceIso)
      .sort((a, b) => (a.import!.requestedAt < b.import!.requestedAt ? 1 : -1))
      .slice(0, limit);
  }
  const rows = await db<MeetingRow[]>`
    select data, sealed, sealed_key_id from meetings
     where created_by = ${userId} and org_id = ${orgId} and data ? 'import'
       and data->'import'->>'requestedAt' >= ${sinceIso}
     order by data->'import'->>'requestedAt' desc
     limit ${limit}`;
  return rows.map((r) => decodeListedRow(r));
}

// `fetching` is an older link or Drive import: the queue fails it with the way to finish it.
const PENDING_IMPORT_STATES = ["queued", "fetching", "converting", "transcribing"];

/** For boot recovery. Not `uploading`: that waits on a browser. */
export async function listPendingImportIds(): Promise<string[]> {
  const db = getDb();
  if (!db) return [];
  const rows = await db<{ id: string }[]>`
    select id from meetings
     where data->'import'->>'state' in ${db(PENDING_IMPORT_STATES)}`;
  return rows.map((r) => r.id);
}

export async function listUploadingImports(): Promise<{ id: string; updatedAt: string }[]> {
  const db = getDb();
  if (!db) return [];
  const rows = await db<{ id: string; updated_at: string | null }[]>`
    select id, data->'import'->>'updatedAt' as updated_at from meetings
     where data->'import'->>'state' = 'uploading'`;
  return rows.map((r) => ({ id: r.id, updatedAt: r.updated_at ?? "" }));
}

/** Only ids that are imports; the scratch sweep asks who is still alive. */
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

/** Source key to meeting id. */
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
