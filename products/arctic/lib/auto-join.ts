import type {
  AutoJoinOverride,
  AutoJoinRule,
  InvitedAttendee,
  Meeting,
} from "./types";

/**
 * The shared brain for "should the bot join this meeting" — one pure module so
 * the server-side dispatch sweep (lib/sync.ts) and the client-side UI badges
 * (Sidebar/CalendarView/EventDetailsPopover) can never disagree about the
 * answer. Both sides evaluate the SAME `decideAutoJoin`/`joinBadgeOf` against
 * the same inputs; there is no second copy of the precedence rules anywhere.
 *
 * Pure + isomorphic on purpose: no `server-only`, no `lib/db` or `lib/calendar`
 * imports. Only types ride in from `lib/types`.
 */

/** Dispatch when a meeting's start is at most this far in the future. */
export const DISPATCH_LEAD_MS = 2 * 60_000;
/** Still join up to this long after start — covers missed/late ticks. */
export const DISPATCH_GRACE_MS = 10 * 60_000;

export interface JoinDecisionInput {
  /** Owner's connection rule. */
  rule: AutoJoinRule;
  /** Per-meeting override, if the owner set one from the calendar popover. */
  override?: AutoJoinOverride;
  /** True when every invitee other than the owner is in the org (see `isInternalCall`). */
  internal?: boolean;
  /** True when the connection owner organizes this event. */
  organizerSelf?: boolean;
  /** The connection owner's own RSVP to the event. */
  selfResponseStatus?: InvitedAttendee["responseStatus"];
}

export type JoinDecisionReason =
  | "internal_not_organizer"
  | "override_join"
  | "override_skip"
  | "declined"
  | "rule_all"
  | "rule_none"
  | "rule_organizer_only";

/**
 * An internal call (everyone invited is inside the organization) is the
 * organizer's to put the bot in. An invitee's own rule, override or hand-sent
 * bot must not bring it in: the organizer's calendar is the one that decides,
 * and when the organizer is not here (or we cannot tell who they are) nobody
 * agreed. The bot joined a daily Teams call through an invitee's
 * rule while its organizer was not on Meet at all.
 */
export function organizerMustAgree(m: {
  internal?: boolean;
  organizerSelf?: boolean;
}): boolean {
  return m.internal === true && m.organizerSelf !== true;
}

/**
 * Whether a call is internal: an invite list is known and nobody outside the
 * org is on it. Derived each time from the invitees, never stored. An unknown
 * list (a pasted link, an old row) is not internal, so the organizer guard
 * stays out of its way.
 */
export function isInternalCall(m: { invitedAttendees?: InvitedAttendee[] }): boolean {
  return m.invitedAttendees !== undefined && m.invitedAttendees.every((a) => a.isOrgMember);
}

/** The refusal's words, one copy for the route, the MCP tool and the UI. */
export const ORGANIZER_MUST_AGREE_NOTE =
  "This is an internal call and you are not its organizer. The notetaker joins an internal call " +
  "only when the organizer's own settings send it.";

/**
 * Should the bot record this meeting at all? Precedence, highest first:
 *  0. An internal call that this connection's owner does not organize never
 *     joins on their say-so (`organizerMustAgree`), whatever follows.
 *  1. An explicit per-meeting override is absolute — it trumps both the
 *     declined-invite skip and the connection rule (a human said so directly).
 *  2. The owner declined the invite → skip, regardless of rule (rule "all"
 *     shouldn't drag the bot into a call its owner isn't attending).
 *  3. The connection rule, evaluated against the meeting's organizer.
 */
export function decideAutoJoin(i: JoinDecisionInput): {
  join: boolean;
  reason: JoinDecisionReason;
} {
  if (organizerMustAgree(i)) return { join: false, reason: "internal_not_organizer" };
  if (i.override === "join") return { join: true, reason: "override_join" };
  if (i.override === "skip") return { join: false, reason: "override_skip" };

  if (i.selfResponseStatus === "declined") return { join: false, reason: "declined" };

  switch (i.rule) {
    case "all":
      return { join: true, reason: "rule_all" };
    case "none":
      return { join: false, reason: "rule_none" };
    case "organizer_only":
      return { join: i.organizerSelf === true, reason: "rule_organizer_only" };
  }
}

/**
 * The override to store so this meeting's outcome becomes `desired`. When the
 * bare rule already gives that outcome the answer is `null` — clear the
 * override, so the meeting follows the rule again instead of pinning a
 * redundant one. Shared by every "record this meeting" control (the calendar
 * popover's switch, the meeting page's button) so they flip the same way.
 */
export function overrideForDesired(
  m: Pick<Meeting, "invitedAttendees" | "organizerSelf" | "selfResponseStatus">,
  rule: AutoJoinRule,
  desired: boolean
): AutoJoinOverride | null {
  const ruleSaysJoin = decideAutoJoin({
    rule,
    internal: isInternalCall(m),
    organizerSelf: m.organizerSelf,
    selfResponseStatus: m.selfResponseStatus,
  }).join;
  if (desired === ruleSaysJoin) return null;
  return desired ? "join" : "skip";
}

/** Time gate around a meeting's start, evaluated fresh at each tick. */
export type DispatchTiming = "early" | "due" | "missed";

/**
 * early:  start is more than DISPATCH_LEAD_MS in the future — not yet time.
 * due:    start is within [now - DISPATCH_GRACE_MS, now + DISPATCH_LEAD_MS] —
 *         dispatch now (covers both "about to start" and "started a bit ago,
 *         still worth catching").
 * missed: start is more than DISPATCH_GRACE_MS in the past — too late, the
 *         grace window has closed.
 */
export function dispatchTiming(startISO: string, nowMs: number): DispatchTiming {
  const delta = Date.parse(startISO) - nowMs; // positive = start is in the future
  if (delta > DISPATCH_LEAD_MS) return "early";
  if (delta < -DISPATCH_GRACE_MS) return "missed";
  return "due";
}

/** A late join is only worth it with at least this much of the call left. */
export const LATE_JOIN_MIN_REMAINING_MS = 5 * 60_000;

/**
 * Past the grace window but still worth joining — for a calendar change that
 * has only just reached us. The grace window is about the sweep catching a
 * call it already knew of; it says nothing about one moved onto "now" while it
 * runs. A meeting was moved to a start ten minutes gone, so every
 * row for it was born already `missed` and nobody got a bot until it was sent
 * by hand. Bounded by the event's own end, so nothing is sent into a call that
 * is over.
 */
export function joinableLate(startISO: string, durationSec: number, nowMs: number): boolean {
  const endMs = Date.parse(startISO) + Math.max(0, durationSec) * 1000;
  return nowMs < endMs - LATE_JOIN_MIN_REMAINING_MS;
}

/**
 * Full server-side dispatch predicate for one meeting row: gates on lifecycle
 * (upcoming + not yet dispatched), timing, and the join decision. `cancelled`
 * meetings are excluded by `status` alone; a declined invite is excluded
 * inside `decideAutoJoin`.
 *
 * `calendarJustChanged` is the sync's own pass over rows it created or moved
 * this tick: those may also go while the call is `joinableLate`.
 */
export function shouldDispatch(
  m: Pick<
    Meeting,
    | "status"
    | "botId"
    | "startedAt"
    | "durationSec"
    | "invitedAttendees"
    | "autoJoinOverride"
    | "organizerSelf"
    | "selfResponseStatus"
  >,
  rule: AutoJoinRule,
  nowMs: number,
  opts: { calendarJustChanged?: boolean } = {}
): boolean {
  if (m.status !== "upcoming" || m.botId !== null) return false;
  const timing = dispatchTiming(m.startedAt, nowMs);
  const late =
    timing === "missed" && opts.calendarJustChanged === true && joinableLate(m.startedAt, m.durationSec, nowMs);
  if (timing !== "due" && !late) return false;
  return decideAutoJoin({
    rule,
    override: m.autoJoinOverride,
    internal: isInternalCall(m),
    organizerSelf: m.organizerSelf,
    selfResponseStatus: m.selfResponseStatus,
  }).join;
}

/** UI badge, shared verbatim by Sidebar / MonthChip / DayColumn / popover. */
export type JoinBadge = "will_join" | "wont_join" | "cancelled" | null;

/**
 * The badge's human label — one copy, so a row in the list and the same
 * meeting's chip in the calendar can never word it differently. Used as visible
 * text, as a `title` note, and inside accessible names.
 */
export const BADGE_NOTE: Record<Exclude<JoinBadge, null>, string> = {
  will_join: "Will join",
  wont_join: "Won't join",
  cancelled: "Cancelled",
};

/**
 * `joinBadgeOf`, gated on the viewer's rule having loaded. `cancelled` needs no
 * rule to resolve, so it shows immediately; will/won't-join waits for a real
 * rule (`null` = not loaded / no connection) rather than flashing a guess at a
 * rule-"none" user. Every surface that badges a meeting goes through this —
 * the calendar's chips and blocks, and the sidebar's rows.
 */
export function badgeForViewer(
  m: Parameters<typeof joinBadgeOf>[0],
  viewerRule: AutoJoinRule | null
): JoinBadge {
  if (m.status === "cancelled") return "cancelled";
  return viewerRule ? joinBadgeOf(m, viewerRule) : null;
}

/**
 * Badge for one meeting row, independent of dispatch timing (the UI shows
 * this well before T-2min). `upcoming` meetings resolve via `decideAutoJoin`;
 * `cancelled` meetings always show "cancelled"; every other status (bot
 * already dispatched/live/done/failed) falls through to `null` so the caller
 * uses the ordinary `STATUS_META` treatment instead.
 */
export function joinBadgeOf(
  m: Pick<
    Meeting,
    "status" | "invitedAttendees" | "autoJoinOverride" | "organizerSelf" | "selfResponseStatus"
  >,
  rule: AutoJoinRule
): JoinBadge {
  if (m.status === "cancelled") return "cancelled";
  if (m.status !== "upcoming") return null;
  const { join } = decideAutoJoin({
    rule,
    override: m.autoJoinOverride,
    internal: isInternalCall(m),
    organizerSelf: m.organizerSelf,
    selfResponseStatus: m.selfResponseStatus,
  });
  return join ? "will_join" : "wont_join";
}
