/**
 * One request each, over `providerJson`. Mapping, paging budgets and which events to keep stay with the product.
 * This is the user-token surface; service accounts are `directory/google.ts`.
 */
import { providerJson, mapLimit, NO_RETRY, type ProviderCallOptions } from "./api.ts";
import { ProviderApiError } from "./errors.ts";

export const GOOGLE_CALENDAR_API = "https://www.googleapis.com/calendar/v3";
export const GOOGLE_GMAIL_API = "https://gmail.googleapis.com/gmail/v1";
export const GOOGLE_PEOPLE_API = "https://people.googleapis.com/v1";

type Call = ProviderCallOptions;
const get = <T>(url: string, token: string, opts?: Call) => providerJson<T>("google", url, token, opts);

function qs(params: Record<string, string | number | boolean | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : "";
}

export interface GoogleCalendarEvent {
  id: string;
  status?: string;
  summary?: string;
  description?: string;
  location?: string;
  hangoutLink?: string;
  htmlLink?: string;
  created?: string;
  iCalUID?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  organizer?: { email?: string; displayName?: string };
  attendees?: Array<{ email?: string; displayName?: string; responseStatus?: string; self?: boolean }>;
  conferenceData?: { entryPoints?: Array<{ entryPointType?: string; uri?: string }>; conferenceId?: string };
  [extra: string]: unknown;
}

export interface GoogleEventsPage {
  items?: GoogleCalendarEvent[];
  nextPageToken?: string;
  /** On the last page: where `syncToken` starts the next read from. */
  nextSyncToken?: string;
}

export interface ListEventsParams {
  /** Default `primary`. */
  calendarId?: string;
  timeMin?: string;
  timeMax?: string;
  /** Default true: recurring series expand into dated instances. */
  singleEvents?: boolean;
  orderBy?: "startTime" | "updated";
  maxResults?: number;
  showDeleted?: boolean;
  pageToken?: string;
  /** Only what changed since the read that answered it. Google refuses it beside a time window or an order. */
  syncToken?: string;
  /** Partial-response mask, to keep a 250-event page small. */
  fields?: string;
}

export function googleListEventsPage(token: string, p: ListEventsParams = {}, opts?: Call): Promise<GoogleEventsPage> {
  const calendar = encodeURIComponent(p.calendarId ?? "primary");
  const url =
    `${GOOGLE_CALENDAR_API}/calendars/${calendar}/events` +
    qs({
      timeMin: p.timeMin,
      timeMax: p.timeMax,
      singleEvents: p.singleEvents ?? true,
      orderBy: p.orderBy ?? (p.singleEvents === false ? undefined : "startTime"),
      maxResults: p.maxResults ?? 250,
      showDeleted: p.showDeleted ? true : undefined,
      pageToken: p.pageToken,
      syncToken: p.syncToken,
      fields: p.fields,
    });
  return get<GoogleEventsPage>(url, token, opts);
}

/** `truncated`: `maxPages` was hit with more pending, so a sync must not advance its watermark past the window. */
export async function googleListEventsAll(
  token: string,
  p: Omit<ListEventsParams, "pageToken"> = {},
  limits: { maxPages?: number } = {},
  opts?: Call,
): Promise<{ items: GoogleCalendarEvent[]; truncated: boolean }> {
  const maxPages = limits.maxPages ?? 4;
  const items: GoogleCalendarEvent[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const data = await googleListEventsPage(token, { ...p, pageToken }, opts);
    items.push(...(data.items ?? []));
    pageToken = data.nextPageToken;
    if (!pageToken) return { items, truncated: false };
  }
  return { items, truncated: true };
}

/**
 * Without a token, a first round over everything that ends after `since`. A change to a series is one change. A
 * token Google no longer takes is kind `not_found` (410): start again without it. `token` is null when `maxPages`
 * did not reach the end.
 */
export async function googleEventChanges(
  token: string,
  calendarId: string,
  from: { syncToken: string } | { since: string },
  opts?: Call & { maxPages?: number },
): Promise<{ count: number; token: string | null }> {
  let count = 0;
  let pageToken: string | undefined;
  for (let page = 0; page < (opts?.maxPages ?? 20); page++) {
    const data = await googleListEventsPage(
      token,
      {
        calendarId,
        singleEvents: false,
        showDeleted: true,
        maxResults: 2500,
        fields: "nextPageToken,nextSyncToken,items(id)",
        pageToken,
        ...("syncToken" in from ? { syncToken: from.syncToken } : { timeMin: from.since }),
      },
      opts,
    );
    count += data.items?.length ?? 0;
    if (data.nextSyncToken) return { count, token: data.nextSyncToken };
    pageToken = data.nextPageToken;
    if (!pageToken) break;
  }
  return { count, token: null };
}

/**
 * Google POSTs to `address` (public https) when the calendar changes, naming only `id` and `token`. There is no
 * renewal: a new channel replaces one about to expire.
 */
export async function googleWatchEvents(
  token: string,
  calendarId: string,
  channel: { id: string; token: string; address: string; ttlSeconds: number },
  opts?: Call,
): Promise<{ resourceId: string; expiresAt: Date }> {
  const made = await providerJson<{ resourceId: string; expiration?: string }>(
    "google",
    `${GOOGLE_CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events/watch`,
    token,
    {
      ...opts,
      method: "POST",
      body: { id: channel.id, type: "web_hook", token: channel.token, address: channel.address, params: { ttl: String(channel.ttlSeconds) } },
      retry: opts?.retry ?? NO_RETRY,
    },
  );
  const expires = Number(made.expiration);
  return { resourceId: made.resourceId, expiresAt: new Date(Number.isFinite(expires) && expires > 0 ? expires : Date.now() + channel.ttlSeconds * 1000) };
}

/** End a channel. One already gone is kind `not_found`. */
export async function googleStopChannel(token: string, channel: { id: string; resourceId: string }, opts?: Call): Promise<void> {
  await providerJson<null>("google", `${GOOGLE_CALENDAR_API}/channels/stop`, token, { ...opts, method: "POST", body: channel });
}

/** One event by id, wherever it is in time. Kind `not_found` when the calendar never had it; a deleted one answers `cancelled`. */
export function googleGetEvent(token: string, calendarId: string, eventId: string, opts?: Call): Promise<GoogleCalendarEvent> {
  return get<GoogleCalendarEvent>(`${GOOGLE_CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`, token, opts);
}

/** Insert an event. `body` is Google's event resource; a booking passes `conferenceData` and `conferenceDataVersion`. Not retried: a repeat would book twice. */
export function googleInsertEvent(
  token: string,
  calendarId: string,
  body: Record<string, unknown>,
  q: { conferenceDataVersion?: 0 | 1; sendUpdates?: "all" | "externalOnly" | "none" } = {},
  opts?: Call,
): Promise<GoogleCalendarEvent> {
  return providerJson<GoogleCalendarEvent>(
    "google",
    `${GOOGLE_CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events${qs(q)}`,
    token,
    { ...opts, method: "POST", body, retry: opts?.retry ?? NO_RETRY },
  );
}

/** Change only what `body` names of an event. `sendUpdates: "all"` tells its guests. */
export function googlePatchEvent(
  token: string,
  calendarId: string,
  eventId: string,
  body: Record<string, unknown>,
  q: { sendUpdates?: "all" | "externalOnly" | "none" } = {},
  opts?: Call,
): Promise<GoogleCalendarEvent> {
  return providerJson<GoogleCalendarEvent>(
    "google",
    `${GOOGLE_CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}${qs(q)}`,
    token,
    { ...opts, method: "PATCH", body },
  );
}

/** Remove an event. `sendUpdates: "all"` tells its guests. An event already gone (404, 410) is the caller's to treat as done. */
export async function googleDeleteEvent(
  token: string,
  calendarId: string,
  eventId: string,
  q: { sendUpdates?: "all" | "externalOnly" | "none" } = {},
  opts?: Call,
): Promise<void> {
  await providerJson<null>(
    "google",
    `${GOOGLE_CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}${qs(q)}`,
    token,
    { ...opts, method: "DELETE" },
  );
}

export interface GmailListPage {
  messages?: Array<{ id: string; threadId?: string }>;
  nextPageToken?: string;
  resultSizeEstimate?: number;
}

export function gmailListMessages(
  token: string,
  p: { q?: string; maxResults?: number; pageToken?: string; labelIds?: string[]; includeSpamTrash?: boolean },
  opts?: Call,
): Promise<GmailListPage> {
  return get<GmailListPage>(
    `${GOOGLE_GMAIL_API}/users/me/messages${qs({
      q: p.q,
      maxResults: p.maxResults,
      pageToken: p.pageToken,
      labelIds: p.labelIds?.join(","),
      includeSpamTrash: p.includeSpamTrash ? true : undefined,
    })}`,
    token,
    opts,
  );
}

export function gmailGetMessage<T = Record<string, unknown>>(
  token: string,
  id: string,
  format: "full" | "metadata" | "minimal" = "full",
  opts?: Call & { metadataHeaders?: readonly string[] },
): Promise<T> {
  const params = new URLSearchParams({ format });
  for (const h of opts?.metadataHeaders ?? []) params.append("metadataHeaders", h);
  return get<T>(`${GOOGLE_GMAIL_API}/users/me/messages/${encodeURIComponent(id)}?${params}`, token, opts);
}

/**
 * At most `concurrency` in flight: Gmail caps concurrent requests per user well below a 200-id window, and an
 * unbounded fan-out trips 429.
 */
export function gmailGetMessages<T = Record<string, unknown>>(
  token: string,
  ids: readonly string[],
  format: "full" | "metadata" | "minimal" = "full",
  concurrency = 5,
  opts?: Call & { metadataHeaders?: readonly string[] },
): Promise<T[]> {
  return mapLimit(ids, concurrency, (id) => gmailGetMessage<T>(token, id, format, opts));
}

/* Outreach mailbox (`outreachMailbox` only). */

const toBase64Url = (text: string): string => Buffer.from(text, "utf8").toString("base64url");
const fromBase64Url = (data: string): string => Buffer.from(data, "base64url").toString("utf8");

/** What Gmail answers for a sent or found message. */
export interface GmailMessageRef {
  id: string;
  threadId: string;
  labelIds?: string[];
}

/**
 * Sent with `raw`, so its own headers (`Message-ID`, `In-Reply-To`, both `List-Unsubscribe`) reach the recipient
 * untouched. Never retried: a repeat would send twice. Look for it by its Message-ID instead.
 */
export function gmailSendRaw(token: string, raw: string, threadId?: string | null, opts?: Call): Promise<GmailMessageRef> {
  return providerJson<GmailMessageRef>("google", `${GOOGLE_GMAIL_API}/users/me/messages/send`, token, {
    ...opts,
    method: "POST",
    body: { raw: toBase64Url(raw), ...(threadId ? { threadId } : {}) },
    retry: opts?.retry ?? NO_RETRY,
  });
}

/** The mailbox's address and its current history id: where a first read starts (what was there before is not read). */
export function gmailProfile(token: string, opts?: Call): Promise<{ emailAddress: string; historyId: string }> {
  return get<{ emailAddress: string; historyId: string }>(`${GOOGLE_GMAIL_API}/users/me/profile`, token, opts);
}

export interface GmailHistoryPage {
  history?: Array<{ id: string; messagesAdded?: Array<{ message: GmailMessageRef }> }>;
  nextPageToken?: string;
  /** The mailbox's history id now: the next read's start once every page is read. */
  historyId: string;
}

/** `messageAdded` only. A history id Gmail no longer keeps answers `not_found`: start again from `gmailProfile`'s. */
export function gmailHistorySince(
  token: string,
  historyId: string,
  p: { pageToken?: string; labelId?: string; maxResults?: number } = {},
  opts?: Call,
): Promise<GmailHistoryPage> {
  return get<GmailHistoryPage>(
    `${GOOGLE_GMAIL_API}/users/me/history${qs({
      startHistoryId: historyId,
      historyTypes: "messageAdded",
      labelId: p.labelId,
      maxResults: p.maxResults ?? 100,
      pageToken: p.pageToken,
    })}`,
    token,
    opts,
  );
}

/** One message's whole source (`format=raw`), decoded. */
export async function gmailGetRaw(token: string, id: string, opts?: Call): Promise<GmailMessageRef & { raw: string }> {
  const msg = await get<GmailMessageRef & { raw?: string }>(
    `${GOOGLE_GMAIL_API}/users/me/messages/${encodeURIComponent(id)}?format=raw`,
    token,
    opts,
  );
  return { id: msg.id, threadId: msg.threadId, ...(msg.labelIds ? { labelIds: msg.labelIds } : {}), raw: fromBase64Url(msg.raw ?? "") };
}

/** The message this mailbox holds with that Message-ID (Gmail's `rfc822msgid:` search, Sent and Trash included), or null. */
export async function gmailFindByMessageId(token: string, messageId: string, opts?: Call): Promise<GmailMessageRef | null> {
  const bare = messageId.trim().replace(/^<|>$/g, "");
  if (!bare || /[\s"]/.test(bare)) throw new ProviderApiError("google", "invalid", 0, null, undefined, "A Message-ID has no spaces or quotes");
  const page = await gmailListMessages(token, { q: `rfc822msgid:${bare}`, maxResults: 1, includeSpamTrash: true }, opts);
  const first = page.messages?.[0];
  return first ? { id: first.id, threadId: first.threadId ?? first.id } : null;
}

export interface GooglePeoplePage {
  people?: Array<Record<string, unknown>>;
  connections?: Array<Record<string, unknown>>;
  nextPageToken?: string;
}

/** Search the Workspace directory (profiles, then external contacts) for one address; a photo by email. */
export function googleSearchDirectory(token: string, query: string, opts?: Call): Promise<GooglePeoplePage> {
  const params = new URLSearchParams({ query, readMask: "emailAddresses,photos", pageSize: "3" });
  params.append("sources", "DIRECTORY_SOURCE_TYPE_DOMAIN_PROFILE");
  params.append("sources", "DIRECTORY_SOURCE_TYPE_DOMAIN_CONTACT");
  return get<GooglePeoplePage>(`${GOOGLE_PEOPLE_API}/people:searchDirectoryPeople?${params}`, token, opts);
}
