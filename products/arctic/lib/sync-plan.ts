import type { InvitedAttendee, MeetingStatus } from "./types";
// Type-only: lib/calendar.ts is `server-only`, and this module must stay pure.
import type { UpcomingEvent } from "./calendar";
import { createHash } from "node:crypto";
import { dispatchTiming, joinableLate } from "./auto-join";
import { calendarJoinSlot } from "./join-slot";

/**
 * Compares the provider's events with the owner's rows and says what to create, update or cancel. Pure on
 * purpose, so it is tested without a database or network.
 */

export interface ExistingCalRow {
  id: string;
  /**
   * `${eventId}:${startISO}`. The bare id is everything before the first `:`: the ISO time has colons of its
   * own.
   */
  calendarEventId: string;
  status: MeetingStatus;
  botId: string | null;
  startedAt: string;
  title: string;
  /** The owner's own answer at the last sync. */
  selfResponseStatus?: InvitedAttendee["responseStatus"];
  meetingUrl: string;
  /** `inviteKey` of the event this row was last written from; undefined on older rows. */
  inviteKey?: string;
}

export interface SyncPlan {
  creates: UpcomingEvent[];
  /** The row keeps its id. */
  updates: Array<{ row: ExistingCalRow; ev: UpcomingEvent }>;
  /** Cancelled, or gone from a fetch that was not cut short. */
  cancels: ExistingCalRow[];
}

/** History of the time it was at: a later move of the instance gets a new row (rule 6 below). */
export const FINISHED: ReadonlySet<MeetingStatus> = new Set(["done", "failed", "not_recorded"]);

/** `finished`: whether the deleted row's slot was over. */
export interface DeletedCalEvent {
  startedAt: string;
  finished: boolean;
}

export interface DeletedCalRow extends DeletedCalEvent {
  ownerUserId: string;
  eventId: string;
  /** `deletedJoinSlot` of the deleted row. */
  joinSlotHash: string;
}

/** A hash, so a deleted meeting leaves no link behind while a teammate's sync still knows the call. */
export function deletedJoinSlot(orgId: string, meetingUrl: string, startIso: string): string {
  return createHash("sha256").update(calendarJoinSlot(orgId, meetingUrl, startIso)).digest("hex");
}

/**
 * A teammate's delete holds for everyone, or the call would come back on anyone else's next tick, out of the
 * deleter's reach. Matched on the hashed slot, because Microsoft event ids differ per mailbox; a delete that
 * was not finished also matches the bare event id, so a later move stays deleted where ids are shared
 * (Google).
 */
export function deletedInOrg(ev: UpcomingEvent, orgId: string, tombs: readonly DeletedCalRow[]): boolean {
  if (tombs.length === 0) return false;
  const slot = deletedJoinSlot(orgId, ev.meetingUrl, ev.start);
  return tombs.some((t) => t.joinSlotHash === slot || (!t.finished && (t.eventId === ev.id || t.eventId === ev.formerId)));
}

/**
 * The link, the length, the organizer and who is invited. Hashed, so the row says nothing new about anyone.
 * Guests' answers are left out: they change all day and decide nothing here.
 */
export function inviteKey(ev: UpcomingEvent): string {
  const guests = [...new Set((ev.attendees ?? []).map((a) => a.email.toLowerCase()))].sort();
  return createHash("sha256")
    .update(JSON.stringify([ev.meetingUrl, eventDurationSec(ev), ev.organizer?.email.toLowerCase() ?? null, guests]))
    .digest("hex")
    .slice(0, 32);
}

/** 0 when it has no end, as sync.ts reads it. */
function eventDurationSec(ev: UpcomingEvent): number {
  const ms = ev.end ? Date.parse(ev.end) - Date.parse(ev.start) : 0;
  return Number.isFinite(ms) && ms > 0 ? Math.round(ms / 1000) : 0;
}

/** Not past the join window, or the call is still running. */
function stillJoinable(ev: UpcomingEvent, nowMs: number): boolean {
  return (
    dispatchTiming(ev.start, nowMs) !== "missed" ||
    joinableLate(ev.start, eventDurationSec(ev), nowMs)
  );
}

/**
 * Rule 7. Deleting a row that was not finished meant "no bot for this", so it holds wherever the instance
 * moves. A finished one holds for its own slot and any already missed, but not for a move to a slot a bot can
 * still join. Without `nowMs` it holds everywhere.
 */
function deleteHolds(ev: UpcomingEvent, tomb: DeletedCalEvent | undefined, nowMs?: number): boolean {
  if (!tomb) return false;
  if (!tomb.finished || nowMs === undefined) return true;
  return ev.start === tomb.startedAt || !stillJoinable(ev, nowMs);
}

/** Everything before the first `:`. */
export function bareEventId(calendarEventId: string): string {
  const i = calendarEventId.indexOf(":");
  return i === -1 ? calendarEventId : calendarEventId.slice(0, i);
}

/** From the attendee marked `self`. */
function selfResponseStatusOf(ev: UpcomingEvent): InvitedAttendee["responseStatus"] | undefined {
  return ev.attendees?.find((a) => a.self)?.responseStatus;
}

/**
 * Matched on the bare event id, which is unique per recurring instance. Rules, in order:
 * 1. Event cancelled and its row `upcoming`: cancel. A row already dispatched, live or done is never touched.
 * 2. Confirmed with no row: create.
 * 3. Confirmed and the row is `cancelled`: restore it.
 * 4. Confirmed, the row is `upcoming`, and the start, title, own answer, link, length or guests differ: update
 * in place.
 * 5. An `upcoming` row inside the window and missing from the answer: cancel, but never when the answer was
 * cut short (`truncated`; `truncatedPast` for a row already past) or the row is past `windowTo`.
 * 6. Confirmed, only FINISHED rows at another start, and the new start can still be joined: create. The old
 * row is a true record of its slot. Needs `opts.nowMs`.
 * 7. Rules 2 and 6 do nothing while the owner's delete holds (`deleteHolds`), or a deleted meeting would be
 * imported again on the next tick.
 * With several rows for one instance, the one at the event's own start is the match, then an `upcoming` or
 * `cancelled` one, then the first.
 */
export function planEventSync(
  events: UpcomingEvent[],
  existing: ExistingCalRow[],
  opts: {
    truncated: boolean;
    truncatedPast?: boolean;
    /** Ms. */
    windowTo?: number;
    nowMs?: number;
    deleted?: ReadonlyMap<string, DeletedCalEvent>;
  }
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
    if (ev.formerId) seenBareIds.add(ev.formerId);
    const rows = rowsByBareId.get(ev.id) ?? (ev.formerId ? rowsByBareId.get(ev.formerId) : undefined) ?? [];
    const row =
      rows.find((r) => r.startedAt === ev.start) ??
      rows.find((r) => r.status === "upcoming" || r.status === "cancelled") ??
      rows[0];
    const tomb = opts.deleted?.get(ev.id) ?? (ev.formerId ? opts.deleted?.get(ev.formerId) : undefined);
    const deleted = deleteHolds(ev, tomb, opts.nowMs);

    if (
      row &&
      !deleted &&
      ev.status !== "cancelled" &&
      opts.nowMs !== undefined &&
      FINISHED.has(row.status) &&
      row.startedAt !== ev.start &&
      stillJoinable(ev, opts.nowMs)
    ) {
      creates.push(ev);
      continue;
    }

    if (ev.status === "cancelled") {
      cancels.push(...rows.filter((r) => r.status === "upcoming"));
      continue;
    }

    // Moved back onto a slot that has its row (a finished one, by rule 6): what was made for the other time goes.
    if (row?.startedAt === ev.start) {
      cancels.push(...rows.filter((r) => r !== row && r.status === "upcoming" && r.startedAt !== ev.start));
    }
    if (!row) {
      if (!deleted) creates.push(ev);
      continue;
    }

    if (row.status === "cancelled") {
      updates.push({ row, ev });
      continue;
    }

    if (row.status === "upcoming") {
      const selfRsvp = selfResponseStatusOf(ev);
      const changed =
        row.startedAt !== ev.start ||
        row.title !== ev.title ||
        row.selfResponseStatus !== selfRsvp ||
        row.meetingUrl !== ev.meetingUrl ||
        (row.inviteKey !== undefined && row.inviteKey !== inviteKey(ev)) ||
        bareEventId(row.calendarEventId) !== ev.id;
      if (changed) updates.push({ row, ev });
      continue;
    }

    // A row already dispatched, live or done is never changed here.
  }

  for (const row of existing) {
    if (row.status !== "upcoming" || seenBareIds.has(bareEventId(row.calendarEventId))) continue;
    const startMs = Date.parse(row.startedAt);
    if (opts.windowTo !== undefined && startMs > opts.windowTo) continue;
    const past = opts.nowMs !== undefined && startMs < opts.nowMs;
    if (past ? (opts.truncatedPast ?? opts.truncated) : opts.truncated) continue;
    cancels.push(row);
  }

  return { creates, updates, cancels };
}
