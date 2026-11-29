"use client";
import { typedNumberHint } from "@/lib/outbound/rule-words";
import { useState } from "react";
import Link from "next/link";
import AdminPage from "../AdminPage";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { SectionHead, SettingsGroup, SettingsRow } from "@/packages/brand/react/Frame";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { Alert } from "@/packages/brand/react/Notice";
import { Chip } from "@/packages/brand/react/controls";
import { Checkbox } from "@/packages/brand/react/Choice";
import { Table, THead, TBody, Tr, Th, Td } from "@/packages/brand/react/Table";
import Linked from "../../components/Linked";
import { EmptyState, LoadFailed } from "../../components/States";
import { ApiError, Editor, errorMessage, Field, Loading, request, toastFailure, useResource } from "../ui";
import { toast } from "@/packages/brand/react/Toaster";
import { Led, Readout } from "../Instruments";
import { displayNumber, type Tone } from "../readiness";
import { FAILURE_WORDS, gatewayOffWords, modelWords, type FailureCode } from "@/lib/ai/words";
import { captureWords } from "@/lib/recording/capture-words";
import type { AiGatewayView, AiJobRow, AiPolicyPut, AiPolicyView, AiServiceView, NeverSendRow, RouteReach } from "@/lib/ai/api-types";
import styles from "../Admin.module.css";
import own from "./Ai.module.css";

/**
 * Settings → AI (plan 05 A1, with A5's backup coupling): whether calls are transcribed, redacted and summarised, which
 * are Cape's own switches. The models, Cape's limits and its spend are Foxden Admin's settings (product owner,
 * "everything is done in Admin"), so this page keeps no copy of them: one row links to Foxden Admin →
 * Usage, where they are set (a setting has one home). Then the jobs doing it and the numbers never sent.
 * No policy row means nothing about a call leaves the server; a new install set up with Admin connected starts with
 * one that is on (`lib/auth/automatic.ts`). Without Foxden Admin, AI is off (the
 * suite's one AI rule, `lib/ai/mode.ts`), and this page says so.
 */
const REFUSED: Record<string, string> = {
  backups_not_safe: "AI can’t be switched on: recordings aren’t backed up off this server, and the phone provider doesn’t keep its own copies. Back recordings up, or have the server keep the phone provider’s copies, then try again.",
  transcription_unavailable: "Transcription can’t be switched on yet.",
  not_retryable: "This job can’t be retried, it has already been picked up again. The list has been refreshed.",
  ai_off: "AI is off. Switch it on above before retrying a job.",
  redact_off_unconfirmed: "Confirm that card and ID numbers will be stored as heard before switching removal off.",
  summaries_unavailable: "Summaries can’t be switched on yet.",
  excluded: "Not retried: this call may no longer go to AI. The call now says why.",
};
/** The refusal in words, with the server's reason (what to set, and where) when it gave one. */
const refusal = (error: unknown) => {
  if (!(error instanceof ApiError) || !REFUSED[error.code]) return errorMessage(error);
  return typeof error.body.detail === "string" ? `${REFUSED[error.code]} ${error.body.detail}` : REFUSED[error.code];
};
const sentence = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);
const reachTone = (reach: RouteReach): Tone => reach.ok ? "on" : reach.blocking ? "danger" : "warn";
const language = (code: string) => { try { return new Intl.DisplayNames(["en"], { type: "language" }).of(code) ?? code; } catch { return code; } };
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const JOB_KINDS: Record<string, string> = { "ai.transcribe": "Transcribe", "ai.analyze": "Summarise", "ai.backfill": "Backfill" };
const STATUS: Record<AiJobRow["status"], { word: string; tone: Tone }> = {
  pending: { word: "Waiting", tone: "off" }, running: { word: "Running", tone: "on" }, done: { word: "Done", tone: "on" }, failed: { word: "Failed, will retry", tone: "warn" }, dead: { word: "Gave up", tone: "danger" },
};
/** Foxden Admin's Usage page, where Cape's models, limits and spend are set: a link wherever Cape shows one of them. */
const UsageLink = ({ gateway }: { gateway: AiGatewayView | null }) => gateway
  ? <a href={gateway.usageUrl} target="_blank" rel="noreferrer">Foxden Admin → Usage</a> : <>Foxden Admin → Usage</>;

/** Beside the switches: whether AI may be switched on (A5), and whether Foxden Admin, which does the work, can. */
function Gate({ view }: { view: AiPolicyView }) {
  const { gate, transcription } = view;
  const recorded = !!view.recording && (view.recording.inbound || view.recording.outbound);
  const connected = transcription.reach.problem !== "not_connected";
  const off = gatewayOffWords(transcription.reach);
  return <div className={own.gate} data-blocked={!gate.canEnable || !connected || undefined}>
    <p className={own.gateState}><Led tone={gate.canEnable && connected && !off ? "on" : "warn"} />{!connected ? "AI isn’t connected"
      : off ? off
      : gate.canEnable ? (view.policy.transcribe ? "AI can send calls" : "AI can be switched on")
      : view.policy.transcribe ? "AI is paused, nothing new is sent" : "AI can’t be switched on yet"}</p>
    {!connected && <p className={own.gateWhy}>{transcription.reach.detail}</p>}
    <ul className={own.checks} aria-label="Before AI can be switched on">
      {/* 0079: AI only ever has a recorded call to work on, said here, so "AI on" never implies calls that are not recorded. */}
      {view.recording && <li><Led tone={recorded ? "on" : "warn"} /><span className={own.checkText}><span>Calls recorded</span>
        <b>{view.recording.inbound && view.recording.outbound ? "Inbound and outbound" : view.recording.inbound ? "Inbound calls" : view.recording.outbound ? "Outbound calls" : "No"}</b>
        {!recorded && <small>{captureWords(view.recording).detail} Nothing is sent to AI until calls are recorded.</small>}</span></li>}
      <li><Led tone={gate.backups.tone} /><span className={own.checkText}><span>Recordings backed up</span><b>{gate.backups.word}</b>{gate.backups.why && <small>{gate.backups.why}</small>}</span></li>
      <li><Led tone={gate.providerDeletion === "off" ? "on" : "off"} /><span className={own.checkText}><span>The phone provider keeps its copies</span><b>{gate.providerDeletion === "off" ? "Yes" : "No, deleted after import"}</b></span></li>
      <li><Led tone={reachTone(transcription.reach)} /><span className={own.checkText}><span>Foxden Admin’s AI gateway</span>
        <b>{!connected ? "Not connected"
          : transcription.reach.ok ? "Connected" : "Connected, but not available"}</b>
        {connected && !transcription.reach.ok && <small><Linked text={transcription.reach.detail} /></small>}</span></li>
      {/* What the transcriber is told the call's language is (the policy's): all Cape transcribes, redacts and summarises today. */}
      <li><Led tone="off" /><span className={own.checkText}><span>Language</span><b>{view.policy.languages.map(language).join(", ")}</b>
        <small>Calls are transcribed and summarised in English; other languages aren’t supported yet.</small></span></li>
    </ul>
    {!gate.canEnable && gate.why && <p className={own.gateWhy}>{gate.why}</p>}
  </div>;
}

/**
 * With Foxden Admin connected, the models, Cape's limits and its spend are Admin's settings, so Cape draws no copy of
 * them (a setting has one home): one row says where they are set, with the link. What stays is what only
 * Cape can say. Why transcripts can't run is beside the switches (`Gate`); why summaries can't is under the row.
 */
function SetInAdmin({ view, gateway }: { view: AiPolicyView; gateway: AiGatewayView }) {
  const { reach } = view.summaries;
  return <section className={styles.stack} aria-label="Models, limits and spend">
    {/* The library's link row, not its SuiteManagedRow: that row's own link is under 24px tall on a phone. */}
    <SettingsGroup><SettingsRow href={gateway.usageUrl} target="_blank" rel="noreferrer" label="Models, limits and spend" hint="Set for the whole suite in Foxden Admin.">Through Foxden Admin’s gateway</SettingsRow></SettingsGroup>
    {!reach.ok && <p className={own.reachWhy} data-blocking={reach.blocking || undefined}>Summaries: <Linked text={reach.detail} /></p>}
  </section>;
}

/** Transcripts or summaries on a Cape with no Foxden Admin: no model, and what to set to connect Admin. */
function Service({ kind, service, on }: { kind: string; service: AiServiceView; on: boolean }) {
  return <li className={own.route}>
    <div className={own.routeHead}>
      <span className={own.routeKind}>{kind}</span>
      <h3>No model shown</h3>
      <Chip tone="quiet">Not connected</Chip>
      {!on && <Chip tone="quiet">{kind === "Summaries" ? "Summaries off" : "Transcription off"}</Chip>}
    </div>
    <p className={own.reachWhy} data-blocking={service.reach.blocking || undefined}><Linked text={service.reach.detail} /></p>
  </li>;
}

function Jobs({ gateway }: { gateway: AiGatewayView | null }) {
  const jobs = useResource<{ jobs: AiJobRow[] }>("/api/admin/ai/jobs");
  const [busy, setBusy] = useState<string | null>(null);
  async function retry(job: AiJobRow) {
    const kind = JOB_KINDS[job.kind] ?? job.kind;
    setBusy(job.id);
    try { await request(`/api/admin/ai/jobs/${encodeURIComponent(job.id)}/retry`, "POST"); toast(`${kind} job queued again`, { tone: "success" }); jobs.refresh(); }
    catch (failure) { toastFailure(`${kind} job wasn’t retried`, failure, refusal); if (failure instanceof ApiError && failure.code === "not_retryable") jobs.refresh(); }
    finally { setBusy(null); }
  }
  return <section className={styles.stack} aria-label="AI jobs">
    <SectionHead title="AI jobs" aside="Each call’s transcription, newest first. A job that fails is tried again on its own, up to its limit; one that gave up can be retried here." />
    {!jobs.data ? <Loading resource={jobs} shape="inline" /> : <>
      {!!jobs.error && <LoadFailed message={errorMessage(jobs.error)} onRetry={jobs.refresh} />}
      {!jobs.data.jobs.length ? <EmptyState headingLevel={3} title="No AI jobs yet" />
        : <Table stack caption="AI jobs" aria-busy={jobs.loading}><THead><Tr>{["Job", "Status", "Tries", "Why", "Call", "When"].map(label => <Th key={label}>{label}</Th>)}</Tr></THead><TBody>{jobs.data.jobs.map(job => {
          const status = STATUS[job.status] ?? { word: job.status, tone: "off" as Tone }, at = job.doneAt ?? job.createdAt;
          return <Tr key={job.id} data-status={job.status}>
            <Td><b>{JOB_KINDS[job.kind] ?? job.kind}</b></Td>
            <Td><span className={own.status}><span className={own.statusWord}><Led tone={status.tone} />{status.word}</span>
              {job.retryable && <button type="button" className="fx-btn fx-btn-sm" disabled={busy === job.id} onClick={() => void retry(job)}>{busy === job.id ? "Retrying…" : "Retry"}</button>}</span></Td>
            <Td><span className={styles.mono}>{job.attempts}/{job.maxAttempts}</span></Td>
            <Td>{!job.code ? <span className={styles.muted}>—</span> : FAILURE_WORDS[job.code as FailureCode] ? sentence(FAILURE_WORDS[job.code as FailureCode]) : <span className={styles.mono}>{job.code}</span>}
              {/* Admin's own refusals (a limit, Cape switched off, no key, no model routed) are fixed in Admin: the link to it. */}
              {job.code?.startsWith("gateway_") && <> · <UsageLink gateway={gateway} /></>}</Td>
            <Td>{job.interactionId ? <Link className={own.callLink} href={`/calls/${encodeURIComponent(job.interactionId)}`}>Open call</Link> : <span className={styles.muted}>—</span>}</Td>
            <Td><time dateTime={at}><span className={styles.mono}>{time(at)}</span> {day(at)}{job.status === "failed" ? ` · next try ${time(job.runAt)}` : ""}</time></Td>
          </Tr>;
        })}</TBody></Table>}
    </>}
  </section>;
}

type Draft = { e164: string; reason: string };
const blank: Draft = { e164: "", reason: "" };
function NeverSend() {
  const list = useResource<{ numbers: NeverSendRow[]; homeCountry?: string }>("/api/admin/ai/never-send");
  const confirm = useConfirm();
  async function remove(row: NeverSendRow) {
    const number = displayNumber(row.e164);
    if (!await confirm({ title: `Remove ${number} from the list?`, message: `Calls from or to ${number} may be transcribed and summarised again, whenever AI, the number and the queue send to AI.`, confirmLabel: `Confirm remove ${number}`, cancelLabel: "Keep", tone: "danger" })) return;
    try {
      await request(`/api/admin/ai/never-send/${encodeURIComponent(row.id)}`, "DELETE"); list.setData(current => current ? { ...current, numbers: current.numbers.filter(n => n.id !== row.id) } : current);
      toast(`${number} removed from the list`, { tone: "success" });
    } catch (failure) { toastFailure(`${number} wasn’t removed`, failure); }
  }
  return <section className={styles.stack} aria-label="Never send to AI">
    <Editor title="Never send to AI" submitLabel="Add number" savedLabel="Number added." description="Calls from or to these numbers are never transcribed, whatever else is switched on." initial={blank} save={async draft => {
      try {
        const result = await request<{ number: NeverSendRow }>("/api/admin/ai/never-send", "POST", { e164: draft.e164.trim(), ...(draft.reason.trim() ? { reason: draft.reason.trim() } : {}) });
        list.setData(current => current ? { ...current, numbers: [result.number, ...current.numbers] } : current);
        return blank;
      } catch (failure) {
        if (failure instanceof ApiError && failure.code === "already_listed") throw new ApiError(400, "invalid_request", [{ path: "e164", message: "This number is already on the list." }]);
        throw failure;
      }
    }}>{(draft, set) => <div className={own.addGrid}>
      <Field name="e164" label="Phone number" hint={typedNumberHint(list.data?.homeCountry ?? "ZA")}>{props => <input {...props} className="fx-input" required type="tel" inputMode="tel" autoComplete="off" maxLength={40} value={draft.e164} onChange={e => set({ ...draft, e164: e.target.value })} />}</Field>
      <Field name="reason" label="Why (optional)" hint="For whoever reads the list later.">{props => <input {...props} className="fx-input" maxLength={200} autoComplete="off" value={draft.reason} onChange={e => set({ ...draft, reason: e.target.value })} />}</Field>
    </div>}</Editor>
    {!list.data ? <Loading resource={list} shape="inline" /> : <>
      {!list.data.numbers.length ? <EmptyState headingLevel={3} title="No numbers on the list." />
        : <ul className={own.numbers} aria-label="Numbers never sent to AI">{list.data.numbers.map(row => <li key={row.id} className={own.number}>
          <div className={own.who}><span className={own.e164}>{displayNumber(row.e164)}</span>
            <span className={own.meta}>{row.addedBy} · {day(row.createdAt)}</span>{row.reason && <span className={own.reason}>“{row.reason}”</span>}</div>
          <button type="button" className="fx-btn fx-btn-sm" onClick={() => void remove(row)}>Remove {displayNumber(row.e164)}</button>
        </li>)}</ul>}
    </>}
  </section>;
}

/** The policy form's draft: Cape's switches, and the words to expect as one line of text. */
type PolicyDraft = Omit<AiPolicyPut, "vocabulary"> & { words: string };

export default function Ai() {
  const resource = useResource<AiPolicyView>("/api/admin/ai-policy");
  const view = resource.data, on = !!view?.policy.transcribe;
  const limits = view?.gateway?.limits;
  const head = { title: "AI", description: "Calls are transcribed after they end, the caller and the agent each from their own channel, through Foxden Admin. While this is on, each recorded call’s audio goes to Foxden Admin and on to the model chosen there, and the transcript and summary come back here. While it is off, nothing about a call leaves this server.",
    scope: view && (limits ? <Readout value={limits.dailyCalls} unit={`/${limits.dailyCallLimit}`} label={on && view.transcription.reach.ok ? "AI on" : "AI off"} detail="Requests to Foxden Admin, last 24 hours" />
      : <Readout value={on ? "On" : "Off"} label="AI" detail={view.gateway ? "Foxden Admin didn’t answer" : "Foxden Admin isn’t connected"} />) };
  if (!view) return <AdminPage {...head}><Loading resource={resource} /></AdminPage>;
  // The words to expect are edited as typed (one line, commas between) and sent split on commas; the server trims, drops
  // repeats and caps them, and the saved list comes back as the new baseline.
  const draftOf = (v: AiPolicyView): PolicyDraft => ({ transcribe: v.policy.transcribe, redact: v.policy.redact, summarise: v.policy.summarise,
    words: v.policy.vocabulary.join(", ") });
  const { transcription, summaries } = view;
  // The server is the authority; this only says, before a save, that On would be refused.
  const locked = !view.policy.transcribe && (!view.gate.canEnable || transcription.reach.blocking);
  const summaryLocked = !view.policy.summarise && summaries.reach.blocking;
  return <AdminPage {...head}>
    <Editor title="AI policy" description="On from the first day where Foxden Admin was connected when Cape was set up, and off until you switch it on anywhere else. A call is sent only while this is on and its number and queue send to AI too: each has its own switch in Numbers and Queue." initial={draftOf(view)}
      aside={() => <Gate view={view} />}
      save={async draft => {
        try {
          const next = await request<AiPolicyView>("/api/admin/ai-policy", "PUT", { transcribe: draft.transcribe, redact: draft.redact, summarise: draft.summarise,
            vocabulary: draft.words.split(","), ...(draft.confirmRedactOff ? { confirmRedactOff: true } : {}) } satisfies AiPolicyPut);
          resource.setData(next); return draftOf(next);
        } catch (failure) { if (failure instanceof ApiError && REFUSED[failure.code]) failure.message = refusal(failure); throw failure; }
      }}>{(draft, set) => <>
      <Field name="transcribe" label="Transcribe calls" width="short" hint={locked ? (!view.gate.canEnable ? "Can’t be switched on yet, see “Recordings backed up”." : "Can’t be switched on yet, see “Foxden Admin’s AI gateway”.") : undefined}>{props => <select {...props} className="fx-select" value={String(draft.transcribe)} onChange={e => set({ ...draft, transcribe: e.target.value === "true" })}><option value="true" disabled={locked}>{transcription.reach.ok ? "On" : "On, paused"}</option><option value="false">Off</option></select>}</Field>
      <Field name="redact" label="Remove ID and card numbers" width="short" hint="Any run of 9 or more digits, read as digits or words, is taken out before a transcript is saved, phone numbers too.">{props => <select {...props} className="fx-select" value={String(draft.redact)} onChange={e => set({ ...draft, redact: e.target.value === "true", confirmRedactOff: false })}><option value="true">On</option><option value="false">Off</option></select>}</Field>
      {/* Review 7b: switching removal off is said plainly and confirmed, the server refuses it otherwise. */}
      {!draft.redact && view.policy.redact && <Alert tone="danger" live="off"><Checkbox label="Store card and ID numbers in transcripts as they were heard" checked={draft.confirmRedactOff === true} onChange={e => set({ ...draft, confirmRedactOff: e.target.checked })} /></Alert>}
      {/* Stage 7c (plan 05 A2): a short summary and a suggested outcome per call, a hint beside the wrap-up's keys, never chosen for the agent. */}
      <Field name="summarise" label="Summarise calls" width="short" hint={summaryLocked ? "Can’t be switched on yet, see why under Summaries below."
        : `A 3–5 line summary and a suggested outcome, shown to the agent at wrap-up as a hint, never chosen for them. Written by ${summaries.model ? `${modelWords(summaries.model)}, the model` : "the model"} Foxden Admin routes Cape’s summaries to.`}>{props => <select {...props} className="fx-select"
        value={String(!!draft.summarise)} onChange={e => set({ ...draft, summarise: e.target.value === "true" })}><option value="true" disabled={summaryLocked}>{summaries.reach.ok ? "On" : "On, paused"}</option><option value="false">Off</option></select>}</Field>
      {/* 0084: names the transcriber is told to expect, sent with each call so they are spelled as written. Kept as typed
          (split on commas only) while editing; the server trims, drops repeats and caps it, and the saved list comes back. */}
      <Field name="vocabulary" label="Words to expect" hint="Names and words your calls often contain, your company, your products, your clients, separated by commas. Foxden Admin passes them to the transcriber so they are spelled as written (“Cape AI”, not “KPI”). Up to 40, each up to 40 characters.">{props =>
        <input {...props} className="fx-input" type="text" placeholder="Codefox, Cape AI, client names" value={draft.words}
          onChange={e => set({ ...draft, words: e.target.value })} />}</Field>
    </>}</Editor>
    {/* Connected, the models, limits and spend are Admin's, and one row leads to them. Alone, AI is off: the two sections say so. */}
    {view.gateway ? <SetInAdmin view={view} gateway={view.gateway} /> : <>
    <SettingsSection aria-label="Models" title="Models" description={<>What Foxden Admin makes transcripts and summaries with. Admin chooses them, change them in <UsageLink gateway={view.gateway} />, and call audio and text go nowhere else: if Admin can’t do the work, the call fails visibly and says why. While Admin isn’t connected, AI is off.</>}>
      <ul className={own.routes}>
        <Service kind="Transcripts" service={transcription} on={view.policy.transcribe} />
        <Service kind="Summaries" service={summaries} on={view.policy.summarise} />
      </ul>
    </SettingsSection>
    <SettingsSection aria-label="Foxden Admin AI gateway" title="Foxden Admin AI gateway" description={transcription.reach.detail} />
    </>}
    <Jobs gateway={view.gateway} />
    <NeverSend />
  </AdminPage>;
}
