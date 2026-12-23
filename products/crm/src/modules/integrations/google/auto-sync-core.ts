import type { CalendarEvent, GmailMessage, GooglePerson } from "./types";

/** Pure: no database or API here, so it can be tested without an environment. */

export function matchMessage(msg: GmailMessage, byEmail: Map<string, string>): string[] {
  const ids = new Set<string>();
  for (const p of [msg.from, ...msg.to, ...(msg.cc ?? [])]) {
    const id = p.email ? byEmail.get(p.email.toLowerCase()) : undefined;
    if (id) ids.add(id);
  }
  return [...ids];
}

/** The organiser counts: they invited us. */
export function matchEvent(ev: CalendarEvent, byEmail: Map<string, string>): string[] {
  const ids = new Set<string>();
  for (const a of [...ev.attendees, ev.organizer]) {
    const id = a?.email ? byEmail.get(a.email.toLowerCase()) : undefined;
    if (id) ids.add(id);
  }
  return [...ids];
}

/**
 * Attendees are read after the organiser, so an attendee row wins: Google's organiser block carries no
 * `responseStatus`.
 */
export function eventResponses(
  ev: CalendarEvent,
  byEmail: Map<string, string>,
): Map<string, NonNullable<GooglePerson["responseStatus"]>> {
  const out = new Map<string, NonNullable<GooglePerson["responseStatus"]>>();
  for (const a of [ev.organizer, ...ev.attendees]) {
    const id = a?.email ? byEmail.get(a.email.toLowerCase()) : undefined;
    if (id && a?.responseStatus) out.set(id, a.responseStatus);
  }
  return out;
}

const BASE_FILTER = "-in:chats -in:spam -in:trash";

// ponytail: 6h slices. A `before:`-bounded window lets the caller advance the watermark to a time it fully
// drained, not to `now`, so a backlog walks forward instead of losing everything past the page cap. Widen
// if catch-up is too slow.
const SLICE_MS = 6 * 3600_000;

// Gmail's search reads `{}` as an OR group, `()` as grouping, `"` as a phrase, and splits on whitespace,
// and all but whitespace pass `normalizeEmail`. One `}` in an address closes the group early, and the
// whole group silently stops matching. ponytail: such an address is dropped; quote the term if a real
// contact ever needs one.
const GMAIL_SYNTAX = /[{}()"\s]/;

/**
 * Null when no usable address is left: `{}` is not a query, so each caller decides. Build every people
 * group here, or one goes unfiltered.
 */
export function gmailPeopleGroup(emails: string[]): string | null {
  const clause = emails
    // Trim before testing: `GMAIL_SYNTAX` includes `\s`, so an untrimmed test would drop a stored
    // "ada@acme.com " that the sync path, which trims, still syncs. Whitespace inside is still dropped.
    .map((e) => e.trim())
    .filter((e) => e && !GMAIL_SYNTAX.test(e))
    .map((e) => `from:${e} OR to:${e} OR cc:${e}`)
    .join(" OR ");
  return clause ? `{${clause}}` : null;
}

/** Contact-scoped, so a fetch never truncates on unrelated mail. */
function chunkedQueries(contactEmails: string[], window: string, chunkSize: number): string[] {
  const queries: string[] = [];
  for (let i = 0; i < contactEmails.length; i += chunkSize) {
    const group = gmailPeopleGroup(contactEmails.slice(i, i + chunkSize));
    // A chunk with nothing usable leaves the array and shifts later ones down one index. A backfill cursor
    // stored before that re-drains one chunk (harmless, the ledger dedups) or skips one. It takes `chunkSize`
    // unusable addresses in a row, and a placeholder query would cost a Gmail call every tick.
    if (!group) continue;
    queries.push(`${group} ${window} ${BASE_FILTER}`);
  }
  return queries;
}

/**
 * First run: 90-day chunks. The caller resumes by chunk index, so chunk 7 must be the same people next
 * tick: `syncableContacts` orders oldest first, which also puts a contact added mid-backfill at the end.
 */
export function backfillQueries(contactEmails: string[], chunkSize = 25): string[] {
  return chunkedQueries(contactEmails, "newer_than:90d", chunkSize);
}

/**
 * One bounded slice, so the caller can advance the watermark to `until`, a time it fully drained. The 2h
 * look-back overlaps the prior slice; the ledger absorbs it.
 */
export function incrementalQueries(
  contactEmails: string[],
  lastSyncAt: Date,
  now: Date,
  chunkSize = 25,
): { queries: string[]; until: Date } {
  const { from, until } = incrementalSlice(lastSyncAt, now);
  const window = `after:${Math.floor(from.getTime() / 1000)} before:${Math.ceil(until.getTime() / 1000)}`;
  return { queries: chunkedQueries(contactEmails, window, chunkSize), until };
}

/** [lastSync - 2h, that + 6h], clamped to `now`. Every provider walks the same slices. */
export function incrementalSlice(lastSyncAt: Date, now: Date): { from: Date; until: Date } {
  const from = lastSyncAt.getTime() - 2 * 3600_000;
  return { from: new Date(from), until: new Date(Math.min(from + SLICE_MS, now.getTime())) };
}

/**
 * Only calendar events. The event path nulls `activity_id` when Arctic's meeting replaces the stub, so if
 * that meeting is deleted the event is written again. A null `activity_id` on an email means somebody
 * retracted it: never re-record it, from any mailbox.
 */
export function shouldRerecord(
  itemKind: "email" | "event",
  activityId: string | null,
): boolean {
  return itemKind === "event" && activityId === null;
}
