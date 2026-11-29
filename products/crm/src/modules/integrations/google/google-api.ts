import { NO_RETRY } from "@codefox/shared/integrations/api";
import {
  gmailGetMessages,
  gmailListMessages,
  googleListEventsAll,
  googleSearchDirectory,
} from "@codefox/shared/integrations/google-api";
import { featureScopes } from "@codefox/shared/integrations/scopes";
import { googleServiceAccountToken } from "@codefox/shared/directory/google";
import { businessWallClock } from "@/common/business-days";
import { env } from "@/config/env";
import { gmailPeopleGroup } from "./auto-sync-core";
import type {
  CalendarEvent,
  GmailMessage,
  GooglePerson,
  MessagePage,
  SearchEventsOpts,
  SearchMessagesOpts,
} from "./types";

/**
 * Real Google REST clients (Gmail, Calendar, People) — plain fetch, no
 * SDK. Every function takes an access token; per-user tokens come from
 * connection.ts, app-only tokens from `serviceAccountToken` below.
 */

function parseAddress(raw: string | undefined): GooglePerson {
  if (!raw) return {};
  const match = /^\s*"?([^"<]*)"?\s*<([^>]+)>\s*$/.exec(raw);
  if (match) return { name: match[1]?.trim() || null, email: match[2]?.trim().toLowerCase() };
  return { email: raw.trim().toLowerCase() };
}

function parseAddressList(raw: string | undefined): GooglePerson[] {
  if (!raw) return [];
  // Split on commas not inside quotes — good enough for address lists.
  return raw.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((part) => parseAddress(part.trim()));
}

interface GmailHeader { name: string; value: string }
interface GmailPayloadPart {
  mimeType?: string;
  body?: { data?: string };
  parts?: GmailPayloadPart[];
}
interface GmailApiMessage {
  id: string;
  threadId?: string;
  snippet?: string;
  internalDate?: string;
  labelIds?: string[];
  payload?: GmailPayloadPart & { headers?: GmailHeader[] };
}

/**
 * An unsent draft is not correspondence (Bastian: "email drafts are
 * saving in Fennec as sent email"). Gmail keeps drafts in the same message
 * store as real mail, so `users.messages.list` returns them alongside it and
 * NO search clause we send excludes them — `-in:chats -in:spam -in:trash`
 * (auto-sync-core) does not cover drafts, and a free-text panel query sets its
 * own filters anyway. So a half-written mail to a contact was hydrated and
 * persisted onto their timeline as `Email — <subject>`, indistinguishable from
 * one actually sent, and it counted as an outbound touch (the leads list reads
 * gmail-sourced notes in `lastContactedAtExpr`) — a lead nobody had written to
 * read as freshly contacted. Worse, Gmail mints a NEW message id on every
 * re-save of a draft, so one unsent mail re-posted itself on every edit.
 *
 * The label is the authoritative signal (a query operator is not), and it
 * rides along on both `format=full` and `format=metadata`, so the drop happens
 * here at the fetch — every consumer (timeline sync, import picker, warmth
 * signals, engagement rollup) is fixed at once and none of them can mistake a
 * draft for a message again.
 */
function notDraft(msg: GmailApiMessage): boolean {
  return !(msg.labelIds ?? []).includes("DRAFT");
}

function header(msg: GmailApiMessage, name: string): string | undefined {
  return msg.payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value;
}

/**
 * An automatic reply, by its headers (RFC 3834): an Auto-Submitted header
 * other than "no", or an X-Autoreply header. An out-of-office is not the
 * person writing back, so it never moves a lead to Contacted.
 */
export function isAutoReply(autoSubmitted: string | undefined, xAutoreply: string | undefined): boolean {
  if (xAutoreply !== undefined) return true;
  return autoSubmitted !== undefined && autoSubmitted.trim().toLowerCase() !== "no";
}

function textFromPayload(part: GmailPayloadPart | undefined): string {
  if (!part) return "";
  if (part.mimeType === "text/plain" && part.body?.data) {
    return Buffer.from(part.body.data, "base64url").toString("utf8");
  }
  for (const child of part.parts ?? []) {
    const text = textFromPayload(child);
    if (text) return text;
  }
  return "";
}

function toGmailMessage(msg: GmailApiMessage, accountEmail: string | null): GmailMessage {
  const receivedAt = msg.internalDate
    ? new Date(Number(msg.internalDate)).toISOString()
    : new Date().toISOString();
  return {
    id: msg.id,
    threadId: msg.threadId ?? null,
    subject: header(msg, "Subject") ?? "(no subject)",
    from: parseAddress(header(msg, "From")),
    to: parseAddressList(header(msg, "To")),
    cc: parseAddressList(header(msg, "Cc")),
    receivedAt,
    snippet: msg.snippet ?? "",
    body: textFromPayload(msg.payload).slice(0, 20_000),
    webLink: accountEmail
      ? `https://mail.google.com/mail/u/${accountEmail}/#all/${msg.id}`
      : `https://mail.google.com/mail/#all/${msg.id}`,
    messageIdHeader: header(msg, "Message-ID") ?? null,
    autoReply: isAutoReply(header(msg, "Auto-Submitted"), header(msg, "X-Autoreply")),
  };
}

/** Gmail search query: free-text OR "involving these people". */
function buildQuery(opts: SearchMessagesOpts): string {
  const q = opts.query?.trim();
  if (q) return q;
  const emails = opts.people.map((p) => p.email).filter((e): e is string => Boolean(e));
  // These addresses are `contacts.email` verbatim — service.ts's people
  // resolvers never call normalizeEmail — so `gmailPeopleGroup` is the only
  // thing standing between one mistyped address and a query that matches
  // nothing for the whole company. No usable address left falls through to the
  // same unscoped window as no address at all.
  return gmailPeopleGroup(emails) ?? "in:anywhere newer_than:90d";
}

export async function gmailSearchMessages(
  accessToken: string,
  accountEmail: string | null,
  opts: SearchMessagesOpts,
): Promise<MessagePage> {
  const limit = opts.limit ?? 25;
  const skip = opts.skip ?? 0;
  // Gmail pages by token, not offset — fetch skip+limit+1 ids and slice.
  const list = await gmailListMessages(
    accessToken,
    { q: buildQuery(opts), maxResults: Math.min(skip + limit + 1, 100) },
    { retry: NO_RETRY },
  );
  const ids = (list.messages ?? []).slice(skip, skip + limit);
  const hasMore = (list.messages ?? []).length > skip + limit;
  const fetched = await gmailGetMessages<GmailApiMessage>(accessToken, ids.map((m) => m.id), "full", 5, { retry: NO_RETRY });
  const items = fetched.filter(notDraft).map((msg) => toGmailMessage(msg, accountEmail));
  return { items, hasMore };
}

/**
 * Drain a Gmail search FULLY via pageToken — the background auto-sync path.
 * `gmailSearchMessages` above is offset-paged for the panel and structurally
 * caps at 100 (`maxResults=min(skip+limit+1,100)`, no pageToken); using it for
 * a whole-window sync silently drops everything past the newest 100. This walks
 * the pageToken chain (retrying 429/5xx, capped concurrency on the per-message
 * hydrate) up to `maxPages` pages. `truncated` means the cap was hit and the
 * caller must NOT advance its watermark past this query's window.
 */
export async function gmailSearchAll(
  accessToken: string,
  accountEmail: string | null,
  query: string,
  opts: { maxPages?: number } = {},
): Promise<{ items: GmailMessage[]; truncated: boolean }> {
  const maxPages = opts.maxPages ?? 20; // ≤ ~1000 messages per query per tick
  const items: GmailMessage[] = [];
  let pageToken: string | undefined;
  let pages = 0;
  do {
    const list = await gmailListMessages(accessToken, { q: query, maxResults: 50, pageToken });
    const page = await gmailGetMessages<GmailApiMessage>(accessToken, (list.messages ?? []).map((m) => m.id));
    items.push(...page.filter(notDraft).map((msg) => toGmailMessage(msg, accountEmail)));
    pageToken = list.nextPageToken;
    pages++;
  } while (pageToken && pages < maxPages);
  return { items, truncated: Boolean(pageToken) };
}

/** Lightweight metadata-only window fetch for signal computation. */
export async function gmailRecentWindow(
  accessToken: string,
  opts: { emails: string[]; days?: number; max?: number },
): Promise<GmailMessage[]> {
  const days = opts.days ?? 90;
  const group = gmailPeopleGroup(opts.emails);
  // Nothing searchable — including the pre-existing case of a subject whose
  // people have no email at all, which used to send a literal `{}`. Signals are
  // about THESE people, so an unscoped window would be worse than none.
  if (!group) return [];
  const q = `${group} newer_than:${days}d`;
  const list = await gmailListMessages(accessToken, { q, maxResults: opts.max ?? 100 }, { retry: NO_RETRY });
  // Bounded, not Promise.all: this list can be 100 ids, and an unbounded fan-out trips 429 RESOURCE_EXHAUSTED on a
  // large mailbox. It matters twice over with a deadline on every call: a request sitting in undici's connection
  // queue is already spending it, so a wide fan-out would abort healthy calls at the tail.
  const fetched = await gmailGetMessages<GmailApiMessage>(
    accessToken,
    (list.messages ?? []).map((m) => m.id),
    "metadata",
    5,
    { retry: NO_RETRY, metadataHeaders: ["From", "To", "Cc", "Subject", "Message-ID"] },
  );
  return fetched.filter(notDraft).map((msg) => toGmailMessage(msg, null));
}

/** Google's four, and nothing else: an unknown value reads as no answer. */
const RESPONSES = new Set(["accepted", "declined", "tentative", "needsAction"]);

interface CalendarApiEvent {
  id: string;
  status?: string;
  summary?: string;
  organizer?: { email?: string; displayName?: string };
  attendees?: Array<{ email?: string; displayName?: string; responseStatus?: string }>;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  location?: string;
  hangoutLink?: string;
  htmlLink?: string;
  /** RFC 3339: when the event was created. */
  created?: string;
}

export async function calendarSearchEvents(
  accessToken: string,
  opts: SearchEventsOpts,
): Promise<CalendarEvent[]> {
  const now = Date.now();
  const timeMin = new Date(now - (opts.daysBack ?? 7) * 86_400_000).toISOString();
  const timeMax = new Date(now + (opts.daysAhead ?? 30) * 86_400_000).toISOString();
  // singleEvents=true expands recurring series into dated instances. Drain the
  // pageToken chain (bounded): a single maxResults=250 page dropped events past
  // the first 250 RAW results in the window — before the attendee filter — so a
  // busy calendar silently lost its furthest-future meetings every tick.
  const { items: rawItems } = await googleListEventsAll(
    accessToken,
    { timeMin, timeMax, showDeleted: opts.showDeleted },
    { maxPages: 10 }, // <= ~2500 events per window per tick
    { retry: NO_RETRY },
  ) as { items: CalendarApiEvent[] };
  const wanted = new Set(opts.people.map((p) => p.email?.toLowerCase()).filter(Boolean));
  const events = rawItems
    .filter((e) =>
      // Cancelled payloads are sparse (often no attendees) — never filter them
      // out by attendee; the reconciler matches them by event id.
      e.status === "cancelled" ||
      wanted.size === 0 ||
      (e.attendees ?? []).some((a) => a.email && wanted.has(a.email.toLowerCase())),
    )
    .map(
      (e): CalendarEvent => ({
        id: e.id,
        status: e.status ?? null,
        created: e.created ?? null,
        subject: e.summary ?? "(no title)",
        organizer: { email: e.organizer?.email ?? null, name: e.organizer?.displayName ?? null },
        attendees: (e.attendees ?? []).map((a) => ({
          email: a.email ?? null,
          name: a.displayName ?? null,
          responseStatus: RESPONSES.has(a.responseStatus ?? "")
            ? (a.responseStatus as GooglePerson["responseStatus"])
            : null,
        })),
        // An all-day event is a business day, not a UTC one: at UTC midnight
        // a New York workshop sat on the evening before, on the timeline and
        // on the panel alike.
        start: e.start?.dateTime ?? (e.start?.date ? businessWallClock(e.start.date, "00:00").toISOString() : ""),
        end: e.end?.dateTime ?? (e.end?.date ? businessWallClock(e.end.date, "00:00").toISOString() : ""),
        location: e.location ?? null,
        meetingUrl: e.hangoutLink ?? null,
        webLink: e.htmlLink ?? null,
      }),
    )
    // Keep events with a start, plus cancelled ones (which may have none) so the
    // caller can remove their stubs.
    .filter((e) => e.start || e.status === "cancelled");
  return events.slice(0, opts.limit ?? 10);
}

/** People API: photo URL for an email via directory search (Workspace). */
export async function peoplePhotoByEmail(
  accessToken: string,
  email: string,
): Promise<string | null> {
  try {
    const data = (await googleSearchDirectory(accessToken, email, { retry: NO_RETRY })) as {
      people?: Array<{
        emailAddresses?: Array<{ value?: string }>;
        photos?: Array<{ url?: string; default?: boolean }>;
      }>;
    };
    for (const person of data.people ?? []) {
      const matches = (person.emailAddresses ?? []).some(
        (e) => e.value?.toLowerCase() === email.toLowerCase(),
      );
      if (!matches) continue;
      const photo = (person.photos ?? []).find((p) => p.url && !p.default);
      if (photo?.url) return photo.url;
    }
  } catch {
    // Directory search is best-effort — external contacts simply have no photo.
  }
  return null;
}

interface ServiceAccountKey {
  client_email: string;
  private_key: string;
}

function saKey(): ServiceAccountKey {
  const b64 = env().GOOGLE_SA_KEY_BASE64;
  if (!b64) throw new Error("GOOGLE_SA_KEY_BASE64 not configured");
  return JSON.parse(Buffer.from(b64, "base64").toString("utf8")) as ServiceAccountKey;
}

/**
 * Access token impersonating `subject` through the service account's
 * domain-wide delegation (the shared JWT-bearer grant). The key file's own
 * `token_uri` is not read: the assertion only ever goes to Google's token
 * endpoint.
 */
function serviceAccountToken(subject: string, scopes: string[]): Promise<string> {
  return googleServiceAccountToken({ key: saKey(), subject, scopes });
}

/** Whole-mailbox recent window via app-only token (engagement rollup). */
export async function mailboxWindow(mailbox: string, days = 90): Promise<GmailMessage[]> {
  const token = await serviceAccountToken(mailbox, [...featureScopes("google", "gmail")]);
  const list = await gmailListMessages(token, { q: `newer_than:${days}d -in:chats`, maxResults: 200 }, { retry: NO_RETRY });
  const fetched = await gmailGetMessages<GmailApiMessage>(
    token,
    (list.messages ?? []).map((m) => m.id),
    "metadata",
    5,
    { metadataHeaders: ["From", "To", "Cc", "Message-ID"] },
  );
  return fetched.filter(notDraft).map((msg) => toGmailMessage(msg, null));
}
