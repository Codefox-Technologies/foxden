"use client";
import { typedNumberHint } from "@/lib/outbound/rule-words";
import { useState } from "react";
import { SettingsGroup, SettingsRow } from "@/packages/brand/react/Frame";
import { Button } from "@/packages/brand/react/controls";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { Alert } from "@/packages/brand/react/Notice";
import { Checkbox, Switch } from "@/packages/brand/react/Choice";
import { RowActions } from "@/packages/brand/react/RowActions";
import { Table, THead, TBody, Tr, Th, Td, TableEmpty } from "@/packages/brand/react/Table";
import Linked from "../../components/Linked";
import { ApiError, Editor, EditorDialog, errorMessage, Field, Loading, request, toastFailure, useResource } from "../ui";
import { toast } from "@/packages/brand/react/Toaster";
import { Led } from "../Instruments";
import { displayNumber, type Tone } from "../readiness";
import { FAILURE_WORDS, gatewayOffWords, modelWords, type FailureCode } from "@/lib/ai/words";
import { captureWords } from "@/lib/recording/capture-words";
import type { AiGatewayView, AiJobRow, AiPolicyPut, AiPolicyView, NeverSendRow, RouteReach } from "@/lib/ai/api-types";
import styles from "../Admin.module.css";
import { PHONE } from "../InAdmin";
import own from "./Ai.module.css";

/** No policy row means nothing about a call leaves the server. */
const REFUSED: Record<string, string> = {
  backups_not_safe: "AI can’t be switched on: recordings aren’t backed up off this server, and the phone provider doesn’t keep its own copies. Back recordings up, or have the server keep the phone provider’s copies, then try again.",
  transcription_unavailable: "Transcription can’t be switched on yet.",
  not_retryable: "This is already being worked on again. The list has been refreshed.",
  ai_off: "AI is off. Switch it on above, then retry.",
  redact_off_unconfirmed: "Tick the box to confirm card and ID numbers will be kept in transcripts, then save again.",
  summaries_unavailable: "Summaries can’t be switched on yet.",
  excluded: "Not retried: this call may no longer go to AI. The call now says why.",
};
const refusal = (error: unknown) => {
  if (!(error instanceof ApiError) || !REFUSED[error.code]) return errorMessage(error);
  return typeof error.body.detail === "string" ? `${REFUSED[error.code]} ${error.body.detail}` : REFUSED[error.code];
};
const sentence = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);
const reachTone = (reach: RouteReach): Tone => reach.ok ? "on" : reach.blocking ? "danger" : "warn";
const language = (code: string) => { try { return new Intl.DisplayNames(["en"], { type: "language" }).of(code) ?? code; } catch { return code; } };
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const UsageLink = ({ gateway }: { gateway: AiGatewayView | null }) => gateway
  ? <a href={gateway.usageUrl} target="_blank" rel="noreferrer">Foxden Admin › Usage</a> : <>Foxden Admin › Usage</>;

function Gate({ view }: { view: AiPolicyView }) {
  const { gate, transcription } = view;
  const recorded = !!view.recording && (view.recording.inbound || view.recording.outbound);
  const connected = transcription.reach.problem !== "not_connected";
  const off = gatewayOffWords(transcription.reach);
  return <div className={own.gate} data-blocked={!gate.canEnable || !connected || undefined}>
    <p className={own.gateState}><Led tone={gate.canEnable && connected && !off ? "on" : "warn"} />{!connected ? "AI isn’t connected"
      : off ? off
      : gate.canEnable ? (view.policy.transcribe ? "AI is working" : "AI can be switched on")
      : view.policy.transcribe ? "AI is paused: nothing new is sent" : "AI can’t be switched on yet"}</p>
    <ul className={own.checks} aria-label="What AI needs">
      {view.recording && <li><Led tone={recorded ? "on" : "warn"} /><span className={own.checkText}><span>Calls are recorded</span>
        <b>{view.recording.inbound && view.recording.outbound ? "Calls in and out" : view.recording.inbound ? "Calls in" : view.recording.outbound ? "Calls out" : "No"}</b>
        {!recorded && <small>{captureWords(view.recording).detail} Nothing is sent to AI until calls are recorded.</small>}</span></li>}
      <li><Led tone={gate.backups.tone} /><span className={own.checkText}><span>Recordings are backed up</span><b>{gate.backups.word}</b>{gate.backups.why && <small>{gate.backups.why}</small>}</span></li>
      <li><Led tone={gate.providerDeletion === "off" ? "on" : "off"} /><span className={own.checkText}><span>The phone provider keeps its own copies</span><b>{gate.providerDeletion === "off" ? "Yes" : `No, deleted once ${PHONE} has them`}</b></span></li>
      <li><Led tone={reachTone(transcription.reach)} /><span className={own.checkText}><span>Foxden Admin, which does the AI work</span>
        <b>{!connected ? "Not connected" : transcription.reach.ok ? "Connected" : "Connected, but not available"}</b>
        {!transcription.reach.ok && <small><Linked text={transcription.reach.detail} /></small>}</span></li>
      <li><Led tone="off" /><span className={own.checkText}><span>Language</span><b>{view.policy.languages.map(language).join(", ")}</b>
        <small>Calls are transcribed and summarised in English; other languages aren’t supported yet.</small></span></li>
    </ul>
    {!gate.canEnable && gate.why && <p className={own.gateWhy}>{gate.why}</p>}
  </div>;
}

function GaveUp({ gateway }: { gateway: AiGatewayView | null }) {
  const jobs = useResource<{ jobs: AiJobRow[] }>("/api/admin/ai/jobs");
  const [busy, setBusy] = useState(false);
  const failed = jobs.data?.jobs.filter(job => job.retryable) ?? [], code = failed[0]?.code;
  if (!failed.length) return null;
  async function retry() {
    setBusy(true);
    try { for (const job of failed) await request(`/api/admin/ai/jobs/${encodeURIComponent(job.id)}/retry`, "POST"); toast("Trying again", { tone: "success" }); }
    catch (failure) { toastFailure("Not tried again", failure, refusal); }
    finally { setBusy(false); jobs.refresh(); }
  }
  return <Alert tone="warning" live="off" title={failed.length === 1 ? "One transcript or summary couldn’t be made" : `${failed.length} transcripts or summaries couldn’t be made`}
    action={<Button size="sm" loading={busy} onClick={() => void retry()}>Try again</Button>}>
    {code && (FAILURE_WORDS[code as FailureCode] ? `${sentence(FAILURE_WORDS[code as FailureCode])}.` : code)}
    {code?.startsWith("gateway_") && <> <UsageLink gateway={gateway} /></>}</Alert>;
}

type Draft = { e164: string; reason: string };
const blank: Draft = { e164: "", reason: "" };
function NeverSend() {
  const list = useResource<{ numbers: NeverSendRow[]; homeCountry?: string }>("/api/admin/ai/never-send");
  const [adding, setAdding] = useState(false);
  async function remove(row: NeverSendRow) {
    const number = displayNumber(row.e164);
    try {
      await request(`/api/admin/ai/never-send/${encodeURIComponent(row.id)}`, "DELETE"); list.setData(current => current ? { ...current, numbers: current.numbers.filter(n => n.id !== row.id) } : current);
      toast(`${number} removed from the list`, { tone: "success" });
    } catch (failure) { toastFailure(`${number} wasn’t removed`, failure); }
  }
  return <SettingsSection title="Numbers never sent to AI" description="Calls from or to these numbers are never transcribed or summarised, whatever else is switched on."
    actions={<button type="button" className="fx-btn fx-btn-sm" onClick={() => setAdding(true)}>Add a number</button>}>
    {!list.data ? <Loading resource={list} shape="inline" /> : <Table embedded stack caption="Numbers never sent to AI">
      <THead><Tr><Th>Number</Th><Th>Why</Th><Th>Added</Th><Th><span className="fx-sr-only">Actions</span></Th></Tr></THead>
      <TBody>{!list.data.numbers.length ? <TableEmpty columns={4} bare headingLevel={3} title="No numbers on the list." hint="Add a number whose calls must never leave this server, such as a doctor’s or a lawyer’s." />
        : list.data.numbers.map(row => <Tr key={row.id}>
        <Td><span className={own.e164}>{displayNumber(row.e164)}</span></Td>
        <Td>{row.reason || <span className={styles.muted}>No reason given</span>}</Td>
        <Td>{row.addedBy} · {day(row.createdAt)}</Td>
        <Td align="end"><RowActions label={`Actions for ${displayNumber(row.e164)}`} actions={[{ label: "Remove", tone: "danger", run: () => remove(row),
          confirm: { title: `Remove ${displayNumber(row.e164)} from the list?`, message: `Calls from or to ${displayNumber(row.e164)} may be transcribed and summarised again, whenever AI is on and the number sends to it.`, confirmLabel: "Remove", tone: "danger" } }]} /></Td>
      </Tr>)}</TBody></Table>}
    <EditorDialog open={adding} onClose={() => setAdding(false)} title="Never send a number to AI" description="Calls from or to it are never transcribed or summarised."
      submitLabel="Add number" savedLabel="Number added." initial={blank} save={async draft => {
        try {
          const result = await request<{ number: NeverSendRow }>("/api/admin/ai/never-send", "POST", { e164: draft.e164.trim(), ...(draft.reason.trim() ? { reason: draft.reason.trim() } : {}) });
          list.setData(current => current ? { ...current, numbers: [result.number, ...current.numbers] } : current);
          return draft;
        } catch (failure) {
          if (failure instanceof ApiError && failure.code === "already_listed") throw new ApiError(400, "invalid_request", [{ path: "e164", message: "This number is already on the list." }]);
          throw failure;
        }
      }}>{(draft, set) => <>
      <Field name="e164" label="Phone number" hint={typedNumberHint(list.data?.homeCountry ?? "ZA")}>{props => <input {...props} className="fx-input" required type="tel" inputMode="tel" autoComplete="off" maxLength={40} value={draft.e164} onChange={e => set({ ...draft, e164: e.target.value })} />}</Field>
      <Field name="reason" label="Why (optional)" hint="For whoever reads the list later.">{props => <input {...props} className="fx-input" maxLength={200} autoComplete="off" value={draft.reason} onChange={e => set({ ...draft, reason: e.target.value })} />}</Field>
    </>}</EditorDialog>
  </SettingsSection>;
}

function QueueOff() {
  const queue = useResource<{ queue: { aiEnabled?: boolean } }>("/api/admin/queue");
  if (queue.data?.queue.aiEnabled !== false) return null;
  return <Alert tone="warning" live="off" title="Calls that wait in the queue are kept from AI" action={<Button size="sm" onClick={() => void request("/api/admin/queue", "PATCH", { aiEnabled: true })
    .then(queue.refresh, failure => toastFailure("Not changed", failure))}>Send them too</Button>}>Someone switched this off for the queue, so those calls get no transcript or summary.</Alert>;
}

type PolicyDraft = Omit<AiPolicyPut, "vocabulary"> & { words: string };

export default function Ai() {
  const resource = useResource<AiPolicyView>("/api/admin/ai-policy");
  const view = resource.data;
  if (!view) return <Loading resource={resource} />;
  // The words to expect are edited as typed (one line, commas between) and sent split on commas; the server trims, drops
  // repeats and caps them, and the saved list comes back as the new baseline.
  const draftOf = (v: AiPolicyView): PolicyDraft => ({ transcribe: v.policy.transcribe, redact: v.policy.redact, summarise: v.policy.summarise,
    words: v.policy.vocabulary.join(", ") });
  const { transcription, summaries } = view;
  // The server is the authority; this only says, before a save, that On would be refused.
  const locked = !view.policy.transcribe && (!view.gate.canEnable || transcription.reach.blocking);
  const summaryLocked = !view.policy.summarise && summaries.reach.blocking;
  return <>
    <GaveUp gateway={view.gateway} />
    <QueueOff />
    <Editor title="Transcripts and summaries" description="Each call’s audio goes to Foxden Admin and the model chosen there, and the transcript comes back here. A call goes only while this is on and its number sends to AI too: each number has its own switch under Numbers." initial={draftOf(view)}
      aside={() => <Gate view={view} />}
      save={async draft => {
        try {
          const next = await request<AiPolicyView>("/api/admin/ai-policy", "PUT", { transcribe: draft.transcribe, redact: draft.redact, summarise: draft.summarise,
            vocabulary: draft.words.split(","), ...(draft.confirmRedactOff ? { confirmRedactOff: true } : {}) } satisfies AiPolicyPut);
          resource.setData(next); return draftOf(next);
        } catch (failure) { if (failure instanceof ApiError && REFUSED[failure.code]) failure.message = refusal(failure); throw failure; }
      }}>{(draft, set) => <>
      <Switch label="Write a transcript of each call" checked={draft.transcribe} disabled={locked && !draft.transcribe}
        description={locked ? (!view.gate.canEnable ? "Can’t be switched on yet: see “Recordings are backed up”." : "Can’t be switched on yet: see “Foxden Admin”.")
          : draft.transcribe && !transcription.reach.ok ? "On, but paused until Foxden Admin is available." : undefined}
        onChange={e => set({ ...draft, transcribe: e.target.checked })} />
      <Switch label="Take card and ID numbers out of transcripts" checked={draft.redact} onChange={e => set({ ...draft, redact: e.target.checked, confirmRedactOff: false })}
        description="Any run of 9 or more digits, said as digits or words, is removed before a transcript is saved. Phone numbers too." />
      {!draft.redact && view.policy.redact && <Alert tone="danger" live="off"><Checkbox label="Keep card and ID numbers in transcripts as they were said" checked={draft.confirmRedactOff === true} onChange={e => set({ ...draft, confirmRedactOff: e.target.checked })} /></Alert>}
      <Switch label="Summarise each call" checked={!!draft.summarise} disabled={summaryLocked && !draft.summarise} onChange={e => set({ ...draft, summarise: e.target.checked })}
        description={summaryLocked ? "Can’t be switched on yet: see what AI needs, beside this."
          : `A 3 to 5 line summary and a suggested outcome, shown in the after-the-call form as a hint. The agent always chooses the outcome. Written by ${summaries.model ? modelWords(summaries.model) : "the model Foxden Admin chooses"}.`} />
      <Field name="vocabulary" label="Words to expect" hint="Names your calls often contain (your company, products, clients), separated by commas, so they are spelled as written: “Cape AI”, not “KPI”. Up to 40 words.">{props =>
        <input {...props} className="fx-input" type="text" placeholder="Codefox, Cape AI, client names" value={draft.words}
          onChange={e => set({ ...draft, words: e.target.value })} />}</Field>
    </>}</Editor>
    {view.gateway && <SettingsSection title="Models, limits and spend" description="Chosen for the whole suite in Foxden Admin. Call audio and text go nowhere else.">
      <SettingsGroup><SettingsRow href={view.gateway.usageUrl} target="_blank" rel="noreferrer" label="Change in Foxden Admin" hint="Foxden Admin › Usage">Open</SettingsRow></SettingsGroup>
      {!summaries.reach.ok && <p className={own.reachWhy} data-blocking={summaries.reach.blocking || undefined}>Summaries: <Linked text={summaries.reach.detail} /></p>}
    </SettingsSection>}
    <NeverSend />
  </>;
}
