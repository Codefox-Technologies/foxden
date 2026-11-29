"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { originAllowed } from "@/lib/embed/origins";
import { parseParentMessage, type FrameMessage } from "@/lib/embed/protocol";
import type { LauncherAppearance } from "@/lib/embed/types";

// What the frame says before hello has named the parent origin waits here; the oldest entry is dropped past the cap.
const QUEUE_LIMIT = 20;

export type EmbedAsk = { text: string; n: number };

export type EmbedLink = {
  parentOrigin: string | null;
  open: boolean;
  opened: number; // how many times the panel has opened; 0 = never, so nothing has been requested yet
  token: string | null;
  ask: EmbedAsk | null;
  clearAsk: () => void;
  setToken: (token: string | null) => void;
  send: (message: FrameMessage) => void;
};

// The composer applies the ask whose number it has not applied yet, and only onto an empty draft with no send in
// flight: a typed body, or a retained requestId from a failed send awaiting retry, keeps the visitor's own text.
export function prefillToApply(ask: EmbedAsk | null | undefined, appliedN: number, draft: { body: string; requestId?: string }): string | null {
  if (!ask || ask.n === appliedN || draft.body.trim() || draft.requestId) return null;
  return ask.text;
}

// The chat frame answers only an allowed parent origin, replies to that exact origin, and closes on Escape.
export function useEmbedLink(options: { embedded: boolean; allowedOrigins: string[]; instanceOrigin: string; launcher: LauncherAppearance }): EmbedLink {
  // The ref is written in the hello handler itself, so a message said before React commits the origin is still posted;
  // the state is for anything rendered.
  const parentOriginRef = useRef<string | null>(null);
  const [parentOrigin, setParentOrigin] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(0);
  const [token, setToken] = useState<string | null>(null);
  // n increments per message so the same question asked twice still lands; the composer clears it once applied.
  const askN = useRef(0);
  const [ask, setAsk] = useState<EmbedAsk | null>(null);
  const clearAsk = useCallback(() => setAsk(null), []);
  const { embedded, allowedOrigins, instanceOrigin, launcher } = options;
  const queue = useRef<FrameMessage[]>([]);
  const send = useCallback((message: FrameMessage) => {
    if (window.parent === window) return;
    const target = parentOriginRef.current;
    if (target) {
      window.parent.postMessage(message, target);
      return;
    }
    if (queue.current.length >= QUEUE_LIMIT) queue.current.shift();
    queue.current.push(message);
  }, []);
  useEffect(() => {
    if (!embedded || window.parent === window) return;
    function onMessage(event: MessageEvent) {
      if (event.source !== window.parent || !originAllowed(event.origin, allowedOrigins, instanceOrigin)) return;
      const message = parseParentMessage(event.data);
      if (!message) return;
      if (message.type === "hello") {
        parentOriginRef.current = event.origin;
        setParentOrigin(event.origin);
        if (message.token) setToken(message.token);
        window.parent.postMessage({ type: "ready", launcher } satisfies FrameMessage, event.origin);
        for (const queued of queue.current.splice(0)) window.parent.postMessage(queued, event.origin);
      } else if (message.type === "open") {
        setOpen(true);
        setOpened((n) => n + 1);
      } else if (message.type === "ask") {
        setAsk({ text: message.text, n: ++askN.current });
        setOpen(true);
        setOpened((n) => n + 1);
      } else if (message.type === "close") {
        setOpen(false);
        setAsk(null); // a question that never reached the composer does not survive a close
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [embedded, allowedOrigins, instanceOrigin, launcher]);
  useEffect(() => {
    if (!embedded) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") send({ type: "close" });
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [embedded, send]);
  return { parentOrigin, open, opened, token, ask, clearAsk, setToken, send };
}
