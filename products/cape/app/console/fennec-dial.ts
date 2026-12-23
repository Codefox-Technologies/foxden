"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useSyncExternalStore } from "react";
import type { ContactPerson } from "@/lib/fennec/contact-view";

/**
 * "Call with Cape" hands a number to this console over a `BroadcastChannel` (Cape's own origin, so no other site can post to
 * it). A message and not a link, because a navigation would reload this tab and drop a live call. The agent presses Call: a link
 * never dials on its own.
 */
export const DIAL_CHANNEL = "cape-dial";
export type DialHandoff = { type: "fennec-dial"; id: string; to: string; contact: string | null };
export type DialWait = "waiting" | "offline";
export type DialHandoffAck = { type: "fennec-dial-ack"; id: string; state: "shown" | DialWait };
export type FennecDialRequest = { id: string; to: string; contactId: string | null; person: ContactPerson | null; at: number };

export function dialWait(ready: boolean, phase: string): DialWait | null {
  return ready ? null : phase === "Offline" ? "offline" : "waiting";
}

export type HandoffPhase = "sending" | "shown" | DialWait | "no-console" | "invalid";
export const HANDOFF_WORDS: Record<HandoffPhase, { title: string; text: string }> = {
  sending: { title: "Sending to your phone…", text: "One moment." },
  shown: { title: "Sent to your phone", text: "Check the number on the Phone page and press Call. You can close this window." },
  waiting: { title: "Finish this call first", text: "The number is waiting. The Phone page opens with it when your call ends; you press Call." },
  offline: { title: "Sent to your phone", text: "The Phone page has the number. Press Call there: your phone comes online first." },
  "no-console": { title: "Phone isn’t open", text: "Open Phone with this number and press Call." },
  invalid: { title: "This number can’t be called", text: "The number that was sent can’t be read. Check it on the contact in Customers." },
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

let pending: FennecDialRequest | null = null;
const listeners = new Set<() => void>();
function setPending(next: FennecDialRequest | null) {
  pending = next;
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export function useFennecRequest(): { request: FennecDialRequest | null; clear: () => void } {
  return { request: useSyncExternalStore(subscribe, () => pending, () => null), clear: () => setPending(null) };
}

export function useFennecDial({ hasSession, wait }: { hasSession: boolean; wait: DialWait | null }): { request: FennecDialRequest | null; clear: () => void } {
  const { request, clear } = useFennecRequest();
  const router = useRouter();
  const pathname = usePathname();
  const state = useRef({ hasSession, wait });
  state.current = { hasSession, wait };
  useEffect(() => {
    const take = (handoff: DialHandoff) => {
      setPending({ id: handoff.id, to: handoff.to, contactId: handoff.contact, person: null, at: Date.now() });
      // Who it is, from Cape's server (which asks Fennec, and puts a do-not-call there in force before the dial).
      const query = new URLSearchParams({ to: handoff.to, ...(handoff.contact ? { contact: handoff.contact } : {}) });
      void fetch(`/api/agent/fennec-contact?${query}`, { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(5000) })
        .then(r => r.ok ? r.json() as Promise<{ person: ContactPerson | null }> : { person: null })
        .then(({ person }) => { if (pending?.id === handoff.id) setPending({ ...pending, person }); })
        .catch(() => { });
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
      if (!handoff || !(state.current.hasSession || location.pathname === "/console")) return;
      channel.postMessage({ type: "fennec-dial-ack", id: handoff.id, state: state.current.wait ?? "shown" } satisfies DialHandoffAck);
      take(handoff);
    };
    return () => channel.close();
  }, []);
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!request || wait === "waiting" || opened.current === request.id) return;
    opened.current = request.id;
    if (pathname !== "/console") router.push("/console");
  }, [request, wait, pathname, router]);
  return { request, clear };
}
