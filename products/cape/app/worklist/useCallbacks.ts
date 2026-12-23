"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CallbackRow } from "@/lib/outbound/callbacks";
import { publishCallbackCount } from "./callback-count";
import { loadFailedWords } from "../components/load-words";

/** A callback falling due reaches the desktop through the bell's feed (`callback.due`), not from here. */
export function useCallbacks(done = false, enabled = true) {
  const [rows, setRows] = useState<CallbackRow[] | null>(null);
  const [dueCount, setDueCount] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);
  const reader = useRef<AbortController | null>(null);

  const read = useCallback(async () => {
    reader.current?.abort();
    const controller = new AbortController();
    reader.current = controller;
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(done ? "/api/callbacks?state=done" : "/api/callbacks", { signal: controller.signal, credentials: "same-origin", cache: "no-store" });
      if (!response.ok) {
        // An answer from Cape is not a connection problem: only an unreachable read (below) says check your connection.
        setRefused(response.status === 401);
        if (reader.current === controller) { setError(loadFailedWords("your callbacks", response.status)); if (!done) publishCallbackCount(null); }
        return;
      }
      const data = await response.json() as { callbacks: CallbackRow[]; dueCount: number };
      if (controller.signal.aborted) return;
      setDueCount(data.dueCount); if (!done) publishCallbackCount(data.dueCount);
      setRows(data.callbacks); setError(null); setRefused(false);
    } catch {
      if (reader.current === controller) {
        setError(controller.signal.aborted ? "The server took too long to answer. Try again." : loadFailedWords("your callbacks", null));
        if (!done) publishCallbackCount(null);
      }
    } finally { clearTimeout(timer); }
  }, [done]);

  useEffect(() => {
    setRows(null);
    if (!enabled) return;
    const poll = () => {
      if (!document.hidden) void read();
    };
    poll();
    const timer = setInterval(poll, 10_000);
    const visibility = () => {
      if (!document.hidden) poll();
    };
    document.addEventListener("visibilitychange", visibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visibility);
      const old = reader.current; reader.current = null; old?.abort();
    };
  }, [read, enabled]);

  return { rows, dueCount, error, refused, refresh: () => void read() };
}
