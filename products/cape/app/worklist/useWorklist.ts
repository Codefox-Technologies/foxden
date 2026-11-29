"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { WorkItem } from "./types";
import { toast } from "@/packages/brand/react/Toaster";
import { loadFailedWords } from "../components/load-words";

type Action = "claim" | "release" | "done";
/** What a refused action is called in its toast. Done says "Filed" in the list itself, so only claim and release answer success here. */
const FAILED: Record<Action, string> = { claim: "Not claimed", release: "Not released", done: "Not marked done" };

export function useWorklist(userId: string, done: boolean) {
  const [items, setItems] = useState<WorkItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The last read was refused (signed out, or no access): Try again cannot help. */
  const [refused, setRefused] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const reader = useRef<AbortController | null>(null);
  const writer = useRef<AbortController | null>(null);

  const read = useCallback(async () => {
    reader.current?.abort();
    const controller = new AbortController();
    reader.current = controller;
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(`/api/worklist${done ? "?state=done" : ""}`, {
        signal: controller.signal, credentials: "same-origin", cache: "no-store",
      });
      if (!response.ok) {
        const shut = response.status === 401 || response.status === 403;
        if (shut) setItems(null);
        setRefused(shut);
        // An answer from Cape is not a connection problem: only an unreachable read (below) says check your connection.
        if (reader.current === controller) setError(response.status === 403 ? "You do not have access to this worklist." : loadFailedWords("the worklist", response.status));
        return null;
      }
      const { items: next } = await response.json() as { items: WorkItem[] };
      if (controller.signal.aborted) return null;
      setItems([...next].sort((a, b) => Number(a.state === "done") - Number(b.state === "done") || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)));
      setError(null); setRefused(false);
      return next;
    } catch {
      if (reader.current === controller) setError(controller.signal.aborted ? "The worklist request timed out. Retry." : loadFailedWords("the worklist", null));
      return null;
    } finally { clearTimeout(timer); }
  }, [done]);

  useEffect(() => {
    setItems(null);
    const poll = () => {
      if (writer.current) return;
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
      const oldReader = reader.current; reader.current = null; oldReader?.abort();
      writer.current?.abort(); writer.current = null;
    };
  }, [read]);

  async function act(item: WorkItem, action: Action, note?: string) {
    if (writer.current || item.state === "done") return false;
    if (action === "claim" ? item.state !== "open" || item.claimedBy !== null : !userId || item.claimedBy?.userId !== userId) return false;
    const oldReader = reader.current; reader.current = null; oldReader?.abort();
    const controller = new AbortController(); writer.current = controller;
    const timer = setTimeout(() => controller.abort(), 8000);
    setBusy(item.id);
    const label = item.numberLabel || "Unlabelled number";
    const failed = (description: string) => toast(`${FAILED[action]}: ${label}`, { tone: "danger", description });
    try {
      const response = await fetch(`/api/worklist/${encodeURIComponent(item.id)}/${action}`, {
        method: "POST", credentials: "same-origin", signal: controller.signal,
        ...(action === "done" ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(note?.trim() ? { note: note.trim() } : {}) } : {}),
      });
      if (controller.signal.aborted) return false;
      if (response.status === 409) {
        const result = await response.json() as { code?: string };
        const current = await read();
        if (writer.current !== controller) return false;
        const owner = current?.find(row => row.id === item.id)?.claimedBy?.name;
        failed(result.code === "already_claimed" ? `${owner || "Another agent"} claimed this item first.${current ? " The list has been refreshed." : " Refresh to see the current owner."}` : "This item is no longer yours. Only its current claimer can release it or mark it done.");
        return false;
      }
      if (!response.ok) throw new Error("Could not update this item. Refresh the list and retry.");
      await read();
      if (action !== "done") toast(`${action === "claim" ? "Claimed" : "Released"}: ${label}`, { tone: "success" });
      return true;
    } catch (cause) {
      if (writer.current === controller) failed(controller.signal.aborted ? "The update timed out. Refresh to check whether it completed before retrying." : cause instanceof Error ? cause.message : "Could not update this item.");
      return false;
    } finally {
      clearTimeout(timer);
      if (writer.current === controller) { writer.current = null; setBusy(null); }
    }
  }

  return { items, error, refused, busy, refresh: () => void read(), act };
}
