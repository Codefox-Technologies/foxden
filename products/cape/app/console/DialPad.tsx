"use client";

import { Delete, Globe, Phone, PhoneMissed, PhoneOff, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { blockedCountryOf, countryBlockedWords, countryName, homeRuleWords, inCountry, NO_LOCAL_SALES_HOURS, PURPOSE_WORDS, RULE_WORDS } from "@/lib/outbound/rule-words";
import Linked from "../components/Linked";
import type { FennecDialRequest } from "./fennec-dial";
import { knownRefusal } from "./refusals";
import { Button } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { RadioGroup } from "@/packages/brand/react/Choice";
import { Alert } from "@/packages/brand/react/Notice";
import { dismissToast, toast } from "@/packages/brand/react/Toaster";
import styles from "./DialPad.module.css";
import { safeLocal } from "@/packages/brand/react/storage";

/** This session's outbound call as `GET /api/agent/status` reports it (`lib/engine/outbound.ts` `outboundState`). */
export type OutboundCall = { interactionId: string; attemptId: string; state: "calling" | "ringing" | "connected" | "ended"; since: string;
  result: string | null; detail: string | null; to: string; endsAt: string | null;
  /** 0081: the call's time limit in minutes (Settings → Calling's longest call when it was dialled); absent from an older server. */
  maxMinutes?: number;
  /** For an admin, what to change and where when the call was not placed (`adminFix`), as a dial refusal's. */
  fix?: string };

/** An outbound call ends at its time limit (0081: Settings → Calling's longest call; D11's 2 h before it); the agent is told five minutes before. */
export const WARN_BEFORE_END_MS = 5 * 60_000;
/** The limit in the warning's words: "1-hour", "90-minute"; "time" from a server that doesn't say. */
export const limitWords = (minutes?: number) => !minutes ? "time" : minutes % 60 === 0 ? `${minutes / 60}-hour` : `${minutes}-minute`;
/** Rule 4: a line whose outbound calls no real call has proven (Twilio until its run) — said up front and on a refusal. */
export const OUTBOUND_UNAVAILABLE = "This line can’t place outbound calls yet.";

/** A lawful-call rule that refused the call (`lib/outbound/admission.ts`), in the agent's words — plan 03 P3's one list. */
const ADMISSION_WHY = RULE_WORDS;

/** Why a call was not dialled, in the agent's words (`POST /api/agent/dial`'s, or a Call back's, 409 `code` and `detail`).
 * `home`: the tenant's home country where the screen knows it (0100), so a rule about it names it. */
const REFUSAL_TOAST = "dial-pad-refusal";
export function refusalText(code: string | undefined, detail?: string, home?: string | null): string {
  // Plan 03 P2, a call back's own refusals.
  if (code === "already_claimed") return `${detail || "Another agent"} is already returning this call.`;
  if (code === "withheld") return "The caller’s number was withheld, so there’s nothing to call back.";
  if (code === "item_done") return "This call has already been returned.";
  // Review I4: a worklist item the dial decision won't call from here (another client's, not its caller, or taken).
  if (code === "source_mismatch") return "This item can’t be called back from here.";
  if (code === "not_found") return "This item is no longer in the worklist.";
  if (code === "outbound_unsupported") return OUTBOUND_UNAVAILABLE;
  if (code === "outbound_off") return "Outbound calls are switched off for this install, so nothing was dialled. A manager can see why in Settings → Calling.";
  if (code === "busy") return detail === "pending_offline" ? "You’re going offline after this, so no new calls." : "Finish your current call first.";
  // Plan 03 P4: the cost ledger's refusals (`budget`, `leg_slots`) beside the admission's counts.
  if (code === "bounds") return (detail && ADMISSION_WHY[detail]) || ADMISSION_WHY.concurrency;
  if (code === "admission_refused") return `Not dialled: ${(detail && homeRuleWords(detail, home)) || "it isn’t allowed."}`;
  // Review F5 (I4): the engine down, reconnecting or without a provider; a session signed out.
  return knownRefusal(code) ?? "The call couldn’t be placed. Please try again.";
}

/**
 * Why a dialled call was never placed after all (the attempt's `detail`), in plain words — never an internal code
 * (review 3a M7): the fence's lawful-call rule, the provider's own reason, or what happened on the agent's side.
 */
export function notPlacedText(detail: string | null): string {
  const fence = detail && /^origination_fence_refused:admission:([a-z_]+)/.exec(detail);
  if (fence) return `Not dialled: ${ADMISSION_WHY[fence[1]] ?? "it isn’t allowed."}`;
  // Plan 03 P4 (RSV-3): the fence found the call's reservation gone — nothing was sent.
  const quota = detail && /^quota_exhausted:([a-z-]+)/.exec(detail);
  if (quota) return `Not dialled: ${quota[1] === "spend" ? ADMISSION_WHY.budget : ADMISSION_WHY.leg_slots}`;
  const blocked = blockedCountryOf(detail);
  if (blocked !== undefined) return `Not dialled: ${countryBlockedWords(blocked)}`;
  const provider = detail && /^provider_rejected:\S*\s*(.*)$/.exec(detail);
  if (provider) return provider[1].trim() ? `Not placed: ${provider[1].trim()}` : "Not placed: the phone network refused the call.";
  const why: Record<string, string> = {
    "agent-not-joined": "Your line didn’t connect in time, so the call wasn’t placed.",
    "agent-left": "Your line dropped before the call was placed.",
    "agent-hung-up": "You hung up before the call was placed.",
    "room-ended": "Your line dropped before the call was placed.",
    "outbound-off": "Outbound calls are switched off on this instance.",
  };
  return (detail && why[detail]) || "Not dialled: the call couldn’t be placed.";
}

/** One line the agent may call from (`GET /api/agent/lines`). */
export type DialLine = { id: string; label: string | null; number: string;
  /** The line's country (ISO 3166 alpha-2), for the Dialer's number picker; absent from an older server. */
  country?: string | null };
/** Plan 03 P3: the kinds of call the dial pad offers, in its order; the agent's team may make some of them. */
export type DialPurpose = "reply" | "service" | "sales";
const DIAL_PURPOSES: DialPurpose[] = ["reply", "service", "sales"];
/** `GET /api/agent/lines`: the lines, Settings → Calling's fallback line (the pad starts on Automatic, not on it), and what
 * this agent's team may make. */
export type DialOptions = { lines: DialLine[]; defaultLineId?: string | null; purposes?: DialPurpose[];
  /** 0100: the tenant's home country, where a number without its country code is read; absent from an older server. */
  homeCountry?: string };
/** `GET /api/agent/dial-basis`: what this client already knows about the number, on the line the dial would use — and
 * (line by destination) that line, with why it is the one; absent from an older server. */
export type DialBasis = { recentContact: boolean; knownCustomer: boolean; line?: AutoLine | null };
/** The line a number goes out on when she chooses none (`lib/engine/outbound.ts` `dialLine`). */
export type AutoLine = { id: string; label: string | null; number: string; reason: "chosen" | "local" | "cheapest" | "fallback" };
/** Why the automatic line is the one, in her words. */
const AUTO_LINE_WHY: Record<AutoLine["reason"], string> = {
  chosen: "the line chosen for this call",
  local: "a line in their country",
  cheapest: "the lowest known price to this number",
  fallback: "no line is in their country and no known price says which is cheaper, so the fallback line",
};
/** How long the pad waits after the last keystroke (or line change) before it reads the number's basis. */
const BASIS_DEBOUNCE_MS = 300;

/** An ended call's result, in the agent's words (`lib/outbound/status.ts`; plan 03 P2's result card). */
const RESULT_TEXT: Record<string, string> = { answered: "Call ended", busy: "Busy", "no-answer": "No answer", "invalid-number": "Number not in service",
  "network-failure": "Couldn’t place the call", failed: "Couldn’t place the call", "cancelled-by-us": "Call cancelled", "not-placed": "Not dialled",
  // The call's own outcome, where only that is known (a console reloaded after the call ended).
  "not-connected": "Call ended before it was answered", "not-dialled": "Not dialled: the call couldn’t be placed.", "agent-lost": "Answered, but your line had dropped; the call was ended." };

/** An ended call's line, in words. */
export function endedText(call: Pick<OutboundCall, "result" | "detail">): string {
  if (call.result === "not-placed") return notPlacedText(call.detail);
  if (call.result === "answered" && call.detail === "answered-without-agent") return "Answered, but your line had dropped; the call was ended.";
  return RESULT_TEXT[call.result ?? ""] ?? "Call ended";
}

/**
 * The bare dial pad (plan 03 P1). While the console is Available it offers **Dial pad** → **Number to call** → **Call**;
 * the console then joins the call exactly as it answers one (`Softphone.tsx` `dial`), and the call's states — Calling …,
 * Ringing with the ring tape, Connected — are the call screen's (plan 03 P2), as is the result card of a call that
 * never connected. A refusal stays here, in plain words. The names are fixed: the real-call harness drives them.
 *
 * Plan 03 P3: **What kind of call** — Returning a call · Service · Sales, as radios — only the kinds the agent's team
 * may make (Settings → Calling). Sales says the rules it is checked against, so a refusal is never a surprise.
 *
 * Stage 3c review I1 (orchestrator ruling): **nothing is chosen for her**, and Call stays off until she says what kind
 * of call it is. The one exception is a number that called this client recently (`GET /api/agent/dial-basis`, read
 * ~300 ms after she stops typing and again when she changes the line): then "Returning a call" is chosen, until she
 * chooses otherwise. Her own choice holds while the pad is open; it is never remembered. A team with one kind uses it.
 */
export default function DialPad({ available, onDial, lines, basis, lineKey, fennec = null, onFennecDone, fennecWait = "Finish this call first.", variant = "pad", why = null }: {
  /** The console is Available: the pad may dial. */
  available: boolean;
  /** Dial: the engine's decision, then the join. Throws with the route's `code` and `detail`. `fennec`: placed from Fennec's
   * "Call with Cape" (stage 9), so the call lands on that contact. */
  onDial: (to: string, fromNumberId: string | null, purpose: DialPurpose, fennec?: { contactId: string | null }) => Promise<void>;
  /** Plan 06 P4 (D26): a number Fennec handed over — the pad opens with it, "From Fennec" and the name; the agent presses Call. */
  fennec?: FennecDialRequest | null;
  /** The hand-off was used or dismissed. */
  onFennecDone?: () => void;
  /** Why a waiting hand-off can't open yet, in the agent's words. */
  fennecWait?: string;
  /** The lines this agent may call from (a choice is offered only when there is more than one), and the kinds of call. */
  lines: () => Promise<DialOptions>;
  /** What the client knows about the number typed, from the line the dial would use (null: Automatic), and that line. */
  basis: (to: string, fromNumberId: string | null) => Promise<DialBasis>;
  /** Where this agent's chosen line is remembered in this browser. */
  lineKey: string;
  /** "dialer" is the Dialer page's (Bastian, #cape-calls): always open, "The number I’m using" always shown,
   * a keypad and a round Call key — the same rules and the same remembered line as the console's pad. */
  variant?: "pad" | "dialer";
  /** The Dialer's: why it can't call now, in the agent's words. */
  why?: string | null;
}) {
  const dialer = variant === "dialer";
  const [open, setOpen] = useState(dialer);
  const [number, setNumber] = useState("");
  const [placing, setPlacing] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  // 0081: for an admin, what to change and where (shown under the refusal).
  const [fix, setFix] = useState<string | null>(null);
  const [choices, setChoices] = useState<DialLine[]>([]);
  // Null: Automatic — no line chosen, so the engine picks one for the number (`dialLine`).
  const [from, setFrom] = useState<string | null>(null);
  // The line an automatic dial of `for` (the number typed) would use, as the basis read last said.
  const [autoLine, setAutoLine] = useState<{ for: string; line: AutoLine } | null>(null);
  const [purposes, setPurposes] = useState<DialPurpose[]>(["service"]);
  // 0100: null until the lines are read (an older server sends none: South Africa, as before).
  const [home, setHome] = useState<string | null>(null);
  // Her choice among several kinds — null: not chosen yet. `autoFor`: chosen by the basis of that number on that line,
  // so it counts only while they are still what's typed. A team with one kind of call makes that one.
  const [purpose, setPurpose] = useState<{ kind: DialPurpose; autoFor?: string } | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const latest = useRef({ lines, basis });
  latest.current = { lines, basis };
  const shown = purposes.length > 1 || (purposes.length === 1 && purposes[0] !== "service");
  const typed = number.trim();
  const line = choices.length > 1 ? from : null;
  const basisKey = `${typed}|${line ?? ""}`;
  const auto = !!purpose?.autoFor && purpose.autoFor === basisKey;
  const mine = purpose && (!purpose.autoFor || auto) && purposes.includes(purpose.kind) ? purpose.kind : null;
  const chosen: DialPurpose | null = purposes.length === 1 ? purposes[0] : mine;

  // The lines, each time the pad opens: the remembered one if it is still a line, else Automatic (the engine chooses by
  // the number: a line in its country, else the cheapest known price, else Settings → Calling's fallback line).
  useEffect(() => {
    if (!open) return;
    let stopped = false;
    void latest.current.lines().then(next => {
      if (stopped) return;
      const kept = safeLocal.get(lineKey);
      setChoices(next.lines);
      setFrom(next.lines.find(l => l.id === kept)?.id ?? null);
      // An older server sends no purposes: Service alone, as before.
      setPurposes(next.purposes ? DIAL_PURPOSES.filter(p => next.purposes!.includes(p)) : ["service"]);
      setHome(next.homeCountry ?? null);
    }).catch(() => { /* no list: the engine chooses the line */ });
    return () => { stopped = true; };
  }, [open, lineKey, available]);

  // The number's basis, once she stops typing (and when the line changes): a recent caller gets "Returning a call",
  // unless she has chosen. What an earlier number's basis chose no longer counts (`autoFor`). With several lines and
  // Automatic, the same read says which line the number will go out on, shown before she presses Call.
  const choosing = purposes.length >= 2 && purposes.includes("reply");
  const lineShown = choices.length > 1 && line === null;
  useEffect(() => {
    if (!open || !(choosing || lineShown) || typed.replace(/\D/g, "").length < 7) return;
    let stopped = false;
    const timer = setTimeout(() => {
      void latest.current.basis(typed, line).then(known => {
        if (stopped) return;
        if (choosing && known.recentContact) setPurpose(current => current && !current.autoFor ? current : { kind: "reply", autoFor: `${typed}|${line ?? ""}` });
        if (lineShown && known.line) setAutoLine({ for: typed, line: known.line });
      }).catch(() => { /* not read: nothing is chosen, and she chooses */ });
    }, BASIS_DEBOUNCE_MS);
    return () => { stopped = true; clearTimeout(timer); };
  }, [open, typed, line, choosing, lineShown]);
  const goesOut = lineShown && autoLine?.for === typed ? autoLine.line : null;
  /** "" is Automatic: nothing is remembered, so the next call is chosen by its number too. */
  function chooseLine(id: string) {
    setFrom(id || null);
    if (id) safeLocal.set(lineKey, id); else safeLocal.remove(lineKey);
  }
  function choosePurpose(next: DialPurpose) {
    setPurpose({ kind: next });
    setRefusal(null);
  }

  useEffect(() => { if (open) input.current?.focus(); }, [open]);

  // Plan 06 P4: Fennec's number opens the pad as soon as she is free, the kind of call Sales (D9: Codefox's own line) —
  // shown, so she sees it before she presses Call.
  const fennecId = fennec?.id ?? null;
  useEffect(() => {
    if (!fennecId || !available || !fennec) return;
    setOpen(true); setNumber(fennec.to); setPurpose({ kind: "sales" }); setRefusal(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fennecId, available]);
  const fromFennec = fennec && typed === fennec.to ? fennec : null;

  useEffect(() => { if (!refusal) dismissToast(REFUSAL_TOAST); }, [refusal]);

  async function submit() {
    if (!number.trim() || placing || !chosen) return;
    setPlacing(true);
    setRefusal(null);
    try {
      await onDial(number.trim(), choices.length > 1 ? from : null, chosen, fromFennec ? { contactId: fromFennec.contactId } : undefined);
      setOpen(false);
      setNumber("");
      setPurpose(null);
      if (fennec) onFennecDone?.();
    } catch (failure) {
      const f = failure as { code?: string; detail?: string; message?: string; fix?: string };
      const why = f.code === "not_available" ? (f.message ?? "Go available on the console to call.") : refusalText(f.code, f.detail, home);
      setRefusal(why);
      setFix(f.fix ?? null);
      // CC-32: why it wasn't dialled is a toast (one at a time, gone once she changes the call); an admin's fix stays here.
      toast(why, { tone: "danger", id: REFUSAL_TOAST });
    } finally { setPlacing(false); }
  }

  const purposeRows = shown && <div className={styles.purposes}>
    <RadioGroup legend="What kind of call" name="dial-purpose" orientation="horizontal" size="sm" value={chosen ?? ""} onValueChange={next => choosePurpose(next as DialPurpose)}
      options={purposes.map(p => ({ value: p, label: PURPOSE_WORDS[p] }))} />
    {!chosen && <p className={styles.hint}>Choose what kind of call this is.</p>}
    {chosen === "reply" && auto && <p className={styles.hint}>They called recently, so this is chosen for you.</p>}
    {chosen === "sales" && <p className={styles.hint}>{!home || home === "ZA" ? "South African numbers only: Monday to Friday 08:00–19:55, Saturday 09:00–12:55, never on Sundays or public holidays."
      : `Numbers in ${inCountry(home)} only. ${NO_LOCAL_SALES_HOURS}`}</p>}
  </div>;
  const goesOutRow = goesOut && <p className={styles.hint} data-auto-line={goesOut.id}>Goes out on <b>{goesOut.label ? `${goesOut.label} · ${goesOut.number}` : goesOut.number}</b>: {AUTO_LINE_WHY[goesOut.reason]}.</p>;
  const refusalRows = <>
    {/* 0081: an admin is also told what to change and where (the route adds it for an admin only). */}
    {refusal && fix && <p className={styles.fix} role="note" data-admin-fix><b>To change this:</b> <Linked text={fix} /></p>}
  </>;

  if (dialer) {
    const using = choices.length > 1 ? choices.find(l => l.id === from) ?? null : choices[0] ?? null;
    const press = (key: string) => { setNumber(current => key === "back" ? current.slice(0, -1) : (current + key).slice(0, 40)); setRefusal(null); input.current?.focus(); };
    return <section className={styles.dialer} aria-label="Dialer">
      <form className={styles.dialerForm} onSubmit={event => { event.preventDefault(); void submit(); }}>
        <div className={styles.using}>
          <span className={styles.flag} aria-hidden>{using?.country ? flagOf(using.country) : <Globe size={18} />}</span>
          {choices.length > 1
            ? <Field label="The number I’m using" id="dial-from">
              <select id="dial-from" className="fx-select" value={from ?? ""} onChange={event => chooseLine(event.target.value)}>
                <option value="">Automatic: a line in their country, else the cheapest</option>
                {choices.map(l => <option key={l.id} value={l.id}>{lineWords(l)}</option>)}
              </select>
            </Field>
            : <div className={styles.usingOne}><span className={styles.usingLabel}>The number I’m using</span>
              {using ? <b data-line={using.id}>{lineWords(using)}</b> : <span>{available ? "Reading your numbers…" : "Go available to see your numbers."}</span>}</div>}
        </div>
        {goesOutRow}
        <Field label="Number to call" id="dial-number">
          <Input ref={input} className={`${styles.number} ${styles.dialerNumber}`} type="tel" inputMode="tel" autoComplete="off" placeholder={home === "ZA" ? "082 123 4567" : undefined}
            maxLength={40} value={number} onValueChange={next => { setNumber(next); setRefusal(null); }} />
        </Field>
        <div className={styles.keypad} role="group" aria-label="Keypad">
          {KEYS.map(([key, letters]) => key === "back"
            ? <button key={key} type="button" className={styles.key} aria-label="Delete the last digit" disabled={placing || !number} onClick={() => press(key)}><Delete size={20} aria-hidden /></button>
            : <button key={key} type="button" className={styles.key} aria-label={key} disabled={placing} onClick={() => press(key)}>
              <span>{key}</span>{letters && <small aria-hidden>{letters}</small>}</button>)}
        </div>
        {purposeRows}
        <Button variant="primary" type="submit" className={styles.callKey} aria-label="Call" title="Call" disabled={!available || !typed || placing || !chosen}
          leading={<Phone size={22} aria-hidden />} />
        {!available && why && <p className={styles.hint} data-dialer-why>{why}</p>}
        <p className={styles.hint}>{homeNumbersHint(home)}</p>
        {refusalRows}
      </form>
    </section>;
  }

  if (!available) return fennec ? <section className={styles.pad} aria-label="Call from Fennec" data-fennec-waiting>
    <Alert role="note" live="off" tone="info" title="From Fennec" className={styles.fennec}
      action={<Button type="button" size="sm" onClick={() => onFennecDone?.()}>Not now</Button>}>
      <span>{fennec.person ? `${fennec.person.name}${fennec.person.company ? ` · ${fennec.person.company}` : ""} · ` : ""}{fennec.to}</span>
      <p className={styles.hint}>{fennecWait} The dial sheet opens here when you’re free.</p></Alert>
  </section> : null;
  return <section className={styles.pad} aria-label="Outbound call">
    <Button type="button" size="sm" aria-expanded={open} aria-controls="dial-pad" onClick={() => { setOpen(!open); setRefusal(null); setPurpose(null); }}
      leading={<Phone size={15} aria-hidden />}>Dial pad</Button>
    {open && <form id="dial-pad" className={styles.form} onSubmit={event => { event.preventDefault(); void submit(); }}>
      {fromFennec && <Alert role="note" live="off" tone="info" size="sm" title="From Fennec" className={styles.fennec} data-from-fennec
        action={<Button type="button" size="xs" onClick={() => { onFennecDone?.(); setNumber(""); setPurpose(null); }}>Not now</Button>}>
        {fromFennec.person ? <>{fromFennec.person.name}{fromFennec.person.company && <> · {fromFennec.person.company}</>}</> : "A contact in Fennec"}</Alert>}
      <Field label="Number to call" id="dial-number">
        <div className={styles.row}>
          <Input ref={input} className={styles.number} type="tel" inputMode="tel" autoComplete="off" placeholder={home === "ZA" ? "082 123 4567" : undefined}
            maxLength={40} value={number} onValueChange={setNumber} />
          <Button variant="primary" type="submit" disabled={!number.trim() || placing || !chosen}>Call</Button>
        </div>
      </Field>
      {/* Shown whenever the kind isn’t plain Service: an agent never places a sales call without seeing it. */}
      {purposeRows}
      {choices.length > 1 && <>
        <Field label="Call from" id="dial-from">
          <select id="dial-from" className="fx-select" value={from ?? ""} onChange={event => chooseLine(event.target.value)}>
            <option value="">Automatic: a line in their country, else the cheapest</option>
            {choices.map(l => <option key={l.id} value={l.id}>{l.label ? `${l.label} · ${l.number}` : l.number}</option>)}
          </select>
        </Field>
        {goesOutRow}
      </>}
      <p className={styles.hint}>{homeNumbersHint(home)}</p>
      {refusalRows}
    </form>}
  </section>;
}

/** 0100: how to type a number, naming the home country (South Africa until the lines say otherwise). */
// The home country comes with the lines, read once she is available; until then the hint names no country.
const homeNumbersHint = (home: string | null) => !home ? "Numbers in your home country as you’d dial them; others with their country code."
  : `${home === "ZA" ? "South African" : countryName(home)} numbers as you’d dial them; others with their country code.`;
/** The Dialer's keys: the digit and the letters under it; `+` starts an international number, `back` deletes a digit. */
const KEYS: [string, string][] = [["1", ""], ["2", "ABC"], ["3", "DEF"], ["4", "GHI"], ["5", "JKL"], ["6", "MNO"], ["7", "PQRS"], ["8", "TUV"], ["9", "WXYZ"], ["+", ""], ["0", ""], ["back", ""]];
const REGION = typeof Intl.DisplayNames === "function" ? new Intl.DisplayNames(["en"], { type: "region" }) : null;
/** A line in the Dialer's words: its country, its name, its number — "South Africa · SA mobile · +27 60 555 0123". */
export function lineWords(line: DialLine): string {
  const country = line.country ? (REGION?.of(line.country) ?? line.country) : null;
  return [country, line.label, line.number].filter(Boolean).join(" · ");
}
/** The country's flag (two regional-indicator letters; a system without flag glyphs shows the letters themselves). */
export function flagOf(country: string): string {
  return /^[A-Z]{2}$/.test(country) ? String.fromCodePoint(...[...country].map(c => 0x1f1e6 + c.charCodeAt(0) - 65)) : "";
}

/** What the result card needs: the number, the line it went out on, how it ended (null while that is still being read). */
export type OutboundEnd = { interactionId: string; to: string; line: { label: string | null; number: string } | null;
  call: Pick<OutboundCall, "result" | "detail" | "fix"> | null; callBack: { kind: "voicemail" | "missed" | "callback" } | null };

/**
 * Plan 03 P2: the result card of a call that never connected — in place of a wrap-up, in the row the filed card uses
 * (the card in its polite live region, the body beside it). "Busy" / "No answer" / "Number not in service" /
 * "Couldn’t place the call" / "Not dialled: <reason>", the number and the line, and **Try again** (the same number,
 * from the same line; a call back calls the same item back) or **Done**.
 */
export function ResultCard({ end }: { end: OutboundEnd }) {
  const { title } = resultWords(end);
  const Icon = end.call?.result === "not-placed" || end.call?.result === "not-dialled" ? PhoneOff : PhoneMissed;
  return <div className={styles.resultCard} data-result={end.call?.result ?? "pending"}><Icon aria-hidden /><div><b>{title}</b>
    <span>{[end.to, end.line ? `from ${end.line.label ?? end.line.number}` : null, end.callBack ? (end.callBack.kind === "callback" ? "scheduled callback" : `returning a ${end.callBack.kind === "voicemail" ? "voicemail" : "missed call"}`) : null]
      .filter(Boolean).join(" · ")}</span></div></div>;
}
export function ResultBody({ end, busy, onRetry, onDone }: { end: OutboundEnd; busy: boolean; onRetry: () => void; onDone: () => void }) {
  const { why } = resultWords(end);
  return <div className={styles.resultBody}>
    <p className={styles.resultWhy}>{why ?? (end.call ? "Nobody answered, so there’s no wrap-up." : "Checking how the call ended…")}</p>
    {/* An admin is told what to change and where, as under a dial pad's refusal (the status read adds it for an admin only). */}
    {end.call?.fix && <p className={styles.fix} role="note" data-admin-fix><b>To change this:</b> <Linked text={end.call.fix} /></p>}
    <div className={styles.resultKeys}>
      <Button type="button" variant="primary" disabled={busy} onClick={onRetry} leading={<RotateCcw size={15} aria-hidden />}>Try again</Button>
      <Button type="button" disabled={busy} onClick={onDone}>Done</Button>
    </div>
  </div>;
}
function resultWords(end: OutboundEnd): { title: string; why: string | null } {
  const said = end.call ? endedText(end.call) : "Call ended";
  if (!said.startsWith("Not dialled: ")) return { title: said, why: null };
  const why = said.slice("Not dialled: ".length);
  return { title: "Not dialled", why: why.charAt(0).toUpperCase() + why.slice(1) };
}
