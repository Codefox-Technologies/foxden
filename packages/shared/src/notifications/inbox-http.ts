/**
 * The inbox's doors (`./inbox.ts`), written once:
 *
 * - `inboxRoutes`: a product's own `/api/notifications`, for its bell when it runs alone. The route file is one line.
 * - `answerInboxOp`: the same verbs for Admin (`inbox.ask`), so it can draw one inbox across the suite.
 *
 * Web-standard `Request`/`Response` only, so it runs under Next and plain Node alike.
 */

import { adminHome } from "../access/directory.ts";
import { OPEN_NOTIFICATION_SETTINGS, readPreferencesChange } from "./email.ts";
import type { Inbox, InboxConn, ListOptions } from "./inbox.ts";

/** An inbox with record-level permissions can resolve its notices at read time. */
export type InboxReader = Pick<Inbox, "list" | "unread" | "markRead" | "clear" | "preferences" | "applyPreferences">;

const noStore = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: noStore });

async function bodyOf(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** `ids` from a body: an array of strings, or undefined for "every one". Anything else is a refusal (null). */
function idsOf(body: Record<string, unknown>): string[] | undefined | null {
  if (body.ids === undefined) return undefined;
  return Array.isArray(body.ids) && body.ids.every((id) => typeof id === "string") && body.ids.length <= 500 ? (body.ids as string[]) : null;
}

function listOptionsOf(params: URLSearchParams | Record<string, unknown>): ListOptions {
  const get = (k: string) => (params instanceof URLSearchParams ? params.get(k) : (params[k] as string | null | undefined));
  const before = get("before");
  const [createdAt, id] = typeof before === "string" ? before.split(",") : [];
  return {
    limit: Number(get("limit")) || undefined,
    // The query's word, or the boolean Admin's JSON carries.
    unreadOnly: ["1", "true", true].includes(get("unread") as string | boolean),
    before: createdAt && id && !Number.isNaN(Date.parse(createdAt)) ? { createdAt, id } : null,
  };
}

async function feedOf(inbox: InboxReader, conn: InboxConn, userId: string, opts: ListOptions) {
  const [data, unread] = await Promise.all([inbox.list(conn, userId, opts), inbox.unread(conn, userId)]);
  return { data, unread };
}

export interface InboxRouteOptions {
  inbox: InboxReader;
  /** The database the inbox lives in (`drizzleRunner(db)`, or a postgres.js `sql`). */
  conn: () => InboxConn;
  /** The signed-in person's user id in this product, or null. */
  me: (request: Request) => Promise<string | null>;
  /** The product's full notification settings page, where it has one. */
  settingsHref?: string | null;
  /** A second lock on writes (a same-origin check): false refuses with 403. */
  guard?: (request: Request) => boolean;
}

/** Added to the feed's address, it asks for the choices instead of the notices. */
export const PREFERENCES_QUERY = "preferences=1";

/** A product's one notification address: GET the feed (or the choices), POST marks read, PATCH changes the choices, DELETE clears. */
export function inboxRoutes(o: InboxRouteOptions) {
  type Act = (request: Request, conn: InboxConn, user: string) => Promise<unknown>;
  /** Signed in, and for a write from the same origin; an `act` that answers null did not understand the body. */
  const route = (act: Act) => async (request: Request): Promise<Response> => {
    if (request.method !== "GET" && o.guard && !o.guard(request)) return json({ error: "forbidden" }, 403);
    const user = await o.me(request);
    if (!user) return json({ error: "unauthorized" }, 401);
    const answer = await act(request, o.conn(), user);
    return answer === null ? json({ error: "bad_request" }, 400) : json(answer);
  };
  const preferences = (conn: InboxConn, user: string) => o.inbox.preferences(conn, user, { settingsHref: o.settingsHref });
  return {
    GET: route((request, conn, user) => {
      const params = new URL(request.url).searchParams;
      return params.has("preferences") ? preferences(conn, user) : feedOf(o.inbox, conn, user, listOptionsOf(params));
    }),
    POST: route(async (request, conn, user) => {
      const ids = idsOf(await bodyOf(request));
      return ids === null ? null : { read: await o.inbox.markRead(conn, user, ids) };
    }),
    PATCH: route(async (request, conn, user) => {
      const change = readPreferencesChange(await bodyOf(request), await preferences(conn, user));
      if (!change) return null;
      await o.inbox.applyPreferences(conn, user, change);
      return preferences(conn, user);
    }),
    DELETE: route(async (request, conn, user) => {
      const ids = idsOf(await bodyOf(request));
      return ids === null ? null : { cleared: await o.inbox.clear(conn, user, ids) };
    }),
  };
}

/** What Admin can ask a product to do for one of its people. */
export type InboxOp =
  | { op: "list"; user: string; limit?: number; unread?: boolean; before?: string | null }
  | { op: "read"; user: string; ids?: string[] }
  | { op: "clear"; user: string; ids?: string[] }
  | { op: "preferences"; user: string }
  | { op: "applyPreferences"; user: string; change: unknown };

export interface AnswerInboxOptions {
  inbox: InboxReader;
  conn: () => InboxConn;
}

/** What one op does for one of the product's people. */
export async function answerInboxOp(body: Record<string, unknown>, o: AnswerInboxOptions): Promise<Response> {
  const user = typeof body.user === "string" && body.user ? body.user : null;
  if (!user) return json({ error: "bad_request" }, 400);
  const conn = o.conn();
  switch (body.op) {
    case "list":
      return json(await feedOf(o.inbox, conn, user, listOptionsOf(body)));
    case "read":
    case "clear": {
      const ids = idsOf(body);
      if (ids === null) return json({ error: "bad_request" }, 400);
      const n = body.op === "read" ? await o.inbox.markRead(conn, user, ids) : await o.inbox.clear(conn, user, ids);
      return json({ [body.op]: n });
    }
    case "preferences":
      return json(await o.inbox.preferences(conn, user));
    case "applyPreferences": {
      const change = readPreferencesChange(body.change, await o.inbox.preferences(conn, user));
      if (!change) return json({ error: "bad_request" }, 400);
      await o.inbox.applyPreferences(conn, user, change);
      return json(await o.inbox.preferences(conn, user));
    }
    default:
      return json({ error: "bad_request" }, 400);
  }
}

/** Where a product's bell reads: the suite's inbox in Admin, or the product's own. */
export interface InboxSource {
  /** The feed's address: GET reads it, POST marks read, DELETE clears. */
  list: string;
  /** Where marking read goes when that is not `list`: an Admin from earlier takes it only here. */
  read?: string;
  /** The settings modal's GET and PATCH. */
  preferences: string;
  /** True when this is the suite's inbox in Admin, every product's notices in one. */
  suite: boolean;
  /** With `suite`, Admin's page of the person's notification choices, for every app: where the bell's settings lead. */
  settings?: string;
  /**
   * With `suite`, the product's own routes: what the bell reads while Admin does not answer. Admin signs a browser
   * out after 12 hours and a product after up to 30 days, so a person can be signed in here and not there.
   */
  own?: { list: string; preferences: string };
}

/** Admin's merged inbox, under its origin. */
export const SUITE_INBOX_PATH = "/api/inbox";
/** Admin's page of a person's notification choices, under its origin. */
export const SUITE_NOTIFICATIONS_PATH = "/profile/notifications";

/**
 * The bell reads the suite's inbox while the product signs in through Admin and Admin can read the product back (the
 * feed secret): the person then has an Admin session, which the bell's requests carry. Otherwise its own routes.
 */
export function inboxSource(o: { admin: string | null; secret: string | null | undefined; own?: string }): InboxSource {
  const own = o.own ?? "/api/notifications";
  if (o.admin && o.secret) {
    const base = o.admin.replace(/\/+$/, "");
    return {
      list: `${base}${SUITE_INBOX_PATH}`,
      read: `${base}${SUITE_INBOX_PATH}/read`,
      preferences: `${base}${SUITE_INBOX_PATH}/preferences`,
      suite: true,
      settings: `${base}${SUITE_NOTIFICATIONS_PATH}`,
      own: { list: own, preferences: `${own}?${PREFERENCES_QUERY}` },
    };
  }
  return { list: own, preferences: `${own}?${PREFERENCES_QUERY}`, suite: false };
}

/** `inboxSource` from a product's environment: `CODEFOX_AUTH_ISSUER` (with Admin's origin) and `CODEFOX_AUTH_FEED_SECRET`. */
export function inboxSourceFromEnv(env: Record<string, string | undefined>, own?: string): InboxSource {
  return inboxSource({ admin: adminHome(env), secret: env.CODEFOX_AUTH_FEED_SECRET?.trim() || null, own });
}

/**
 * The answer at a product's old notification settings address, which its mails already sent still link to: Admin's page
 * while connected, else the product's home with the bell's settings open. `home` is the product's own first page.
 */
export function notificationSettingsRedirect(env: Record<string, string | undefined>, app: string, home = "/"): Response {
  const settings = inboxSourceFromEnv(env).settings;
  const location = settings ? `${settings}?from=${app}` : `${home}?${OPEN_NOTIFICATION_SETTINGS}`;
  return new Response(null, { status: 307, headers: { location, "cache-control": "no-store" } });
}
