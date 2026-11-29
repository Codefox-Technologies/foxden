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

/** How often an open page reads its feed again, the cadence both polled feeds shipped with. */
const POLL_MS = 30_000;

export type NotificationFeedOptions<Row extends NotificationLike> = {
  /** GETs the feed; the read endpoint is `<list>/read` and the clear is the list URL itself, as the suite's feeds ship them. */
  list: string;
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
  /** Rows with no readAt, the number the bell's badge draws. */
  unread: number;
  /** Reads the feed again now (the panel's Try again). */
  load: () => void;
  /** Marks these (or all) read: the rows change at once, then the reload makes the server the truth again. */
  markRead: (ids?: string[]) => void;
  /** Clears these (or all) from the feed, the same optimistic way. */
  clear: (ids?: string[]) => void;
};

type FeedState = { rows: NotificationLike[] | undefined; failed: boolean };
const EMPTY: FeedState = { rows: undefined, failed: false };

/** One feed's shared state. The rows stay raw; each consumer maps them at render. */
type Feed = {
  state: FeedState;
  users: number;
  timer: ReturnType<typeof setInterval> | undefined;
  listeners: Set<() => void>;
  list: string;
  read: string;
  pollMs: number;
  whileVisible: boolean;
  headers: Record<string, string>;
  rowsOf: (body: unknown) => NotificationLike[];
  onArrive?: (row: NotificationLike) => void;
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

async function load(feed: Feed): Promise<void> {
  try {
    const res = await fetch(feed.list, { cache: "no-store", headers: feed.headers });
    if (!res.ok) throw new Error(`notifications: HTTP ${res.status}`);
    const rows = feed.rowsOf(await res.json());
    // A row is news once: the person looking at the tab sees the badge, so only a hidden tab gets a notice.
    if (feed.seen && feed.onArrive && document.visibilityState === "hidden") {
      for (const row of arrivedRows(feed.seen, rows)) feed.onArrive(row);
    }
    feed.seen = arrivalKeys(rows);
    set(feed, { rows, failed: false });
  } catch {
    // The panel says it could not load rather than "all caught up"; the next poll, or Try again, retries.
    set(feed, { failed: true });
  }
}

/** Throws on a network failure or a refusal, so the caller can say so. */
async function send(feed: Feed, method: "POST" | "DELETE", url: string, ids?: string[]): Promise<void> {
  const res = await fetch(url, {
    method,
    headers: { ...feed.headers, "content-type": "application/json" },
    body: JSON.stringify(ids ? { ids } : {}),
  });
  if (!res.ok) throw new Error(`notifications: HTTP ${res.status}`);
}

function feedFor<Row extends NotificationLike>({
  list,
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
    read: `${list}/read`,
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

/**
 * Marks these rows (or all of them) read, optimistically, then reads the feed
 * again: on a failure the reload puts the rows back, and `failed` (the toast's
 * title) says so rather than leaving it silent.
 */
function markRowsRead(feed: Feed, failed: string, ids?: string[]): void {
  const at = new Date().toISOString();
  set(feed, { rows: feed.state.rows?.map((n) => (!ids || ids.includes(n.id) ? { ...n, readAt: n.readAt ?? at } : n)) });
  void send(feed, "POST", feed.read, ids)
    .catch((error) => void toastError(failed, error))
    .finally(() => void load(feed));
}

/** Clears these rows (or all of them), optimistically, then reads the feed again; a failure as above. */
function clearRows(feed: Feed, failed: string, ids?: string[]): void {
  set(feed, { rows: ids ? feed.state.rows?.filter((n) => !ids.includes(n.id)) : [] });
  void send(feed, "DELETE", feed.list, ids)
    .catch((error) => void toastError(failed, error))
    .finally(() => void load(feed));
}

export function useNotificationFeed<Row extends NotificationLike>({
  list,
  pollMs,
  rows,
  whileVisible,
  headers,
  onArrive,
}: NotificationFeedOptions<Row>): NotificationFeed<Row> {
  // The store is made on first subscribe, so the render before it (and the
  // server's) sees the empty state; `rows` and the cadence come from this
  // call and want to be stable (module scope), as the products' are.
  // `headers` and `onArrive` are left out of the deps on purpose: a literal is a new object
  // every render, and only the first subscribe of a list reads it anyway.
  const subscribe = useCallback(
    (listener: () => void) => feedFor<Row>({ list, pollMs, whileVisible, headers, rows, onArrive }).subscribe(listener),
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
    unread: state.rows?.filter((n) => !n.readAt).length ?? 0,
    load: () => {
      if (feed) void load(feed);
    },
    markRead: (ids?: string[]) => {
      if (feed) markRowsRead(feed, words.markReadFailed, ids);
    },
    clear: (ids?: string[]) => {
      if (feed) clearRows(feed, words.clearFailed, ids);
    },
  };
}
