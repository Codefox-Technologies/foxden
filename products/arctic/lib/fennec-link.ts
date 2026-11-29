import { fennecArcticMeetingPath } from "@codefox/shared/contracts/fennec-find.ts";
import { visibilityOf, type Meeting } from "@/lib/types";

/**
 * The link from an Arctic meeting to the record Fennec filed it on, or null when none should be drawn.
 *
 * Arctic cannot know Fennec's id for the record (Fennec answers the push before it matches), so the link goes to a
 * Fennec page that finds it when a person clicks, by the meeting id Arctic sent as `meetingId` (Fennec stores it as
 * `recallMeetingId`). Arctic keeps no record of a delivery (a delivered outbox row is deleted), so "delivered" is read
 * as "a meeting Arctic would send": the same rule `lib/crm-notify.ts` uses (written up, shared with the org, or any
 * rung while the scoped export is on). A meeting the push has not reached yet opens a Fennec page that says so.
 *
 * Pure, so the page that decides who sees the meeting stays the only gate: this never widens it.
 */
export function fennecMeetingLink(opts: {
  /** `originFor("fennec")`, passed only while the CRM bridge is wired; null otherwise. */
  origin: string | null | undefined;
  meeting: Pick<Meeting, "id" | "summary" | "visibility">;
  /** `scopedExportEnabled()`: the CRM also receives meetings not shared with the org. */
  scoped?: boolean;
}): string | null {
  const { origin, meeting } = opts;
  if (!origin) return null;
  if (!meeting.summary) return null;
  if (visibilityOf(meeting) !== "org" && !opts.scoped) return null;
  const path = fennecArcticMeetingPath(meeting.id);
  return path ? `${origin.replace(/\/+$/, "")}${path}` : null;
}
