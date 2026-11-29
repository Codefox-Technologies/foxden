"use client";

import { useEffect, useState } from "react";
import { loadFailedWords } from "../components/load-words";

const isList = (path: string) => /^\/api\/calls(\?|$)/.test(path);

/**
 * A refusal's status as the screen reads it. A mistyped call id is refused (400) before Cape
 * looks, which to the reader is a call that isn't there, as a 404 is: "This call was not found", not "check your connection".
 */
export function callsStatus(status: number, path: string): number {
  return status === 400 && !isList(path) ? 404 : status;
}

/** Why a calls read failed (`status` null: Cape could not be reached). Review F5 (M6): the list's 403 is about "these calls", not "this call". */
export function callsLoadError(status: number | null, path: string): string {
  const list = isList(path);
  return status === 403 ? (list ? "You do not have access to these calls." : "You do not have access to this call.")
    : !list && (status === 404 || status === 400) ? "This call was not found." : loadFailedWords(list ? "calls" : "this call", status);
}

/**
 * A calls read. `pollFor` (review F5, M7): how often to read again for what is on screen — a live call — or null; quietly:
 * what is shown stays until the new answer replaces it, and a failed re-read keeps it (Refresh still says why).
 */
export function useCalls<T>(path: string, pollFor?: (data: T) => number | null) {
  const [data, setData] = useState<T | null>(null);
  // `status`: the refusal's HTTP status (null when Cape could not be reached), so a screen can tell a call that is not
  // there (404) or not theirs (403) from a read worth trying again.
  const [error, setError] = useState<{ message: string; status: number | null } | null>(null);
  const [version, setVersion] = useState(0);
  const pollMs = data && pollFor ? pollFor(data) : null;
  useEffect(() => {
    if (!pollMs) return;
    const controller = new AbortController();
    const timer = setInterval(() => void (async () => {
      try {
        const response = await fetch(path, { signal: controller.signal, cache: "no-store", credentials: "same-origin" });
        if (response.ok) { const result = await response.json() as T; if (!controller.signal.aborted) setData(result); }
      } catch { /* The next read asks again. */ }
    })(), pollMs);
    return () => { clearInterval(timer); controller.abort(); };
  }, [path, pollMs]);
  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setError(null);
    void (async () => {
      try {
        const response = await fetch(path, { signal: controller.signal, cache: "no-store", credentials: "same-origin" });
        if (!response.ok) { const status = callsStatus(response.status, path); if (!controller.signal.aborted) setError({ message: callsLoadError(status, path), status }); return; }
        const result = await response.json() as T;
        if (!controller.signal.aborted) setData(result);
      } catch {
        // Unreachable (or an answer that isn't JSON): the connection's words, never the browser's "Failed to fetch".
        if (!controller.signal.aborted) setError({ message: callsLoadError(null, path), status: null });
      }
    })();
    return () => controller.abort();
  }, [path, version]);
  return { data, error: error?.message ?? null, status: error?.status ?? null, retry: () => setVersion(value => value + 1) };
}
