import { fennecArcticMeetingPath } from "@codefox/shared/contracts/fennec-find.ts";
import { visibilityOf, type Meeting } from "@/lib/types";

/**
 * Null when no link should be drawn. Arctic does not know Fennec's id, so the link goes to a Fennec page that
 * finds the record by meeting id. Drawn for a meeting Arctic would send (the rule of `lib/crm-notify.ts`) with
 * someone from outside on it: Fennec never files an internal call. It adds no access.
 */
export function fennecMeetingLink(opts: {
  /** Null unless the CRM bridge is wired. */
  origin: string | null | undefined;
  meeting: Pick<Meeting, "id" | "summary" | "visibility" | "invitedAttendees">;
  /** The CRM also receives meetings not shared with the org. */
  scoped?: boolean;
}): string | null {
  const { origin, meeting } = opts;
  if (!origin) return null;
  if (!meeting.summary) return null;
  if (visibilityOf(meeting) !== "org" && !opts.scoped) return null;
  if (!(meeting.invitedAttendees ?? []).some((a) => !a.isOrgMember)) return null;
  const path = fennecArcticMeetingPath(meeting.id);
  return path ? `${origin.replace(/\/+$/, "")}${path}` : null;
}
