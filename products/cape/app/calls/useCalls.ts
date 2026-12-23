"use client";

import { useEffect, useState } from "react";
import { loadFailedWords } from "../components/load-words";

const isList = (path: string) => /^\/api\/calls(\?|$)/.test(path);

/** A mistyped call id is refused (400) before Cape looks, which to the reader is a call that isn't there, as a 404 is. */
function callsStatus(status: number, path: string): number {
  return status === 400 && !isList(path) ? 404 : status;
}

function callsLoadError(status: number | null, path: string): string {
  const list = isList(path);
  return status === 403 ? (list ? "You do not have access to these calls." : "You do not have access to this call.")
    : !list && (status === 404 || status === 400) ? "This call was not found." : loadFailedWords(list ? "calls" : "this call", status);
}

/**
 * `pollFor`: how often to read again for what is on screen, or null. What is shown stays until the new answer replaces it, and a
 * failed re-read keeps it.
 */
export function useCalls<T>(path: string, pollFor?: (data: T) => number | null, { keep = false }: { keep?: boolean } = {}) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<{ message: string; status: number | null } | null>(null);
  const [version, setVersion] = useState(0);
  // `keep`: a list that changes filter keeps the rows it shows (marked busy) until the new answer lands, so it never jumps.
  const [loading, setLoading] = useState(true);
  const pollMs = data && pollFor ? pollFor(data) : null;
  useEffect(() => {
    if (!pollMs) return;
    const controller = new AbortController();
    const timer = setInterval(() => void (async () => {
      try {
        const response = await fetch(path, { signal: controller.signal, cache: "no-store", credentials: "same-origin" });
        if (response.ok) { const result = await response.json() as T; if (!controller.signal.aborted) setData(result); }
      } catch { }
    })(), pollMs);
    return () => { clearInterval(timer); controller.abort(); };
  }, [path, pollMs]);
  useEffect(() => {
    const controller = new AbortController();
    if (!keep) setData(null);
    setError(null);
    setLoading(true);
    void (async () => {
      try {
        const response = await fetch(path, { signal: controller.signal, cache: "no-store", credentials: "same-origin" });
        if (!response.ok) { const status = callsStatus(response.status, path); if (!controller.signal.aborted) { setError({ message: callsLoadError(status, path), status }); setLoading(false); } return; }
        const result = await response.json() as T;
        if (!controller.signal.aborted) { setData(result); setLoading(false); }
      } catch {
        if (!controller.signal.aborted) { setError({ message: callsLoadError(null, path), status: null }); setLoading(false); }
      }
    })();
    return () => controller.abort();
  }, [path, version, keep]);
  return { data, loading, error: error?.message ?? null, status: error?.status ?? null, retry: () => setVersion(value => value + 1) };
}
