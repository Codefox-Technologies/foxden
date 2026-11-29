import type { InvitedAttendee, MeetingStatus } from "./types";
// Type-only import: `lib/calendar.ts` starts with `import "server-only"`, but
// `import type` is fully erased at compile time (no runtime module load), so
// this module stays pure despite borrowing calendar.ts's event shape.
import type { UpcomingEvent } from "./calendar";
import { createHash } from "node:crypto";
import { dispatchTiming, joinableLate } from "./auto-join";
import { calendarJoinSlot } from "./join-slot";

/**
 * Sync diff planner: given the events Google returns for one connection's
 * lookahead window and the calendar-sourced meeting rows we already have for
 * that owner in the same window, decide what to create/update/cancel.
 *
 * Pure (no `server-only`, no db import) ON PURPOSE — reschedule/cancel/rename
 * logic is exactly the kind of branchy, easy-to-get-wrong code that benefits
 * from being unit-tested directly against plain objects, with zero DB or
 * network mocking. `lib/sync.ts` (T7) is the only caller: it fetches events,
 * loads `ExistingCalRow[]` for the owner, calls `planEventSync`, then applies
 * the three arrays via `upsertMeeting`. Keeping the decision logic here means
 * the orchestrator can stay a thin, un-unit-tested shell by design.
 */

/** Slim projection of a calendar-sourced `Meeting` — just what the planner needs to diff. */
export interface ExistingCalRow {
  id: string;
  /**
   * `${eventId}:${startISO}` (see `Meeting.calendarEventId`, `lib/types.ts`).
   * The bare event id — used to match against `UpcomingEvent.id` — is
   * everything before the FIRST `:`. Google event ids never contain `:`, but
   * the ISO timestamp after it does (`2026-07-18T09:00:00.000Z`), so matching
   * must split on the first colon only, not the last.
   */
  calendarEventId: string;
  status: MeetingStatus;
  botId: string | null;
  startedAt: string;
  title: string;
  /** The owner's own RSVP as of the last sync — diffed to catch RSVP changes. */
  selfResponseStatus?: InvitedAttendee["responseStatus"];
}

export interface SyncPlan {
  /** Confirmed events with no matching existing row. */
  creates: UpcomingEvent[];
  /** Reschedule / rename / RSVP-change / restore-from-cancelled — same row id, refreshed fields. */
  updates: Array<{ row: ExistingCalRow; ev: UpcomingEvent }>;
  /** Rows to flip to `status: "cancelled"` (event cancelled, or vanished from a non-truncated fetch). */
  cancels: ExistingCalRow[];
}

/**
 * Statuses a row ends in once its slot is over. A row here is history for the
 * time it was at, which is why a later move of the same instance gets a new
 * row rather than rewriting this one (rule 6 below).
 */
export const FINISHED: ReadonlySet<MeetingStatus> = new Set(["done", "failed", "not_recorded"]);

/**
 * What the owner deleted for one event (deleted_calendar_events), as rule 7
 * reads it: when the deleted row started, and whether it had FINISHED.
 */
export interface DeletedCalEvent {
  startedAt: string;
  finished: boolean;
}

/** A deleted_calendar_events row, as the sync reads them for the whole org. */
export interface DeletedCalRow extends DeletedCalEvent {
  ownerUserId: string;
  /** The bare event id in the owner's calendar. */
  eventId: string;
  /** `deletedJoinSlot` of the deleted row. */
  joinSlotHash: string;
}

/**
 * The join slot as deleted_calendar_events keeps it: a SHA-256 of
 * `calendarJoinSlot`, so a deleted meeting leaves no link behind while a
 * teammate's sync, which dedupes on the same slot, still knows the call.
 */
export function deletedJoinSlot(orgId: string, meetingUrl: string, startIso: string): string {
  return createHash("sha256").update(calendarJoinSlot(orgId, meetingUrl, startIso)).digest("hex");
}

/**
 * The org-wide half of rule 7, for sync.ts's creates loop beside the org-wide
 * dedupe (one row per call, whoever's sync made it). A teammate's delete of the
 * call holds for everyone, or it comes back on the next tick of anyone else on
 * the invite, owned by them and out of the deleter's reach. Matched on the
 * hashed join slot, since Microsoft event ids differ per mailbox; and, for a
 * delete that was not finished, on the bare event id too, so a later move of
 * the instance stays deleted where the provider shares ids (Google).
 */
export function deletedInOrg(ev: UpcomingEvent, orgId: string, tombs: readonly DeletedCalRow[]): boolean {
  if (tombs.length === 0) return false;
  const slot = deletedJoinSlot(orgId, ev.meetingUrl, ev.start);
  return tombs.some((t) => t.joinSlotHash === slot || (!t.finished && t.eventId === ev.id));
}

/** The event's length in seconds; 0 when it has no end (sync.ts reads it the same way). */
function eventDurationSec(ev: UpcomingEvent): number {
  const ms = ev.end ? Date.parse(ev.end) - Date.parse(ev.start) : 0;
  return Number.isFinite(ms) && ms > 0 ? Math.round(ms / 1000) : 0;
}

/** A bot can still reach `ev`: not yet past the join window, or the call is still running. */
function stillJoinable(ev: UpcomingEvent, nowMs: number): boolean {
  return (
    dispatchTiming(ev.start, nowMs) !== "missed" ||
    joinableLate(ev.start, eventDurationSec(ev), nowMs)
  );
}

/**
 * Rule 7: whether the owner's delete forbids a new row for `ev`. A deleted
 * row that was not finished (upcoming, scheduled, cancelled...) meant "no bot
 * for this", so it holds wherever the instance moves. A finished one was only
 * the record of its slot, so it holds for that slot and for any slot already
 * missed (the look-behind's re-import), but not for a move to a slot a bot can
 * still join, which is rule 6's case. Without `nowMs` it holds everywhere.
 */
function deleteHolds(ev: UpcomingEvent, tomb: DeletedCalEvent | undefined, nowMs?: number): boolean {
  if (!tomb) return false;
  if (!tomb.finished || nowMs === undefined) return true;
  return ev.start === tomb.startedAt || !stillJoinable(ev, nowMs);
}

/** Bare event id = everything before the FIRST `:` in `calendarEventId`. */
export function bareEventId(calendarEventId: string): string {
  const i = calendarEventId.indexOf(":");
  return i === -1 ? calendarEventId : calendarEventId.slice(0, i);
}

/** The connection owner's own RSVP, read off the event's attendee list (`self: true`). */
function selfResponseStatusOf(ev: UpcomingEvent): InvitedAttendee["responseStatus"] | undefined {
  return ev.attendees?.find((a) => a.self)?.responseStatus;
}

/**
 * Diff this tick's fetched events against the owner's existing calendar rows.
 *
 * Matching key: the bare event id (see `ExistingCalRow.calendarEventId` doc).
 * With `singleEvents=true`, recurring instances carry unique per-instance
 * ids, so this stays instance-scoped by construction — two instances of the
 * same series never cross-match.
 *
 * Rules (architecture notes §3.1), in the order applied:
 * 1. event `cancelled` + matching row `status === "upcoming"` → **cancel**.
 *    Rows already dispatched/live/done are never touched by a cancelled
 *    event — the bot may already be in the call (see §6 reschedule-while-live).
 * 2. event confirmed + no matching row → **create**.
 * 3. event confirmed + matching row `status === "cancelled"` → **update**
 *    (restore to upcoming, refresh all fields).
 * 4. event confirmed + matching row `status === "upcoming"` AND
 *    (start ≠ OR title ≠ OR self-RSVP ≠) → **update** in place.
 * 5. row `status === "upcoming"`, in the fetched window, absent from the
 *    response, and `!opts.truncated` → **cancel** (disappearance — e.g. the
 *    owner was removed from the guest list, so Google stops returning it).
 *    Suppressed when `opts.truncated` is true, since a truncated page can't
 *    prove the event is really gone.
 * 6. event confirmed + the only matching rows are FINISHED at a different
 *    start, and the new start is not yet past the join window (or the call is
 *    still running, `joinableLate`) → **create**.
 *    A recurring instance moved after its old slot was over —: the
 *    Tuesday call nobody came to, moved to Wednesday. The Tuesday row is a
 *    true record of Tuesday and stays as it is; without a new row the owner's
 *    sync had nothing to dispatch on Wednesday. Needs `opts.nowMs`; without it
 *    the rule is off (the row is left alone, as before).
 * 7. Neither create (rule 2 or rule 6) happens while the owner's delete of
 *    the event holds (`opts.deleted`, keyed by bare id; see `deleteHolds`).
 *    Without it the look-behind imports a deleted past meeting again on the
 *    next tick, title and guests included. A finished row deleted and its
 *    instance then moved to a slot a bot can still join gets its row, as
 *    rule 6 would have given it. A row that still exists is diffed as usual.
 *
 * When one instance has several rows (rule 6 made one), the row at the event's
 * own start is the match; failing that an `upcoming`/`cancelled` one; failing
 * that whichever came first.
 *
 * Rows in any other status (scheduled/joining/waiting_admission/in_call/
 * recording/done/failed) are NEVER placed in `updates` or `cancels` — the
 * planner only ever mutates rows still in `upcoming` (or restores from
 * `cancelled`).
 */
export function planEventSync(
  events: UpcomingEvent[],
  existing: ExistingCalRow[],
  opts: { truncated: boolean; nowMs?: number; deleted?: ReadonlyMap<string, DeletedCalEvent> }
): SyncPlan {
  const creates: UpcomingEvent[] = [];
  const updates: Array<{ row: ExistingCalRow; ev: UpcomingEvent }> = [];
  const cancels: ExistingCalRow[] = [];

  const rowsByBareId = new Map<string, ExistingCalRow[]>();
  for (const row of existing) {
    const key = bareEventId(row.calendarEventId);
    const list = rowsByBareId.get(key);
    if (list) list.push(row);
    else rowsByBareId.set(key, [row]);
  }

  const seenBareIds = new Set<string>();

  for (const ev of events) {
    seenBareIds.add(ev.id);
    const rows = rowsByBareId.get(ev.id) ?? [];
    const row =
      rows.find((r) => r.startedAt === ev.start) ??
      rows.find((r) => r.status === "upcoming" || r.status === "cancelled") ??
      rows[0];
    const deleted = deleteHolds(ev, opts.deleted?.get(ev.id), opts.nowMs);

    if (
      row &&
      !deleted &&
      ev.status !== "cancelled" &&
      opts.nowMs !== undefined &&
      FINISHED.has(row.status) &&
      row.startedAt !== ev.start &&
      stillJoinable(ev, opts.nowMs)
    ) {
      creates.push(ev); // rule 6: moved after its old slot was over
      continue;
    }

    if (ev.status === "cancelled") {
      if (row && row.status === "upcoming") cancels.push(row);
      continue; // no row, or row already restored/cancelled/dispatched/live/done — nothing to do
    }

    // Confirmed event from here on.
    if (!row) {
      if (!deleted) creates.push(ev); // rule 7: the owner deleted it
      continue;
    }

    if (row.status === "cancelled") {
      updates.push({ row, ev }); // restore
      continue;
    }

    if (row.status === "upcoming") {
      const selfRsvp = selfResponseStatusOf(ev);
      const changed =
        row.startedAt !== ev.start || row.title !== ev.title || row.selfResponseStatus !== selfRsvp;
      if (changed) updates.push({ row, ev });
      continue;
    }

    // row.status is scheduled/joining/waiting_admission/in_call/recording/done/failed:
    // dispatched/live/done rows are never mutated by the planner.
  }

  if (!opts.truncated) {
    for (const row of existing) {
      if (row.status !== "upcoming") continue;
      if (!seenBareIds.has(bareEventId(row.calendarEventId))) cancels.push(row);
    }
  }

  return { creates, updates, cancels };
}
