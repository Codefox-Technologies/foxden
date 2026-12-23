"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { SkipForward } from "lucide-react";
import { leadRefusalText, type PreviewLead, type PreviewNumber, type PreviewResponse } from "@/lib/lists/types";
import { verdictWords } from "./verdict";
import { OUTCOME_LABELS, type Outcome } from "@/lib/outbound/outcomes";
import { zonedParts } from "@/lib/outbound/callbacks";
import { OFFLINE_REASON, useConsoleDial } from "../console/dial-bridge";
import { endedText, refusalText } from "../console/DialPad";
import { zoneName } from "../worklist/due-words";
import { Page } from "../components/Page";
import { EmptyState, LoadFailed } from "../components/States";
import AutoDial from "./AutoDial";
import HowCalled from "./HowCalled";
import { ListsTable, ListView, useLists, useUpload } from "./ManageLists";
import OutboundOff from "./OutboundOff";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { Alert } from "@/packages/brand/react/Notice";
import { IdentCell, Table, TableSkeleton, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { Skeleton } from "@/packages/brand/react/Skeleton";
import { Icon } from "@/packages/brand/react/icons";
import { ReaderTimeline } from "@/packages/brand/react/ReaderTimeline";
import { toast } from "@/packages/brand/react/Toaster";
import own from "./CallLists.module.css";

const KIND_WORDS: Record<PreviewNumber["kind"], string> = { mobile: "Mobile", landline: "Landline", other: "Other", unknown: "Phone" };
const resultWords = (result: string | null) => !result ? "Calling now" : result === "answered" ? "Answered" : endedText({ result, detail: null });
const firstChoice = (lead: PreviewLead) => (lead.numbers.find(n => n.active && n.admission?.verdict === "admitted") ?? lead.numbers.find(n => n.active))?.id ?? null;
const people = (n: number) => `${n} ${n === 1 ? "person" : "people"} left`;

async function call<T>(url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, { method: body === undefined ? "GET" : "POST", credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(8000),
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error("refused"), { status: response.status, code: (data as { code?: string }).code });
  return data as T;
}

/** The dial decides again whether a number may be called. */
export default function CallLists({ userId, admin }: { userId: string; admin: boolean }) {
  const lists = useSearchParams().get("list");
  return !admin ? <Work userId={userId} /> : <Managed userId={userId} open={lists} />;
}

function Managed({ userId, open }: { userId: string; open: string | null }) {
  const lists = useLists(), upload = useUpload(lists);
  return <>
    {open ? <ListView key={open} id={open} outboundOn={lists.resource.data?.outboundOn} onMatch={() => upload.start(open)} onChanged={() => { lists.resource.refresh(); lists.watch(); }}>
        <HowCalled listId={open} onChanged={() => lists.resource.refresh()} /></ListView>
      : <Work userId={userId} upload={upload.button} notice={<OutboundOff on={lists.resource.data?.outboundOn} />}
          table={next => <ListsTable lists={lists} onMatch={upload.start} next={next} />} />}
    {upload.dialog}
  </>;
}

function Work({ userId, upload, notice, table }: { userId: string; upload?: ReactNode; notice?: ReactNode; table?: (next: (id: string) => ReactNode) => ReactNode }) {
  const dial = useConsoleDial();
  const [data, setData] = useState<PreviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [noProvider, setNoProvider] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState<"next" | "call" | "skip" | null>(null);
  const [taking, setTaking] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const leadId = useRef<string | null>(null);

  const show = useCallback((next: PreviewResponse) => {
    setData(next); setError(null); setNoProvider(false);
    if (next.lead?.id !== leadId.current) { leadId.current = next.lead?.id ?? null; setChosen(next.lead ? firstChoice(next.lead) : null); }
  }, []);
  const read = useCallback(async () => {
    try { show(await call<PreviewResponse>("/api/agent/preview")); }
    catch (failure) {
      const { status = null, code } = failure as { status?: number; code?: string };
      if (code === "provider_unconfigured") { setNoProvider(true); return; }
      setError(code === "phone_system_reconnecting" ? "Reconnecting to the phone provider. Try again in a moment." : status === null ? "Could not load your call lists. Check your connection and try again."
        : status === 401 ? "You were signed out. Sign in again." : "Couldn’t load your call lists just now. Try again in a moment.");
    }
  }, [show]);
  useEffect(() => {
    void read();
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, [read, userId]);

  // Read again when the minute turns: a card opened at 19:58 must not still say "Can be called now" at 20:05.
  const minute = Math.floor(now / 60_000), shownMinute = useRef(minute);
  const holding = !!data?.lead;
  useEffect(() => {
    if (minute === shownMinute.current) return;
    shownMinute.current = minute;
    if (holding && !busy) void read();
  }, [minute, holding, busy, read]);
  const onCall = !!data?.lead?.onCall;
  useEffect(() => {
    if (!onCall) return;
    const timer = setInterval(() => void read(), 3000);
    return () => clearInterval(timer);
  }, [onCall, read]);

  async function next(listId: string | null) {
    if (busy) return;
    setBusy("next"); setTaking(listId ?? "any");
    try {
      const reply = await call<PreviewResponse>("/api/agent/preview", { listId });
      show(reply);
      if (!reply.lead) toast("Nobody left to call on that list", { description: "Everyone on it has been called or is being called. Choose another list." });
    } catch { toast("Nobody taken from the list", { tone: "danger", description: "Couldn’t reach the server. Check your connection and try again." }); }
    finally { setBusy(null); setTaking(null); }
  }
  async function skip(lead: PreviewLead) {
    if (busy) return;
    setBusy("skip");
    try {
      await call("/api/agent/preview/skip", { leadId: lead.id });
      toast(lead.calledThisHold ? `Finished with ${lead.name}` : `${lead.name} skipped`, lead.calledThisHold ? undefined : { description: "They go back to the end of the list." });
      show(await call<PreviewResponse>("/api/agent/preview", { listId: lead.listId }));
    } catch (failure) {
      const code = (failure as { code?: string }).code;
      toast(lead.calledThisHold ? `Still on ${lead.name}` : `${lead.name} not skipped`, { tone: "danger",
        description: code === "on_call" ? "Finish the call first." : code === "not_yours" ? "Someone else has this person now. Take the next one." : "Couldn’t reach the server. Try again." });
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
      toast(`${lead.name} not called`, { tone: "danger", description: f.code === "not_available" ? OFFLINE_REASON : leadRefusalText(f.code) ?? refusalText(f.code, f.detail) });
      void read();
    } finally { setBusy(null); }
  }

  const lead = data?.lead ?? null;
  const number = lead?.numbers.find(n => n.id === chosen) ?? null;
  const fromLine = number?.line !== undefined ? number.line : lead?.line ?? null;
  const zone = number ?? lead?.numbers[0] ?? null;
  const at = new Date(now);
  const lists = data?.lists ?? [];
  const left = lists.reduce((sum, l) => sum + l.remaining, 0);
  const callable = !!number?.active && number.admission?.verdict === "admitted" && !lead?.onCall;
  const description = `Work through a list one person at a time.${lists.length ? ` ${people(left)} on ${lists.length === 1 ? "your list" : `your ${lists.length} lists`}.` : ""}`;

  const nextButton = (l: PreviewResponse["lists"][number]) => <Button size="sm" disabled={!!busy || !!lead || l.remaining === 0} loading={taking === l.id}
    title={lead ? `Finish with ${lead.name} first: call, skip, or Next person.` : l.remaining === 0 ? "Everyone on this list has been called." : undefined}
    onClick={event => { event.stopPropagation(); void next(l.id); }}>Next person<span className="fx-sr-only"> from {l.name}</span></Button>;

  let body;
  if (noProvider && !data) body = <div className={own.stack}><EmptyState title="Call lists open once a phone provider is connected."
    hint={table ? "Each number is checked against the calling rules through the phone provider. Connect one in Settings → Phone provider, then come back."
      : "Each number is checked against the calling rules through the phone provider. A manager connects one in Settings → Phone provider."}
    action={table ? <Link className={buttonClass({ variant: "primary" })} href="/admin/provider">Open Settings &gt; Phone provider</Link>
      : <Button onClick={() => void read()}>Try again</Button>} />{table?.(() => null)}</div>;
  else if (error && !data) body = <div className={own.stack}><LoadFailed message={error} onRetry={() => void read()} />{table?.(() => null)}</div>;
  else if (!data) body = <div className={own.stack}><Skeleton height={56} /><Table caption="Your call lists"><THead><Tr><Th>List</Th><Th>People left</Th><Th><span className="fx-sr-only">Actions</span></Th></Tr></THead>
    <TBody><TableSkeleton rows={2} columns={3} label="Loading your call lists…" /></TBody></Table></div>;
  else if (!lists.length && !lead && !table) body = <EmptyState title={data.empty === "list_done" ? "Everyone on your lists has been called." : "No call lists to work through yet."}
    hint="A manager uploads them here. When one is ready for you, it shows here with how many people are left." />;
  else body = <div className={own.stack}>
    {error && <Alert tone="danger" live="assertive">{error}</Alert>}
    <AutoDial lead={lead} refresh={read} />
    {lead && <article className={`fx-card ${own.card}`} aria-label={`Calling ${lead.name}`} data-lead={lead.id}>
      <div className={own.head}>
        <div className={own.who}>
          <p className={own.meta}>{lead.listName} · row {lead.row}</p>
          <h2 className={own.name}>{lead.name}</h2>
          {(lead.company || lead.email || lead.reference) && <p className={own.about}>
            {lead.company && <span>{lead.company}</span>}{lead.email && <span>{lead.email}</span>}{lead.reference && <span className={own.ref}>Reference {lead.reference}</span>}</p>}
        </div>
        {zone && <div className={own.clock}>
          <b>{zonedParts(at, zone.zone).time}</b>
          <small>{zone.zoneSource === "line" ? `Your line’s time, ${zoneName(zone.zone, at)}: their country has several time zones` : `Their time, ${zoneName(zone.zone, at)}`}</small>
        </div>}
      </div>
      {!dial.ready && dial.reason && <p className={own.why}><Icon name="phone-outgoing" size={14} />{dial.reason}</p>}
      <div role="radiogroup" aria-label="Number to call" className={own.numberList}>
        {lead.numbers.map(n => {
          const verdict = verdictWords(n);
          return <label key={n.id} className={own.number} data-active={n.active || undefined} data-chosen={n.id === chosen || undefined} data-verdict={verdict.tone}>
            <input type="radio" name={`lead-number-${lead.id}`} value={n.id} checked={n.id === chosen} disabled={!n.active || !!busy} onChange={() => setChosen(n.id)} />
            <span className={own.numberText}>
              <span className={own.digits}>{n.display}</span>
              <span className={own.kind}>{[...new Set([n.label, KIND_WORDS[n.kind]].filter(Boolean))].join(" · ")}</span>
              <span className={own.verdict} data-tone={verdict.tone}><Icon name={verdict.tone === "ok" ? "circle-check" : "circle-slash"} size={14} />{verdict.text}</span>
            </span>
          </label>;
        })}
      </div>
      <div className={own.actions}>
        <Button variant="primary" type="button" disabled={!!busy || !dial.ready || !callable || !number} loading={busy === "call"}
          title={!dial.ready ? dial.reason ?? undefined : !callable ? "Choose a number that can be called now." : undefined}
          onClick={() => number && void dialLead(lead, number)} leading={<Icon name="phone-outgoing" />}>Call</Button>
        <Button type="button" disabled={!!busy || lead.onCall || lead.calledThisHold} loading={busy === "skip" && !lead.calledThisHold}
          title={lead.calledThisHold ? "You have called them: choose Next person." : "Put them back at the end of the list and take the next person."}
          onClick={() => void skip(lead)} leading={<SkipForward size={15} aria-hidden />}>Skip</Button>
        <Button type="button" disabled={!!busy || lead.onCall || !lead.calledThisHold} loading={busy === "skip" && lead.calledThisHold}
          title={lead.onCall ? "Finish the call first." : !lead.calledThisHold ? "Call them first, or Skip to come back to them later." : "Finish with them and take the next person."}
          onClick={() => void skip(lead)} leading={<Icon name="arrow-right" />}>Next person</Button>
        {fromLine && <span className={own.line}>Calling from {fromLine.label ? <><b>{fromLine.label}</b> {fromLine.number}</> : <b>{fromLine.number}</b>}</span>}
      </div>
      {lead.fields.length > 0 && <section aria-label="From the list"><h3 className={own.sub}>From the list</h3>
        <dl className={own.fields}>{lead.fields.map(f => <div key={f.label}><dt>{f.label}</dt><dd>{f.value}</dd></div>)}</dl></section>}
      <section aria-label="Earlier calls"><h3 className={own.sub}>Earlier calls</h3>
        {!lead.attempts.length ? <p className={own.none}>Nobody has called them from here yet.</p>
          : <ReaderTimeline order="descending" groupBy="day" aria-label="Earlier calls" events={lead.attempts.map(a => ({
            key: a.interactionId, at: a.at, icon: <Icon name="phone-outgoing" />, by: a.agentName ?? "Someone",
            title: `${resultWords(a.result)}${a.outcome ? ` · ${a.outcomeLabel || (OUTCOME_LABELS[a.outcome as Outcome] ?? a.outcome)}` : ""}`,
            children: a.display,
          }))} />}
      </section>
    </article>}
    {!lead && lists.length > 0 && <p className={own.prompt}>Choose a list to take its next person. They are yours until you call or skip them.</p>}
    {table ? table(id => lists.some(l => l.id === id) && nextButton(lists.find(l => l.id === id)!)) : lists.length > 0 && <Table caption="Your call lists" stack>
      <THead><Tr><Th>List</Th><Th numeric>People left</Th><Th><span className="fx-sr-only">Actions</span></Th></Tr></THead>
      <TBody>{lists.map(l => <Tr key={l.id} current={lead?.listId === l.id}>
        <Td><IdentCell title={l.name} sub={lead?.listId === l.id ? `You are on ${lead.name}` : undefined} /></Td>
        <Td numeric>{l.remaining}</Td>
        <Td end>{nextButton(l)}</Td>
      </Tr>)}</TBody>
    </Table>}
  </div>;

  return <Page title="Call lists" description={description} actions={upload}>{notice}{body}</Page>;
}
