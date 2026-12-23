"use client";

import { useMemo, useSyncExternalStore } from "react";
import type { DialBasis, DialOptions, DialPurpose } from "./DialPad";

export type CallBackItem = { id: string; kind: "voicemail" | "missed" | "callback" | "lead" | "power"; callerNumber: string | null; numberId?: string; listName?: string };
export type PowerRequest = (path: "/api/agent/power" | "/api/agent/power/next", body: Record<string, unknown>) => Promise<{ status: number; body: Record<string, unknown> }>;
export type ConsoleDial = {
  ready: boolean;
  reason: string | null;
  callBack: (item: CallBackItem) => Promise<void>;
  power: PowerRequest;
  /**
   * `fennec`: a number Fennec handed over, so the call lands on that contact. `clientId`: whose number it is (the dial
   * refuses another client's line).
   */
  dial: (to: string, fromNumberId: string | null, purpose: DialPurpose, fennec?: { contactId: string | null }, clientId?: string | null) => Promise<void>;
  lines: () => Promise<DialOptions>;
  basis: (to: string, fromNumberId: string | null) => Promise<DialBasis>;
  /** Null when it can't be done from here: already online or starting, or the headset check failed. */
  goOnline: (() => void) | null;
  starting: boolean;
};

export const OFFLINE_REASON = "Your phone is offline. Go available on the Phone page to call.";
const REASON_WORDS: Record<string, string> = {
  "Go available on the console to call back.": OFFLINE_REASON,
  "Save your wrap-up first.": "Save the notes and outcome of your last call first.",
};
const notAvailable = async (): Promise<never> => { throw Object.assign(new Error(OFFLINE_REASON), { code: "not_available" }); };
const OFFLINE: ConsoleDial = { ready: false, reason: OFFLINE_REASON, callBack: notAvailable, power: notAvailable, dial: notAvailable,
  lines: async () => ({ lines: [] }), basis: async () => ({ recentContact: false, knownCustomer: false }), goOnline: null, starting: false };
let current: ConsoleDial = OFFLINE;
const listeners = new Set<() => void>();

/** The softphone's side: a new value only when what a row shows changes (the functions are stable references). */
export function publishConsoleDial(next: ConsoleDial | null) {
  const value = next ?? OFFLINE;
  if (value.ready === current.ready && value.reason === current.reason && value.callBack === current.callBack && value.power === current.power
    && value.dial === current.dial && value.lines === current.lines && value.basis === current.basis && value.goOnline === current.goOnline && value.starting === current.starting) return;
  current = value;
  for (const listener of listeners) listener();
}

export function useConsoleDial(): ConsoleDial & { offline: boolean } {
  const value = useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => current, () => OFFLINE);
  return useMemo(() => {
    const reason = value.reason && (REASON_WORDS[value.reason] ?? value.reason);
    return { ...value, reason, offline: reason === OFFLINE_REASON };
  }, [value]);
}
