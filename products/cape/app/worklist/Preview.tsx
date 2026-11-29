"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, CircleCheck, CircleSlash, ListChecks, PhoneOutgoing, SkipForward } from "lucide-react";
import { leadRefusalText, ROW_REASON_WORDS, type PreviewLead, type PreviewNumber, type PreviewResponse } from "@/lib/lists/types";
import { PURPOSE_WORDS, RULE_NAMES, RULE_WORDS } from "@/lib/outbound/rule-words";
import { OUTCOME_LABELS, type Outcome } from "@/lib/outbound/outcomes";
import { zonedParts } from "@/lib/outbound/callbacks";
import { useConsoleDial } from "../console/dial-bridge";
import { endedText, refusalText } from "../console/DialPad";
import { zoneName } from "./due-words";
import PowerStrip from "./PowerStrip";
import RowsSkeleton from "./RowsSkeleton";
import { EmptyState, LoadFailed } from "../components/States";
import styles from "./Worklist.module.css";
import { Button } from "@/packages/brand/react/controls";
import { toast } from "@/packages/brand/react/Toaster";
import own from "./Preview.module.css";
import { safeSession } from "@/packages/brand/react/storage";
import { loadFailedWords } from "../components/load-words";
import { formatDateTime } from "@codefox/shared/format/index.ts";

const KIND_WORDS: Record<PreviewNumber["kind"], string> = { mobile: "Mobile", landline: "Landline", other: "Other", unknown: "Phone" };
const resultWords = (result: string | null) => !result ? "Calling now" : result === "answered" ? "Answered" : endedText({ result, detail: null });
const when = (iso: string) => formatDateTime(iso, { zone: true });
/** The number she'd call by default: the first one the admission allows now, else the first one that can be called at all. */
const firstChoice = (lead: PreviewLead) => (lead.numbers.find(n => n.active && n.admission?.verdict === "admitted") ?? lead.numbers.find(n => n.active))?.id ?? null;

async function call<T>(url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, { method: body === undefined ? "GET" : "POST", credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(8000),
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error("refused"), { status: response.status, code: (data as { code?: string }).code });
  return data as T;
}

/**
 * Plan 03 P6: the Preview tab — one lead from a list at a time, before it is dialled (preview dialling). The card says
 * who it is, the time where they are, each number with whether calling it is permitted right now (the lawful-call
 * admission read for this number, nothing recorded — the dial decides again) or the rule that blocks it, and the calls
 * already made to them. **Call** dials the chosen number through the console (`dial-bridge.ts`: `POST /api/leads/[id]/call`,
 * source `list`); **Skip** puts the lead back behind the rest of the list; after a call, **Next lead** closes it.
 * Opening the tab never takes a lead: "Preview the next lead" does. A lead she holds comes back when she returns.
 * Plan 07 P4: on a power campaign the strip above the card (`PowerStrip`) runs the countdown, and the card shows the lead it named.
 */
export default function Preview({ userId, standalone = false }: { userId: string; standalone?: boolean }) {
  const dial = useConsoleDial();
  const listKey = `cape-preview-list:${userId}`;
  const [data, setData] = useState<PreviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [listId, setListId] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState<"next" | "call" | "skip" | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const leadId = useRef<string | null>(null);

  const show = useCallback((next: PreviewResponse) => {
    setData(next); setError(null);
    if (next.lead?.id !== leadId.current) { leadId.current = next.lead?.id ?? null; setChosen(next.lead ? firstChoice(next.lead) : null); }
  }, []);
  const read = useCallback(async () => {
    try { show(await call<PreviewResponse>("/api/agent/preview")); }
    catch (failure) { setError(loadFailedWords("the lists", (failure as { status?: number }).status ?? null)); }
  }, [show]);
  useEffect(() => {
    setListId(safeSession.get(listKey) ?? "");
    void read();
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, [read, listKey]);

  // Review F5 (screens M3): each number's verdict is read again when the minute turns, as "Their time" beside it does —
  // a card opened at 19:58 must not still say "Calling permitted now" at 20:05. A GET claims nothing and logs nothing.
  const minute = Math.floor(now / 60_000), shownMinute = useRef(minute);
  const holding = !!data?.lead;
  useEffect(() => {
    if (minute === shownMinute.current) return;
    shownMinute.current = minute;
    if (holding && !busy) void read();
  }, [minute, holding, busy, read]);

  // While the card says her call is on (the whole live call, and the moment between her wrap-up and the call's close)
  // Next lead and Call are off: read it again every 3 s until the call is over, or a card read in that last moment leaves
  // her with nothing to press (first real Twilio preview).
  const onCall = !!data?.lead?.onCall;
  useEffect(() => {
    if (!onCall) return;
    const timer = setInterval(() => void read(), 3000);
    return () => clearInterval(timer);
  }, [onCall, read]);

  function chooseList(id: string) {
    setListId(id);
    safeSession.set(listKey, id);
  }
  async function next() {
    if (busy) return;
    setBusy("next");
    try { show(await call<PreviewResponse>("/api/agent/preview", { listId: listId || null })); }
    catch { toast("No lead taken", { tone: "danger", description: "Couldn’t reach Cape. Try again." }); }
    finally { setBusy(null); }
  }
  async function skip(lead: PreviewLead) {
    if (busy) return;
    setBusy("skip");
    try {
      await call("/api/agent/preview/skip", { leadId: lead.id });
      toast(lead.calledThisHold ? `${lead.name} closed` : `${lead.name} skipped`);
      show(await call<PreviewResponse>("/api/agent/preview", { listId: listId || null }));
    } catch (failure) {
      const code = (failure as { code?: string }).code;
      toast(lead.calledThisHold ? `${lead.name} not closed` : `${lead.name} not skipped`, { tone: "danger",
        description: code === "on_call" ? "Finish the call first." : code === "not_yours" ? "This lead isn’t yours any more." : "Couldn’t reach Cape. Try again." });
      void read();
    } finally { setBusy(null); }
  }
  async function dialLead(lead: PreviewLead, number: PreviewNumber) {
    if (busy) return;
    setBusy("call");
    try {
      await dial.callBack({ id: lead.id, kind: "lead", callerNumber: number.display, numberId: number.id, listName: lead.listName });
    } catch (failure) {
      const f = failure as { code?: string; detail?: string; message?: string };
      // Placed, the console's call is the answer; refused, the toast says why.
      toast(`${lead.name} not called`, { tone: "danger", description: f.code === "not_available" ? (f.message ?? "Go available on the console to call.") : leadRefusalText(f.code) ?? refusalText(f.code, f.detail) });
      void read();
    } finally { setBusy(null); }
  }

  const lead = data?.lead ?? null;
  const number = lead?.numbers.find(n => n.id === chosen) ?? null;
  const fromLine = number?.line !== undefined ? number.line : lead?.line ?? null;
  const zone = number ?? lead?.numbers[0] ?? null;
  const at = new Date(now);
  const left = data?.lists.reduce((sum, l) => sum + l.remaining, 0) ?? null;
  const callable = !!number?.active && number.admission?.verdict === "admitted" && !lead?.onCall;
  const noLists = !!data && (data.empty === "no_lists" || !data.lists.length);
  const nextKey = <Button variant="primary" type="button" disabled={!!busy} onClick={() => void next()}>
    <SkipForward size={15} aria-hidden />{busy === "next" ? "Finding…" : "Preview the next lead"}</Button>;
  return <section className={`${styles.panel} ${own.panel}`} aria-label="Preview a lead">
    <header className={styles.header}>
      <div className={styles.titleBlock}>
        {(!standalone || left !== null || !error) && <div className={styles.titleRow}>{!standalone && <h2 className={styles.title}>Preview</h2>}{left !== null && <span className={styles.count}>{left} left</span>}</div>}
        <p className={styles.secondary}>One person from a list at a time. Check who they are and that calling is allowed, then call or skip.</p>
      </div>
      {data && data.lists.length > 0 && <label className={styles.filter}>List
        <select className="fx-select" value={listId} onChange={event => chooseList(event.target.value)}>
          <option value="">Any list</option>
          {data.lists.map(l => <option key={l.id} value={l.id}>{l.name} · {PURPOSE_WORDS[l.purpose]} · {l.remaining} left</option>)}
        </select></label>}
    </header>
    <PowerStrip lead={lead} refresh={read} />
    {error && data && <p className={styles.alert} role="note">{error} <button type="button" className="fx-btn fx-btn-sm" onClick={() => void read()}>Retry</button></p>}
    {error && !data && <LoadFailed bare message={error} onRetry={() => void read()} />}
    {!data && !error && <RowsSkeleton label="Loading lists…" rows={1} />}
    {data && !lead && <div className={own.start}>
      {noLists || data.empty === "list_done"
        ? <EmptyState bare headingLevel={standalone ? 2 : 3} icon={noLists ? ListChecks : CheckCircle2} action={data.lists.length > 0 && nextKey}
          title={!noLists ? "This list is finished: everyone on it has been called or is being called. Choose another list." : "No lists ready to call. A manager uploads them in Settings → Lists."} />
        : <><p className={styles.empty}><ListChecks size={18} aria-hidden /><span>Take the next person from {listId ? data.lists.find(l => l.id === listId)?.name ?? "this list" : "your lists"}. They’re yours until you call or skip them.</span></p>
          <div className={own.startActions}>{nextKey}</div></>}
    </div>}
    {lead && <article className={own.card} aria-label={`Lead: ${lead.name}`} data-lead={lead.id}>
      <div className={own.head}>
        <div className={own.who}>
          <p className={styles.meta}><span>{lead.listName}</span><span>Row {lead.row}</span><span>{PURPOSE_WORDS[lead.purpose] ?? lead.purpose}</span></p>
          <h3 className={own.name}>{lead.name}</h3>
          {(lead.company || lead.email || lead.reference) && <p className={own.about}>
            {lead.company && <span>{lead.company}</span>}{lead.email && <span>{lead.email}</span>}{lead.reference && <span className={own.ref}>Ref {lead.reference}</span>}</p>}
        </div>
        <div className={own.side}>
          {zone && <div className={own.clock} aria-label={`Their time: ${zonedParts(at, zone.zone).time}`}>
            <b>{zonedParts(at, zone.zone).time}</b>
            <small>{at.toLocaleDateString("en-GB", { timeZone: zone.zone, weekday: "short" })} · {zone.zoneSource === "line" ? `The line’s time · ${zoneName(zone.zone, at)}` : `Their time · ${zoneName(zone.zone, at)}`}</small>
            {zone.zoneSource === "line" && <small>Their number’s country has several time zones</small>}
          </div>}
          <div className={own.actions}>
            <Button type="button" disabled={!!busy || lead.onCall} onClick={() => void skip(lead)}>
              <SkipForward size={15} aria-hidden />{lead.calledThisHold ? (busy === "skip" ? "Closing…" : "Next lead") : (busy === "skip" ? "Skipping…" : "Skip")}</Button>
            <Button variant="primary" type="button" disabled={!!busy || !dial.ready || !callable || !number} onClick={() => number && void dialLead(lead, number)}>
              <PhoneOutgoing size={15} aria-hidden />{busy === "call" ? "Calling…" : "Call"}</Button>
          </div>
          {/* The chosen number's own line (a line in its country, else the cheapest): numbers in two countries can go out on two lines. */}
          {fromLine && <span className={own.line}>From {fromLine.label ? <><b>{fromLine.label}</b> {fromLine.number}</> : <b>{fromLine.number}</b>}</span>}
        </div>
      </div>
      {!dial.ready && dial.reason && <p className={`${styles.callBackWhy} ${own.flush}`}><PhoneOutgoing size={14} aria-hidden />{dial.reason}</p>}
      {/* Review F5 (M9): named once, by the radiogroup — a legend around it read the name twice. */}
      <fieldset className={own.numbers}>
        <div role="radiogroup" aria-label="Number to call" className={own.numberList}>
          {lead.numbers.map(n => {
            const refused = n.admission?.verdict === "refused" ? n.admission.reasons : null;
            const more = refused ? refused.slice(1).map(r => RULE_NAMES[r] ?? r) : [];
            return <label key={n.id} className={own.number} data-active={n.active || undefined} data-chosen={n.id === chosen || undefined}
              data-verdict={!n.active ? "inactive" : refused ? "refused" : "admitted"}>
              <input type="radio" name={`lead-number-${lead.id}`} value={n.id} checked={n.id === chosen} disabled={!n.active || !!busy} onChange={() => setChosen(n.id)} />
              <span className={own.numberText}>
                <span className={own.digits}>{n.display}</span>
                <span className={own.kind}>{[...new Set([n.label, KIND_WORDS[n.kind]].filter(Boolean))].join(" · ")}</span>
                {!n.active ? <span className={own.verdict} data-tone="off"><CircleSlash size={14} aria-hidden />{n.inactiveReason ? ROW_REASON_WORDS[n.inactiveReason] : "Can’t be called from this list."}</span>
                  : refused ? <span className={own.verdict} data-tone="refused"><CircleSlash size={14} aria-hidden /><span>{RULE_WORDS[refused[0]] ?? "Calling isn’t permitted now."}
                    {more.length > 0 && <small> And {more.length} more: {more.join(", ")}.</small>}</span></span>
                  : <span className={own.verdict} data-tone="ok"><CircleCheck size={14} aria-hidden />Calling permitted now</span>}
              </span>
            </label>;
          })}
        </div>
      </fieldset>
      {lead.fields.length > 0 && <dl className={own.fields}>{lead.fields.map(f => <div key={f.label}><dt>{f.label}</dt><dd>{f.value}</dd></div>)}</dl>}
      <div className={own.attempts}>
        <h4>Calls to them</h4>
        {!lead.attempts.length ? <p className={own.none}>Never called from here.</p>
          : <ol>{lead.attempts.map(a => <li key={a.interactionId}>
            <span className={own.when}>{when(a.at)}</span>
            <span className={own.digits}>{a.display}</span>
            <span>{resultWords(a.result)}{a.outcome ? ` · ${a.outcomeLabel || (OUTCOME_LABELS[a.outcome as Outcome] ?? a.outcome)}` : ""}</span>
            <span className={own.byWho}>{a.agentName ?? "Someone"}</span>
          </li>)}</ol>}
      </div>
    </article>}
  </section>;
}
