import type { CalendarEvent, GmailMessage, GooglePerson } from "./types";

/**
 * Pure matching/query logic for the background Gmail+Calendar sync — split
 * from auto-sync.ts (which owns the DB/API I/O) so it unit-tests without an
 * environment. See auto-sync.ts for the full design notes.
 */

/** Contact ids a message involves (from/to/cc vs the lowercased email map). */
export function matchMessage(msg: GmailMessage, byEmail: Map<string, string>): string[] {
  const ids = new Set<string>();
  for (const p of [msg.from, ...msg.to, ...(msg.cc ?? [])]) {
    const id = p.email ? byEmail.get(p.email.toLowerCase()) : undefined;
    if (id) ids.add(id);
  }
  return [...ids];
}

/** Contact ids attending an event (attendees + organizer — they invited us). */
export function matchEvent(ev: CalendarEvent, byEmail: Map<string, string>): string[] {
  const ids = new Set<string>();
  for (const a of [...ev.attendees, ev.organizer]) {
    const id = a?.email ? byEmail.get(a.email.toLowerCase()) : undefined;
    if (id) ids.add(id);
  }
  return [...ids];
}

/**
 * What each matched contact answered, when they answered. Attendees are read
 * after the organiser so an attendee row wins — the organiser block carries no
 * `responseStatus` of its own in Google's payload.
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

// ponytail: 6h incremental slices. A `before:`-bounded window (not an open-ended
// `after:`) lets the caller advance the watermark to a time it fully drained
// instead of to `now`, so a multi-day backlog walks forward ~1 tick per 6h
// rather than losing everything past the page cap. Widen if catch-up is too
// slow; the ledger dedups the 2h overlap.
const SLICE_MS = 6 * 3600_000;

// Gmail's search grammar reads `{}` as an OR group, `()` as grouping and `"` as
// a phrase, and it splits terms on whitespace — all of them legal in an address
// local part. `normalizeEmail` bars the whitespace but none of the punctuation,
// and the panel/signal paths (google-api.ts) don't even normalize: they take
// `contacts.email` raw. Interpolated into a group, one `}` closes it early and
// every term after becomes an AND, so the WHOLE group — up to 25 contacts on the
// backfill, a whole company on the panel — silently stops matching because of
// one address.
// ponytail: drop the address rather than quote it. It has never matched
// anything anyway, and dropping cannot make Gmail reject the query; quote the
// term (`from:"a{b}@x.com"`) if a real contact ever needs one of these.
const GMAIL_SYNTAX = /[{}()"\s]/;

/** Gmail's `{a OR b OR …}` people group, minus addresses Gmail would misparse.
 * Null when nothing usable is left — `{}` is not a query, so every caller has
 * to decide what "we have no searchable addresses" means for it rather than
 * send one. The single place any people group is built: three sites used to
 * interpolate this by hand and only one of them filtered. */
export function gmailPeopleGroup(emails: string[]): string | null {
  const clause = emails
    // Trim before testing, and emit the trimmed address. `GMAIL_SYNTAX`
    // includes `\s`, so an untrimmed test drops a stored "ada@acme.com " —
    // while the sync path runs the same contact through `normalizeEmail`, which
    // trims, and syncs them fine. That disagreement would leave one contact in
    // the sync set and invisible to the panel; and if they were the only person
    // on it, the panel would fall back to the rep's whole recent mailbox.
    // Genuine INTERNAL whitespace is still dropped, which is the case this
    // filter is for.
    .map((e) => e.trim())
    .filter((e) => e && !GMAIL_SYNTAX.test(e))
    .map((e) => `from:${e} OR to:${e} OR cc:${e}`)
    .join(" OR ");
  return clause ? `{${clause}}` : null;
}

/** Chunk contact emails into Gmail-sized OR groups scoped to a time window.
 * Every chunk's results are 100% contact-relevant, so the fetch never drowns in
 * (and never truncates on) unrelated mailbox volume — the reason both the
 * backfill and the incremental tick are contact-scoped rather than whole-mailbox. */
function chunkedQueries(contactEmails: string[], window: string, chunkSize: number): string[] {
  const queries: string[] = [];
  for (let i = 0; i < contactEmails.length; i += chunkSize) {
    const group = gmailPeopleGroup(contactEmails.slice(i, i + chunkSize));
    // A chunk with nothing usable left has no query to send, so it leaves the
    // array and every LATER chunk shifts down one index. That does dent
    // backfillQueries' "same index, same people" contract: if such a chunk
    // appears or disappears between ticks, a cursor stored before the change
    // points one chunk off, and the backfill re-drains one chunk (harmless —
    // the ledger dedups) or skips one (its history waits for the next
    // backfill). It takes `chunkSize` consecutive unusable addresses to happen
    // at all, and the alternative — a placeholder query — would cost a real
    // Gmail round-trip per tick forever to protect that.
    if (!group) continue;
    queries.push(`${group} ${window} ${BASE_FILTER}`);
  }
  return queries;
}

/** FIRST-RUN backfill: contact-scoped 90-day chunks. A plain recency window
 * would only see the newest ~100 raw mails and miss existing threads.
 *
 * The caller resumes an interrupted backfill by chunk index, so chunk 7 has to
 * be the same 25 people next tick as it was this tick. That ordering is the
 * caller's job — `syncableContacts` orders oldest-contact-first, which also
 * means a contact added mid-backfill appends at the end instead of shifting
 * chunks the cursor has already passed. The one thing that still shifts them is
 * a chunk going entirely unusable; see `chunkedQueries`. */
export function backfillQueries(contactEmails: string[], chunkSize = 25): string[] {
  return chunkedQueries(contactEmails, "newer_than:90d", chunkSize);
}

/**
 * Incremental tick: contact-scoped chunks over one bounded slice
 * [lastSync − 2h, lastSync − 2h + 6h] clamped to `now`. Contact-scoping keeps
 * each query's volume bounded (only contact mail, not the whole mailbox), and
 * the `before:` bound lets the caller advance the watermark to `until` — a time
 * it fully drained — so a backlog walks forward one slice per tick instead of
 * losing the oldest at the page cap. The 2h look-back overlaps the prior slice;
 * the ledger absorbs it.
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

/**
 * The one incremental slice, [lastSync − 2h, that + 6h] clamped to `now`, as
 * instants. Every provider walks the same slices, so a mailbox on Outlook
 * catches up at exactly Gmail's pace and its watermark means the same thing.
 */
export function incrementalSlice(lastSyncAt: Date, now: Date): { from: Date; until: Date } {
  const from = lastSyncAt.getTime() - 2 * 3600_000;
  return { from: new Date(from), until: new Date(Math.min(from + SLICE_MS, now.getTime())) };
}

/**
 * Whether a ledger row that exists but points at no activity should have its
 * activity written again.
 *
 * Only for calendar events. The event path nulls `activity_id` deliberately:
 * Arctic's richer meeting supersedes the stub, and if that meeting is later
 * deleted the event would otherwise have no timeline entry at all, so it is
 * re-created.
 *
 * Email is the opposite. A null `activity_id` on an email row means somebody
 * retracted it — `scripts/retract-synced-drafts.ts` clears the pointer and keeps
 * the row precisely so the message is never written again. Re-recording it would
 * undo the retraction on the next tick, and the ledger key is not per-user, so
 * any other rep whose mailbox still holds that Message-ID would be enough to
 * bring it back.
 *
 * This used to be a comment asserting "only the event path ever nulls
 * activityId, so a null here always means a vanished-Arctic stub, never an
 * email". The retraction lever made that false. Now it is the code.
 */
export function shouldRerecord(
  itemKind: "email" | "event",
  activityId: string | null,
): boolean {
  return itemKind === "event" && activityId === null;
}
