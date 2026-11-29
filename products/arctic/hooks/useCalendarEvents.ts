"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";
import type { CalendarEvent } from "@/lib/calendar";

/**
 * Reason the last fetch didn't populate `events` — surfaced so the UI can
 * decide between "keep last-good with a subtle warning" and "show empty
 * state". The hook always keeps last-good `events` visible on error, so a
 * non-null `error` is advisory, not a signal that the array is stale.
 */
export type CalendarEventsError =
  | "rate_limited"
  | "provider_error"
  | "needs_reconnect"
  | "network"
  | null;

export interface UseCalendarEventsResult {
  events: CalendarEvent[];
  loading: boolean;
  error: CalendarEventsError;
  connected: boolean;
  oauthConfigured: boolean;
  /**
   * Server-side last-synced timestamp for the viewer's connection, from the
   * events payload. `null` until the first response lands (or when the user
   * has never synced / is disconnected). Feeds the CalendarView SyncButton.
   */
  lastSyncedAt: string | null;
  /** The consent route to send the user to while `error` is `needs_reconnect`. */
  reconnectUrl: string | null;
  /** Trigger an immediate re-fetch of the current window, bypassing debounce. */
  refetch: () => void;
}

const DAY_MS = 86_400_000;

function startOfMonth(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

function endOfMonth(d: Date): Date {
  // Day 0 of the next month = last day of the current month.
  return new Date(d.getFullYear(), d.getMonth() + 1, 0);
}

/** Sunday-start (US convention — matches CalendarView's MonthGrid). */
function startOfWeek(d: Date): Date {
  const out = new Date(d);
  out.setDate(out.getDate() - out.getDay());
  out.setHours(0, 0, 0, 0);
  return out;
}

/**
 * Sunday-start end-of-week: 6 days after `startOfWeek`, clamped to 23:59:59.999.
 * Not strictly needed for range math (we compute end via `addDays`) but kept
 * private for symmetry with the month-view padding block below.
 */
function endOfWeek(d: Date): Date {
  const s = startOfWeek(d);
  return new Date(s.getTime() + 7 * DAY_MS - 1);
}

function addDays(d: Date, n: number): Date {
  const out = new Date(d);
  out.setDate(out.getDate() + n);
  return out;
}

/**
 * Given a cursor and a mode, compute the ISO range the visible grid renders.
 *
 * Month view: the 6-week grid spans `startOfWeek(startOfMonth) → endOfWeek(endOfMonth)`.
 * Week view: `startOfWeek(cursor) → +7 days`.
 * Both get padded ±1 day so an event straddling a tz-offset edge doesn't drop
 * off the fetched range.
 */
function visibleRange(cursor: Date, mode: "month" | "week"): { fromISO: string; toISO: string } {
  if (mode === "month") {
    const gridStart = startOfWeek(startOfMonth(cursor));
    const gridEnd = endOfWeek(endOfMonth(cursor));
    return {
      fromISO: addDays(gridStart, -1).toISOString(),
      toISO: addDays(gridEnd, 1).toISOString(),
    };
  }
  const weekStart = startOfWeek(cursor);
  return {
    fromISO: addDays(weekStart, -1).toISOString(),
    toISO: addDays(weekStart, 8).toISOString(), // +7 days of week + 1 day pad
  };
}

/**
 * Fetch Google Calendar events for the window `(cursor, mode)` describes.
 *
 * - Debounces cursor changes at 150ms so rapid prev/next taps coalesce.
 * - Aborts the inflight request on window change or unmount.
 * - Keeps the last-good `events` visible on rate-limit / network error so the
 *   calendar doesn't blank out under transient failure.
 * - `refetch()` fires immediately (skips debounce), used after "Send Arctic
 *   bot" so the newly-dispatched Meeting supersedes the event chip.
 */
export function useCalendarEvents(cursor: Date, mode: "month" | "week"): UseCalendarEventsResult {
  const { fromISO, toISO } = useMemo(
    () => visibleRange(cursor, mode),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- cursor's numeric
    // value is the real dep; `+cursor` avoids a new object identity re-fire.
    [+cursor, mode]
  );

  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<CalendarEventsError>(null);
  const [connected, setConnected] = useState(false);
  const [oauthConfigured, setOauthConfigured] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [reconnectUrl, setReconnectUrl] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  const controllerRef = useRef<AbortController | null>(null);
  // Track whether the current effect run was triggered by `refetch()` so we
  // can skip the debounce timer and fire immediately.
  const immediateRef = useRef(false);

  const refetch = useCallback(() => {
    immediateRef.current = true;
    setNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    const immediate = immediateRef.current;
    immediateRef.current = false;

    const runFetch = () => {
      // Abort any prior inflight fetch — its response would be stale.
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;

      setLoading(true);
      api
        .calendarEvents(fromISO, toISO, { signal: controller.signal })
        .then((res) => {
          if (controller.signal.aborted) return;
          // Keep last-good events on rate-limit / google-error — the server
          // returns [] on those paths, but a blank grid is worse UX than stale.
          if (!res.error) setEvents(res.events);
          setConnected(res.connected);
          setOauthConfigured(res.oauthConfigured);
          // Present on the error-discriminator payload too — always take it.
          setLastSyncedAt(res.lastSyncedAt ?? null);
          setError(res.error ?? null);
          setReconnectUrl(res.reconnectUrl ?? null);
          setLoading(false);
        })
        .catch((err: unknown) => {
          // AbortError just means a fresher window superseded this fetch;
          // the newer effect run owns state, so drop the response silently.
          if (err instanceof Error && err.name === "AbortError") return;
          setError("network");
          setLoading(false);
          // Deliberately do NOT clear `events` — last-good is better UX than a
          // blank grid while the user retries.
        });
    };

    if (immediate) {
      runFetch();
      return () => {
        controllerRef.current?.abort();
      };
    }

    const timer = setTimeout(runFetch, 150);
    return () => {
      clearTimeout(timer);
      controllerRef.current?.abort();
    };
  }, [fromISO, toISO, nonce]);

  return {
    events,
    loading,
    error,
    connected,
    oauthConfigured,
    lastSyncedAt,
    reconnectUrl,
    refetch,
  };
}
