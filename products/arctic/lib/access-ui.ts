import { visibilityOf, type MeetingVisibility } from "./types";

/**
 * Who-can-see-this UI decisions, as pure functions.
 *
 * Every surface that shows (or hides) an access control reads it from here.
 * The reason this file exists at all: before it, the single-tenant install got
 * its "no access controls" behaviour by *accident* — `SharePopover` computed
 * `isOwner` from `useSession()`, and with no auth provider registered the
 * session was always empty, so the owner-only branch never rendered. That held
 * only for as long as nobody introduced a synthetic client-side user, which is
 * exactly the "one fake user picker" the spec forbids. An accident that can be
 * undone by an unrelated change is not a guarantee; a tested function is.
 *
 * Two rules, both encoded below:
 *   1. `authConfigured === false` means there is only ever one human. There is
 *      no audience to choose between, so no access control is meaningful —
 *      not disabled, not empty, absent.
 *   2. Access is owner-only. A non-owner never gets controls, even in a fully
 *      configured org; they get a read-only sentence (rendered by the caller).
 *
 * Isomorphic on purpose — no React, no `server-only`, no DB. It is imported by
 * client components and asserted on by unit tests in the same process.
 */

/**
 * Whether to render the who-can-see-this controls at all.
 *
 * Note the ordering: `authConfigured` is checked first and alone decides the
 * single-tenant case, so a caller cannot accidentally re-enable the controls by
 * passing `isOwner: true` from some synthetic system identity.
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
 * The persistent "who can see this" sentence.
 *
 * Product voice, not data model: it names the audience, never the mechanism.
 * The words the stored value uses — and the words the old chip leaked — do not
 * appear in the output, which `access-ui.test.ts` asserts as a string test so a
 * later copy edit cannot quietly reintroduce them.
 */
export function accessLabel(
  visibility: MeetingVisibility | undefined,
  orgLabel: string,
): string {
  const level = visibilityOf({ visibility });
  if (level === "org") {
    const org = orgLabel.trim();
    return org ? `Everyone at ${org}` : "Everyone at your organization";
  }
  // The middle rung names the audience the same way the other two do — by who
  // they are, not by the stored value. "Managers" is the word the sharing
  // choice uses for the people who can manage the product.
  if (level === "admins") {
    const org = orgLabel.trim();
    return org ? `You and the managers at ${org}` : "You and your organization's managers";
  }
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
 * Whether this viewer may run Enhance on a meeting.
 *
 * The first write-up is open to anyone who can see the meeting: nothing is
 * replaced, and a recorded call nobody summarized is the gap Enhance closes.
 * A re-run is different. It replaces the notes and summary for everyone, and
 * it rebuilds them from the transcript, so a line the owner removed from the
 * notes comes back. Once a write-up exists, re-running it takes
 * `canManageMeeting`, the same gate as removing parts. The web route, the MCP
 * tool and the meeting screen all read this one predicate.
 */
export function canEnhanceMeeting(
  meeting: { createdBy?: string | null; summary?: unknown; enhancedNotes?: string | null },
  viewerUserId: string | null | undefined,
): boolean {
  const writtenUp = !!meeting.summary || !!meeting.enhancedNotes?.trim();
  return !writtenUp || canManageMeeting(meeting, viewerUserId);
}
