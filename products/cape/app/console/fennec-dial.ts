"use client";

import { useEffect, useRef, useState } from "react";
import type { ContactPerson } from "@/lib/fennec/contact-view";

/**
 * Plan 06 P4 (stage 9; D26): "Call with Cape" from a Fennec contact opens a small Cape window (`/console/dial`), which
 * hands the number to this console over `BroadcastChannel("cape-dial")` — Cape's own origin, so no other site can post
 * to it — and closes. The console fills its dial sheet with the name, number and "From Fennec", and the agent presses
 * Call: a link never dials on its own. A navigation of this tab would reload it and drop a live call, which is why the
 * hand-off is a message and not a link to the console.
 *
 * A request waits here while the agent can't dial and opens the sheet when she can. (Dorian's fresh-install
 * report): the window said "Finish this call first" to an agent who was simply offline, so the console now says which:
 * `waiting` (a call, a wrap-up, a ring) or `offline` (not available yet).
 */
export const DIAL_CHANNEL = "cape-dial";
export type DialHandoff = { type: "fennec-dial"; id: string; to: string; contact: string | null };
/** Why a handed-over number waits instead of opening the dial sheet. */
export type DialWait = "waiting" | "offline";
export type DialHandoffAck = { type: "fennec-dial-ack"; id: string; state: "shown" | DialWait };
export type FennecDialRequest = { id: string; to: string; contactId: string | null; person: ContactPerson | null; at: number };

/** The console's answer: free to dial (null), offline, or busy with a call. `phase` is the console's own phase word. */
export function dialWait(ready: boolean, phase: string): DialWait | null {
  return ready ? null : phase === "Offline" ? "offline" : "waiting";
}

/** The hand-off window's phases, and the words each shows (`/console/dial`). */
export type HandoffPhase = "sending" | "shown" | DialWait | "no-console" | "invalid";
export const HANDOFF_WORDS: Record<HandoffPhase, { title: string; text: string }> = {
  sending: { title: "Sending to your console…", text: "One moment." },
  shown: { title: "Sent to your console", text: "Check the number in your console and press Call. You can close this window." },
  waiting: { title: "Finish this call first", text: "The number is waiting in your console. Its dial sheet opens when your call ends; you press Call." },
  offline: { title: "Go available in Cape to make this call", text: "The number is waiting in your console. Go available there and its dial sheet opens; you press Call." },
  "no-console": { title: "Your Cape console isn’t open", text: "Open the console with this number, go available, and press Call." },
  invalid: { title: "This number can’t be called", text: "Fennec sent a number Cape can’t read. Check it on the contact in Fennec." },
};
const E164 = /^\+[1-9]\d{6,14}$/;
const CONTACT = /^[A-Za-z0-9_.:-]{1,120}$/;

/** A hand-off as the window sent it, or null: anything else on the channel is ignored. */
export function readHandoff(data: unknown): DialHandoff | null {
  if (!data || typeof data !== "object") return null;
  const m = data as Record<string, unknown>;
  if (m.type !== "fennec-dial" || typeof m.id !== "string" || m.id.length > 64 || typeof m.to !== "string" || !E164.test(m.to)) return null;
  if (m.contact !== null && (typeof m.contact !== "string" || !CONTACT.test(m.contact))) return null;
  return { type: "fennec-dial", id: m.id, to: m.to, contact: m.contact as string | null };
}

export function useFennecDial({ hasSession, wait }: { hasSession: boolean; wait: DialWait | null }): { request: FennecDialRequest | null; clear: () => void } {
  const [request, setRequest] = useState<FennecDialRequest | null>(null);
  const state = useRef({ hasSession, wait });
  state.current = { hasSession, wait };
  useEffect(() => {
    const take = (handoff: DialHandoff) => {
      setRequest({ id: handoff.id, to: handoff.to, contactId: handoff.contact, person: null, at: Date.now() });
      // Who it is, from Cape's server (which asks Fennec, and puts a do-not-call there in force before the dial).
      const query = new URLSearchParams({ to: handoff.to, ...(handoff.contact ? { contact: handoff.contact } : {}) });
      void fetch(`/api/agent/fennec-contact?${query}`, { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(5000) })
        .then(r => r.ok ? r.json() as Promise<{ person: ContactPerson | null }> : { person: null })
        .then(({ person }) => setRequest(current => current?.id === handoff.id ? { ...current, person } : current))
        .catch(() => { /* no name: the number alone */ });
    };
    const query = new URLSearchParams(location.search);
    const fromUrl = location.pathname === "/console" && query.has("dial")
      ? readHandoff({ type: "fennec-dial", id: crypto.randomUUID(), to: query.get("dial"), contact: query.get("contact") }) : null;
    if (query.has("dial")) history.replaceState(history.state, "", location.pathname);
    if (fromUrl) take(fromUrl);
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(DIAL_CHANNEL);
    channel.onmessage = event => {
      const handoff = readHandoff(event.data);
      if (!handoff || !state.current.hasSession) return;
      channel.postMessage({ type: "fennec-dial-ack", id: handoff.id, state: state.current.wait ?? "shown" } satisfies DialHandoffAck);
      take(handoff);
    };
    return () => channel.close();
  }, []);
  return { request, clear: () => setRequest(null) };
}
