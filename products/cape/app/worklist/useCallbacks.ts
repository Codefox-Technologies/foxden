"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CallbackRow } from "@/lib/outbound/callbacks";
import { publishCallbackCount } from "./callback-count";
import { loadFailedWords } from "../components/load-words";

/**
 * Plan 03 P5: this agent's callbacks (`GET /api/callbacks`) — her own and the team's, due first. Read every 10 s like
 * the worklist, while the tab is visible. A callback falling due reaches the desktop through the bell's feed
 * (`callback.due`, CapeBell's `desktop`), not from here. Publishes the due count for the rail.
 */
export function useCallbacks() {
  const [rows, setRows] = useState<CallbackRow[] | null>(null);
  const [dueCount, setDueCount] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The last read was refused (signed out): Try again cannot help. */
  const [refused, setRefused] = useState(false);
  const reader = useRef<AbortController | null>(null);

  const read = useCallback(async () => {
    reader.current?.abort();
    const controller = new AbortController();
    reader.current = controller;
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch("/api/callbacks", { signal: controller.signal, credentials: "same-origin", cache: "no-store" });
      if (!response.ok) {
        // An answer from Cape is not a connection problem: only an unreachable read (below) says check your connection.
        setRefused(response.status === 401);
        if (reader.current === controller) { setError(loadFailedWords("your callbacks", response.status)); publishCallbackCount(null); }
        return;
      }
      const data = await response.json() as { callbacks: CallbackRow[]; dueCount: number };
      if (controller.signal.aborted) return;
      setDueCount(data.dueCount); publishCallbackCount(data.dueCount);
      setRows(data.callbacks); setError(null); setRefused(false);
    } catch {
      if (reader.current === controller) {
        setError(controller.signal.aborted ? "The callbacks request timed out. Retry." : loadFailedWords("your callbacks", null));
        publishCallbackCount(null);
      }
    } finally { clearTimeout(timer); }
  }, []);

  useEffect(() => {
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
  }, [read]);

  return { rows, dueCount, error, refused, refresh: () => void read() };
}
