import { isSocialError, redact } from "@/lib/social/errors";
import type { Cursor } from "./types";

/**
 * Each read goes back 15 minutes past the newest it had seen, so a post indexed late is not missed. When a read's
 * last page comes back full, the cursor keeps an upper bound (`before`), the next read asks for what is older than
 * it, and the newest seen waits in `next` until the gap is read. Pure.
 */

export const OVERLAP_MS = 15 * 60_000;

/** Hacker News keeps seconds, the others an ISO instant. */
export const toMs = (v: unknown): number | null => {
  if (typeof v !== "string" || !v) return null;
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};

export interface Window {
  from: number;
  before: number | null;
}

export function windowFor(c: Cursor | null, firstFrom: number): Window {
  const since = toMs(c?.since);
  return { from: since === null ? firstFrom : since - OVERLAP_MS, before: toMs(c?.before) };
}

/** `full` when its last page came back full. */
export function cursorAfter(c: Cursor | null, w: Window, seen: { newest: number | null; oldest: number | null }, full: boolean, fmt: (ms: number) => string): Cursor {
  const newest = Math.max(toMs(c?.next) ?? -Infinity, toMs(c?.since) ?? -Infinity, seen.newest ?? -Infinity, w.from + OVERLAP_MS);
  if (full && seen.oldest !== null) return { since: fmt(toMs(c?.since) ?? w.from + OVERLAP_MS), before: fmt(seen.oldest), next: fmt(newest) };
  return { since: fmt(newest) };
}

/** Noted on its cursor so the others carry on. */
export function failedCursor(c: Cursor | null, err: unknown, now: Date): Cursor {
  return { ...(c ?? {}), error: redact(isSocialError(err) ? err.detail : err), failedAt: now.toISOString() };
}

/** A source asking to slow down stops the run; anything else only its query. */
export const stopsTheRun = (err: unknown): boolean => isSocialError(err) && err.kind === "rate_limited";
