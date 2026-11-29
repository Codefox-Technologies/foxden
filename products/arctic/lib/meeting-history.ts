import "server-only";
import type { SessionCtx } from "./auth";
import { listMeetings } from "./db";
import { canViewMeeting, type Meeting } from "./types";

/**
 * "What did we say about this last week?" — the earlier instances of the
 * meeting you are currently in.
 *
 * `@arctic ask` and the app's Ask tab used to see exactly one transcript: the
 * meeting in front of them. That is wrong for the meetings people actually ask
 * about — a weekly sync, a daily standup — where half the question is history
 * ("did we not agree to do this on Monday?"). This module finds the previous
 * instances and hands back a COMPACT recap of each: the summaries, never the
 * transcripts. Three prior standups of raw transcript is 40k tokens of mostly
 * noise, and it would push the live conversation out of the window — which is
 * the thing the answer is mostly about.
 *
 * Series identity, in order:
 *  1. The calendar series. `Meeting.calendarEventId` is `${eventId}:${start}`,
 *     and Google's recurring instances carry the master id with a datetime
 *     suffix (`abc123_20260813T090000Z`), so stripping both yields one stable
 *     key across every occurrence.
 *  2. Failing that, the normalized title — which is what a bot dispatched by
 *     hand into "Daily standup" every morning has, and it is exactly how a
 *     human decides two calls are the same meeting.
 *
 * Scoped to the owner's own visible meetings via `listMeetings`, so the history
 * a call can see is the history its owner can already open in the app. When a
 * `viewer` asks (the app's Ask tab, where that may be a colleague rather than
 * the owner), it is also cut to what the viewer can open: a recap of a
 * meeting you could not read is that meeting's content, by another route.
 */

/** How many earlier instances are worth carrying. Beyond ~3 it is archaeology. */
const DEFAULT_LIMIT = 3;
const MAX_DECISIONS = 3;
const MAX_ACTIONS = 3;

export interface PriorMeeting {
  id: string;
  title: string;
  /** ISO start of that instance — the model is told to cite it. */
  startedAt: string;
  tldr: string;
  decisions: string[];
  actionItems: string[];
}

/**
 * The key two meetings share iff they are the same recurring meeting. Returns
 * null when neither a calendar series nor a usable title is available, which
 * means "this call has no series" rather than "match everything".
 */
export function seriesKey(m: Pick<Meeting, "calendarEventId" | "title">): string | null {
  const eventId = m.calendarEventId?.split(":")[0]?.trim();
  if (eventId) {
    // Recurring instance → master id. Both the timed (`_20260813T090000Z`) and
    // all-day (`_20260813`) shapes Google emits.
    return `cal:${eventId.replace(/_\d{8}(T\d{6}Z)?$/, "")}`;
  }
  const title = m.title
    ?.toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  // A generated placeholder ("google meet meeting") is shared by every ad-hoc
  // call on the deployment — treating that as a series would staple strangers'
  // meetings together, so it explicitly isn't one.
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
 * Earlier instances of `meeting`'s series, newest first. Empty when the call
 * has no series, no earlier instance, or none of them was ever summarized —
 * an unsummarized meeting contributes nothing but its title, and a title is
 * not an answer.
 *
 * With a `viewer`, an instance must be visible to the owner AND to the viewer.
 * The owner's own Ask reads exactly what it did before; a colleague's never
 * gains a meeting the owner cannot see, and loses the owner's private ones.
 */
export async function priorMeetings(
  meeting: Meeting,
  { viewer, limit = DEFAULT_LIMIT }: { viewer?: Pick<SessionCtx, "userId" | "email" | "role">; limit?: number } = {}
): Promise<PriorMeeting[]> {
  const key = seriesKey(meeting);
  if (!key || !meeting.orgId || !meeting.createdBy) return [];
  const owner = meeting.createdBy;
  const started = Date.parse(meeting.startedAt);

  // `listMeetings` returns newest-first and strips transcripts — which is
  // precisely the shape wanted here; the summaries survive the strip. The
  // owner filter is `listMeetings(orgId, owner)`'s own rule (no email, member
  // role) in its in-memory form, applied to the viewer's rows.
  const all = viewer
    ? (await listMeetings(meeting.orgId, viewer.userId, viewer.email, viewer.role)).filter((m) =>
        canViewMeeting(m, owner)
      )
    : await listMeetings(meeting.orgId, owner);
  return all
    .filter(
      (m) =>
        m.id !== meeting.id &&
        Date.parse(m.startedAt) < started &&
        seriesKey(m) === key &&
        !!m.summary?.tldr?.trim()
    )
    .slice(0, limit)
    .map(compact);
}

/**
 * Render prior instances for a model prompt. Empty string when there are none,
 * so callers can concatenate unconditionally.
 */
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
