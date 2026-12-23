/**
 * On a user's or an app's token, over `providerJson`. A product's own query arrives as a URL under `GRAPH_BASE`.
 * Directory reads are `directory/graph.ts`.
 */
import { NO_RETRY, providerBytes, providerJson, type ProviderCallOptions } from "./api.ts";
import { ProviderApiError } from "./errors.ts";

export const GRAPH_ORIGIN = "https://graph.microsoft.com";
export const GRAPH_BASE = `${GRAPH_ORIGIN}/v1.0`;

type Call = ProviderCallOptions;

/** The `Prefer` values the products send: UTC times for events, text bodies and immutable ids for mail. */
export const GRAPH_PREFER = {
  calendar: 'outlook.timezone="UTC"',
  mail: 'outlook.body-content-type="text", IdType="ImmutableId"',
} as const;

export interface GraphPage<T> {
  value?: T[];
  "@odata.nextLink"?: string;
}

/**
 * Throws when the link is not Graph's: a bearer token must not follow it off-origin, and a quiet short read would
 * look complete.
 */
export function graphNextLink(link: string): string {
  let u: URL;
  try {
    u = new URL(link);
  } catch {
    throw new Error(`Microsoft Graph returned an unparsable @odata.nextLink: ${link}`);
  }
  if (u.origin !== GRAPH_ORIGIN) throw new Error(`Microsoft Graph returned an off-origin @odata.nextLink (${u.origin})`);
  return u.toString();
}

export function graphJson<T>(token: string, url: string, prefer?: string, opts?: Call): Promise<T> {
  return providerJson<T>("microsoft", url, token, { ...opts, headers: { ...(prefer ? { Prefer: prefer } : {}), ...(opts?.headers ?? {}) } });
}

export function graphBytes(token: string, url: string, opts?: Call): Promise<ArrayBuffer> {
  return providerBytes("microsoft", url, token, opts);
}

/** Follow `@odata.nextLink` up to `maxPages`. `truncated` says the cap was hit with more pending. */
export async function graphAll<T>(
  token: string,
  firstUrl: string,
  prefer: string | undefined,
  limits: { maxPages?: number } = {},
  opts?: Call,
): Promise<{ items: T[]; truncated: boolean }> {
  const maxPages = limits.maxPages ?? 4;
  const items: T[] = [];
  let url: string | undefined = firstUrl;
  for (let page = 0; page < maxPages && url; page++) {
    const data: GraphPage<T> = await graphJson<GraphPage<T>>(token, url, prefer, opts);
    items.push(...(data.value ?? []));
    const next: string | undefined = data["@odata.nextLink"];
    url = next ? graphNextLink(next) : undefined;
  }
  return { items, truncated: Boolean(url) };
}

/**
 * `mail`, else the UPN: for a B2B guest the id_token may carry only a `#EXT#` UPN. Null on a refusal other than a
 * dead token, so a missing `User.Read` falls back to the id_token's address; a dead token still throws.
 */
export async function graphMe(token: string, opts?: Call): Promise<string | null> {
  try {
    const me = await graphJson<{ mail?: string | null; userPrincipalName?: string | null }>(
      token,
      `${GRAPH_BASE}/me?$select=mail,userPrincipalName`,
      undefined,
      opts,
    );
    const address = me?.mail || me?.userPrincipalName || null;
    return address ? address.toLowerCase() : null;
  } catch (err) {
    if (err instanceof ProviderApiError && err.kind === "auth_revoked") throw err;
    return null;
  }
}

/**
 * Without `link`, a first round over `window`. Graph sends whole events here, so keep the window short: a change
 * outside it still counts, as a removal. `owner` is `me` or `users/<address>`. A link Graph no longer takes is
 * kind `not_found` (410). `link` is null when `maxPages` did not reach the end.
 */
export async function graphCalendarChanges(
  token: string,
  owner: string,
  from: { link: string } | { start: string; end: string },
  opts?: Call & { maxPages?: number },
): Promise<{ count: number; link: string | null }> {
  let url =
    "link" in from
      ? graphNextLink(from.link)
      : `${GRAPH_BASE}/${owner}/calendarView/delta?startDateTime=${encodeURIComponent(from.start)}&endDateTime=${encodeURIComponent(from.end)}`;
  let count = 0;
  for (let page = 0; page < (opts?.maxPages ?? 20); page++) {
    const data = await graphJson<GraphPage<unknown> & { "@odata.deltaLink"?: string }>(token, url, `${GRAPH_PREFER.calendar}, odata.maxpagesize=100`, opts);
    count += data.value?.length ?? 0;
    if (data["@odata.deltaLink"]) return { count, link: graphNextLink(data["@odata.deltaLink"]) };
    if (!data["@odata.nextLink"]) break;
    url = graphNextLink(data["@odata.nextLink"]);
  }
  return { count, link: null };
}

export interface GraphSubscription {
  id: string;
  expirationDateTime: string;
  notificationUrl?: string;
  resource?: string;
}

/**
 * Graph calls `notificationUrl` (public https) with a `validationToken` before it answers this. Calendars allow
 * just under seven days; `graphRenewSubscription` extends.
 */
export function graphSubscribe(
  token: string,
  body: { resource: string; notificationUrl: string; clientState: string; expirationDateTime: string },
  opts?: Call,
): Promise<GraphSubscription> {
  return providerJson<GraphSubscription>("microsoft", `${GRAPH_BASE}/subscriptions`, token, {
    ...opts,
    method: "POST",
    body: { ...body, changeType: "created,updated,deleted", lifecycleNotificationUrl: body.notificationUrl },
    retry: opts?.retry ?? NO_RETRY,
  });
}

/** Extend a subscription, which also answers Graph's `reauthorizationRequired`. */
export function graphRenewSubscription(token: string, id: string, expirationDateTime: string, opts?: Call): Promise<GraphSubscription> {
  return providerJson<GraphSubscription>("microsoft", `${GRAPH_BASE}/subscriptions/${encodeURIComponent(id)}`, token, { ...opts, method: "PATCH", body: { expirationDateTime } });
}

/** This app's subscriptions, as far as this token may see them (the first page). */
export async function graphSubscriptions(token: string, opts?: Call): Promise<GraphSubscription[]> {
  return (await graphJson<GraphPage<GraphSubscription>>(token, `${GRAPH_BASE}/subscriptions`, undefined, opts)).value ?? [];
}

export async function graphUnsubscribe(token: string, id: string, opts?: Call): Promise<void> {
  await providerJson<null>("microsoft", `${GRAPH_BASE}/subscriptions/${encodeURIComponent(id)}`, token, { ...opts, method: "DELETE" });
}

/** As far as a booking reads it. */
export interface GraphCreatedEvent {
  id: string;
  webLink?: string;
  onlineMeeting?: { joinUrl?: string } | null;
}

/**
 * Delegated token, `Calendars.ReadWrite`. Graph invites the attendees by mail. Not retried: a repeat would book
 * twice.
 */
export function graphCreateEvent(token: string, body: Record<string, unknown>, opts?: Call): Promise<GraphCreatedEvent> {
  return providerJson<GraphCreatedEvent>("microsoft", `${GRAPH_BASE}/me/events`, token, {
    ...opts,
    method: "POST",
    body,
    retry: opts?.retry ?? NO_RETRY,
  });
}

/** As far as changing it needs. */
export interface GraphOwnEvent {
  id: string;
  subject?: string;
  isAllDay?: boolean;
  isCancelled?: boolean;
  isOrganizer?: boolean;
  start?: { dateTime: string };
  end?: { dateTime: string };
  attendees?: unknown[];
}

/** Times are UTC. */
export function graphGetEvent(token: string, eventId: string, opts?: Call): Promise<GraphOwnEvent> {
  const url = `${GRAPH_BASE}/me/events/${encodeURIComponent(eventId)}?$select=id,subject,isAllDay,isCancelled,isOrganizer,start,end,attendees`;
  return graphJson<GraphOwnEvent>(token, url, GRAPH_PREFER.calendar, opts);
}

/**
 * Finds single events, series and moved occurrences by iCalendar UID, but not an occurrence as its series made it.
 * `owner` is `me` or `users/<address>`.
 */
export async function graphHasEventUid(token: string, owner: string, uid: string, opts?: Call): Promise<boolean> {
  const filter = `iCalUId eq '${uid.replace(/'/g, "''")}'`;
  const page = await graphJson<GraphPage<{ isCancelled?: boolean }>>(token, `${GRAPH_BASE}/${owner}/events?$filter=${encodeURIComponent(filter)}&$select=id,isCancelled&$top=5`, GRAPH_PREFER.calendar, opts);
  return (page.value ?? []).some((e) => e.isCancelled !== true);
}

/** Change only what `body` names of an event (`Calendars.ReadWrite`). Graph tells its attendees itself. */
export async function graphUpdateEvent(token: string, eventId: string, body: Record<string, unknown>, opts?: Call): Promise<void> {
  await providerJson<unknown>("microsoft", `${GRAPH_BASE}/me/events/${encodeURIComponent(eventId)}`, token, { ...opts, method: "PATCH", body });
}

/** Cancel an event the person organises: Graph tells its attendees, with `comment` as the message. */
export async function graphCancelEvent(token: string, eventId: string, comment: string, opts?: Call): Promise<void> {
  await providerJson<null>("microsoft", `${GRAPH_BASE}/me/events/${encodeURIComponent(eventId)}/cancel`, token, {
    ...opts,
    method: "POST",
    body: { comment },
  });
}

/* Outreach mailbox (`outreachMailbox` only). */

/**
 * Base64 MIME: Graph's JSON form takes only `x-` headers, so `List-Unsubscribe-Post` needs it. Graph answers 202
 * with no id: find the copy in Sent by its Message-ID. Never retried: a repeat would send twice.
 */
export async function graphSendMime(token: string, mime: string, opts?: Call): Promise<void> {
  await providerJson<null>("microsoft", `${GRAPH_BASE}/me/sendMail`, token, {
    ...opts,
    method: "POST",
    rawBody: { contentType: "text/plain", data: Buffer.from(mime, "utf8").toString("base64") },
    retry: opts?.retry ?? NO_RETRY,
  });
}

/** A message as the outreach read names it. */
export interface GraphMessageRef {
  id: string;
  conversationId?: string;
  internetMessageId?: string;
}

export interface GraphDeltaPage {
  messages: GraphMessageRef[];
  /** More of this round: read it next. */
  nextLink: string | null;
  /** The round is done: the next read starts here. */
  deltaLink: string | null;
}

/**
 * `link` is a next or delta link Graph handed back, or null for a first round of what arrived since `since`.
 * Removed messages are left out. `folder` reads Junk Email instead, in a first round only: a link already names
 * its folder.
 */
export async function graphInboxDelta(token: string, link: string | null, opts?: Call & { since?: string; folder?: "inbox" | "junkemail" }): Promise<GraphDeltaPage> {
  const url = link
    ? graphNextLink(link)
    : `${GRAPH_BASE}/me/mailFolders/${opts?.folder ?? "inbox"}/messages/delta?${new URLSearchParams({
        $select: "id,conversationId,internetMessageId",
        ...(opts?.since ? { $filter: `receivedDateTime ge ${opts.since}` } : {}),
      })}`;
  const page = await graphJson<GraphPage<GraphMessageRef & { "@removed"?: unknown }> & { "@odata.deltaLink"?: string }>(
    token,
    url,
    "odata.maxpagesize=50",
    opts,
  );
  const next = page["@odata.nextLink"];
  const delta = page["@odata.deltaLink"];
  return {
    messages: (page.value ?? []).filter((m) => !m["@removed"]).map(({ id, conversationId, internetMessageId }) => ({ id, conversationId, internetMessageId })),
    nextLink: next ? graphNextLink(next) : null,
    deltaLink: delta ? graphNextLink(delta) : null,
  };
}

/** One message's whole MIME source. */
export async function graphGetMime(token: string, id: string, opts?: Call): Promise<string> {
  return new TextDecoder().decode(await graphBytes(token, `${GRAPH_BASE}/me/messages/${encodeURIComponent(id)}/$value`, opts));
}

/** A message's size in bytes (its `PR_MESSAGE_SIZE`, `Integer 0x0E08`), or null where Graph gives none: asked before its source is fetched. */
export async function graphMessageSize(token: string, id: string, opts?: Call): Promise<number | null> {
  const q = new URLSearchParams({ $select: "id", $expand: "singleValueExtendedProperties($filter=id eq 'Integer 0x0E08')" });
  const msg = await graphJson<{ singleValueExtendedProperties?: Array<{ id: string; value: string }> }>(token, `${GRAPH_BASE}/me/messages/${encodeURIComponent(id)}?${q}`, undefined, opts);
  const size = Number(msg.singleValueExtendedProperties?.[0]?.value);
  return Number.isFinite(size) && size >= 0 ? size : null;
}

/** A large message's headers and its body as text only (no attachment is fetched): what a read needs of it. */
export async function graphMessageHeadersAndText(token: string, id: string, opts?: Call): Promise<{ headers: Array<{ name: string; value: string }>; text: string }> {
  const q = new URLSearchParams({ $select: "internetMessageHeaders,body" });
  const msg = await graphJson<{ internetMessageHeaders?: Array<{ name: string; value: string }>; body?: { content?: string } }>(
    token,
    `${GRAPH_BASE}/me/messages/${encodeURIComponent(id)}?${q}`,
    'outlook.body-content-type="text"',
    opts,
  );
  return { headers: msg.internetMessageHeaders ?? [], text: msg.body?.content ?? "" };
}

/** The copy in Sent Items of the message sent with that Message-ID, or null. */
export async function graphFindByInternetMessageId(token: string, messageId: string, opts?: Call): Promise<GraphMessageRef | null> {
  const bare = messageId.trim().replace(/^<|>$/g, "");
  if (!bare || /[\s'"<>]/.test(bare)) throw new ProviderApiError("microsoft", "invalid", 0, null, undefined, "A Message-ID has no spaces or quotes");
  const q = new URLSearchParams({ $filter: `internetMessageId eq '<${bare}>'`, $select: "id,conversationId,internetMessageId", $top: "1" });
  const page = await graphJson<GraphPage<GraphMessageRef>>(token, `${GRAPH_BASE}/me/mailFolders/sentitems/messages?${q}`, undefined, opts);
  const first = page.value?.[0];
  return first ? { id: first.id, conversationId: first.conversationId, internetMessageId: first.internetMessageId } : null;
}

/**
 * One of Graph's fixed sizes (48 to 648). No photo is kind `not_found`. Needs `User.Read` (feature
 * `profilePhoto`).
 */
export function graphMyPhoto(token: string, size: 240 | 360 | 432 | 504 | 648 = 360, opts?: Call): Promise<ArrayBuffer> {
  return graphBytes(token, `${GRAPH_BASE}/me/photos/${size}x${size}/$value`, opts);
}
