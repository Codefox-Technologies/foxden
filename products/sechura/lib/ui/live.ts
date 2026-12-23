import { useEffect, useRef } from "react";
import type { Id } from "@/lib/core/types";

/**
 * ONE EventSource per page. The browser reconnects with the last cursor as Last-Event-ID; the server
 * replays through the subscriber's current access or answers `resync`.
 * Only a page someone can see holds a stream: past the server's 8 per session background tabs pushed each
 * other out round and round, and over HTTP/1.1 they used up the browser's six connections per host.
 */
/** `derived`: a computed recalculation, never a person's edit. */
export interface LiveChange { id: Id; boardId?: Id; kind: string; derived?: true }
export interface LiveHandlers {
  onChange?: (changes: LiveChange[]) => void;
  onRevoked?: (ids: Id[]) => void;
  /** `refresh` (too many changes for one frame) and `resync` (start over). */
  onReload?: () => void;
  /** The bell has something new, or the stream was away and may have missed it. */
  onNotice?: () => void;
}

const listeners = new Set<{ current: LiveHandlers }>();
/** Null when it closes; and each presence frame. */
const streamListeners = new Set<(stream: string | null) => void>();
const presenceListeners = new Set<(data: unknown) => void>();
const watched = new Map<Id, number>();
let source: EventSource | null = null;
let stream: string | null = null;
let closeTimer: ReturnType<typeof setTimeout> | null = null;
let hiddenTimer: ReturnType<typeof setTimeout> | null = null;
let pending: Set<Id> | null = null;
/** Where a stream opened again picks up. */
let cursor: string | null = null;
let noticeTimer: ReturnType<typeof setTimeout> | null = null;
let visibilityHeard = false;
const HIDDEN_MS = 10_000;

function each(fn: (h: LiveHandlers) => void) {
  for (const l of listeners) fn(l.current);
}

function data<T>(e: Event): T | null {
  try {
    return JSON.parse((e as MessageEvent<string>).data) as T;
  } catch {
    return null;
  }
}

function seen(e: Event) {
  const id = (e as MessageEvent).lastEventId;
  if (id) cursor = id;
}

/** A burst of notices is one read. */
function notice() {
  noticeTimer ??= setTimeout(() => { noticeTimer = null; each((h) => h.onNotice?.()); }, 250);
}

function connect() {
  if (source || typeof EventSource === "undefined") return;
  // The browser's own reconnects send Last-Event-ID, which the server prefers to this.
  source = new EventSource(cursor ? `/api/live?cursor=${encodeURIComponent(cursor)}` : "/api/live");
  source.addEventListener("error", () => {
    stream = null;
    for (const fn of streamListeners) fn(null);
  });
  source.addEventListener("hello", (e) => {
    if (cursor) notice(); // Opened again
    seen(e);
    stream = data<{ stream: string }>(e)?.stream ?? null;
    sendWatch([...watched.keys()]); // A new connection remembers nothing
    for (const fn of streamListeners) fn(stream);
  });
  // No id on a presence frame: the cursor stays where the last change left it.
  source.addEventListener("presence", (e) => {
    const d = data<unknown>(e);
    if (d) for (const fn of presenceListeners) fn(d);
  });
  source.addEventListener("notice", notice);
  source.addEventListener("change", (e) => {
    seen(e);
    const d = data<{ changes: LiveChange[] }>(e);
    if (d) each((h) => h.onChange?.(d.changes));
  });
  source.addEventListener("revoked", (e) => {
    seen(e);
    const d = data<{ ids: Id[] }>(e);
    if (d) each((h) => h.onRevoked?.(d.ids));
  });
  for (const name of ["refresh", "resync"]) source.addEventListener(name, (e) => { seen(e); each((h) => h.onReload?.()); });
}

function disconnect() {
  source?.close();
  source = null;
  stream = null;
  for (const fn of streamListeners) fn(null);
}

export function liveStream(): string | null {
  return stream;
}
export function onLiveStream(fn: (stream: string | null) => void): () => void {
  streamListeners.add(fn);
  return () => { streamListeners.delete(fn); };
}
export function onLivePresence(fn: (data: unknown) => void): () => void {
  presenceListeners.add(fn);
  return () => { presenceListeners.delete(fn); };
}

function onVisibility() {
  if (document.visibilityState === "hidden") {
    hiddenTimer ??= setTimeout(() => { hiddenTimer = null; disconnect(); }, HIDDEN_MS);
    return;
  }
  if (hiddenTimer) { clearTimeout(hiddenTimer); hiddenTimer = null; }
  if (listeners.size) connect();
}

function sendWatch(ids: Id[]) {
  if (!stream || !ids.length) return;
  const s = stream;
  for (let i = 0; i < ids.length; i += 500)
    void fetch("/api/live/watch", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ stream: s, ids: ids.slice(i, i + 500) }),
    }).catch(() => {});
}

let watchSentAt = 0;
/** One watch call a second at most: the server ignores more than ten in ten, and a record it never heard of can't be revoked. */
function watch(ids: Id[]) {
  const fresh: Id[] = [];
  for (const id of ids) {
    const n = watched.get(id) ?? 0;
    watched.set(id, n + 1);
    if (n === 0) fresh.push(id);
  }
  if (!fresh.length) return;
  if (!pending) {
    pending = new Set();
    setTimeout(() => { const p = [...pending!].filter((id) => watched.has(id)); pending = null; watchSentAt = Date.now(); sendWatch(p); }, Math.max(0, watchSentAt + 1000 - Date.now()));
  }
  for (const id of fresh) pending.add(id);
}

function unwatch(ids: Id[]) {
  for (const id of ids) {
    const n = (watched.get(id) ?? 1) - 1;
    if (n <= 0) watched.delete(id);
    else watched.set(id, n);
  }
}

/** `ids` are the records this view shows. */
export function useLive(handlers: LiveHandlers, ids: readonly Id[] = []): void {
  const ref = useRef(handlers);
  ref.current = handlers;
  useEffect(() => {
    listeners.add(ref);
    if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
    if (!visibilityHeard) { visibilityHeard = true; document.addEventListener("visibilitychange", onVisibility); }
    // Even a page opened in the background connects once, for the cursor it picks up from when shown.
    connect();
    if (document.visibilityState === "hidden") onVisibility();
    return () => {
      listeners.delete(ref);
      if (listeners.size === 0) closeTimer = setTimeout(disconnect, 5_000);
    };
  }, []);
  const key = ids.join(",");
  useEffect(() => {
    const list = key ? key.split(",") : [];
    watch(list);
    // After the next list is watched: letting go first made every record on screen new again, and sent them all at each page.
    return () => queueMicrotask(() => unwatch(list));
  }, [key]);
}
