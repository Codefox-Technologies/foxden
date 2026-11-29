"use client";

import { useSyncExternalStore } from "react";
import type { DialBasis, DialOptions, DialPurpose } from "./DialPad";

/**
 * Plan 03 P2: Call back from a worklist row. The softphone (mounted once, in the operator shell, on every page) owns
 * the console session a call needs; the worklist is drawn by the console itself and by the Worklist page, its sibling.
 * So the softphone publishes here whether it can place a call now, and the function that does — and any worklist reads
 * it. One softphone per page, so one value.
 */
/** Plan 03 P5: `kind: "callback"` is a callback booked at wrap-up (`POST /api/callbacks/[id]/call`); the others a worklist item.
 * Plan 03 P6: `kind: "lead"` is a lead from a list (`POST /api/leads/[id]/call`), with the number chosen on its Preview card. */
/** Plan 07 P4: `kind: "power"` is a power run's next call (`POST /api/agent/power/next`): the lead its countdown named, `listName` the campaign's. */
export type CallBackItem = { id: string; kind: "voicemail" | "missed" | "callback" | "lead" | "power"; callerNumber: string | null; numberId?: string; listName?: string };
/** Plan 07 P4: a power run's request, on the console's session — the reply's status and body, a refusal's too (it carries the run). */
export type PowerRequest = (path: "/api/agent/power" | "/api/agent/power/next", body: Record<string, unknown>) => Promise<{ status: number; body: Record<string, unknown> }>;
export type ConsoleDial = {
  /** The console is Available with nothing ringing: a call back may start now. */
  ready: boolean;
  /** Why not, in the agent's words, when it may not. */
  reason: string | null;
  /** Claim the item and call its caller (`POST /api/worklist/[id]/call-back`, or a callback's `/api/callbacks/[id]/call`);
   * throws `{ code, detail }` when refused. */
  callBack: (item: CallBackItem) => Promise<void>;
  /** Plan 07 P4: Start / Pause / Resume / Stop power and the countdown's "name the next lead", on the console's session. */
  power: PowerRequest;
  /** The Dialer page's call — the console's dial pad's own (`Softphone.tsx` `dial`), its lines and a number's basis. */
  dial: (to: string, fromNumberId: string | null, purpose: DialPurpose) => Promise<void>;
  lines: () => Promise<DialOptions>;
  basis: (to: string, fromNumberId: string | null) => Promise<DialBasis>;
};

const notAvailable = async (): Promise<never> => { throw Object.assign(new Error("Go available on the console to call back."), { code: "not_available" }); };
const OFFLINE: ConsoleDial = { ready: false, reason: "Go available on the console to call back.", callBack: notAvailable, power: notAvailable, dial: notAvailable,
  lines: async () => ({ lines: [] }), basis: async () => ({ recentContact: false, knownCustomer: false }) };
let current: ConsoleDial = OFFLINE;
const listeners = new Set<() => void>();

/** The softphone's side: a new value only when what a row shows changes (the functions are stable references). */
export function publishConsoleDial(next: ConsoleDial | null) {
  const value = next ?? OFFLINE;
  if (value.ready === current.ready && value.reason === current.reason && value.callBack === current.callBack && value.power === current.power
    && value.dial === current.dial && value.lines === current.lines && value.basis === current.basis) return;
  current = value;
  for (const listener of listeners) listener();
}

export function useConsoleDial(): ConsoleDial {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => current, () => OFFLINE);
}
