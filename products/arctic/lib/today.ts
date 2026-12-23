import "server-only";
import { agreedSubject, readAgreedSubject, type TodayAsk, type TodayEntry, type TodayTick, type TodayTicked } from "@codefox/shared/contracts/today.ts";
import { createHash } from "node:crypto";
import { ownSchedule } from "./calendar-events";
import { besideMeetings } from "./calendar-items";
import { getMeeting, listMeetings } from "./db";
import { routeRequest } from "./mcp-kit";
import { patchMeetingRoute } from "./meeting-handlers";
import { carriedOnBoards } from "./on-boards";
import { resolveReader, type SuiteReader } from "./suite-read";
import type { ActionItem, Meeting } from "./types";
import { slugForMeeting } from "./utils";

/**
 * Only meetings the person may open, and only theirs: owned, or invited and not declined, never one merely
 * shared. Action items the notes gave them, due by then, unless the item is on a work board, because Today has
 * it from there. An all-day event, a cancelled or archived meeting, and an item with no date or no email for
 * its owner are left out.
 */
export async function meetingsToday({ user, day }: TodayAsk): Promise<{ items: TodayEntry[] }> {
  const me = await resolveReader(user);
  if (!me) return { items: [] };
  const email = me.email.toLowerCase();
  const isMe = (address: string | undefined) => address?.trim().toLowerCase() === email;
  const items: TodayEntry[] = [];
  const elsewhere = await carriedOnBoards();
  const meetings = await listMeetings(me.orgId, me.userId, me.email, me.role);
  for (const m of meetings) {
    if (m.archivedAt) continue;
    const title = m.title?.trim() || "Untitled meeting";
    const href = `/m/${slugForMeeting({ id: m.id, title: m.title ?? "" })}`;
    const start = new Date(m.startedAt);
    const invited = m.invitedAttendees?.find((a) => isMe(a.email));
    const mine = invited ? invited.responseStatus !== "declined" : m.createdBy === me.userId;
    if (mine && m.status !== "cancelled" && start >= day.start && start < day.end) {
      items.push({ id: m.id, kind: "meeting", title, detail: withWhom(m, isMe), at: start.toISOString(), due: null, href });
    }
    for (const a of m.summary?.actionItems ?? []) {
      if (a.done || !a.due || a.due > day.date || !isMe(a.ownerEmail) || !a.text?.trim() || elsewhere.has(`${m.id}:${a.id}`)) continue;
      items.push({ id: `${m.id}:${a.id}`, kind: "action_item", title: a.text, detail: title, at: null, due: a.due, href, of: subjectOf(m, a), can: ["done"] });
    }
  }
  for (const { event, allDay, startedAt } of besideMeetings(await ownSchedule(me.userId), meetings, me.userId).items) {
    if (allDay || Date.parse(startedAt) < day.start.getTime() || Date.parse(startedAt) >= day.end.getTime()) continue;
    // A provider's id can be longer than an item's may be. It opens the schedule, which has the event.
    const id = `event:${createHash("sha256").update(event.id).digest("hex").slice(0, 32)}`;
    items.push({ id, kind: "meeting", title: event.title, detail: event.location?.slice(0, 300) || null, at: startedAt, due: null, href: "/" });
  }
  return { items };
}

function withWhom(m: Meeting, isMe: (address: string | undefined) => boolean): string | null {
  const [first, ...rest] = (m.invitedAttendees ?? []).filter((a) => !isMe(a.email));
  if (!first) return null;
  const name = first.displayName?.trim() || first.email;
  return rest.length ? `${name} and ${rest.length} ${rest.length === 1 ? "other" : "others"}` : name;
}

/** An item's id is the hash Fennec keys its own tasks by; an older positional id says nothing. */
function subjectOf(m: Pick<Meeting, "id">, a: ActionItem): string | undefined {
  const key = /^ai_([0-9a-f]{12}(?:_\d+)?)$/.exec(a.id)?.[1];
  return key && agreedSubject(m.id, key);
}

/**
 * Saved as that person through `patchMeetingRoute`, so its access rule and CRM push apply. Only an item the
 * notes gave to them, in a meeting they may open.
 */
export async function tickActionItem(tick: TodayTick): Promise<TodayTicked | null> {
  const nothing = "id" in tick ? null : { changed: [], of: tick.of };
  const agreed = "id" in tick ? null : readAgreedSubject(tick.of);
  const [meetingId, itemId] = "id" in tick ? splitLast(tick.id) : agreed ? [agreed.meetingId, `ai_${agreed.key}`] : [];
  const me = await resolveReader(tick.user);
  if (!me || !meetingId || !itemId) return nothing;
  return inTurn(meetingId, async () => {
    const meeting = await getMeeting(meetingId, me.orgId, me.userId, me.email, me.role);
    const item = meeting?.summary?.actionItems.find((a) => a.id === itemId);
    if (!meeting || !item || item.ownerEmail?.trim().toLowerCase() !== me.email.toLowerCase()) return nothing;
    const of = subjectOf(meeting, item);
    if (!!item.done === tick.done) return { changed: [], of };
    await saveTick(me, meetingId, itemId, tick.done);
    return { changed: [`${meetingId}:${itemId}`], of };
  });
}

/** Must run inside {@link inTurn}. */
export async function saveTick(me: SuiteReader, meetingId: string, itemId: string, done: boolean): Promise<void> {
  const body = { summary: { actionItems: [{ id: itemId, done }] } };
  const saved = await patchMeetingRoute(me, routeRequest("PATCH", `/api/meetings/${encodeURIComponent(meetingId)}`, { body }), meetingId);
  if (!saved.ok) throw new Error(`the tick was not saved (${saved.status})`);
}

function splitLast(id: string): [string, string] {
  const at = id.lastIndexOf(":");
  return [id.slice(0, Math.max(at, 0)), id.slice(at + 1)];
}

/**
 * A tick rewrites the meeting's whole record, so two on one meeting go one after the other, or the first would
 * be lost.
 */
const turns = new Map<string, Promise<unknown>>();
export function inTurn<T>(meetingId: string, run: () => Promise<T>): Promise<T> {
  const mine = (turns.get(meetingId) ?? Promise.resolve()).then(run, run);
  turns.set(meetingId, mine);
  const leave = () => void (turns.get(meetingId) === mine && turns.delete(meetingId));
  mine.then(leave, leave);
  return mine;
}
