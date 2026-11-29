"use client";
import { useEffect, useRef, useState } from "react";
import { toastError } from "@/packages/brand/react/Toaster";
import { api, ApiError } from "./api";
import type { MessageView } from "./types";
/** One id for every poll on the page, so an outage that stops three of them is one toast. */
export const STALE_TOAST = "culpeo:refresh-failed";
const gone = (error: unknown) => error instanceof ApiError && [401, 403, 404].includes(error.status);
// A single visible-tab request at a time. Dependencies cancel the previous view.
// A first load that fails is the caller's to draw (it has nothing else to show). A refresh that fails
// while the last answer is still on screen keeps that answer and says so once, with a toast: once per
// outage, not once per interval, and again only after a success. `announce` is false where no
// Toaster is mounted (the visitor chat draws its own lines).
export function usePoll<T>(
  path: string | null,
  refresh = 0,
  headers: Record<string, string> = {},
  intervalMs = 2000,
  announce = true,
) {
  const headerKey = JSON.stringify(headers);
  const scope = `${path}:${headerKey}`;
  const [state, setState] = useState<{
    scope: string;
    data?: T;
    error?: unknown;
  }>({ scope: "" });
  const outage = useRef({ scope: "", shown: false, said: false });
  useEffect(() => {
    if (!path) return;
    if (outage.current.scope !== scope) outage.current = { scope, shown: false, said: false };
    let disposed = false;
    let controller: AbortController | undefined;
    const read = async () => {
      if (disposed || document.hidden || controller) return;
      controller = new AbortController();
      try {
        const data = await api<T>(path, {
          signal: controller.signal,
          headers: JSON.parse(headerKey),
        });
        if (!disposed) {
          outage.current = { scope, shown: true, said: false };
          setState({ scope, data });
        }
      } catch (error) {
        if (!disposed && !controller.signal.aborted) {
          const kept = outage.current.shown && !gone(error);
          if (kept && announce && !outage.current.said)
            toastError("This page stopped updating.", error, { id: STALE_TOAST });
          outage.current = { scope, shown: kept, said: outage.current.said || kept };
          setState((old) => ({
            scope,
            data: old.scope === scope && !gone(error) ? old.data : undefined,
            error,
          }));
        }
      } finally {
        controller = undefined;
      }
    };
    const visibility = () => {
      if (document.hidden) controller?.abort();
      else void read();
    };
    void read();
    const interval = setInterval(read, intervalMs);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      disposed = true;
      controller?.abort();
      clearInterval(interval);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [path, refresh, headerKey, scope, intervalMs, announce]);
  return state.scope === scope
    ? state
    : { scope, data: undefined, error: undefined };
}
export function mergeMessages(
  previous: MessageView[],
  incoming: MessageView[],
) {
  const merged = new Map(previous.map((message) => [message.id, message]));
  incoming.forEach((message) => merged.set(message.id, message));
  return [...merged.values()].sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt),
  );
}
// Each skipped interval keeps its own boundary until a loaded page bridges it.
// failedMessage is the line shown when an older page cannot be loaded; the visitor's is per-inbox copy.
export function useHistory<
  T extends { messages: MessageView[]; olderCursor: string | null },
>(
  path: string,
  latest?: T,
  headers: Record<string, string> = {},
  failedMessage = "Older messages could not be loaded. Try again.",
) {
  const [history, setHistory] = useState<{
    messages: MessageView[];
    cursor?: string | null;
    gaps: string[];
  }>({ messages: [], gaps: [] });
  useEffect(() => {
    if (!latest) return;
    setHistory((old) => {
      const overlaps = latest.messages.some((message) =>
        old.messages.some((loaded) => loaded.id === message.id),
      );
      const gap =
        old.messages.length > 0 && latest.messages.length > 0 && !overlaps
          ? latest.olderCursor
          : null;
      return {
        messages: mergeMessages(old.messages, latest.messages),
        cursor:
          old.cursor === undefined || old.messages.length === 0
            ? latest.olderCursor
            : old.cursor,
        gaps: gap && !old.gaps.includes(gap) ? [gap, ...old.gaps] : old.gaps,
      };
    });
  }, [latest]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const busy = useRef(false);
  const cursor =
    history.gaps[0] ??
    (history.cursor === undefined ? latest?.olderCursor : history.cursor);
  return {
    messages: mergeMessages(history.messages, latest?.messages ?? []),
    cursor,
    loading,
    error,
    load: async () => {
      if (!cursor || busy.current) return;
      busy.current = true;
      setLoading(true);
      setError("");
      try {
        const page = await api<T>(
          `${path}${path.includes("?") ? "&" : "?"}before=${encodeURIComponent(cursor)}`,
          { headers },
        );
        setHistory((old) => {
          const gapIndex = old.gaps.indexOf(cursor);
          const overlaps = page.messages.some((message) =>
            old.messages.some((loaded) => loaded.id === message.id),
          );
          const gaps = [...old.gaps];
          if (gapIndex !== -1)
            gaps.splice(
              gapIndex,
              1,
              ...(!overlaps && page.olderCursor ? [page.olderCursor] : []),
            );
          return {
            messages: mergeMessages(page.messages, old.messages),
            gaps,
            cursor: gapIndex === -1 ? page.olderCursor : old.cursor,
          };
        });
      } catch {
        setError(failedMessage);
      } finally {
        busy.current = false;
        setLoading(false);
      }
    },
  };
}
