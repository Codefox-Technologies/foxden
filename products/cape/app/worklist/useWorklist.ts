"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { kindWord, whoCalled, type WorkItem } from "./types";
import { unavailableWords } from "./follow-words";
import { toast } from "@/packages/brand/react/Toaster";
import { loadFailedWords } from "../components/load-words";

type Action = "claim" | "release" | "done";
const DONE_WORDS: Record<Action, string> = { claim: "You took", release: "You gave back", done: "Done" };
const FAILED: Record<Action, string> = { claim: "Not taken", release: "Not given back", done: "Not marked done" };

export function useWorklist(userId: string, done: boolean, enabled = true) {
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
        if (reader.current === controller) setError(response.status === 403 ? "You do not have access to Follow-ups." : loadFailedWords("your follow-ups", response.status));
        return null;
      }
      const { items: next } = await response.json() as { items: WorkItem[] };
      if (controller.signal.aborted) return null;
      setItems([...next].sort((a, b) => Number(a.state === "done") - Number(b.state === "done") || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)));
      setError(null); setRefused(false);
      return next;
    } catch {
      if (reader.current === controller) setError(controller.signal.aborted ? "The server took too long to answer. Try again." : loadFailedWords("your follow-ups", null));
      return null;
    } finally { clearTimeout(timer); }
  }, [done]);

  useEffect(() => {
    setItems(null);
    if (!enabled) return;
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
  }, [read, enabled]);

  /** Take, give back or finish an item. Done on an item nobody has taken takes it first (the engine finishes only what
   * the finisher holds), so "Done" is one press from any open row. */
  async function act(item: WorkItem, action: Action, note?: string) {
    if (writer.current || item.state === "done") return false;
    const free = item.state === "open" && item.claimedBy === null, mine = !!userId && item.claimedBy?.userId === userId;
    if (action === "claim" ? !free : action === "release" ? !mine : !(free || mine)) return false;
    const oldReader = reader.current; reader.current = null; oldReader?.abort();
    const controller = new AbortController(); writer.current = controller;
    const timer = setTimeout(() => controller.abort(), 8000);
    setBusy(item.id);
    const label = `${kindWord(item.kind)} from ${whoCalled(item) ?? "an unknown caller"}`;
    const failed = (description: string) => toast(`${FAILED[action]}: ${label}`, { tone: "danger", description });
    const post = (step: Action) => fetch(`/api/worklist/${encodeURIComponent(item.id)}/${step}`, {
      method: "POST", credentials: "same-origin", signal: controller.signal,
      ...(step === "done" ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(note?.trim() ? { note: note.trim() } : {}) } : {}),
    });
    try {
      let response = action === "done" && free ? await post("claim") : null;
      if (!response || response.ok) response = await post(action);
      if (controller.signal.aborted) return false;
      if (response.status === 409) {
        const result = await response.json() as { code?: string };
        const current = await read();
        if (writer.current !== controller) return false;
        const owner = current?.find(row => row.id === item.id)?.claimedBy?.name;
        failed(result.code === "already_claimed" ? `${owner || "Someone else"} took it first. Leave it to them, or ask them to give it back.`
          : "Someone else has taken it. Only the person who took it can give it back or mark it done.");
        return false;
      }
      if (!response.ok) throw new Error(unavailableWords((await response.json().catch(() => ({})) as { code?: string }).code) ?? "That couldn’t be saved. Try again in a moment.");
      await read();
      toast(action === "done" ? `Done: ${label}` : `${DONE_WORDS[action]} the ${label.charAt(0).toLowerCase()}${label.slice(1)}`, { tone: "success" });
      return true;
    } catch (cause) {
      if (writer.current === controller) failed(controller.signal.aborted ? "The server took too long to answer. Check the list before trying again: it may have gone through." : cause instanceof Error ? cause.message : "That couldn’t be saved. Try again.");
      return false;
    } finally {
      clearTimeout(timer);
      if (writer.current === controller) { writer.current = null; setBusy(null); }
    }
  }

  return { items, error, refused, busy, refresh: () => void read(), act };
}
