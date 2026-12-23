"use client";

import { Delete, Globe, Phone } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js";
import { countryName, inCountry, NO_LOCAL_SALES_HOURS, PURPOSE_WORDS, typedNumberHint } from "@/lib/outbound/rule-words";
import { Button, Card } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { RadioGroup } from "@/packages/brand/react/Choice";
import { Alert } from "@/packages/brand/react/Notice";
import { FromApp } from "@/packages/brand/react/OtherApp";
import { Skeleton } from "@/packages/brand/react/Skeleton";
import { dismissToast } from "@/packages/brand/react/Toaster";
import { safeLocal } from "@/packages/brand/react/storage";
import type { ContactSummary } from "@/lib/contacts/contacts";
import { request } from "../admin/ui";
import { REFUSAL_TOAST, usePlaceCall } from "../components/CallButton";
import Linked from "../components/Linked";
import { ContactDialog } from "../contacts/ContactDialog";
import { useContactLookup } from "../contacts/ContactName";
import { useContactHref, useOwnContacts } from "../contacts/own-contacts";
import type { AutoLine, DialBasis, DialLine, DialOptions, DialPurpose } from "./DialPad";
import { useConsoleDial } from "./dial-bridge";
import { useFennecRequest } from "./fennec-dial";
import styles from "./Dialer.module.css";

type ForClient = { number: string; id: string };

const PURPOSES: DialPurpose[] = ["reply", "service", "sales"];
const BASIS_DEBOUNCE_MS = 300;
const NAME = /\p{L}/u;
const AUTO_LINE_WHY: Record<AutoLine["reason"], string> = {
  chosen: "the number chosen for this call",
  local: "a number in their country",
  cheapest: "the lowest known price to this number",
  fallback: "no number is in their country and no known price says which is cheaper, so the usual one",
};
const KEYS: [string, string][] = [["1", ""], ["2", "ABC"], ["3", "DEF"], ["4", "GHI"], ["5", "JKL"], ["6", "MNO"], ["7", "PQRS"], ["8", "TUV"], ["9", "WXYZ"], ["+", ""], ["0", ""], ["back", ""]];

async function read<T>(url: string): Promise<T> {
  const response = await fetch(url, { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(String(response.status));
  return await response.json() as T;
}

/**
 * The one place a number is typed. A handed-over number lands here filled in, and the agent presses Call: nothing dials by
 * itself. A reason for the call is asked only while Settings → Calling does not let agents call any number.
 */
export default function Dialer({ userId }: { userId: string }) {
  const sent = useSearchParams(), sentNumber = sent.get("number")?.trim().slice(0, 40) || null, sentClient = sent.get("client");
  const prefill = { number: sentNumber, clientId: sentClient && /^[A-Za-z0-9_]{1,64}$/.test(sentClient) ? sentClient : null };
  const own = useOwnContacts(), contactHref = useContactHref();
  const dial = useConsoleDial();
  const fennec = useFennecRequest();
  const lineKey = `cape-dial-from:${userId}`;
  const [options, setOptions] = useState<DialOptions | "failed" | null>(null);
  const [number, setNumber] = useState(prefill.number ?? "");
  const [client, setClient] = useState<ForClient | null>(prefill.number && prefill.clientId ? { number: prefill.number, id: prefill.clientId } : null);
  const [from, setFrom] = useState<string | null>(null);
  const [autoLine, setAutoLine] = useState<{ for: string; line: AutoLine } | null>(null);
  const [purpose, setPurpose] = useState<{ kind: DialPurpose; autoFor?: string } | null>(null);
  const input = useRef<HTMLInputElement | null>(null);

  const loadOptions = useCallback(() => {
    setOptions(null);
    void read<DialOptions>("/api/agent/lines").then(next => {
      setOptions(next);
      setFrom(next.lines.find(l => l.id === safeLocal.get(lineKey))?.id ?? null);
    }).catch(() => setOptions("failed"));
  }, [lineKey]);
  useEffect(() => { loadOptions(); }, [loadOptions]);

  const opts = options && options !== "failed" ? options : null;
  const lines = opts?.lines ?? [];
  const home = opts?.homeCountry ?? null;
  // An older server says nothing: it asks the reason, as before.
  const strict = !!opts && opts.anyNumber !== true;
  const purposes = opts?.purposes ? PURPOSES.filter(p => opts.purposes!.includes(p)) : ["service" as const];
  const typed = number.trim();
  const isName = NAME.test(typed);
  const clientId = client && client.number === typed ? client.id : null;
  const line = lines.length > 1 ? from : null;
  const caller = usePlaceCall({ home, onPlaced: ask => { if (ask.fennec) fennec.clear(); } });
  const { refusal, setRefusal } = caller;
  const basisKey = `${typed}|${line ?? ""}`;
  const mine = purpose && (!purpose.autoFor || purpose.autoFor === basisKey) && purposes.includes(purpose.kind) ? purpose.kind : null;
  const chosen: DialPurpose | null = !strict ? "service" : purposes.length === 1 ? purposes[0] : mine;
  // Must read the number as the server does (`normaliseDialled`).
  const digits = isName ? "" : typed.replace(/\D/g, "");
  const abroad = digits.length >= 11 && /^[1-9]/.test(typed) ? parsePhoneNumberFromString(`+${digits}`) : undefined;
  const parsed = abroad?.isValid() ? abroad : digits.length >= 6 ? parsePhoneNumberFromString(typed, (home ?? "ZA") as CountryCode) : undefined;
  const country = parsed?.country ?? (!typed && home ? home : null);

  // A number Fennec handed over is filled in once.
  const fennecId = fennec.request?.id ?? null;
  useEffect(() => {
    if (!fennec.request) return;
    setNumber(fennec.request.to); setRefusal(null);
    if (strict) setPurpose({ kind: "sales" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fennecId, strict]);
  const fromFennec = fennec.request && typed === fennec.request.to ? fennec.request : null;

  useEffect(() => {
    if (!prefill.number) return;
    setNumber(prefill.number); setRefusal(null);
    setClient(prefill.clientId ? { number: prefill.number, id: prefill.clientId } : null);
    input.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill.number, prefill.clientId]);

  const choosing = strict && purposes.length >= 2 && purposes.includes("reply");
  const lineShown = lines.length > 1 && line === null;
  useEffect(() => {
    if (!(choosing || lineShown) || isName || typed.replace(/\D/g, "").length < 7) return;
    let stopped = false;
    const timer = setTimeout(() => {
      const query = new URLSearchParams({ to: typed, ...(line ? { fromNumberId: line } : {}), ...(clientId ? { clientId } : {}) });
      void read<DialBasis>(`/api/agent/dial-basis?${query}`).then(known => {
        if (stopped) return;
        if (choosing && known.recentContact) setPurpose(current => current && !current.autoFor ? current : { kind: "reply", autoFor: `${typed}|${line ?? ""}` });
        if (lineShown && known.line) setAutoLine({ for: typed, line: known.line });
      }).catch(() => { /* not read: nothing is chosen, and she chooses */ });
    }, BASIS_DEBOUNCE_MS);
    return () => { stopped = true; clearTimeout(timer); };
  }, [typed, line, choosing, lineShown, isName, clientId]);
  const goesOut = lineShown && autoLine?.for === typed ? autoLine.line : null;

  useEffect(() => { if (!refusal) dismissToast(REFUSAL_TOAST); else input.current?.focus(); }, [refusal]);

  const [found, setFound] = useState<{ for: string; contacts: ContactSummary[] } | "failed" | null>(null);
  useEffect(() => {
    if (!isName || typed.length < 2) { setFound(null); return; }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      request<{ contacts: ContactSummary[] }>("/api/contacts/search", "POST", { query: typed }, controller.signal)
        .then(r => { if (!controller.signal.aborted) setFound({ for: typed, contacts: r.contacts.filter(c => c.numbers.length).slice(0, 6) }); })
        .catch(() => { if (!controller.signal.aborted) setFound("failed"); });
    }, BASIS_DEBOUNCE_MS);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [typed, isName]);
  function pick(contact: ContactSummary, display: string) {
    setNumber(display); setClient({ number: display, id: contact.clientId }); setFound(null); setRefusal(null);
    input.current?.focus();
  }

  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    const whole = !isName && typed.replace(/\D/g, "").length >= 7 ? typed : null;
    const timer = setTimeout(() => setSettled(whole), whole ? BASIS_DEBOUNCE_MS : 0);
    return () => clearTimeout(timer);
  }, [typed, isName]);
  const settledList = useMemo(() => settled ? [settled] : [], [settled]);
  const saved = useContactLookup(settledList, clientId ?? undefined);
  const [saving, setSaving] = useState(false);
  const savedAs = settled && settled === typed && saved.matches ? saved.matches[settled] ?? null : undefined;

  function call(to: string) {
    if (!to || caller.busy || !chosen || isName) return;
    caller.call({ to, from: line, purpose: chosen, clientId,
      fennec: fennec.request && to === fennec.request.to ? { contactId: fennec.request.contactId } : null });
  }

  function chooseLine(id: string) {
    setFrom(id || null);
    if (id) safeLocal.set(lineKey, id); else safeLocal.remove(lineKey);
  }
  function press(key: string) {
    setNumber(current => key === "back" ? current.slice(0, -1) : (current + key).slice(0, 40));
    setRefusal(null);
    input.current?.focus();
  }
  const busy = caller.busy;
  const canCall = dial.ready || caller.wakes;
  const why = isName ? "Choose a contact from the list, or type a number." : caller.waking || dial.ready ? null
    : caller.wakes ? "Your phone is offline. Call brings it online first (a quick headset check), then calls."
    : dial.offline ? "Your phone can’t come online: the headset check says why."
    : caller.why;
  const label = caller.waking ? "Getting your phone ready…" : caller.placing ? "Calling…" : "Call";

  return <Card role="region" title="Make a call" className={styles.pad}>
        <form className={styles.form} onSubmit={event => { event.preventDefault(); call(typed); }} aria-busy={busy || undefined}>
          {fromFennec && <Alert role="note" live="off" tone="info" size="sm" title={<FromApp app="fennec" />} data-from-fennec
            action={<Button type="button" size="xs" onClick={() => { fennec.clear(); setNumber(""); setPurpose(null); input.current?.focus(); }}>Not now</Button>}>
            {fromFennec.person ? <>{fromFennec.person.name}{fromFennec.person.company && <> · {fromFennec.person.company}</>}</> : "A contact in Customers"}</Alert>}
          <Field label="Number or name to call" error={refusal?.text}>
            <Input ref={input} className={styles.number} type="text" autoComplete="off" maxLength={40} value={number}
              placeholder="Number or name" clearable clearLabel="Clear the number"
              aria-controls={isName ? "dialer-matches" : undefined}
              leading={<span className={styles.flag} aria-hidden>{country ? flagOf(country) : <Globe size={18} />}</span>}
              onValueChange={next => { setNumber(next); setRefusal(null); }} />
          </Field>
          {isName ? <Matches typed={typed} found={found} onPick={pick} />
            : <p className={styles.country} aria-live="polite" data-country={country ?? undefined}>
              {country && typed ? `A number in ${inCountry(country)}` : typedNumberHint(home)}</p>}
          {savedAs ? <p className={styles.hint} data-saved-as={savedAs.id}>Saved as {own ? <Link className={styles.nameLink} href={contactHref(savedAs.id) ?? "/contacts"}>{savedAs.name}</Link> : savedAs.name}{savedAs.company && <> · {savedAs.company}</>}</p>
            : savedAs === null && own && !fromFennec && <p className={styles.hint}>Not saved yet. <button type="button" className={styles.linkButton} onClick={() => setSaving(true)}>Save as contact</button></p>}
          {settled && <ContactDialog open={saving} onOpenChange={setSaving} prefill={{ number: settled, clientId: clientId ?? undefined }} onSaved={() => saved.refresh()} />}
          {refusal?.fix && <p className={styles.fix} role="note" data-admin-fix><b>To change this:</b> <Linked text={refusal.fix} /></p>}
          <div className={styles.keypad} role="group" aria-label="Keypad">
            {KEYS.map(([key, letters]) => key === "back"
              ? <button key={key} type="button" className={styles.key} aria-label="Delete the last digit" disabled={busy || !number} onClick={() => press(key)}><Delete size={20} aria-hidden /></button>
              : <button key={key} type="button" className={styles.key} aria-label={key} disabled={busy} onClick={() => press(key)}>
                <span>{key}</span>{letters && <small aria-hidden>{letters}</small>}</button>)}
          </div>
          {options === null ? <Skeleton height={40} /> : options === "failed"
            ? <p className={styles.hint} role="alert">Couldn’t read the numbers you call from. <button type="button" className={styles.linkButton} onClick={loadOptions}>Try again</button></p>
            : <CallingFrom lines={lines} from={from} onChoose={chooseLine} goesOut={goesOut} />}
          {strict && purposes.length > 1 && <div className={styles.purposes}>
            <RadioGroup legend="Reason for the call" name="dial-purpose" orientation="horizontal" size="sm" value={chosen ?? ""}
              onValueChange={next => { setPurpose({ kind: next as DialPurpose }); setRefusal(null); }}
              options={purposes.map(p => ({ value: p, label: PURPOSE_WORDS[p] }))} />
            {!chosen && <p className={styles.hint}>Choose the reason for the call: your manager asks for one on every call.</p>}
            {chosen === "reply" && mine && purpose?.autoFor && <p className={styles.hint}>They called recently, so this is chosen for you.</p>}
            {chosen === "sales" && <p className={styles.hint}>{!home || home === "ZA" ? "South African numbers only: Monday to Friday 08:00 to 19:55, Saturday 09:00 to 12:55, never on Sundays or public holidays."
              : `Numbers in ${inCountry(home)} only. ${NO_LOCAL_SALES_HOURS}`}</p>}
          </div>}
          <Button variant="primary" size="touch" type="submit" className={styles.callKey} disabled={!typed || busy || !chosen || !canCall || isName}
            aria-describedby={why ? "dialer-why" : undefined} leading={<Phone size={20} aria-hidden />}>{label}</Button>
          {why && <p id="dialer-why" className={styles.hint} data-dialer-why>{why}</p>}
        </form>
  </Card>;
}

function Matches({ typed, found, onPick }: { typed: string; found: { for: string; contacts: ContactSummary[] } | "failed" | null; onPick: (c: ContactSummary, display: string) => void }) {
  const own = useOwnContacts();
  if (found === "failed") return <p className={styles.hint} role="alert">Couldn’t search your contacts. Check your connection and keep typing to try again.</p>;
  if (!found || found.for !== typed) return <p className={styles.country} aria-live="polite">{typed.length < 2 ? "Keep typing a name, or type a number." : "Looking in your contacts…"}</p>;
  if (!found.contacts.length) return <p className={styles.country} aria-live="polite">No contact is called “{typed}”. Type their number instead.{own && <> <Link href="/contacts">Open Contacts</Link></>}</p>;
  return <ul id="dialer-matches" className={styles.matches} aria-label={`Contacts matching ${typed}`}>
    {found.contacts.flatMap(c => c.numbers.map(n => <li key={`${c.id}-${n.e164}`}>
      <button type="button" className={styles.match} onClick={() => onPick(c, n.display)}>
        <b>{c.name}</b><span>{[c.company, `${n.display} · ${n.label}`].filter(Boolean).join(" · ")}</span>
      </button>
    </li>))}
  </ul>;
}

function CallingFrom({ lines, from, onChoose, goesOut }: { lines: DialLine[]; from: string | null; onChoose: (id: string) => void; goesOut: AutoLine | null }) {
  if (!lines.length) return <p className={styles.hint} data-no-line>There’s no number to call from yet. Ask a manager to add one in Settings → Numbers.</p>;
  if (lines.length === 1) return <p className={styles.from}><span>Calling from</span> <b data-line={lines[0].id}>{lineWords(lines[0])}</b></p>;
  return <div className={styles.fromChoice}>
    <Field label="Calling from">
      <select className="fx-select" value={from ?? ""} onChange={event => onChoose(event.target.value)}>
        <option value="">Automatic: chosen for each number</option>
        {lines.map(l => <option key={l.id} value={l.id}>{lineWords(l)}</option>)}
      </select>
    </Field>
    {goesOut && <p className={styles.hint} data-auto-line={goesOut.id}>Goes out on <b>{goesOut.label ? `${goesOut.label} · ${goesOut.number}` : goesOut.number}</b>: {AUTO_LINE_WHY[goesOut.reason]}.</p>}
  </div>;
}

function lineWords(line: DialLine): string {
  return [line.country ? countryName(line.country) : null, line.label, line.number].filter(Boolean).join(" · ");
}
function flagOf(country: string): string {
  return /^[A-Z]{2}$/.test(country) ? String.fromCodePoint(...[...country].map(c => 0x1f1e6 + c.charCodeAt(0) - 65)) : "";
}
