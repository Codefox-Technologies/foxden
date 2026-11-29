/**
 * Thin typed clients for the Google REST calls the suite makes: Calendar events
 * and free/busy, Gmail list and get, the People API (directory and contacts),
 * and the account's own address. Each is one request, typed to the fields the
 * products read, over `providerJson` (deadline, shared retry policy,
 * `ProviderApiError`).
 *
 * What a product does with the answer (mapping to its own event or message
 * type, paging budgets, which events to keep) stays with the product. Paging
 * loops that every product wrote the same way are here as `*All` helpers.
 *
 * Admin-SDK directory reads and the service-account grant are
 * `directory/google.ts`; this file is the user-token API surface.
 */
import { providerJson, providerStream, mapLimit, NO_RETRY, type ProviderCallOptions } from "./api.ts";
import { ProviderApiError } from "./errors.ts";

export const GOOGLE_CALENDAR_API = "https://www.googleapis.com/calendar/v3";
export const GOOGLE_GMAIL_API = "https://gmail.googleapis.com/gmail/v1";
export const GOOGLE_PEOPLE_API = "https://people.googleapis.com/v1";
export const GOOGLE_DRIVE_API = "https://www.googleapis.com/drive/v3";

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
      fields: p.fields,
    });
  return get<GoogleEventsPage>(url, token, opts);
}

/**
 * Walk the page-token chain up to `maxPages`. `truncated` says the cap was hit
 * with more pending, so a sync must not advance its watermark past the window.
 */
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

export interface FreeBusyAnswer {
  calendars?: Record<string, { busy?: Array<{ start: string; end: string }>; errors?: Array<{ reason?: string }> }>;
}

export function googleFreeBusy(
  token: string,
  input: { timeMin: string; timeMax: string; calendarIds: readonly string[]; timeZone?: string },
  opts?: Call,
): Promise<FreeBusyAnswer> {
  return providerJson<FreeBusyAnswer>("google", `${GOOGLE_CALENDAR_API}/freeBusy`, token, {
    ...opts,
    method: "POST",
    body: {
      timeMin: input.timeMin,
      timeMax: input.timeMax,
      ...(input.timeZone ? { timeZone: input.timeZone } : {}),
      items: input.calendarIds.map((id) => ({ id })),
    },
  });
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
 * Hydrate a list of ids with at most `concurrency` requests in flight: Gmail
 * caps concurrent requests per user well below a 200-id window, and an
 * unbounded fan-out trips 429 on every large mailbox.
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

export interface GooglePeoplePage {
  people?: Array<Record<string, unknown>>;
  connections?: Array<Record<string, unknown>>;
  nextPageToken?: string;
}

/** Workspace directory listing (`directory.readonly`). */
export function googleListDirectoryPeople(token: string, p: { pageToken?: string; pageSize?: number } = {}, opts?: Call): Promise<GooglePeoplePage> {
  return get<GooglePeoplePage>(
    `${GOOGLE_PEOPLE_API}/people:listDirectoryPeople${qs({
      readMask: "emailAddresses,photos,names",
      sources: "DIRECTORY_SOURCE_TYPE_DOMAIN_PROFILE",
      pageSize: p.pageSize ?? 500,
      pageToken: p.pageToken,
    })}`,
    token,
    opts,
  );
}

/** The person's own contacts (`contacts.readonly`). */
export function googleListContacts(token: string, p: { pageToken?: string; pageSize?: number } = {}, opts?: Call): Promise<GooglePeoplePage> {
  return get<GooglePeoplePage>(
    `${GOOGLE_PEOPLE_API}/people/me/connections${qs({
      personFields: "emailAddresses,photos,names",
      pageSize: p.pageSize ?? 1000,
      pageToken: p.pageToken,
    })}`,
    token,
    opts,
  );
}

/** Search the Workspace directory (profiles, then external contacts) for one address; a photo by email. */
export function googleSearchDirectory(token: string, query: string, opts?: Call): Promise<GooglePeoplePage> {
  const params = new URLSearchParams({ query, readMask: "emailAddresses,photos", pageSize: "3" });
  params.append("sources", "DIRECTORY_SOURCE_TYPE_DOMAIN_PROFILE");
  params.append("sources", "DIRECTORY_SOURCE_TYPE_DOMAIN_CONTACT");
  return get<GooglePeoplePage>(`${GOOGLE_PEOPLE_API}/people:searchDirectoryPeople?${params}`, token, opts);
}

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  /** Bytes. Drive sends a string; absent for Google-native documents. */
  size?: number;
  createdTime?: string;
  modifiedTime?: string;
  webViewLink?: string;
  /** `videoMediaMetadata.durationMillis`. */
  durationMs?: number;
  shortcutTargetId?: string;
  shortcutTargetMimeType?: string;
}

interface RawDriveFile {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  createdTime?: string;
  modifiedTime?: string;
  webViewLink?: string;
  videoMediaMetadata?: { durationMillis?: string };
  shortcutDetails?: { targetId?: string; targetMimeType?: string };
}

const DRIVE_FILE_FIELDS =
  "id,name,mimeType,size,createdTime,modifiedTime,webViewLink,videoMediaMetadata(durationMillis),shortcutDetails(targetId,targetMimeType)";

const DRIVE_ID = /^[A-Za-z0-9_-]+$/;

/** An id goes into a path and into a `q` string, so anything but Drive's own alphabet is refused before a request (a quote would be query injection). */
function driveId(id: string): string {
  if (typeof id !== "string" || !DRIVE_ID.test(id)) {
    throw new ProviderApiError("google", "invalid", 0, null, undefined, "Google Drive id is not a Drive id");
  }
  return id;
}

function toDriveFile(raw: RawDriveFile): DriveFile {
  const size = raw.size === undefined ? NaN : Number(raw.size);
  const durationMs = raw.videoMediaMetadata?.durationMillis === undefined ? NaN : Number(raw.videoMediaMetadata.durationMillis);
  return {
    id: raw.id,
    name: raw.name,
    mimeType: raw.mimeType,
    ...(Number.isFinite(size) ? { size } : {}),
    ...(raw.createdTime ? { createdTime: raw.createdTime } : {}),
    ...(raw.modifiedTime ? { modifiedTime: raw.modifiedTime } : {}),
    ...(raw.webViewLink ? { webViewLink: raw.webViewLink } : {}),
    ...(Number.isFinite(durationMs) ? { durationMs } : {}),
    ...(raw.shortcutDetails?.targetId ? { shortcutTargetId: raw.shortcutDetails.targetId } : {}),
    ...(raw.shortcutDetails?.targetMimeType ? { shortcutTargetMimeType: raw.shortcutDetails.targetMimeType } : {}),
  };
}

/** One file's metadata (`driveImport`). Shared drives included. */
export async function driveGetFile(token: string, fileId: string, opts?: { signal?: AbortSignal }): Promise<DriveFile> {
  const url = `${GOOGLE_DRIVE_API}/files/${driveId(fileId)}${qs({ fields: DRIVE_FILE_FIELDS, supportsAllDrives: true })}`;
  const raw = await get<RawDriveFile>(url, token, { signal: opts?.signal });
  return toDriveFile(raw);
}

/** One page of a folder's children, trashed ones left out. The caller walks the pages and any sub-folders. */
export async function driveListFolder(
  token: string,
  folderId: string,
  opts?: { pageToken?: string; signal?: AbortSignal },
): Promise<{ files: DriveFile[]; nextPageToken?: string }> {
  const url =
    `${GOOGLE_DRIVE_API}/files` +
    qs({
      q: `'${driveId(folderId)}' in parents and trashed = false`,
      fields: `nextPageToken,files(${DRIVE_FILE_FIELDS})`,
      pageSize: 1000,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
      pageToken: opts?.pageToken,
    });
  const page = await get<{ files?: RawDriveFile[]; nextPageToken?: string }>(url, token, { signal: opts?.signal });
  return { files: (page.files ?? []).map(toDriveFile), ...(page.nextPageToken ? { nextPageToken: page.nextPageToken } : {}) };
}

/**
 * A file's bytes as a live stream. The 30 s deadline covers the response headers only; the signal ends the body.
 * Not retried once a byte is handed back, so a caller that drops mid-stream starts the download again.
 */
export async function driveDownload(
  token: string,
  fileId: string,
  opts?: { signal?: AbortSignal },
): Promise<{ body: ReadableStream<Uint8Array>; contentLength?: number; contentType?: string }> {
  const url = `${GOOGLE_DRIVE_API}/files/${driveId(fileId)}${qs({ alt: "media", supportsAllDrives: true })}`;
  const res = await providerStream("google", url, token, { signal: opts?.signal });
  const length = Number(res.headers.get("content-length"));
  const type = res.headers.get("content-type");
  return {
    body: res.body ?? new ReadableStream<Uint8Array>({ start: (c) => c.close() }),
    ...(res.headers.get("content-length") !== null && Number.isFinite(length) ? { contentLength: length } : {}),
    ...(type ? { contentType: type } : {}),
  };
}
