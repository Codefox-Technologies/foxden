import type { Visibility } from "@codefox/shared/access";
import type { AutoShareRule, Meeting, MeetingVisibility } from "./types";
import { visibilityOf } from "./types";

/**
 * The shared brain for "who can see this meeting the moment it is imported" —
 * one pure module, mirroring `lib/auto-join.ts`, so the server-side import path
 * (`materializeMeeting` in lib/sync.ts) and any client-side copy that explains
 * the rule can never disagree about the answer. There is no second copy of the
 * precedence rules anywhere.
 *
 * Pure + isomorphic on purpose: no `server-only`, no `lib/db` or `lib/calendar`
 * import, and no environment access. Only types ride in from `lib/types`.
 *
 * Two invariants this module exists to keep:
 *
 *  - **Externality never decides access.** A client call with four colleagues
 *    is an org meeting; a solo recruiter call is personal. `externals` is
 *    carried on the input so the matrix rows stay legible at the call site, but
 *    it is deliberately never read. Audience (`kind`) and Access
 *    (`visibility`) stay orthogonal by construction.
 *  - **This is an import-time decision only.** `decideAutoShare` is called when
 *    a calendar event first becomes a meeting row and never again — an existing
 *    row's visibility is never re-derived, so answering the share rule later
 *    cannot retroactively expose anything already recorded (`refreshMeeting`
 *    spreads the stored row first, which is what enforces that).
 */

export interface ShareDecisionInput {
  /**
   * The level a SHARED meeting lands on — the org's default, from the
   * Organization settings page.
   *
   * The matrix below decides *whether* to share; this decides *how widely*. The
   * two were the same question while the ladder had two rungs, because "shared"
   * could only ever mean `org`. With a middle rung an organization can say
   * "auto-shared calls go to admins, not to everybody" without changing a
   * single row of the precedence table.
   *
   * Defaults to `"org"`, which is what every existing install does today.
   *
   * `private` is a legal value here and is not treated specially: an org that
   * sets its default to `private` has said it wants nothing auto-shared, and
   * the honest reading of that is a private meeting, not a refusal.
   */
  sharedLevel?: Visibility;
  /**
   * Owner's connection rule. The column is nullable — `null` means "never
   * answered". A never-answered rule is private unless the org's admin has
   * chosen a default (`orgDefault`), so nobody is ever opted in silently.
   */
  rule: AutoShareRule | null;
  /**
   * The level an admin explicitly chose on the Organization settings page, or
   * null when the org never chose. Only read for a never-answered rule: the
   * owner has said nothing, so the org's own answer decides rather than the
   * private floor. An org that never chose keeps the floor.
   */
  orgDefault?: Visibility | null;
  /** Org members on the invite other than the connection owner (row 3). */
  orgPeers: number;
  /**
   * Attendees outside the org's domain. Recorded for legibility at the call
   * site; never read — externality does not decide access.
   */
  externals: number;
  /**
   * True when the connection owner organizes this event. Recorded for the same
   * reason as `externals` (it separates matrix rows 4 and 5); never read,
   * because both rows land on the same answer.
   */
  organizerSelf?: boolean;
  /**
   * The calendar organizer flagged the source event private on their own
   * calendar. Provider-neutral: derived from Google's `visibility` in
   * lib/calendar.ts and from Graph's `sensitivity` in lib/calendar-microsoft.ts,
   * and it reaches here as `UpcomingEvent.organizerPrivate` either way. Row 7:
   * we inherit that signal rather than second-guessing it.
   */
  organizerPrivate?: boolean;
}

/**
 * Access for one freshly imported calendar meeting. Precedence, highest first:
 *
 *  1. **Row 7** — the organizer flagged the event private in their calendar.
 *     Private, whatever the rule says (including `"all"`).
 *  2. **Row 8** — rule `"none"`: private. A never-answered rule lands on the
 *     org's chosen default (`orgDefault`), or private when the org never chose.
 *  3. **Row 3** — at least one org peer on the invite. Shared, whether or not
 *     there are also externals. This row is the whole feature. "Shared" is the
 *     org's `sharedLevel` — `org` unless an admin has said otherwise.
 *  4. Rule `"all"` — shared for everything else the bot joined (rows 4/5/6).
 *  5. **Rows 4/5/6** under `"internal"` — no org peers, so: private. The
 *     externals-only call, the call organized from outside the domain, and the
 *     solo focus block all land here.
 */
export function decideAutoShare(i: ShareDecisionInput): MeetingVisibility {
  const shared = i.sharedLevel ?? "org";
  if (i.organizerPrivate === true) return "private";
  if (i.rule === null) return i.orgDefault ?? "private";
  if (i.rule === "none") return "private";
  if (i.orgPeers >= 1) return shared;
  return i.rule === "all" ? shared : "private";
}

/**
 * N1 — should the meeting screen offer "N people from your org were in this
 * call. Share it with them?"
 *
 * True only when all of these hold:
 *  - the meeting landed private (an org-visible meeting has nothing to nudge);
 *  - it is finalized — `status: "done"`, i.e. the call ended and the recording
 *    was finalized, so the nudge never lands in front of a live call;
 *  - at least one org peer on the invite has an Arctic account to share with;
 *  - the owner hasn't already dismissed the nudge for this meeting (asked once,
 *    then never again);
 *  - the calendar organizer didn't flag the event private — row 7 is sticky,
 *    and all nudges are suppressed for it.
 */
export function shouldNudgeShare(
  m: Pick<
    Meeting,
    "visibility" | "status" | "organizerPrivate" | "shareNudgeDismissedAt"
  >,
  recallPeerCount: number,
): boolean {
  if (visibilityOf(m) !== "private") return false;
  if (m.status !== "done") return false;
  if (recallPeerCount < 1) return false;
  if (m.shareNudgeDismissedAt) return false;
  if (m.organizerPrivate === true) return false;
  return true;
}
