"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { Button } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { Tooltip } from "@/packages/brand/react/Popover";
import { toast } from "@/packages/brand/react/Toaster";
import { refusalText, type AutoLine, type DialBasis, type DialOptions, type DialPurpose } from "../console/DialPad";
import { useConsoleDial } from "../console/dial-bridge";
import { knownRefusal } from "../console/refusals";

/**
 * A button never guesses a reason for the call. A call to a contact, or a call being returned, goes out on one of
 * that client's numbers, never another's, and is refused when the client has none.
 */

export const REFUSAL_TOAST = "call-refusal";
const START_GRACE_MS = 3000;

/** A call to place: the number, the line chosen (null: automatic), the reason, Fennec's contact, and the client it is for. */
export type CallAsk = { to: string; from: string | null; purpose: DialPurpose; fennec?: { contactId: string | null } | null; clientId?: string | null };
export type CallRefusal = { text: string; fix: string | null };

let options: { at: number; value: Promise<DialOptions> } | null = null;
/** Once a minute at most for a whole page: a list of 50 rows asks once. */
export function readDialOptions(fresh = false): Promise<DialOptions> {
  if (!fresh && options && Date.now() - options.at < 60_000) return options.value;
  const value = fetch("/api/agent/lines", { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(10_000) })
    .then(async r => { if (!r.ok) throw new Error(String(r.status)); return await r.json() as DialOptions; });
  value.catch(() => { if (options?.value === value) options = null; });
  options = { at: Date.now(), value };
  return value;
}
/** The numbers and rules a Call button needs (null until read). */
export function useDialOptions(): DialOptions | null {
  const [value, setValue] = useState<DialOptions | null>(null);
  useEffect(() => {
    let on = true;
    readDialOptions().then(v => { if (on) setValue(v); }).catch(() => { /* unread: the button asks again when pressed */ });
    return () => { on = false; };
  }, []);
  return value;
}

/** The dial's own choice, never another client's line. */
export async function clientLine(to: string, clientId: string, from: string | null): Promise<AutoLine | null> {
  const query = new URLSearchParams({ to, clientId, ...(from ? { fromNumberId: from } : {}) });
  const response = await fetch(`/api/agent/dial-basis?${query}`, { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw Object.assign(new Error(String(response.status)), { code: "line_unread" });
  return (await response.json() as DialBasis).line ?? null;
}

export function dialerHref(number: string, clientId?: string | null): string {
  return `/console?${new URLSearchParams({ number, ...(clientId ? { client: clientId } : {}) })}`;
}

/** `why`: why Call can't be pressed now, or null. */
export function usePlaceCall({ home, onPlaced }: { home?: string | null; onPlaced?: (ask: CallAsk) => void } = {}) {
  const dial = useConsoleDial();
  const router = useRouter();
  const [placing, setPlacing] = useState(false);
  const [waking, setWaking] = useState<(CallAsk & { at: number; started: boolean }) | null>(null);
  const [refusal, setRefusal] = useState<CallRefusal | null>(null);
  const pressed = useRef(false);

  function refuse(next: CallRefusal) {
    setRefusal(next);
    toast(next.text, { tone: "danger", id: REFUSAL_TOAST });
  }
  async function place(ask: CallAsk) {
    setPlacing(true);
    setRefusal(null);
    try {
      let from = ask.from;
      if (ask.clientId) {
        const line = await clientLine(ask.to, ask.clientId, ask.from);
        if (!line) { refuse({ text: knownRefusal(ask.from ? "not_clients_line" : "no_client_line")!, fix: null }); return; }
        from = line.id;
      }
      await dial.dial(ask.to, from, ask.purpose, ask.fennec ?? undefined, ask.clientId ?? null);
      onPlaced?.(ask);
      router.push("/console");
    } catch (failure) {
      const f = failure as { code?: string; detail?: string; fix?: string };
      refuse({ fix: f.fix ?? null, text: f.code === "not_available" ? "Your phone went offline, so nothing was called. Press Call again to bring it back online."
        : f.code === "line_unread" ? "Not called: the number to call from couldn’t be checked. Try again."
        : refusalText(f.code, f.detail, home) });
    } finally { setPlacing(false); pressed.current = false; }
  }
  function call(ask: CallAsk) {
    if (pressed.current) return;
    if (dial.ready) { pressed.current = true; void place(ask); return; }
    if (!dial.goOnline) return;
    pressed.current = true;
    setRefusal(null);
    setWaking({ ...ask, at: Date.now(), started: false });
    dial.goOnline();
  }
  useEffect(() => {
    if (!waking) return;
    if (dial.ready) { setWaking(null); void place(waking); return; }
    if (dial.starting) { if (!waking.started) setWaking({ ...waking, started: true }); return; }
    const failed = () => {
      setWaking(null);
      pressed.current = false;
      refuse({ fix: null, text: !dial.reason || dial.offline ? "Your phone didn’t come online, so nothing was called. Open the Phone page to see why."
        : `Nothing was called: ${dial.reason.charAt(0).toLowerCase()}${dial.reason.slice(1)}` });
    };
    if (waking.started) { failed(); return; }
    const timer = setTimeout(failed, Math.max(0, START_GRACE_MS - (Date.now() - waking.at)));
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waking, dial.ready, dial.starting]);

  const why = dial.ready || waking || dial.goOnline ? null
    : dial.offline ? "Your phone can’t come online from here. Open the Phone page to see why." : dial.reason ?? "Your phone isn’t ready to call yet.";
  return { call, placing, waking: !!waking, busy: placing || !!waking, refusal, setRefusal, why,
    wakes: !dial.ready && !!dial.goOnline };
}

export function CallButton({ number, name, clientId, purpose = "service", label = "Call", size = "sm", variant = "secondary" }: {
  number: string | null | undefined; name?: string | null; clientId?: string | null; purpose?: "reply" | "service"; label?: string;
  size?: "sm" | "xs" | "default"; variant?: "primary" | "secondary" | "ghost";
}) {
  const router = useRouter();
  const opts = useDialOptions();
  const caller = usePlaceCall({ home: opts?.homeCountry });
  const strict = opts ? opts.anyNumber !== true : false;
  const who = name || number || "";

  async function press(event: MouseEvent) {
    event.stopPropagation();
    if (!number || caller.busy) return;
    const read = opts ?? await readDialOptions().catch(() => null);
    if (!read) { toast("Not called: how calls are made here couldn’t be checked. Try again.", { tone: "danger", id: REFUSAL_TOAST }); return; }
    if (read.anyNumber !== true) { router.push(dialerHref(number, clientId)); return; }
    caller.call({ to: number, from: null, purpose, clientId });
  }

  const why = !number ? "There’s no number to call: the caller’s number was withheld or not sent." : strict ? null : caller.why;
  const button = <Button size={size} variant={variant} loading={caller.busy} disabled={!!why} aria-label={number ? `${label} ${who}` : label}
    onClick={event => void press(event)} leading={<Icon name="phone-outgoing" />} data-call-button>
    {caller.waking ? "Starting your phone…" : caller.placing ? "Calling…" : label}</Button>;
  return why ? <Tooltip content={why}><span tabIndex={0} data-call-why={why}>{button}</span></Tooltip> : button;
}
