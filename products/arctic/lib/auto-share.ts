import type { Visibility } from "@codefox/shared/access";
import type { AutoShareRule, MeetingVisibility } from "./types";

/**
 * Pure: no `server-only`, no env. Two rules: outside attendees never decide access (`externals` is never
 * read), and this runs only when an event first becomes a meeting, so a rule chosen later can never expose
 * what is already recorded.
 */

export interface ShareDecisionInput {
  /**
   * The level a shared meeting gets: the org's default, `"org"` when unset. The rule decides whether to share,
   * this how widely. `private` is legal and means nothing is auto-shared.
   */
  sharedLevel?: Visibility;
  /** `null`: never answered, which is private unless an admin chose `orgDefault`. */
  rule: AutoShareRule | null;
  /** The level an admin chose, or null. Read only when the owner's rule was never answered. */
  orgDefault?: Visibility | null;
  /** Org members invited, other than the connection owner. */
  orgPeers: number;
  /** Never read: outside attendees do not decide access. */
  externals: number;
  /** Never read: it does not change the answer. */
  organizerSelf?: boolean;
  /** The organizer marked the event private in their own calendar (Google `visibility`, Graph `sensitivity`). */
  organizerPrivate?: boolean;
}

/**
 * Order matters. An event its organizer marked private stays private whatever the rule. Rule `"none"` is
 * private; never answered takes `orgDefault`, or private. Then an org peer on the invite means shared at
 * `sharedLevel`, outside guests or not. `"all"` shares the rest, `"internal"` keeps it private.
 */
export function decideAutoShare(i: ShareDecisionInput): MeetingVisibility {
  const shared = i.sharedLevel ?? "org";
  if (i.organizerPrivate === true) return "private";
  if (i.rule === null) return i.orgDefault ?? "private";
  if (i.rule === "none") return "private";
  if (i.orgPeers >= 1) return shared;
  return i.rule === "all" ? shared : "private";
}
