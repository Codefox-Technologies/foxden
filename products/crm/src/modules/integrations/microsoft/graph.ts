import { businessWallClock } from "@/common/business-days";
import { incrementalSlice } from "@/modules/integrations/google/auto-sync-core";
import { mapLimit, NO_RETRY } from "@codefox/shared/integrations/api";
import { ProviderApiError } from "@codefox/shared/integrations/errors";
import { GRAPH_BASE, GRAPH_PREFER, graphAll, graphBytes, graphJson, graphMe as graphMeShared } from "@codefox/shared/integrations/graph-api";
import { isAutoReply } from "@/modules/integrations/google/google-api";
import type {
  CalendarEvent,
  GmailMessage,
  GooglePerson,
  MessagePage,
  SearchEventsOpts,
  SearchMessagesOpts,
} from "@/modules/integrations/google/types";

/**
 * Microsoft Graph for Outlook mail and calendar, delegated (`/me`), plain
 * fetch; the rollup's window also reads a named mailbox as the app. Every reader maps Graph's shapes onto the SAME `GmailMessage` and
 * `CalendarEvent` the Google client returns, so the sync brain, the panel and
 * the signals have one shape to read whichever mailbox a person connected.
 *
 * Three Graph traps, each handled once here:
 *  - **Times without a zone.** `dateTimeTimeZone` is a bare wall clock plus a
 *    zone name. Every calendar request sends `Prefer: outlook.timezone="UTC"`,
 *    and `graphUtcIso` throws on anything else rather than guess an hour
 *    (Arctic's `lib/calendar-microsoft.ts` learnt this first).
 *  - **Ids that move.** A message's default id changes when it moves folder, so
 *    mail is read with `Prefer: IdType="ImmutableId"`; the stored id then still
 *    answers the synced-email check a month later.
 *  - **Paging links carry the token.** `@odata.nextLink` arrives in a response
 *    body and the next request carries the user's bearer token, so a link is
 *    followed only while it is still Graph's own origin.
 */

const ME = `${GRAPH_BASE}/me`;

/** Outlook answers four requests at once per mailbox and throttles the rest. */
const MAILBOX_CALLS = 4;

const MAIL_PREFER = GRAPH_PREFER.mail;
const CALENDAR_PREFER = GRAPH_PREFER.calendar;

interface GraphPage<T> {
  value?: T[];
  "@odata.nextLink"?: string;
}

interface GraphAddress {
  emailAddress?: { name?: string | null; address?: string | null };
}

export interface GraphMessage {
  id: string;
  /** Graph's derived type: `#microsoft.graph.eventMessage…` on a meeting invitation, a response or a cancellation. */
  "@odata.type"?: string | null;
  internetMessageId?: string | null;
  conversationId?: string | null;
  subject?: string | null;
  from?: GraphAddress | null;
  sender?: GraphAddress | null;
  toRecipients?: GraphAddress[] | null;
  ccRecipients?: GraphAddress[] | null;
  receivedDateTime?: string | null;
  sentDateTime?: string | null;
  bodyPreview?: string | null;
  body?: { contentType?: string | null; content?: string | null } | null;
  webLink?: string | null;
  isDraft?: boolean | null;
  parentFolderId?: string | null;
  internetMessageHeaders?: Array<{ name: string; value: string }> | null;
}

const MAIL_SELECT = [
  "id",
  "internetMessageId",
  "conversationId",
  "subject",
  "from",
  "sender",
  "toRecipients",
  "ccRecipients",
  "receivedDateTime",
  "sentDateTime",
  "bodyPreview",
  "body",
  "webLink",
  "isDraft",
  "parentFolderId",
  "internetMessageHeaders",
].join(",");

function person(a: GraphAddress | null | undefined): GooglePerson {
  const email = a?.emailAddress?.address?.trim().toLowerCase() || null;
  return { name: a?.emailAddress?.name?.trim() || null, email };
}

/** Rough HTML to text, for a body Graph sent as HTML despite the text preference. */
function textOf(body: GraphMessage["body"]): string {
  const content = body?.content ?? "";
  if ((body?.contentType ?? "").toLowerCase() !== "html") return content;
  return content
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .trim();
}

/**
 * One Graph message as the shape the Gmail client returns. `messageIdHeader` is
 * Graph's `internetMessageId`, the RFC Message-ID with its angle brackets, the
 * very value Gmail's header carries, so a thread seen in both mailboxes is one
 * ledger row. Automatic replies are read off the same RFC 3834 headers.
 */
export function toMailMessage(m: GraphMessage): GmailMessage {
  const header = (name: string) =>
    m.internetMessageHeaders?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value;
  return {
    id: m.id,
    threadId: m.conversationId ?? null,
    subject: m.subject?.trim() || "(no subject)",
    from: person(m.from ?? m.sender),
    to: (m.toRecipients ?? []).map(person),
    cc: (m.ccRecipients ?? []).map(person),
    receivedAt: m.receivedDateTime ?? m.sentDateTime ?? new Date().toISOString(),
    snippet: m.bodyPreview ?? "",
    body: textOf(m.body).slice(0, 20_000),
    webLink: m.webLink ?? null,
    messageIdHeader: m.internetMessageId ?? null,
    autoReply: isAutoReply(header("Auto-Submitted"), header("X-Autoreply")),
    calendarMail: /eventMessage/i.test(m["@odata.type"] ?? ""),
  };
}

/**
 * A query over the mailbox, built into a URL only at fetch time so the sync
 * can narrow it (`olderThan`) without parsing a string back.
 *  - `people`: KQL `$search` on `participants` (from, to, cc and bcc) for a
 *    chunk of contacts, bounded by `received` dates (inclusive, day-granular;
 *    the ledger absorbs the overlap). The backfill.
 *  - `window`: `$filter` on `receivedDateTime` over one incremental slice, the
 *    whole mailbox, matched to contacts locally. A six-hour slice of a mailbox
 *    is small, and the filter is exact to the second, which `$search` is not.
 */
export type GraphMailQuery =
  | { kind: "people"; clause: string; since: string; through?: string }
  | { kind: "window"; from: string; until: string };

// KQL reads a quote as the end of the `$search` value, parentheses as grouping
// and whitespace as a term break. Dropped rather than escaped, for the reason
// `gmailPeopleGroup` gives: such an address has never matched anything, and
// dropping cannot make Graph reject the whole query.
const KQL_SYNTAX = /["()\\\s]/;

/** `participants:a OR participants:b …`, minus addresses KQL would misparse; null when none is left. */
export function graphPeopleClause(emails: string[]): string | null {
  const terms = emails
    .map((e) => e.trim())
    .filter((e) => e && !KQL_SYNTAX.test(e))
    .map((e) => `participants:${e}`);
  return terms.length ? terms.join(" OR ") : null;
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** First-run backfill: 90-day contact chunks, the same chunking (and the same index contract) as Gmail's. */
export function graphBackfillQueries(contactEmails: string[], now = new Date(), chunkSize = 25): GraphMailQuery[] {
  const since = day(now.getTime() - 90 * 86_400_000);
  const out: GraphMailQuery[] = [];
  for (let i = 0; i < contactEmails.length; i += chunkSize) {
    const clause = graphPeopleClause(contactEmails.slice(i, i + chunkSize));
    if (clause) out.push({ kind: "people", clause, since });
  }
  return out;
}

/** Incremental tick: one exact slice of the whole mailbox, Gmail's slice arithmetic (`incrementalSlice`). */
export function graphIncrementalQueries(
  _contactEmails: string[],
  lastSyncAt: Date,
  now: Date,
): { queries: GraphMailQuery[]; until: Date } {
  const { from, until } = incrementalSlice(lastSyncAt, now);
  return { queries: [{ kind: "window", from: from.toISOString(), until: until.toISOString() }], until };
}

/**
 * The same query, limited to mail no newer than the oldest one a truncated page
 * reached, so a query too big for one page budget is walked backwards in time.
 * A day bound repeats that day (inclusive), which the ledger dedups.
 */
export function graphOlderThan(q: GraphMailQuery, oldestMs: number): GraphMailQuery {
  if (q.kind === "people") return { ...q, through: day(oldestMs) };
  return { ...q, until: new Date(oldestMs + 1).toISOString() };
}

/** The first page's URL for a query. */
export function graphMailUrl(q: GraphMailQuery, top = 50, select = MAIL_SELECT, owner = ME): string {
  if (q.kind === "window") {
    const filter = `receivedDateTime ge ${q.from} and receivedDateTime lt ${q.until}`;
    return (
      `${owner}/messages?$filter=${encodeURIComponent(filter)}&$orderby=${encodeURIComponent("receivedDateTime desc")}` +
      `&$top=${top}&$select=${select}`
    );
  }
  const bounds = [`received>=${q.since}`, ...(q.through ? [`received<=${q.through}`] : [])];
  const search = `"(${q.clause}) AND ${bounds.join(" AND ")}"`;
  return `${owner}/messages?$search=${encodeURIComponent(search)}&$top=${top}&$select=${MAIL_SELECT}`;
}

/**
 * Junk and Deleted Items, the folders Gmail's `-in:spam -in:trash` leaves out.
 * Asked once per mailbox per access token; a token lives an hour. The mailbox is
 * in the key because an application token reads several, each with its own ids.
 */
const excludedCache = new Map<string, Promise<Set<string>>>();
function excludedFolders(accessToken: string, owner = ME): Promise<Set<string>> {
  const key = `${owner} ${accessToken}`;
  let hit = excludedCache.get(key);
  if (!hit) {
    // ponytail: unbounded until 100 tokens, then cleared; an LRU if a process ever serves that many reps an hour.
    if (excludedCache.size > 100) excludedCache.clear();
    hit = Promise.all(
      ["junkemail", "deleteditems"].map((name) =>
        graphJson<{ id: string }>(accessToken, `${owner}/mailFolders/${name}?$select=id`, MAIL_PREFER)
          .then((f) => f.id)
          .catch(() => null),
      ),
    ).then((ids) => new Set(ids.filter((id): id is string => Boolean(id))));
    excludedCache.set(key, hit);
  }
  return hit;
}

/** Correspondence only: an unsent draft is not mail (the Gmail draft bug), nor is junk or the bin. */
export function isCorrespondence(m: GraphMessage, excluded: ReadonlySet<string>): boolean {
  return m.isDraft !== true && !(m.parentFolderId && excluded.has(m.parentFolderId));
}

/**
 * Drain a query through its paging links, up to `maxPages`. `truncated` means
 * the cap was hit and the caller must not advance a watermark past it.
 */
export async function graphSearchAll(
  accessToken: string,
  _accountEmail: string | null,
  q: GraphMailQuery,
  opts: { maxPages?: number } = {},
): Promise<{ items: GmailMessage[]; truncated: boolean }> {
  const maxPages = opts.maxPages ?? 20;
  const excluded = await excludedFolders(accessToken);
  const items: GmailMessage[] = [];
  const { items: raw, truncated } = await graphAll<GraphMessage>(accessToken, graphMailUrl(q), MAIL_PREFER, { maxPages });
  for (const m of raw) if (isCorrespondence(m, excluded)) items.push(toMailMessage(m));
  return { items, truncated };
}

/** The record panel's search: free text, else the subject's people, else the last 90 days. */
export async function graphSearchMessages(accessToken: string, opts: SearchMessagesOpts): Promise<MessagePage> {
  const limit = opts.limit ?? 25;
  const skip = opts.skip ?? 0;
  // Graph refuses `$skip` beside `$search`, so fetch skip+limit+1 and slice, as the Gmail panel does.
  const top = Math.min(skip + limit + 1, 100);
  const text = opts.query?.trim().replace(/["\\]/g, " ").trim();
  const clause = graphPeopleClause(opts.people.map((p) => p.email).filter((e): e is string => Boolean(e)));
  const url = text
    ? `${ME}/messages?$search=${encodeURIComponent(`"${text}"`)}&$top=${top}&$select=${MAIL_SELECT}`
    : clause
      ? `${ME}/messages?$search=${encodeURIComponent(`"${clause}"`)}&$top=${top}&$select=${MAIL_SELECT}`
      : graphMailUrl(
          { kind: "window", from: new Date(Date.now() - 90 * 86_400_000).toISOString(), until: new Date().toISOString() },
          top,
        );
  const [page, excluded] = await Promise.all([
    graphJson<GraphPage<GraphMessage>>(accessToken, url, MAIL_PREFER, { retry: NO_RETRY }),
    excludedFolders(accessToken),
  ]);
  const all = (page.value ?? []).filter((m) => isCorrespondence(m, excluded)).map(toMailMessage);
  return { items: all.slice(skip, skip + limit), hasMore: all.length > skip + limit };
}

/** Mail with these people over the last `days`, for the warmth signals. Empty when none of them is searchable. */
export async function graphRecentWindow(
  accessToken: string,
  opts: { emails: string[]; days?: number; max?: number },
): Promise<GmailMessage[]> {
  const clause = graphPeopleClause(opts.emails);
  if (!clause) return [];
  const url = graphMailUrl({ kind: "people", clause, since: day(Date.now() - (opts.days ?? 90) * 86_400_000) }, opts.max ?? 100);
  const [page, excluded] = await Promise.all([
    graphJson<GraphPage<GraphMessage>>(accessToken, url, MAIL_PREFER, { retry: NO_RETRY }),
    excludedFolders(accessToken),
  ]);
  return (page.value ?? []).filter((m) => isCorrespondence(m, excluded)).map(toMailMessage);
}

/** Enough of a message to count it: who and when, never a subject or a body. */
const ROLLUP_SELECT = "id,internetMessageId,from,sender,toRecipients,ccRecipients,receivedDateTime,isDraft,parentFolderId";

/**
 * A whole mailbox's recent window for the nightly engagement rollup, the newest
 * 200 as Gmail's `mailboxWindow` reads.
 *
 * ponytail: one page, Gmail's ceiling. A mailbox past 200 messages in 90 days is
 * counted on its newest 200; follow the paging link if the rollup ever needs more.
 *
 * `mailbox` is for an application token, which has no `/me`: the delegated read
 * and the application read are this one function, with the same retry and calls.
 */
export async function graphMailboxWindow(accessToken: string, mailbox?: string, days = 90): Promise<GmailMessage[]> {
  const owner = mailbox ? `${GRAPH_BASE}/users/${encodeURIComponent(mailbox)}` : ME;
  const until = new Date();
  const from = new Date(until.getTime() - days * 86_400_000);
  const url = graphMailUrl({ kind: "window", from: from.toISOString(), until: until.toISOString() }, 200, ROLLUP_SELECT, owner);
  const [page, excluded] = await Promise.all([
    graphJson<GraphPage<GraphMessage>>(accessToken, url, MAIL_PREFER),
    excludedFolders(accessToken, owner),
  ]);
  return (page.value ?? []).filter((m) => isCorrespondence(m, excluded)).map(toMailMessage);
}

/** What Outlook says about a synced message now, for Settings → Synced email. */
async function graphMessageStatus(
  accessToken: string,
  messageId: string,
): Promise<"draft" | "real" | "missing" | "error"> {
  try {
    const m = await graphJson<{ isDraft?: boolean }>(
      accessToken,
      `${ME}/messages/${encodeURIComponent(messageId)}?$select=isDraft`,
      MAIL_PREFER,
    );
    return m.isDraft ? "draft" : "real";
  } catch (err) {
    return err instanceof ProviderApiError && err.status === 404 ? "missing" : "error";
  }
}

/** Ask about several messages, as many at a time as the mailbox takes. */
export function graphMessageStatuses(accessToken: string, ids: string[]) {
  return mapLimit(ids, MAILBOX_CALLS, (id) => graphMessageStatus(accessToken, id));
}

interface GraphDateTime {
  dateTime: string;
  timeZone?: string;
}

/**
 * A Graph `dateTimeTimeZone` as UTC ISO. A zone other than UTC is a throw, not
 * a guess: every calendar request asks for UTC, and an hour-off meeting would
 * move a lead on the wrong day and raise a rebook for a meeting that is fine.
 */
export function graphUtcIso(dt: GraphDateTime): string {
  const zone = dt.timeZone?.trim();
  if (zone && zone.toUpperCase() !== "UTC") {
    throw new Error(`Microsoft Graph returned a non-UTC event time (timeZone=${zone}); the outlook.timezone="UTC" Prefer header was not honoured`);
  }
  const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(dt.dateTime) ? dt.dateTime : `${dt.dateTime}Z`;
  const ms = Date.parse(zoned);
  if (!Number.isFinite(ms)) throw new Error(`Microsoft Graph returned an unparsable time: ${dt.dateTime}`);
  return new Date(ms).toISOString();
}

export interface GraphEvent {
  id: string;
  iCalUId?: string | null;
  subject?: string | null;
  start?: GraphDateTime | null;
  end?: GraphDateTime | null;
  isAllDay?: boolean | null;
  isCancelled?: boolean | null;
  webLink?: string | null;
  createdDateTime?: string | null;
  location?: { displayName?: string | null } | null;
  onlineMeeting?: { joinUrl?: string | null } | null;
  onlineMeetingUrl?: string | null;
  organizer?: GraphAddress | null;
  attendees?: Array<GraphAddress & { status?: { response?: string | null } | null }> | null;
}

const EVENT_SELECT =
  "id,iCalUId,subject,start,end,isAllDay,isCancelled,webLink,createdDateTime,location,onlineMeeting,onlineMeetingUrl,organizer,attendees";

/**
 * The ledger key and `CalendarEvent.id` of an Outlook event: `ms:` and the
 * iCalendar UID. Not Graph's `id`, which is per mailbox: two reps on one
 * meeting would otherwise be two meetings. The UID is per occurrence of a
 * series, so a weekly call is one entry a week, as Google's instances are.
 */
export const OUTLOOK_EVENT_PREFIX = "ms:";

/** Graph's RSVP words on Google's four. The organiser's row reads accepted, as Google marks it. */
export function graphResponse(response: string | null | undefined): GooglePerson["responseStatus"] {
  switch (response?.trim().toLowerCase()) {
    case "accepted":
    case "organizer":
      return "accepted";
    case "declined":
      return "declined";
    case "tentativelyaccepted":
      return "tentative";
    case "none":
    case "notresponded":
      return "needsAction";
    default:
      return null;
  }
}

/**
 * An all-day event is a business day, as on the Google side: Graph sends it
 * as midnight, which is read as the business zone's midnight of that date.
 */
function graphWhen(dt: GraphDateTime | null | undefined, allDay: boolean): string {
  if (!dt?.dateTime) return "";
  return allDay ? businessWallClock(dt.dateTime.slice(0, 10), "00:00").toISOString() : graphUtcIso(dt);
}

/** One Graph event as the shape the Google client returns. A cancelled one keeps only what the reconciler reads. */
export function toCalendarEvent(e: GraphEvent): CalendarEvent {
  const allDay = e.isAllDay === true;
  return {
    id: `${OUTLOOK_EVENT_PREFIX}${e.iCalUId || e.id}`,
    status: e.isCancelled ? "cancelled" : null,
    created: e.createdDateTime ?? null,
    subject: e.subject?.trim() || "(no title)",
    organizer: person(e.organizer),
    attendees: (e.attendees ?? []).map((a) => ({ ...person(a), responseStatus: graphResponse(a.status?.response) })),
    start: graphWhen(e.start, allDay),
    end: graphWhen(e.end, allDay),
    location: e.location?.displayName ?? null,
    meetingUrl: e.onlineMeeting?.joinUrl ?? e.onlineMeetingUrl ?? null,
    webLink: e.webLink ?? null,
  };
}

/**
 * Events in the window, recurring series expanded (`calendarView`, Google's
 * `singleEvents=true`). Cancelled ones only with `showDeleted`; Graph has no
 * tombstone for an event the organiser deleted outright, which `graphEventsGone`
 * answers for the sync instead.
 */
export async function graphListEvents(accessToken: string, opts: SearchEventsOpts): Promise<CalendarEvent[]> {
  const now = Date.now();
  const start = new Date(now - (opts.daysBack ?? 7) * 86_400_000).toISOString();
  const end = new Date(now + (opts.daysAhead ?? 30) * 86_400_000).toISOString();
  const { items: raw } = await graphAll<GraphEvent>(
    accessToken,
    `${ME}/calendarView?startDateTime=${encodeURIComponent(start)}&endDateTime=${encodeURIComponent(end)}` +
      `&$orderby=${encodeURIComponent("start/dateTime")}&$top=250&$select=${EVENT_SELECT}`,
    CALENDAR_PREFER,
    { maxPages: 10 },
  );
  const wanted = new Set(opts.people.map((p) => p.email?.toLowerCase()).filter(Boolean));
  return raw
    .filter((e) => (e.isCancelled ? opts.showDeleted === true : true))
    .filter(
      (e) =>
        e.isCancelled ||
        wanted.size === 0 ||
        // The organiser too: Graph keeps them apart from the attendees, where Google lists them as one.
        [...(e.attendees ?? []), e.organizer].some((a) => a?.emailAddress?.address && wanted.has(a.emailAddress.address.toLowerCase())),
    )
    .map(toCalendarEvent)
    .filter((e) => e.start || e.status === "cancelled")
    .slice(0, opts.limit ?? 10);
}

/**
 * Which of these synced events are gone from the mailbox: deleted, or there and
 * cancelled. Asked by iCalendar UID, one call each, so an event merely moved
 * out of the sync window is found and kept.
 *
 * ponytail: `/me/events` holds single events, series masters and moved
 * occurrences, not an untouched occurrence of a series; such an occurrence only
 * leaves the window by being deleted or the window passing it, and the caller
 * only asks about events whose start is still inside the window.
 */
export async function graphEventsGone(accessToken: string, ids: string[]): Promise<Set<string>> {
  const gone = new Set<string>();
  const verdicts = await mapLimit(ids, MAILBOX_CALLS, async (id) => {
    const uid = id.startsWith(OUTLOOK_EVENT_PREFIX) ? id.slice(OUTLOOK_EVENT_PREFIX.length) : id;
    const filter = `iCalUId eq '${uid.replace(/'/g, "''")}'`;
    try {
      const page = await graphJson<GraphPage<{ isCancelled?: boolean }>>(
        accessToken,
        `${ME}/events?$filter=${encodeURIComponent(filter)}&$select=id,isCancelled&$top=5`,
        CALENDAR_PREFER,
      );
      return (page.value ?? []).every((e) => e.isCancelled === true);
    } catch {
      // "Could not ask" is never "gone": a cancellation raises a rebook task.
      return false;
    }
  });
  ids.forEach((id, i) => {
    if (verdicts[i]) gone.add(id);
  });
  return gone;
}

/**
 * A person's directory photo, or null when the directory has none: someone
 * outside the organisation, or inside it with no photo. Best-effort, as Google's
 * is, with one exception: a 403 is thrown, because it means the connection was
 * made before this permission was asked for and every other address will say the same.
 */
export async function graphPhotoByEmail(accessToken: string, email: string): Promise<ArrayBuffer | null> {
  try {
    return await graphBytes(accessToken, `${GRAPH_BASE}/users/${encodeURIComponent(email)}/photo/$value`, { retry: NO_RETRY });
  } catch (err) {
    if (err instanceof ProviderApiError && err.kind === "forbidden") throw err;
    return null;
  }
}

/** The connected mailbox's own address: Graph `/me` `mail`, else its UPN. Null on any failure. */
export function graphMe(accessToken: string): Promise<string | null> {
  return graphMeShared(accessToken).catch(() => null);
}
