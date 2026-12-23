import type {
  AutoJoinOverride,
  AutoJoinRule,
  InvitedAttendee,
  Meeting,
} from "./types";

/**
 * The server's dispatch and the client's badges both decide here, so they cannot disagree. Pure: only types
 * from `lib/types`, no `server-only`.
 */

/** At most this far ahead of the start. */
export const DISPATCH_LEAD_MS = 2 * 60_000;
/** At most this long after the start: covers missed or late ticks. */
export const DISPATCH_GRACE_MS = 10 * 60_000;

export interface JoinDecisionInput {
  rule: AutoJoinRule;
  override?: AutoJoinOverride;
  /** Every invitee other than the owner is in the org. */
  internal?: boolean;
  /** The connection owner organizes this event. */
  organizerSelf?: boolean;
  /** The connection owner's own answer. */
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
 * Only the organizer may put the bot in an internal call, never an invitee's rule, override or hand-sent bot.
 * An unknown organizer, or one who is not here, means nobody agreed.
 */
export function organizerMustAgree(m: {
  internal?: boolean;
  organizerSelf?: boolean;
}): boolean {
  return m.internal === true && m.organizerSelf !== true;
}

/**
 * Derived from the invitees each time, never stored. An unknown list (a pasted link, an old row) is not
 * internal.
 */
export function isInternalCall(m: { invitedAttendees?: InvitedAttendee[] }): boolean {
  return m.invitedAttendees !== undefined && m.invitedAttendees.every((a) => a.isOrgMember);
}

export const ORGANIZER_MUST_AGREE_NOTE =
  "This is an internal call and you are not its organizer. The notetaker joins an internal call " +
  "only when the organizer's own settings send it.";

/**
 * Order matters: `organizerMustAgree` first, then the owner's per-meeting override, then a declined invite
 * (skip, even under rule "all"), then the connection rule.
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
 * `null` when the rule alone already gives that outcome: the meeting then follows the rule instead of pinning
 * a redundant override.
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

export type DispatchTiming = "early" | "due" | "missed";

/**
 * `early`: starts more than DISPATCH_LEAD_MS from now. `due`: dispatch now. `missed`: started more than
 * DISPATCH_GRACE_MS ago.
 */
export function dispatchTiming(startISO: string, nowMs: number): DispatchTiming {
  const delta = Date.parse(startISO) - nowMs; // Positive: the start is in the future.
  if (delta > DISPATCH_LEAD_MS) return "early";
  if (delta < -DISPATCH_GRACE_MS) return "missed";
  return "due";
}

/** A late join is only worth it with at least this much of the call left. */
const LATE_JOIN_MIN_REMAINING_MS = 5 * 60_000;

/**
 * Only for a calendar change that has just reached us, such as a running meeting moved onto "now": the grace
 * window would call it missed at birth. Bounded by the event's own end.
 */
export function joinableLate(startISO: string, durationSec: number, nowMs: number): boolean {
  const endMs = Date.parse(startISO) + Math.max(0, durationSec) * 1000;
  return nowMs < endMs - LATE_JOIN_MIN_REMAINING_MS;
}

/**
 * `calendarJustChanged`: the sync created or moved this row in this tick, so it may also go while the call is
 * `joinableLate`.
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

/** null: no badge. */
export type JoinBadge = "will_join" | "wont_join" | "cancelled" | null;

/** Visible text, `title` and accessible names all use this. */
export const BADGE_NOTE: Record<Exclude<JoinBadge, null>, string> = {
  will_join: "Will join",
  wont_join: "Won't join",
  cancelled: "Cancelled",
};

/**
 * `cancelled` shows at once; the others wait for the viewer's rule (`null`: not loaded, or no connection)
 * rather than guess.
 */
export function badgeForViewer(
  m: Parameters<typeof joinBadgeOf>[0],
  viewerRule: AutoJoinRule | null
): JoinBadge {
  if (m.status === "cancelled") return "cancelled";
  return viewerRule ? joinBadgeOf(m, viewerRule) : null;
}

/** `null` for a meeting past `upcoming`: the caller shows its `STATUS_META` instead. */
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
