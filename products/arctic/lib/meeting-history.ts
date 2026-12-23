import "server-only";
import type { SessionCtx } from "./auth";
import { listMeetings } from "./db";
import { canViewMeeting, visibilityOf, type Meeting } from "./types";

/**
 * Summaries of the series' earlier meetings, never transcripts, which would push the live conversation out of
 * the model's window. Only what the owner can open, cut further to what a `viewer` can: a recap is that
 * meeting's content by another route.
 */

const DEFAULT_LIMIT = 3;
const MAX_DECISIONS = 3;
const MAX_ACTIONS = 3;

export interface PriorMeeting {
  id: string;
  title: string;
  /** ISO; the model is told to cite it. */
  startedAt: string;
  tldr: string;
  decisions: string[];
  actionItems: string[];
}

/** The calendar series, else the normalized title. Null means "no series", never "match everything". */
export function seriesKey(m: Pick<Meeting, "calendarEventId" | "title">): string | null {
  const eventId = m.calendarEventId?.split(":")[0]?.trim();
  if (eventId) {
    // Google adds `_20260813T090000Z` (timed) or `_20260813` (all-day) to the master id.
    return `cal:${eventId.replace(/_\d{8}(T\d{6}Z)?$/, "")}`;
  }
  const title = m.title
    ?.toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  // Every ad-hoc call shares a generated title, so it is not a series.
  if (!title || /^(google meet|zoom|teams|simulated|untitled) meeting$/.test(title)) return null;
  return `title:${title}`;
}

const compact = (m: Meeting): PriorMeeting => ({
  id: m.id,
  title: m.title,
  startedAt: m.startedAt,
  tldr: m.summary?.tldr?.trim() || "",
  decisions: (m.summary?.decisions ?? []).slice(0, MAX_DECISIONS),
  actionItems: (m.summary?.actionItems ?? [])
    .slice(0, MAX_ACTIONS)
    .map((a) => `${a.text}${a.owner ? ` (${a.owner})` : ""}${a.done ? " [done]" : ""}`),
});

/**
 * Newest first. With a `viewer`, an instance must be visible to the owner and to the viewer. Without one, the
 * answer is posted in a call's chat for everyone, guests included, so no private instance is ever used.
 */
export async function priorMeetings(
  meeting: Meeting,
  { viewer, limit = DEFAULT_LIMIT }: { viewer?: Pick<SessionCtx, "userId" | "email" | "role">; limit?: number } = {}
): Promise<PriorMeeting[]> {
  const key = seriesKey(meeting);
  if (!key || !meeting.orgId || !meeting.createdBy) return [];
  const owner = meeting.createdBy;
  const started = Date.parse(meeting.startedAt);

  // Newest first, without transcripts. The owner filter is `listMeetings(orgId, owner)`'s own rule, applied to
  // the viewer's rows.
  const all = viewer
    ? (await listMeetings(meeting.orgId, viewer.userId, viewer.email, viewer.role)).filter((m) =>
        canViewMeeting(m, owner)
      )
    : await listMeetings(meeting.orgId, owner);
  return all
    .filter(
      (m) =>
        m.id !== meeting.id &&
        (viewer || visibilityOf(m) !== "private") &&
        Date.parse(m.startedAt) < started &&
        seriesKey(m) === key &&
        !!m.summary?.tldr?.trim()
    )
    .slice(0, limit)
    .map(compact);
}

/** "" when there are none. */
export function formatPriorMeetings(prior: PriorMeeting[]): string {
  if (prior.length === 0) return "";
  const blocks = prior.map((p) => {
    const lines = [`### ${p.startedAt.slice(0, 10)} — ${p.title}`, p.tldr];
    if (p.decisions.length) lines.push(`Decisions: ${p.decisions.join("; ")}`);
    if (p.actionItems.length) lines.push(`Actions: ${p.actionItems.join("; ")}`);
    return lines.join("\n");
  });
  return (
    "\n\n## Earlier meetings in this series (recaps, not transcripts)\n" +
    blocks.join("\n\n")
  );
}
