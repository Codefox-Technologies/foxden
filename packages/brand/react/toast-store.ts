/**
 * The suite's toast queue, headless so tests need no renderer; the view is
 * `Toaster.tsx`. A module-level queue lets any component post without a
 * provider. Posting with an existing `id` rewrites that toast in place.
 * Timers pause while the stack is hovered or holds focus. A toast that turns
 * success (a new one, or an `id` rewritten from "Saving…") is something good
 * the user just did, so it calls `celebrate()` and the fox flips; the bus
 * rate-limits, so a burst of them is one flip.
 *
 * A toast with an action (Undo, Open) stays 20 seconds unless the caller says otherwise: long enough to read, reach
 * with F8 and press, and the clock stops while the stack is hovered or holds the focus. It used to stay until it was
 * dismissed, and sat over the page for the rest of the visit. An error with an action has no clock: what failed is
 * still true, so it leaves when it is dismissed or when newer toasts push it off the stack.
 *
 * A toast posted with `keep` belongs to a caller that times its own window (an Undo that runs the action when the
 * window ends): it has no clock here and is never dropped for being out of sight, so the caller can wait while it
 * cannot be pressed. Pausing and resuming are heard by every subscriber, and `toastsPaused()` says which it is.
 */

import type { ReactNode } from "react";
import { celebrate } from "./fox-celebrate.ts";
import { ERRORS_MESSAGES, type ErrorsMessages } from "./messages/errors.ts";
import type { StatusTone } from "./vocabulary.ts";

export type ToastTone = Exclude<StatusTone, "warning">;

/** A press on the toast; with `href` it is a link, opened in `target` (a new tab by default). */
type ToastAction = { label: ReactNode; onClick: () => void; href?: undefined } | { label: ReactNode; href: string; target?: string; onClick?: undefined };

export type ToastOptions = {
  tone?: ToastTone;
  description?: string;
  action?: ToastAction;
  /** Drawn in place of the tone's glyph: the logo of the app something was made in (`made-in-app.tsx`). */
  lead?: ReactNode;
  /** Milliseconds on screen. `Infinity` keeps it until dismissed, the default for an error with an action. */
  duration?: number;
  /** Its caller ends it: no clock, and never dropped when newer toasts push it out of sight. */
  keep?: boolean;
  id?: string;
};

export type ToastItem = {
  id: string;
  message: string;
  /** The word the stack draws, which kept the stylesheet's spelling: a toast posted as `danger` reads `error` here, as it always has. */
  tone: "info" | "success" | "error";
  description?: string;
  action?: ToastAction;
  lead?: ReactNode;
  duration: number;
  /** Posted with `keep`: its caller ends it. */
  keep?: boolean;
};

const DEFAULT_DURATION: Record<ToastItem["tone"], number> = { info: 5_000, success: 5_000, error: 7_000 };
const ACTION_DURATION: Record<ToastItem["tone"], number> = { info: 20_000, success: 20_000, error: Infinity };

/** How many toasts the stack draws; older ones keep their clocks out of sight. */
export const TOAST_LIMIT = 4;

type Timer = { handle: ReturnType<typeof setTimeout> | null; remaining: number; startedAt: number };

let items: ToastItem[] = [];
const timers = new Map<string, Timer>();
const listeners = new Set<() => void>();
let nextId = 1;
let paused = false;

function emit() {
  for (const listener of listeners) listener();
}

function arm(id: string, ms: number) {
  if (!Number.isFinite(ms)) return;
  const timer: Timer = { handle: null, remaining: ms, startedAt: Date.now() };
  if (!paused) timer.handle = setTimeout(() => dismissToast(id), ms);
  timers.set(id, timer);
}

function disarm(id: string) {
  const timer = timers.get(id);
  if (timer?.handle) clearTimeout(timer.handle);
  timers.delete(id);
}

export function toast(message: string, options: ToastOptions = {}): string {
  const tone = options.tone === "danger" ? "error" : options.tone ?? "info";
  const id = options.id ?? `t${nextId++}`;
  const item: ToastItem = {
    id,
    message,
    tone,
    description: options.description,
    action: options.action,
    ...(options.lead ? { lead: options.lead } : {}),
    duration: options.keep ? Infinity : options.duration ?? (options.action ? ACTION_DURATION : DEFAULT_DURATION)[tone],
    ...(options.keep ? { keep: true } : {}),
  };
  disarm(id);
  const at = items.findIndex((existing) => existing.id === id);
  const wasSuccess = at !== -1 && items[at]!.tone === "success";
  items = at === -1 ? [...items, item] : items.map((existing, i) => (i === at ? item : existing));
  // An action pushed off the drawn stack can no longer be pressed, and with no clock it
  // would wait there for ever. A kept one's caller is waiting for it to be drawn again.
  const unreachable = new Set(items.slice(0, -TOAST_LIMIT).filter((t) => t.action && !t.keep && !Number.isFinite(t.duration)).map((t) => t.id));
  if (unreachable.size) items = items.filter((t) => !unreachable.has(t.id));
  arm(id, item.duration);
  emit();
  if (tone === "success" && !wasSuccess) celebrate();
  return id;
}

export function dismissToast(id: string): void {
  disarm(id);
  const next = items.filter((item) => item.id !== id);
  if (next.length === items.length) return;
  items = next;
  emit();
}

export function pauseToasts(): void {
  if (paused) return;
  paused = true;
  const now = Date.now();
  for (const timer of timers.values()) {
    if (!timer.handle) continue;
    clearTimeout(timer.handle);
    timer.handle = null;
    timer.remaining = Math.max(0, timer.remaining - (now - timer.startedAt));
  }
  emit();
}

export function resumeToasts(): void {
  if (!paused) return;
  paused = false;
  for (const [id, timer] of timers) {
    timer.startedAt = Date.now();
    timer.handle = setTimeout(() => dismissToast(id), timer.remaining);
  }
  emit();
}

/** Whether the stack is paused now (hovered, or holding the focus): a caller timing a kept toast waits while it is. */
export function toastsPaused(): boolean {
  return paused;
}

export function subscribeToasts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getToasts(): ToastItem[] {
  return items;
}

const NONE: ToastItem[] = [];
export function getServerToasts(): ToastItem[] {
  return NONE;
}

/**
 * What the stack draws: the toasts still queued, plus the ones that just left
 * it, kept in the place they held and marked `leaving` so the view can play
 * their exit before dropping them. A toast re-posted under the same id while
 * leaving comes back. The queue itself never waits on an animation.
 */
export type RenderedToast = { item: ToastItem; leaving: boolean };

export function withLeaving(drawn: RenderedToast[], shown: ToastItem[]): RenderedToast[] {
  const live = new Map(shown.map((item) => [item.id, item]));
  const next: RenderedToast[] = drawn.map((entry) => {
    const item = live.get(entry.item.id);
    return item ? { item, leaving: false } : { item: entry.item, leaving: true };
  });
  const seen = new Set(drawn.map((entry) => entry.item.id));
  for (const item of shown) if (!seen.has(item.id)) next.push({ item, leaving: false });
  return next;
}

/** HTTP's default reason phrases: technically the status, humanly nothing. */
const REASON_PHRASES = new Set([
  "Bad Request",
  "Unauthorized",
  "Payment Required",
  "Forbidden",
  "Not Found",
  "Method Not Allowed",
  "Request Timeout",
  "Conflict",
  "Gone",
  "Payload Too Large",
  "Unsupported Media Type",
  "Unprocessable Entity",
  "Too Many Requests",
  "Internal Server Error",
  "Not Implemented",
  "Bad Gateway",
  "Service Unavailable",
  "Gateway Timeout",
]);

/** The status codes with a sentence of their own (messages.errors). */
const BY_STATUS: Record<number, keyof ErrorsMessages> = {
  400: "requestNotRight",
  401: "sessionEnded",
  403: "noAccess",
  404: "gone",
  408: "tooSlow",
  409: "conflict",
  413: "fileTooLarge",
  415: "fileTypeUnsupported",
  422: "requestNotRight",
  429: "tooManyRequests",
};

function statusOf(error: unknown): number | null {
  if (typeof error !== "object" || error === null || !("status" in error)) return null;
  const status = (error as { status: unknown }).status;
  return typeof status === "number" ? status : null;
}

/** A `fetch` with no response throws a TypeError in every engine; Pulse's offline is status 0. */
export function isOffline(error: unknown): boolean {
  if (statusOf(error) === 0) return true;
  if (error instanceof TypeError && /fetch|network|load failed/i.test(error.message)) return true;
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

/** A framework's redirect, thrown through the caller's await (Next rejects a server
 *  action that redirects with an error whose digest says so): a navigation, not a failure. */
export function isRedirect(error: unknown): boolean {
  const digest = typeof error === "object" && error !== null && "digest" in error ? (error as { digest: unknown }).digest : null;
  return typeof digest === "string" && digest.startsWith("NEXT_REDIRECT");
}

/**
 * A page left open across a deploy still holds the old build's server actions, so the first one it calls asks
 * the new server for an action it no longer has. Next throws `UnrecognizedActionError` (read by name: this file
 * must not import Next, Pulse's web app is Vite). Nothing is wrong but the tab's age (Bastian: a
 * Disqualify answered with Next's raw "Server Action ... was not found").
 */
export function isStaleBuild(error: unknown): boolean {
  return error instanceof Error && error.name === "UnrecognizedActionError";
}

const STALE_RELOAD_KEY = "fx:stale-build-reload";

/**
 * Loads the page again, once, when `error` is a stale build: the reload brings the new build and the person tries
 * again on it. Returns whether it reloaded. A second stale throw within a minute does not reload (no loop): the
 * caller then says `outdated` like any other failure.
 */
export function reloadForStaleBuild(error: unknown): boolean {
  if (!isStaleBuild(error) || typeof window === "undefined") return false;
  try {
    const last = window.sessionStorage.getItem(STALE_RELOAD_KEY);
    if (last !== null && Date.now() - Number(last) < 60_000) return false;
    window.sessionStorage.setItem(STALE_RELOAD_KEY, String(Date.now()));
  } catch {
    // No storage (a private window): reload anyway; only the next deploy brings this back.
  }
  window.location.reload();
  return true;
}

/** A server-written message passes through; a bare reason phrase is replaced. Never a code or stack.
 *  `words` is messages.errors; anything it does not name stays English. */
export function errorMessage(error: unknown, words: Partial<ErrorsMessages> = ERRORS_MESSAGES): string {
  const w = { ...ERRORS_MESSAGES, ...words };
  if (isStaleBuild(error)) return w.outdated;
  if (isOffline(error)) return w.offline;
  // A server action that threw, in a production build: Next replaces the message with a sentence about
  // digests that means nothing to the reader. What it means is a server problem.
  if (typeof error === "object" && error !== null && typeof (error as { digest?: unknown }).digest === "string") return w.serverProblem;
  const own =
    typeof error === "string" ? error.trim() : error instanceof Error ? error.message.trim() : "";
  const status = statusOf(error);
  if (own && !REASON_PHRASES.has(own)) return own;
  if (status !== null) {
    const known = BY_STATUS[status];
    if (known) return w[known];
    if (status >= 500) return w.serverProblem;
    return w.didNotWork;
  }
  return own || w.somethingWrong;
}

/** `title` names the failed action; the description is the humanised reason, in
 *  `words` (messages.errors) when given: `{ words: useLocale().messages.errors }`. */
export function toastError(title: string, error: unknown, options: Omit<ToastOptions, "tone" | "description"> & { words?: Partial<ErrorsMessages> } = {}): string {
  const { words, ...rest } = options;
  // A stale tab says so and offers the reload: a page that reloads by itself answers a press with nothing.
  const action = isStaleBuild(error) ? { label: words?.reload ?? ERRORS_MESSAGES.reload, onClick: () => window.location.reload() } : undefined;
  return toast(title, { ...(action ? { action } : {}), ...rest, tone: "danger", description: errorMessage(error, words) });
}
