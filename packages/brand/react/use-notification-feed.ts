"use client";

import { useCallback, useSyncExternalStore } from "react";
import { useLocale } from "./locale";
import { arrivalKeys, arrivedRows, type NotificationLike } from "./notification-feed.ts";
import { toastError } from "./toast-store";

/**
 * The bell's wiring, once for every product that polls its feed: the fetch and
 * its poll, the unread count, and the mark-read and clear mutations, each
 * optimistic with the reload after it making the server the truth again. The
 * panel that draws what this returns is `Notifications.tsx` beside it.
 *
 * The state is per list URL at module scope and refcounted, so however many
 * bells and panels a page mounts, one poller reads the feed; a row's mapping
 * (its sentence, its icon, its tone) stays in the product, drawn at render
 * from the raw rows, and so does where a row goes when opened. The popover and
 * trigger around it are `NotificationBell` (Notifications.tsx).
 *
 * Pulse's bell is not this: its feed arrives over a socket.io realtime
 * connection through its own API client, with per-id read and clear, so it
 * keeps its own wiring (`notifications-bell.tsx`).
 */

/**
 * Requests carry cookies even across origins (`credentials: "include"`): a connected product's bell reads the suite's
 * inbox from Admin with the person's Admin session, the way the command palette does. On the product's own origin it
 * is the same request as before.
 */
/** How often an open page reads its feed again, the cadence both polled feeds shipped with. */
const POLL_MS = 30_000;
/** After a 401 from `list`, how long the feed reads `fallback` before it asks `list` again (Try again asks at once). */
const REFUSED_MS = 5 * 60_000;

export type NotificationFeedOptions<Row extends NotificationLike> = {
  /** The feed's address: GET reads it, POST marks read, DELETE clears. */
  list: string;
  /** Where marking `list` read goes when that is not `list` itself. */
  read?: string;
  /** The feed to read while `list` does not answer (the product's own inbox while Admin has signed this browser out);
   * a read or a clear then goes to it too. The first mount of a list fixes it for the page. */
  fallback?: string;
  /** How often an open page reads the feed again; the shipped cadence is 30s.
   * The first mount of a list fixes its cadence for the page. */
  pollMs?: number;
  /** Reads the feed's rows out of the response body: corsac's wire says `{ data }`, library's `{ entries }`. */
  rows: (body: unknown) => Row[];
  /** Tick only while the tab is visible (library's feed); the default ticks come what may (corsac's). */
  whileVisible?: boolean;
  /** Headers sent on the feed's three requests (the GET, the read POST and the clear DELETE), such as Culpeo's
   * `X-Communications-User` guard. The first mount of a list fixes them for the page, as it fixes `pollMs`;
   * a later mount of the same list with other headers uses the first mount's. */
  headers?: Record<string, string>;
  /** Called once for each unread row that arrives after the first load while the tab is hidden: the bell's
   * Chrome notice (`NotificationBell`'s `desktop`). The first mount of a list fixes it, as it fixes `pollMs`. */
  onArrive?: (row: Row) => void;
};

export type NotificationFeed<Row extends NotificationLike> = {
  /** The feed's rows as the API sent them; undefined while the first load is in flight. */
  rows: Row[] | undefined;
  /** The load failed; the panel says so rather than claiming nothing happened. */
  failed: boolean;
  /** Every unread notice, not only those in `rows`: the number the bell's badge draws. */
  unread: number;
  /** Older notices than `rows` holds are there to read. */
  more?: boolean;
  /** Adds the next page of older notices to `rows`. */
  loadOlder?: () => void;
  /** Reads the feed again now (the panel's Try again). */
  load: () => void;
  /** Marks these (or all) read: the rows change at once, then the reload makes the server the truth again. */
  markRead: (ids?: string[]) => void;
  /** Clears these (or all) from the feed, the same optimistic way. */
  clear: (ids?: string[]) => void;
};

/** `unread` is the server's count where its answer carries one (`inboxRoutes`), since `rows` is only the newest page. */
type FeedState = { rows: NotificationLike[] | undefined; failed: boolean; unread: number; more: boolean };
const EMPTY: FeedState = { rows: undefined, failed: false, unread: 0, more: false };
/** One page, as `inbox.list` cuts it. */
const PAGE = 50;

/** One feed's shared state. The rows stay raw; each consumer maps them at render. */
type Feed = {
  state: FeedState;
  users: number;
  timer: ReturnType<typeof setInterval> | undefined;
  listeners: Set<() => void>;
  list: string;
  read?: string;
  fallback?: string;
  /** The URL the rows on screen came from: `list`, or `fallback`. Marking read and clearing go to the same one. */
  from: string;
  /** Until when `list` is not asked again, after it answered 401. */
  refusedUntil: number;
  pollMs: number;
  whileVisible: boolean;
  headers: Record<string, string>;
  rowsOf: (body: unknown) => NotificationLike[];
  onArrive?: (row: NotificationLike) => void;
  /** The person asked for older notices: a poll then keeps the ones it has below the newest page. */
  paged?: boolean;
  /** The `arrivalKeys` the last load saw; undefined until the first, whose rows are never news. */
  seen?: Set<string>;
  subscribe: (listener: () => void) => () => void;
};

/** One store per list URL: the page's bells and panels share it, one poller whatever mounts. */
const feeds = new Map<string, Feed>();

function set(feed: Feed, next: Partial<FeedState>): void {
  feed.state = { ...feed.state, ...next };
  for (const listen of feed.listeners) listen();
}

const unreadIn = (rows: readonly NotificationLike[]) => rows.filter((n) => !n.readAt).length;

type Page = { rows: NotificationLike[]; unread: number; more: boolean };

async function rowsAt(feed: Feed, url: string, before?: NotificationLike): Promise<Page> {
  const res = await fetch(`${url}${url.includes("?") ? "&" : "?"}limit=${PAGE}${before ? `&before=${encodeURIComponent(`${before.createdAt},${before.id}`)}` : ""}`, { cache: "no-store", headers: feed.headers, credentials: "include" });
  if (res.status === 401 && url === feed.list) feed.refusedUntil = Date.now() + REFUSED_MS;
  if (!res.ok) throw new Error(`notifications: HTTP ${res.status}`);
  const body: unknown = await res.json();
  const rows = feed.rowsOf(body);
  const unread = (body as { unread?: unknown } | null)?.unread;
  // A feed that answers its own count is the suite's inbox, whose pages follow `before`; any other is all there is.
  return typeof unread === "number" ? { rows, unread, more: rows.length >= PAGE } : { rows, unread: unreadIn(rows), more: false };
}

/** The feed's rows and where they came from: `list`, or `fallback` while `list` refuses or does not answer. */
async function read(feed: Feed): Promise<Page & { from: string }> {
  const { list, fallback } = feed;
  if (!fallback) return { from: list, ...(await rowsAt(feed, list)) };
  if (Date.now() >= feed.refusedUntil) {
    try {
      return { from: list, ...(await rowsAt(feed, list)) };
    } catch {
      // Read the product's own inbox below; if that fails too, the panel says so.
    }
  }
  return { from: fallback, ...(await rowsAt(feed, fallback)) };
}

async function load(feed: Feed): Promise<void> {
  try {
    const { from, rows, unread, more } = await read(feed);
    // The two feeds name the same notice differently, so a change of feed is a first look, never news.
    if (from !== feed.from) {
      feed.seen = undefined;
      feed.paged = false;
    }
    feed.from = from;
    // A row is news once: the person looking at the tab sees the badge, so only a hidden tab gets a notice.
    if (feed.seen && feed.onArrive && document.visibilityState === "hidden") {
      for (const row of arrivedRows(feed.seen, rows)) feed.onArrive(row);
    }
    feed.seen = arrivalKeys(rows);
    const last = rows.at(-1);
    const older = feed.paged && more && last ? (feed.state.rows ?? []).filter((n) => isOlder(n, last)) : [];
    set(feed, { rows: [...rows, ...older], failed: false, unread, more: older.length ? feed.state.more : more });
  } catch {
    // The panel says it could not load rather than "all caught up"; the next poll, or Try again, retries.
    set(feed, { failed: true });
  }
}

/** Reads every feed on the page again now: for a product whose own live channel says the bell has something new. */
export function reloadNotificationFeeds(): void {
  for (const feed of feeds.values()) if (feed.users > 0) void load(feed);
}

/** The inbox's own order: newest first, the id where two fall together. */
const isOlder = (a: NotificationLike, b: NotificationLike) => a.createdAt < b.createdAt || (a.createdAt === b.createdAt && a.id < b.id);

/** The next page under the oldest row held; a failure says so, and the button stays to press again. */
async function loadOlder(feed: Feed, failed: string): Promise<void> {
  const last = feed.state.rows?.at(-1);
  if (!last) return;
  const from = feed.from;
  try {
    const page = await rowsAt(feed, from, last);
    if (from !== feed.from) return;
    feed.paged = true;
    const have = new Set(feed.state.rows?.map((n) => n.id));
    set(feed, { rows: [...(feed.state.rows ?? []), ...page.rows.filter((n) => !have.has(n.id))], more: page.more });
  } catch (error) {
    toastError(failed, error);
  }
}

/** Throws on a network failure or a refusal, so the caller can say so. */
async function send(feed: Feed, method: "POST" | "DELETE", url: string, ids?: string[]): Promise<void> {
  const res = await fetch(url, {
    method,
    credentials: "include",
    headers: { ...feed.headers, "content-type": "application/json" },
    body: JSON.stringify(ids ? { ids } : {}),
  });
  if (!res.ok) throw new Error(`notifications: HTTP ${res.status}`);
}

function feedFor<Row extends NotificationLike>({
  list,
  read,
  fallback,
  pollMs = POLL_MS,
  whileVisible = false,
  headers = {},
  rows,
  onArrive,
}: NotificationFeedOptions<Row>): Feed {
  const existing = feeds.get(list);
  if (existing) return existing;
  const feed: Feed = {
    state: EMPTY,
    users: 0,
    timer: undefined,
    listeners: new Set(),
    list,
    read,
    fallback,
    from: list,
    refusedUntil: 0,
    pollMs,
    whileVisible,
    headers,
    rowsOf: rows,
    onArrive: onArrive as Feed["onArrive"],
    subscribe(listener) {
      feed.listeners.add(listener);
      if (++feed.users === 1) {
        void load(feed);
        feed.timer = setInterval(() => {
          if (feed.whileVisible && document.visibilityState !== "visible") return;
          void load(feed);
        }, feed.pollMs);
      }
      return () => {
        feed.listeners.delete(listener);
        if (--feed.users === 0 && feed.timer !== undefined) {
          clearInterval(feed.timer);
          feed.timer = undefined;
        }
      };
    },
  };
  feeds.set(list, feed);
  return feed;
}

/** A change that did not take: said, and the older pages go too, since the reload only puts the newest one right. */
function undo(feed: Feed, failed: string, error: unknown): void {
  feed.paged = false;
  toastError(failed, error);
}

/**
 * Marks these rows (or all of them) read, optimistically, then reads the feed
 * again: on a failure the reload puts the rows back, and `failed` (the toast's
 * title) says so rather than leaving it silent.
 */
function markRowsRead(feed: Feed, failed: string, ids?: string[]): void {
  const at = new Date().toISOString();
  const { rows = [], unread } = feed.state;
  set(feed, {
    rows: feed.state.rows?.map((n) => (!ids || ids.includes(n.id) ? { ...n, readAt: n.readAt ?? at } : n)),
    unread: ids ? Math.max(0, unread - unreadIn(rows.filter((n) => ids.includes(n.id)))) : 0,
  });
  void send(feed, "POST", feed.from === feed.list ? (feed.read ?? feed.list) : feed.from, ids)
    .catch((error) => undo(feed, failed, error))
    .finally(() => void load(feed));
}

/** Clears these rows (or all of them), optimistically, then reads the feed again; a failure as above. */
function clearRows(feed: Feed, failed: string, ids?: string[]): void {
  const { rows = [], unread, more } = feed.state;
  set(feed, {
    rows: ids ? feed.state.rows?.filter((n) => !ids.includes(n.id)) : [],
    unread: ids ? Math.max(0, unread - unreadIn(rows.filter((n) => ids.includes(n.id)))) : 0,
    more: ids ? more : false,
  });
  void send(feed, "DELETE", feed.from, ids)
    .catch((error) => undo(feed, failed, error))
    .finally(() => void load(feed));
}

export function useNotificationFeed<Row extends NotificationLike>({
  list,
  read,
  fallback,
  pollMs,
  rows,
  whileVisible,
  headers,
  onArrive,
}: NotificationFeedOptions<Row>): NotificationFeed<Row> {
  // The store is made on first subscribe, so the render before it (and the
  // server's) sees the empty state; `rows` and the cadence come from this
  // call and want to be stable (module scope), as the products' are.
  // `fallback`, `headers` and `onArrive` are left out of the deps on purpose: a literal is a new object
  // every render, and only the first subscribe of a list reads it anyway.
  const subscribe = useCallback(
    (listener: () => void) => feedFor<Row>({ list, fallback, pollMs, whileVisible, headers, rows, onArrive }).subscribe(listener),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [list, pollMs, whileVisible, rows],
  );
  const state = useSyncExternalStore(
    subscribe,
    () => feeds.get(list)?.state ?? EMPTY,
    () => EMPTY,
  );
  const feed = feeds.get(list);
  const words = useLocale().messages.notifications;
  return {
    rows: state.rows as Row[] | undefined,
    failed: state.failed,
    unread: state.unread,
    more: state.more,
    loadOlder: () => {
      if (feed) void loadOlder(feed, words.loadFailed);
    },
    load: () => {
      if (!feed) return;
      feed.refusedUntil = 0;
      void load(feed);
    },
    markRead: (ids?: string[]) => {
      if (feed) markRowsRead(feed, words.markReadFailed, ids);
    },
    clear: (ids?: string[]) => {
      if (feed) clearRows(feed, words.clearFailed, ids);
    },
  };
}
