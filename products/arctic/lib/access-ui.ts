import { VISIBILITY_COPY, type LevelCopy } from "@codefox/shared/access";
import { visibilityOf, type MeetingVisibility } from "./types";

/**
 * Every surface that shows or hides an access control decides it here. A single-tenant install
 * (`authConfigured === false`) has no audience, so controls are absent, not disabled; otherwise they are the
 * owner's only. No React and no `server-only`: client components import this.
 */

/**
 * In Arctic a private meeting means it: people invited to the call are not let in, only the owner and those
 * the owner shares it with by name (`canViewMeeting`). The suite's own words say otherwise for `private`, so
 * that blurb and audience are replaced.
 */
export const MEETING_VISIBILITY_COPY: Readonly<Record<MeetingVisibility, LevelCopy>> = {
  ...VISIBILITY_COPY,
  private: {
    ...VISIBILITY_COPY.private,
    blurb: "Only you, and anyone you share it with by name. People invited to the call cannot open it.",
    audience:
      "Visible to you and anyone you share it with by name. Not to people invited to the call, not to managers, and not to the Owner.",
  },
};

/**
 * `authConfigured` alone decides the single-tenant case, so `isOwner: true` from a synthetic identity cannot
 * bring the controls back.
 */
export function accessControlsVisible({
  authConfigured,
  isOwner,
}: {
  authConfigured: boolean;
  isOwner: boolean;
}): boolean {
  if (!authConfigured) return false;
  return isOwner;
}

/**
 * Names the audience, never the stored value. "Only you" is said only when it is true: a private meeting
 * shared with named people says so. The pickers pass no shares, because they label the level, not a meeting.
 */
export function accessLabel(
  visibility: MeetingVisibility | undefined,
  orgLabel: string,
  sharedWith?: readonly string[] | null,
): string {
  const level = visibilityOf({ visibility });
  if (level === "org") {
    const org = orgLabel.trim();
    return org ? `Everyone at ${org}` : "Everyone at your organization";
  }
  // "Managers" is the suite's word for the people who can manage the product.
  if (level === "admins") {
    const org = orgLabel.trim();
    return org ? `You and the managers at ${org}` : "You and your organization's managers";
  }
  const shared = (sharedWith ?? []).filter((e) => e.trim()).length;
  if (shared > 0) return `You and ${shared} ${shared === 1 ? "person" : "people"} you shared it with`;
  return "Only you";
}

/**
 * Whether this viewer may destroy or rewrite a meeting for everyone: delete it,
 * archive it, or remove parts of its transcript and notes.
 *
 * Owner only — and deliberately NOT admins. Seeing a meeting (an admin sees
 * every `admins`-level one) is not a licence to erase it from under its owner,
 * and an admin who could delete could also take a meeting away from the person
 * who recorded it. A meeting with no owner (single-tenant, or a row from before
 * `created_by` existed) stays manageable by whoever can see it, because there is
 * nobody else to ask. The web route, the MCP tools and the meeting screen all
 * read this one predicate.
 */
export function canManageMeeting(
  meeting: { createdBy?: string | null },
  viewerUserId: string | null | undefined,
): boolean {
  if (!meeting.createdBy) return true;
  return !!viewerUserId && meeting.createdBy === viewerUserId;
}

/**
 * The first write-up is open to anyone who can see the meeting. A re-run replaces the notes for everyone and
 * can bring back a line the owner removed, so it takes `canManageMeeting`. The web route, the MCP tool and the
 * screen all read this.
 */
export function canEnhanceMeeting(
  meeting: { createdBy?: string | null; summary?: unknown; enhancedNotes?: string | null },
  viewerUserId: string | null | undefined,
): boolean {
  const writtenUp = !!meeting.summary || !!meeting.enhancedNotes?.trim();
  return !writtenUp || canManageMeeting(meeting, viewerUserId);
}
