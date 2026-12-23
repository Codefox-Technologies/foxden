/**
 * A Google and a Microsoft that answer the calendar reads from memory, behind `fetch`, so a test drives the sync
 * through the real provider code. An account is named by its access token.
 */

export interface FakeEvent {
  id: string;
  /** Outlook's name for it in every mailbox. */
  uid?: string;
  created?: string;
  title?: string;
  start: string;
  minutes?: number;
  link?: string | null;
  allDay?: boolean;
  cancelled?: boolean;
  /** When the provider last changed it. */
  changed?: string;
  free?: boolean;
  private?: boolean;
  attendees?: { email: string; self?: boolean; response?: string }[];
  organizer?: { email: string; self?: boolean };
}

type Refusal = { status: number; body: unknown };

export interface FakeAccount {
  events: FakeEvent[];
  /** Answers every calendar read with this instead. */
  refuse?: Refusal;
  /** Never answers, until the caller gives up. */
  hang?: boolean;
  /** Refuses the change tokens it gave so far. */
  forgetTokens?: boolean;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export function fakeCalendars() {
  const accounts = new Map<string, FakeAccount>();
  /** What a refresh token answers with. */
  const refresh = new Map<string, { accessToken: string } | Refusal>();
  const calls: string[] = [];
  const writes: Record<string, unknown>[] = [];
  /** The push channels asked for and not ended: Google's body, or Graph's subscription. */
  const channels = new Map<string, Record<string, unknown>>();
  /** Answers every request for a channel with this. */
  let refusePush: Refusal | undefined;
  const pageSize = { google: 250, microsoft: 250 };

  const endOf = (e: FakeEvent) => new Date(Date.parse(e.start) + (e.minutes ?? 30) * 60_000).toISOString();
  const google = (e: FakeEvent): unknown => ({
    id: e.id,
    status: e.cancelled ? "cancelled" : "confirmed",
    summary: e.title ?? "Call",
    ...(e.link === null ? {} : { hangoutLink: e.link ?? "https://meet.google.com/aaa-bbbb-ccc" }),
    start: e.allDay ? { date: e.start.slice(0, 10) } : { dateTime: e.start },
    end: e.allDay ? { date: endOf(e).slice(0, 10) } : { dateTime: endOf(e) },
    organizer: e.organizer,
    created: e.created,
    updated: e.changed,
    transparency: e.free ? "transparent" : undefined,
    visibility: e.private ? "private" : undefined,
    attendees: e.attendees?.map((a) => ({ email: a.email, self: a.self, responseStatus: a.response ?? "accepted" })),
  });
  const graph = (e: FakeEvent): unknown => ({
    id: e.id,
    iCalUId: e.uid,
    subject: e.title ?? "Call",
    isCancelled: Boolean(e.cancelled),
    isAllDay: Boolean(e.allDay),
    start: { dateTime: e.start.replace("Z", "0000"), timeZone: "UTC" },
    end: { dateTime: endOf(e).replace("Z", "0000"), timeZone: "UTC" },
    ...(e.link === null ? {} : { onlineMeeting: { joinUrl: e.link ?? "https://teams.microsoft.com/l/meetup-join/aaa" } }),
    createdDateTime: e.created,
    lastModifiedDateTime: e.changed,
    showAs: e.free ? "free" : "busy",
    sensitivity: e.private ? "private" : "normal",
    isOrganizer: e.organizer?.self === true,
    organizer: e.organizer ? { emailAddress: { address: e.organizer.email } } : undefined,
    attendees: (e.attendees ?? []).map((a) => ({ emailAddress: { address: a.email }, status: { response: a.response ?? "accepted" } })),
  });

  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url.pathname}${url.searchParams.get("singleEvents") === "false" ? "?changes" : ""}`);
    if (/oauth2\.googleapis\.com$|login\.microsoftonline\.com$/.test(url.hostname)) {
      const answer = refresh.get(new URLSearchParams(String(init?.body)).get("refresh_token") ?? "");
      if (!answer) return json({ error: "invalid_grant" }, 400);
      return "status" in answer ? json(answer.body, answer.status) : json({ access_token: answer.accessToken, expires_in: 3600 });
    }
    const token = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "") ?? "";
    const account = accounts.get(token);
    if (!account) return json({ error: { code: 401, status: "UNAUTHENTICATED", errors: [{ reason: "authError" }] } }, 401);
    if (account.hang) {
      return new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
    }
    if (account.refuse) return json(account.refuse.body, account.refuse.status);

    const isGoogle = url.hostname === "www.googleapis.com";
    const shape = isGoogle ? google : graph;
    const sent = init?.body && method !== "GET" ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    if (/\/events\/watch$|\/channels\/stop$|\/subscriptions/.test(url.pathname)) {
      if (refusePush) return json(refusePush.body, refusePush.status);
      if (url.pathname.endsWith("/watch")) {
        channels.set(String(sent.id), sent);
        return json({ resourceId: `res-${sent.id}`, expiration: String(Date.now() + 7 * 86_400_000) });
      }
      if (url.pathname.endsWith("/stop")) return channels.delete(String(sent.id)) ? new Response(null, { status: 204 }) : json({}, 404);
      const id = /\/subscriptions\/(.+)$/.exec(url.pathname)?.[1];
      if (method === "GET") return json({ value: [...channels].map(([key, c]) => ({ ...c, id: key })) });
      if (method === "DELETE") return channels.delete(id!) ? new Response(null, { status: 204 }) : json({}, 404);
      if (method === "PATCH") return channels.has(id!) ? json({ id, ...sent }) : json({}, 404);
      if ([...channels.values()].some((c) => c.resource === sent.resource)) return json({ error: { code: "Conflict" } }, 409);
      const made = `sub-${channels.size + 1}-${Date.now()}`;
      channels.set(made, sent);
      return json({ id: made, ...sent }, 201);
    }
    // The change token is the calendar as it was when the token was given.
    const now = Buffer.from(JSON.stringify(account.events)).toString("base64url");
    const asksChanges = url.searchParams.get("singleEvents") === "false" || url.pathname.endsWith("/delta");
    if (asksChanges) {
      const had = url.searchParams.get("syncToken") ?? url.searchParams.get("$deltatoken");
      if (had && account.forgetTokens) return json({ error: { code: 410 } }, 410);
      const items = had === now ? [] : [{ id: "changed" }];
      if (isGoogle) return json({ items, nextSyncToken: now });
      return json({ value: items, "@odata.deltaLink": `https://graph.microsoft.com/v1.0/me/calendarView/delta?$deltatoken=${now}` });
    }
    // Writes: kept as sent, so a test reads what the provider was told.
    if (method === "POST" && url.pathname.endsWith("/events")) {
      writes.push({ method, ...sent, sendUpdates: url.searchParams.get("sendUpdates") });
      const when = (v: unknown) => new Date(`${String((v as { dateTime: string }).dateTime).replace(/Z$/, "")}Z`).toISOString();
      const video = Boolean(sent.conferenceData || sent.isOnlineMeeting);
      const start = when(sent.start);
      const made: FakeEvent = {
        id: String(sent.id ?? `made-${account.events.length}`),
        title: String(sent.summary ?? sent.subject),
        start,
        minutes: (Date.parse(when(sent.end)) - Date.parse(start)) / 60_000,
        ...(video ? {} : { link: null }),
        organizer: { email: "me@a.test", self: true },
      };
      account.events.push(made);
      return json(shape(made));
    }
    const target = /\/events\/([^/]+?)(\/cancel)?$/.exec(url.pathname);
    if (target && method !== "GET") {
      const event = account.events.find((e) => e.id === decodeURIComponent(target[1]!));
      if (!event) return json({ error: { code: isGoogle ? 404 : "ErrorItemNotFound" } }, 404);
      writes.push({ method: target[2] ? "CANCEL" : method, id: event.id, ...sent, sendUpdates: url.searchParams.get("sendUpdates") });
      if (method === "DELETE" || target[2]) {
        account.events = account.events.filter((e) => e !== event);
        return new Response(null, { status: 204 });
      }
      const start = (sent.start as { dateTime: string } | undefined)?.dateTime;
      const end = (sent.end as { dateTime: string } | undefined)?.dateTime;
      if (start && end) {
        event.start = new Date(`${start.replace(/Z$/, "")}Z`).toISOString();
        event.minutes = (Date.parse(`${end.replace(/Z$/, "")}Z`) - Date.parse(event.start)) / 60_000;
      }
      event.title = String(sent.summary ?? sent.subject ?? event.title);
      return json(shape(event));
    }
    const one = /\/events\/([^/]+)$/.exec(url.pathname);
    if (one) {
      const event = account.events.find((e) => e.id === decodeURIComponent(one[1]!));
      return event ? json(shape(event)) : json({ error: { code: isGoogle ? 404 : "ErrorItemNotFound" } }, 404);
    }
    const uid = /^iCalUId eq '(.+)'$/.exec(url.searchParams.get("$filter") ?? "")?.[1];
    if (uid) return json({ value: account.events.filter((e) => e.uid === uid).map(shape) });
    const from = Date.parse(url.searchParams.get(isGoogle ? "timeMin" : "startDateTime")!);
    const to = Date.parse(url.searchParams.get(isGoogle ? "timeMax" : "endDateTime")!);
    const skip = Number(url.searchParams.get(isGoogle ? "pageToken" : "$skip") ?? 0);
    const size = isGoogle ? pageSize.google : pageSize.microsoft;
    const inWindow = account.events
      .filter((e) => Date.parse(endOf(e)) > from && Date.parse(e.start) < to)
      .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
    const page = inWindow.slice(skip, skip + size).map(shape);
    const more = skip + size < inWindow.length;
    if (isGoogle) return json({ items: page, ...(more ? { nextPageToken: String(skip + size) } : {}) });
    const next = new URL(url);
    next.searchParams.set("$skip", String(skip + size));
    return json({ value: page, ...(more ? { "@odata.nextLink": next.toString() } : {}) });
  };

  return {
    accounts,
    refresh,
    calls,
    channels,
    writes,
    pageSize,
    fetch,
    refusePush: (answer: Refusal | undefined) => {
      refusePush = answer;
    },
  };
}
