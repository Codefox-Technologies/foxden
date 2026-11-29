/**
 * Thin typed clients for the Microsoft Graph calls the suite makes on a user's
 * (or an app's) token: `/me`, the calendar view, and mail pages, over
 * `providerJson` (deadline, shared retry policy, `ProviderApiError`).
 *
 * Query building that is one product's business (Fennec's mailbox filters and
 * contact clauses) stays with the product and arrives here as a URL under
 * `GRAPH_BASE`. The directory reads of a tenant (users, groups) are
 * `directory/graph.ts`.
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
 * A paging link, only while it is still Graph's. Throws rather than stop short:
 * a quiet short read looks complete, and a bearer token must not follow a link
 * off-origin.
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
 * The mailbox's own address from `/me` (`mail`, else the UPN). The id_token may
 * carry only a `#EXT#` UPN for a B2B guest, so the connect flow asks Graph. Null
 * on a refusal other than a dead token, so a missing `User.Read` degrades to
 * the id_token's address; a dead token still throws.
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

/** `/me/calendarView` on a delegated token; `/users/{mailbox}/calendarView` on an app-only one, which has no `/me`. */
export function graphCalendarViewUrl(q: { mailbox?: string; startDateTime: string; endDateTime: string; top?: number; select?: string }): string {
  const base = q.mailbox ? `${GRAPH_BASE}/users/${encodeURIComponent(q.mailbox)}/calendarView` : `${GRAPH_BASE}/me/calendarView`;
  const params = new URLSearchParams({
    startDateTime: q.startDateTime,
    endDateTime: q.endDateTime,
    $top: String(q.top ?? 250),
    $orderby: "start/dateTime",
  });
  if (q.select) params.set("$select", q.select);
  return `${base}?${params.toString()}`;
}

/** What Graph answers a created event with, as far as a booking reads it. */
export interface GraphCreatedEvent {
  id: string;
  webLink?: string;
  onlineMeeting?: { joinUrl?: string } | null;
}

/**
 * Create an event in the signed-in person's calendar (delegated token, `Calendars.ReadWrite`). `body` is Graph's
 * event resource; a booking passes `isOnlineMeeting` and its attendees, whom Graph then invites by mail.
 * Not retried: a repeat would book twice.
 */
export function graphCreateEvent(token: string, body: Record<string, unknown>, opts?: Call): Promise<GraphCreatedEvent> {
  return providerJson<GraphCreatedEvent>("microsoft", `${GRAPH_BASE}/me/events`, token, {
    ...opts,
    method: "POST",
    body,
    retry: opts?.retry ?? NO_RETRY,
  });
}

/** Cancel an event the person organises: Graph tells its attendees, with `comment` as the message. */
export async function graphCancelEvent(token: string, eventId: string, comment: string, opts?: Call): Promise<void> {
  await providerJson<null>("microsoft", `${GRAPH_BASE}/me/events/${encodeURIComponent(eventId)}/cancel`, token, {
    ...opts,
    method: "POST",
    body: { comment },
  });
}

/**
 * The signed-in person's own photo, at the size asked (Graph's fixed sizes: 48 to 648). A person with no photo is
 * `ProviderApiError` kind `not_found`. Needs `User.Read` (feature `profilePhoto`).
 */
export function graphMyPhoto(token: string, size: 240 | 360 | 432 | 504 | 648 = 360, opts?: Call): Promise<ArrayBuffer> {
  return graphBytes(token, `${GRAPH_BASE}/me/photos/${size}x${size}/$value`, opts);
}
