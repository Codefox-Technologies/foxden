"use client";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { DIAL_MODES, type DialMode } from "@/lib/campaigns/power";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { Megaphone, Plus, TriangleAlert } from "lucide-react";
import AdminPage from "../AdminPage";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Chip } from "@/packages/brand/react/controls";
import { Table, THead, TBody, Tr, Th } from "@/packages/brand/react/Table";
import { EmptyState } from "../../components/States";
import { ApiError, Field, FieldErrorsProvider, issueFields, Loading, request, toastFailure, useDirty, useResource } from "../ui";
import { toast } from "@/packages/brand/react/Toaster";
import { refusalWords } from "./refusal";
import { Readout } from "../Instruments";
import OutboundOff from "../OutboundOff";
import { PURPOSE_WORDS } from "@/lib/outbound/rule-words";
import { LEAD_CLOSE_WORDS, LEAD_HELD_WORDS, WINDOW_PROFILE_WORDS, type CampaignCaps, type CampaignDetail,
  type CampaignLeadRow, type CampaignLeadsPage, type CampaignLeadState, type CampaignPatch, type CampaignPost, type CampaignPurpose, type CampaignsResponse,
  type CampaignState, type CampaignSummary, type NumberKind, type OutcomeSetDetail, type RetryRule, type WindowProfile } from "@/lib/campaigns/types";
import { delaysText, delayWords, parseDelays } from "./delays";
import styles from "../Admin.module.css";
import own from "./Campaigns.module.css";
import { formatDateTime } from "@codefox/shared/format/index.ts";

const API = "/api/admin/campaigns";
const PURPOSES: CampaignPurpose[] = ["reply", "service", "sales"];
const PROFILES: WindowProfile[] = ["line-hours", "za-cpa"];
const KINDS: NumberKind[] = ["mobile", "landline", "other", "unknown"];
const KIND_WORDS: Record<NumberKind, string> = { mobile: "Mobile", landline: "Landline", other: "Other", unknown: "Not known" };
const STATE_WORDS: Record<CampaignState, string> = { draft: "Draft, not calling", active: "Running", paused: "Paused", archived: "Archived" };
const count = (n: number) => new Intl.NumberFormat("en-GB").format(n);
const when = (iso: string) => formatDateTime(iso, { zone: true });
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

function Refusal({ error }: { error: unknown }) {
  if (!error) return null;
  return <p className={own.notice} role="alert"><TriangleAlert size={16} aria-hidden />{refusalWords(error)}</p>;
}

/**
 * Plan 03 P7 (stage 8b-2): Settings → Campaigns. A campaign holds lists of one client and one kind of call and says how they are
 * called: the caller ID, the hours, how long a call rings, the outcomes agents choose at wrap-up, when a lead is tried again,
 * and how often any person is called, and how its leads are dialled (plan 07 P3): preview — an agent sees each lead and
 * presses Call — or power — Cape dials her next lead a few seconds after each call. Every call is still checked by the
 * lawful-call admission when it is dialled. Every refusal the API gives is said in
 * words next to the control that caused it.
 */
export default function Campaigns() {
  const resource = useResource<CampaignsResponse & { outboundOn?: boolean }>(API);
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const data = resource.data;
  const off = data?.outboundOn === false;
  const running = data?.campaigns.filter(c => c.state === "active") ?? [];
  const header = (body?: ReactNode) => <AdminPage title="Campaigns" description="Who to call from your lists, and how: the caller ID, the hours, how long a call rings, the outcomes, retries and call limits."
    scope={data && <Readout value={running.length} label={running.length === 1 ? "campaign running" : "campaigns running"}
      detail={off ? "Outbound calling is off on this server" : `${count(running.reduce((sum, c) => sum + c.leads.new + c.leads.due, 0))} leads ready to call`} />}>{body}</AdminPage>;
  if (!data) return header(<Loading resource={resource} />);
  const replace = (c: CampaignDetail) => resource.setData(d => d ? { ...d, campaigns: d.campaigns.some(x => x.id === c.id) ? d.campaigns.map(x => x.id === c.id ? c : x) : [c, ...d.campaigns] } : d);
  return header(<>
    <OutboundOff on={data.outboundOn} />
    <SectionHead id="campaigns-title" title="Campaigns" count={data.campaigns.length}
      actions={!creating && <button type="button" className="fx-btn fx-btn-primary" onClick={() => { setCreating(true); setSelected(null); }}><Plus size={15} aria-hidden />New campaign</button>} />
    {creating && <NewCampaign catalog={data} onCancel={() => setCreating(false)} onCreated={c => { replace(c); setCreating(false); setSelected(c.id); resource.refresh(); }} />}
    {!data.campaigns.length ? !creating && <EmptyState headingLevel={3} title="No campaigns yet." hint="Make one, then add the lists it calls." />
      : <ul className={own.rows} aria-labelledby="campaigns-title">{data.campaigns.map(c => <CampaignRow key={c.id} c={c} open={c.id === selected}
        onOpen={() => { setSelected(c.id === selected ? null : c.id); setCreating(false); }} />)}</ul>}
    {selected && data.campaigns.some(c => c.id === selected) && <CampaignPanel key={selected} id={selected} catalog={data} onChanged={c => { replace(c); resource.refresh(); }} />}
  </>);
}

function leadsLine(c: CampaignSummary) {
  const l = c.leads;
  return <><b>{count(l.new + l.due)}</b> to call · <b>{count(l.resting)}</b> resting · <b>{count(l.blocked)}</b> held · <b>{count(l.done)}</b> closed</>;
}
function CampaignRow({ c, open, onOpen }: { c: CampaignSummary; open: boolean; onOpen: () => void }) {
  return <li className={own.row} data-state={c.state} data-selected={open || undefined}>
    <button type="button" className={own.rowOpen} aria-expanded={open} onClick={onOpen}>
      <span className={own.rowName}><Megaphone size={16} aria-hidden />{c.name}</span>
      <span className={own.rowSub}>{c.clientName} · {PURPOSE_WORDS[c.purpose]}</span>
    </button>
    <span className={own.state} data-state={c.state}>{STATE_WORDS[c.state]}</span>
    <span className={own.counts}>{leadsLine(c)}<span className={`${own.rowSub} ${own.today}`} data-today>Today <b>{count(c.today.dials)}</b> dials
      · <b>{count(c.today.connects)}</b> connects · <b>{count(c.today.contacts)}</b> contacts</span></span>
    <span className={own.rowSub}>{c.lists === 1 ? "1 list" : `${c.lists} lists`}</span>
  </li>;
}

function NewCampaign({ catalog, onCreated, onCancel }: { catalog: CampaignsResponse; onCreated: (c: CampaignDetail) => void; onCancel: () => void }) {
  const [name, setName] = useState("");
  const [clientId, setClientId] = useState(catalog.clients.length === 1 ? catalog.clients[0].id : "");
  const [purpose, setPurpose] = useState<CampaignPurpose | "">("");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || !clientId || !purpose || busy) return;
    setBusy(true); setError(null);
    try {
      const body: CampaignPost = { name: name.trim(), clientId, purpose };
      const created = (await request<{ campaign: CampaignDetail }>(API, "POST", body)).campaign;
      toast(`Campaign “${created.name}” created`, { tone: "success", description: "A draft: it calls nobody until you run it." });
      onCreated(created);
    } catch (failure) { setError(failure); } finally { setBusy(false); }
  }
  const client = catalog.clients.find(c => c.id === clientId);
  return <form aria-label="New campaign" onSubmit={event => void submit(event)}><SettingsSection title="New campaign" description={<>It starts as a draft with the defaults, a {catalog.defaults.ringSeconds} s ring, the built-in outcomes and retry rules, and at most {catalog.defaults.caps.lifetime} calls to a lead, {catalog.defaults.caps.daily} a day, and calls nobody until you run it.</>}>
    <FieldErrorsProvider value={error instanceof ApiError ? issueFields(error.issues) : {}}>
      <fieldset className={styles.fields} disabled={busy}>
        <Field name="name" label="Name" width="medium">{props => <input {...props} className="fx-input" maxLength={80} autoComplete="off" value={name} onChange={e => setName(e.target.value)} />}</Field>
        {catalog.clients.length > 1 ? <Field name="clientId" label="Client" width="medium">{props => <select {...props} className="fx-select" value={clientId} onChange={e => setClientId(e.target.value)}>
          <option value="" disabled>Choose a client</option>{catalog.clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}</Field>
          : <p className={own.fixed}><span>Client</span><b>{client?.name ?? "No client yet"}</b></p>}
        <fieldset className={own.choices}><legend>Kind of call</legend>
          {PURPOSES.map(p => <label key={p} className={own.choice}><input type="radio" name="new-purpose" checked={purpose === p} onChange={() => setPurpose(p)} />
            <span><b>{PURPOSE_WORDS[p]}</b><small>{p === "sales" ? "Always in the South African marketing hours when it calls South African numbers." : "Its lists must be this kind of call too."}</small></span></label>)}
        </fieldset>
      </fieldset>
    </FieldErrorsProvider>
    <Refusal error={error instanceof ApiError && error.status === 400 ? null : error} />
    <div className={styles.actions}>
      <button className="fx-btn fx-btn-primary" disabled={busy || !name.trim() || !clientId || !purpose}>{busy ? "Creating…" : "Create the draft"}</button>
      <button type="button" className="fx-btn" onClick={onCancel} disabled={busy}>Cancel</button>
      <span className={styles.saveState}>{!name.trim() ? "Give it a name." : !clientId ? "Choose the client." : !purpose ? "Choose the kind of call." : ""}</span>
    </div>
  </SettingsSection></form>;
}

/** The chosen campaign: its state and the keys that change it, its settings, its lists and its leads. */
function CampaignPanel({ id, catalog, onChanged }: { id: string; catalog: CampaignsResponse; onChanged: (c: CampaignDetail) => void }) {
  const resource = useResource<{ campaign: CampaignDetail }>(`${API}/${encodeURIComponent(id)}`);
  const c = resource.data?.campaign;
  if (!c) return <section aria-label="The campaign"><Loading resource={resource} /></section>;
  const replace = (next: CampaignDetail) => { resource.setData({ campaign: next }); onChanged(next); };
  return <section className={own.panel} aria-labelledby="campaign-title">
    <StateBar c={c} onMoved={replace} />
    <Settings c={c} catalog={catalog} onSaved={replace} />
    <Lists c={c} catalog={catalog} onSaved={replace} />
    <Leads c={c} />
  </section>;
}

const MOVED: Record<"active" | "paused" | "archived", [done: string, failed: string]> = {
  active: ["running", "didn’t run"], paused: ["paused", "wasn’t paused"], archived: ["archived", "wasn’t archived"] };
/** The campaign's state, moved from the version `from` read. A refusal (no caller ID, leads in flight) is said in the toast. */
async function moveCampaign(from: CampaignDetail, to: "active" | "paused" | "archived", onMoved: (c: CampaignDetail) => void, undo = true): Promise<boolean> {
  try {
    const next = (await request<{ campaign: CampaignDetail }>(`${API}/${encodeURIComponent(from.id)}/state`, "POST", { version: from.version, to })).campaign;
    onMoved(next);
    // Pausing is put back by running it again, the call the keys already make; nothing else here is undone so cheaply.
    toast(`“${next.name}” ${MOVED[to][0]}`, { tone: "success",
      ...(undo && to === "paused" ? { action: { label: "Undo", onClick: () => void moveCampaign(next, "active", onMoved, false) } } : {}) });
    return true;
  } catch (failure) { toastFailure(`“${from.name}” ${MOVED[to][1]}`, failure, refusalWords); return false; }
}

function StateBar({ c, onMoved }: { c: CampaignDetail; onMoved: (c: CampaignDetail) => void }) {
  const [busy, setBusy] = useState(false);
  const [archiving, setArchiving] = useState(false);
  async function move(to: "active" | "paused" | "archived") {
    setBusy(true);
    try { if (await moveCampaign(c, to, onMoved)) setArchiving(false); }
    finally { setBusy(false); }
  }
  const caller = c.numberId ? "its own caller ID" : "a line in each number’s country, else the cheapest";
  return <SettingsSection title={<span id="campaign-title">{c.name}</span>}
    description={`${c.clientName} · ${PURPOSE_WORDS[c.purpose]} · ${c.outcomeSet.name} · ${c.dialMode === "power" ? `power dialling, ${c.powerGapSeconds} s between calls` : "preview dialling"} · rings ${c.ringSeconds} s · calls from ${caller}. Made ${day(c.createdAt)} by ${c.createdBy}.`}
    actions={<span className={own.headSide}>
      <Chip tone={c.state === "active" ? "success" : "quiet"} data-state={c.state}>{STATE_WORDS[c.state]}</Chip>
      {c.state !== "archived" && <span className={own.keys} role="group" aria-label="Campaign state">
        {(c.state === "draft" || c.state === "paused") && <button type="button" className="fx-btn fx-btn-primary" disabled={busy} onClick={() => void move("active")}>{c.state === "draft" ? "Run campaign" : "Run again"}</button>}
        {c.state === "active" && <button type="button" className="fx-btn" disabled={busy} onClick={() => void move("paused")}>Pause</button>}
        {!archiving && <button type="button" className="fx-btn" disabled={busy} onClick={() => setArchiving(true)}>Archive</button>}
      </span>}
    </span>}>
    {archiving && <div className={own.confirm} role="group" aria-label="Archive the campaign">
      <p>Archive “{c.name}”? It stops for good: an archived campaign can’t run again. Its lists go back to plain preview: their leads resting for a next try lose that wait and can be called at once, and this campaign’s caps stop applying to them. A lead an agent is holding right now loses its plan too.</p>
      <div className={own.keys}><button type="button" className="fx-btn fx-btn-danger fx-btn-sm" disabled={busy} onClick={() => void move("archived")}>Archive for good</button>
        <button type="button" className="fx-btn fx-btn-sm" disabled={busy} onClick={() => setArchiving(false)}>Keep it</button></div>
    </div>}
    {c.state === "draft" && !c.lists && <p className={own.quiet}>No lists yet: running it calls nobody until you add one below.</p>}
    {c.state === "archived" && c.archivedAt && <p className={own.quiet}>Archived {day(c.archivedAt)}. Its settings stay here to read.</p>}
  </SettingsSection>;
}

type RuleDraft = { outcomes: string[]; kinds: NumberKind[] | null; delays: string; cap: number; advance: boolean };
type Draft = { name: string; purpose: CampaignPurpose; numberId: string; windowProfile: WindowProfile; ringSeconds: string; dialMode: DialMode; powerGapSeconds: string; outcomeSetId: string;
  caps: Record<keyof CampaignCaps, string>; rules: RuleDraft[] };
const draftOf = (c: CampaignDetail): Draft => ({ name: c.name, purpose: c.purpose, numberId: c.numberId ?? "", windowProfile: c.windowProfile, ringSeconds: String(c.ringSeconds),
  dialMode: c.dialMode, powerGapSeconds: String(c.powerGapSeconds),
  outcomeSetId: c.outcomeSet.id, caps: { lifetime: String(c.caps.lifetime), daily: String(c.caps.daily), rolling24h: String(c.caps.rolling24h) },
  rules: c.retryRules.map(r => ({ outcomes: r.outcomes, kinds: r.numberKinds, delays: delaysText(r.delaysMinutes), cap: r.cap, advance: r.advance })) });

function Settings({ c, catalog, onSaved }: { c: CampaignDetail; catalog: CampaignsResponse; onSaved: (c: CampaignDetail) => void }) {
  const [draft, setDraft] = useState(() => draftOf(c));
  const [baseline, setBaseline] = useState(() => JSON.stringify(draftOf(c)));
  // A new version (this form's save, or its lists changing) is the new baseline; edits not yet saved are kept.
  const [seen, setSeen] = useState(c.version);
  if (c.version !== seen) {
    setSeen(c.version);
    if (JSON.stringify(draft) === baseline) setDraft(draftOf(c));
    setBaseline(JSON.stringify(draftOf(c)));
  }
  const [error, setError] = useState<unknown>(null);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(draft) !== baseline;
  useDirty(dirty);
  const set = (patch: Partial<Draft>) => { setDraft(d => ({ ...d, ...patch })); setError(null); setProblems({}); };
  const setResource = useResource<{ set: OutcomeSetDetail }>(`/api/admin/outcome-sets/${encodeURIComponent(draft.outcomeSetId)}`);
  const definition = setResource.data?.set.id === draft.outcomeSetId ? setResource.data.set.definition : null;
  const client = catalog.clients.find(x => x.id === c.clientId);
  const archived = c.state === "archived";
  const errors = { ...(error instanceof ApiError ? issueFields(error.issues) : {}), ...problems };
  const choices = [
    ...catalog.systemOutcomes.filter(o => o.retryable).map(o => ({ code: o.code, label: o.label, by: "cape" as const })),
    ...(definition?.groups.flatMap(g => g.outcomes).filter(o => !o.flags.optOut && !o.flags.terminal).map(o => ({ code: o.code, label: o.label, by: "agent" as const })) ?? []),
  ];
  const known = new Set(choices.map(x => x.code));
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || archived) return;
    const local: Record<string, string> = {};
    const rules: RetryRule[] = draft.rules.map((r, i) => {
      const parsed = parseDelays(r.delays);
      if ("problem" in parsed) local[`retryRules.${i}.delaysMinutes`] = parsed.problem;
      // Outcomes the chosen set no longer has are dropped; a rule left with none is said, not sent.
      const outcomes = definition ? r.outcomes.filter(o => known.has(o)) : r.outcomes;
      if (!outcomes.length) local[`retryRules.${i}.outcomes`] = "Choose at least one way a call can end.";
      return { outcomes, numberKinds: r.kinds, delaysMinutes: "minutes" in parsed ? parsed.minutes : [], cap: r.cap, advance: r.advance };
    });
    if (Object.keys(local).length) { setProblems(local); return; }
    const body: CampaignPatch = { version: c.version, name: draft.name.trim(), numberId: draft.numberId || null, windowProfile: draft.windowProfile,
      ringSeconds: Number(draft.ringSeconds), dialMode: draft.dialMode, powerGapSeconds: Number(draft.powerGapSeconds), outcomeSetId: draft.outcomeSetId, retryRules: rules,
      caps: { lifetime: Number(draft.caps.lifetime), daily: Number(draft.caps.daily), rolling24h: Number(draft.caps.rolling24h) },
      ...(draft.purpose !== c.purpose ? { purpose: draft.purpose } : {}) };
    setBusy(true); setError(null);
    try { onSaved((await request<{ campaign: CampaignDetail }>(`${API}/${encodeURIComponent(c.id)}`, "PATCH", body)).campaign); toast("Campaign settings saved.", { tone: "success" }); }
    catch (failure) { setError(failure); } finally { setBusy(false); }
  }
  const rule = (i: number, patch: Partial<RuleDraft>) => set({ rules: draft.rules.map((r, j) => j === i ? { ...r, ...patch } : r) });
  const hasLists = c.lists > 0;
  return <form aria-label="Campaign settings" noValidate onSubmit={event => void submit(event)}><SettingsSection title="Settings" description="Saved settings apply from the next call.">
    <FieldErrorsProvider value={errors}>
      <fieldset className={styles.fields} disabled={busy || archived}>
        <Field name="name" label="Name" width="medium">{props => <input {...props} className="fx-input" maxLength={80} autoComplete="off" value={draft.name} onChange={e => set({ name: e.target.value })} />}</Field>
        <fieldset className={own.choices}><legend>Kind of call</legend>
          {PURPOSES.map(p => <label key={p} className={own.choice} data-disabled={hasLists && p !== c.purpose || undefined}>
            <input type="radio" name="purpose" checked={draft.purpose === p} disabled={hasLists && p !== c.purpose}
              onChange={() => set({ purpose: p, ...(p === "sales" ? { windowProfile: "za-cpa" as const } : {}) })} />
            <span><b>{PURPOSE_WORDS[p]}</b>{hasLists && p !== c.purpose && <small>Take its lists out first: a campaign’s lists are its kind of call.</small>}</span></label>)}
        </fieldset>
        <Field name="numberId" label="Caller ID" width="medium" hint="A lead’s or a list’s own caller ID comes first; this is used when they have none.">{props =>
          <select {...props} className="fx-select" value={draft.numberId} onChange={e => set({ numberId: e.target.value })}>
            <option value="">Automatic: a line in each number’s country, else the cheapest</option>{(client?.lines ?? []).map(l => <option key={l.id} value={l.id}>{l.label ? `${l.label} · ${l.number}` : l.number}</option>)}</select>}</Field>
        <fieldset className={own.choices}><legend>When it calls</legend>
          {PROFILES.map(p => <label key={p} className={own.choice} data-disabled={draft.purpose === "sales" && p === "line-hours" || undefined}>
            <input type="radio" name="windowProfile" checked={draft.windowProfile === p} disabled={draft.purpose === "sales" && p === "line-hours"} onChange={() => set({ windowProfile: p })} />
            <span><b>{p === "line-hours" ? "The line’s hours" : "South African marketing hours"}</b><small>{draft.purpose === "sales" && p === "line-hours" ? "A sales campaign always keeps the South African marketing hours for South African numbers." : WINDOW_PROFILE_WORDS[p]}</small></span></label>)}
          {errors.windowProfile && <span className={styles.fieldError}>{errors.windowProfile}</span>}
        </fieldset>
        <div className={own.pair}>
          <Field name="ringSeconds" label="Ring time (seconds)" width="short" hint={`${catalog.limits.ring.min}–${catalog.limits.ring.max} s. Longer reaches more people; shorter wastes less of an agent’s time.`}>{props =>
            <input {...props} className="fx-input" type="number" inputMode="numeric" min={catalog.limits.ring.min} max={catalog.limits.ring.max} step={1} value={draft.ringSeconds} onChange={e => set({ ringSeconds: e.target.value })} />}</Field>
          <Field name="outcomeSetId" label="Outcomes at wrap-up" width="medium" hint="What agents choose when a call ends.">{props =>
            <select {...props} className="fx-select" value={draft.outcomeSetId} onChange={e => set({ outcomeSetId: e.target.value })}>
              {catalog.outcomeSets.map(s => <option key={s.id} value={s.id}>{s.name}{s.builtin ? "" : ` (version ${s.version})`}</option>)}</select>}</Field>
        </div>
        <p className={own.aside}>Outcome sets are made and changed in <Link href="/admin/outcome-sets">Settings → Outcome sets</Link>.</p>

        <fieldset className={own.choices}><legend>How leads are dialled</legend>
          {DIAL_MODES.map(m => <label key={m} className={own.choice}>
            <input type="radio" name="dialMode" checked={draft.dialMode === m} onChange={() => set({ dialMode: m })} />
            <span><b>{m === "preview" ? "Preview" : "Power"}</b><small>{m === "preview" ? "The agent sees each lead and presses Call."
              : "After each call, Cape shows the agent’s next lead and dials it when the gap runs out. They can pause or stop at any time. One call at a time, and the agent is on the line before it rings."}</small></span></label>)}
        </fieldset>
        {draft.dialMode === "power" && <Field name="powerGapSeconds" label="Gap before the next call (seconds)" width="short"
          hint={`${catalog.limits.powerGap.min}–${catalog.limits.powerGap.max} s, after the wrap-up is saved or an unanswered call ends.`}>{props =>
          <input {...props} className="fx-input" type="number" inputMode="numeric" min={catalog.limits.powerGap.min} max={catalog.limits.powerGap.max} step={1}
            value={draft.powerGapSeconds} onChange={e => set({ powerGapSeconds: e.target.value })} />}</Field>}

        <h3 className={own.step}>How often anyone is called</h3>
        <div className={own.caps}>
          {([["lifetime", "Calls to a lead, in all", "Every call to any of the lead’s numbers, on this campaign or before it."],
            ["daily", "Calls to a person in a day", "Their own local day, counting every call this client made to them."],
            ["rolling24h", "Calls to a person in any 24 hours", "Counting every call this client made to them."]] as const).map(([k, label, hint]) =>
            <Field key={k} name={`caps.${k}`} label={label} width="full" hint={hint}>{props =>
              <input {...props} className="fx-input" type="number" inputMode="numeric" min={catalog.limits.caps[k][0]} max={catalog.limits.caps[k][1]} step={1} value={draft.caps[k]}
                onChange={e => set({ caps: { ...draft.caps, [k]: e.target.value } })} />}</Field>)}
        </div>

        <h3 className={own.step}>When a lead is tried again</h3>
        <p className={own.aside}>When a call ends, the first rule that matches decides. A way of ending no rule covers closes the lead, and so does an outcome that is never called again. A call whose placing Cape can’t confirm is held for someone to check, never retried by itself.</p>
        {errors.retryRules && <span className={styles.fieldError}>{errors.retryRules}</span>}
        <ol className={own.rules}>{draft.rules.map((r, i) => {
          const parsed = parseDelays(r.delays);
          return <li key={i} className={own.rule} aria-label={`Rule ${i + 1}`}>
            <div className={own.ruleHead}><b>Rule {i + 1}</b>
              <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost" onClick={() => set({ rules: draft.rules.filter((_, j) => j !== i) })}>Remove rule {i + 1}</button></div>
            <fieldset className={own.ruleOutcomes}><legend>When the call ends as</legend>
              {(["cape", "agent"] as const).map(by => <div key={by} className={own.outcomeGroup}><span className={own.outcomeBy}>{by === "cape" ? "Cape decides" : "The agent chooses"}</span>
                <div className={own.outcomeChecks}>{choices.filter(x => x.by === by).map(x => <label key={x.code} className={styles.check}>
                  <input type="checkbox" checked={r.outcomes.includes(x.code)} onChange={e => rule(i, { outcomes: e.target.checked ? [...r.outcomes, x.code] : r.outcomes.filter(o => o !== x.code) })} />{x.label}</label>)}
                  {by === "agent" && !definition && <span className={styles.muted}>Reading the outcome set…</span>}</div></div>)}
              {errors[`retryRules.${i}.outcomes`] && <span className={styles.fieldError}>{errors[`retryRules.${i}.outcomes`]}</span>}
              {Object.entries(errors).filter(([k]) => k.startsWith(`retryRules.${i}.outcomes.`)).map(([k, m]) => <span key={k} className={styles.fieldError}>{m}</span>)}
            </fieldset>
            <fieldset className={own.ruleKinds}><legend>On numbers</legend>
              <label className={styles.check}><input type="checkbox" checked={r.kinds === null} onChange={e => rule(i, { kinds: e.target.checked ? null : ["mobile"] })} />Any number</label>
              {r.kinds !== null && KINDS.map(k => <label key={k} className={styles.check}><input type="checkbox" checked={r.kinds!.includes(k)}
                onChange={e => rule(i, { kinds: e.target.checked ? [...r.kinds!, k] : r.kinds!.filter(x => x !== k).length ? r.kinds!.filter(x => x !== k) : null })} />{KIND_WORDS[k]}</label>)}
            </fieldset>
            <div className={own.ruleTail}>
              <Field name={`retryRules.${i}.delaysMinutes`} label="Try again after" width="medium"
                hint={"minutes" in parsed ? `${parsed.minutes.map(delayWords).join(", then ")}${parsed.minutes.length > 1 ? ", the last one repeats" : ""}.` : "Minutes, hours or days, like 15m, 1h, 1d."}>{props =>
                <input {...props} className="fx-input" autoComplete="off" value={r.delays} onChange={e => rule(i, { delays: e.target.value })} />}</Field>
              <Field name={`retryRules.${i}.cap`} label="At most (calls ending this way)" width="short">{props =>
                <select {...props} className="fx-select" value={r.cap} onChange={e => rule(i, { cap: Number(e.target.value) })}>
                  {Array.from({ length: catalog.limits.retry.maxCap }, (_, n) => n + 1).map(n => <option key={n} value={n}>{n}</option>)}</select>}</Field>
              <label className={`${styles.check} ${own.advance}`}><input type="checkbox" checked={r.advance} onChange={e => rule(i, { advance: e.target.checked })} />Next time, try the lead’s next number</label>
            </div>
            {Object.entries(errors).filter(([k]) => k.startsWith(`retryRules.${i}.delaysMinutes.`) || k === `retryRules.${i}.numberKinds`).map(([k, m]) => <span key={k} className={styles.fieldError}>{m}</span>)}
          </li>;
        })}</ol>
        {draft.rules.length < catalog.limits.retry.rules && <button type="button" className={`fx-btn fx-btn-sm ${own.addRule}`}
          onClick={() => set({ rules: [...draft.rules, { outcomes: [], kinds: null, delays: "1h", cap: 3, advance: false }] })}>Add a rule</button>}
      </fieldset>
    </FieldErrorsProvider>
    <Refusal error={error instanceof ApiError && error.status === 400 ? null : error} />
    {(error instanceof ApiError && error.status === 400) || Object.keys(problems).length ? <p className={own.notice} role="alert"><TriangleAlert size={16} aria-hidden />Check the fields marked above and try again.</p> : null}
    {!archived && <div className={styles.actions}>
      <button className="fx-btn fx-btn-primary" disabled={busy || !dirty}>{busy ? "Saving…" : "Save settings"}</button>
      <span role="status" className={styles.saveState} data-dirty={dirty || undefined}>{dirty ? "Unsaved changes" : ""}</span>
    </div>}
  </SettingsSection></form>;
}

/** The lists it calls: this client's, of this kind of call, in no other campaign. Taking one out is said before it is done (N3). */
function Lists({ c, catalog, onSaved }: { c: CampaignDetail; catalog: CampaignsResponse; onSaved: (c: CampaignDetail) => void }) {
  const mine = c.listsDetail.map(l => l.id);
  const [chosen, setChosen] = useState<string[]>(mine);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setChosen(c.listsDetail.map(l => l.id)); setConfirming(false); }, [c.version, c.listsDetail]);
  const offered = catalog.lists.filter(l => l.clientId === c.clientId && l.purpose === c.purpose && (l.campaignId === null || l.campaignId === c.id) && !mine.includes(l.id));
  const rows = [...c.listsDetail.map(l => ({ id: l.id, name: l.name, remaining: l.remaining, held: true })), ...offered.map(l => ({ id: l.id, name: l.name, remaining: l.remaining, held: false }))];
  const leaving = c.listsDetail.filter(l => !chosen.includes(l.id));
  const dirty = JSON.stringify([...chosen].sort()) !== JSON.stringify([...mine].sort());
  useDirty(dirty);
  const archived = c.state === "archived";
  async function save() {
    setBusy(true); setError(null);
    try {
      onSaved((await request<{ campaign: CampaignDetail }>(`${API}/${encodeURIComponent(c.id)}/lists`, "PUT", { version: c.version, listIds: chosen })).campaign); setConfirming(false);
      toast("Campaign lists saved.", { tone: "success" });
    }
    catch (failure) { setError(failure); } finally { setBusy(false); }
  }
  return <SettingsSection aria-labelledby="campaign-lists" title={<><span id="campaign-lists">Lists</span></>} description={<>Lists of {c.clientName}’s {PURPOSE_WORDS[c.purpose].toLowerCase()} calls that are in no other campaign. Upload and check them in <Link href="/admin/lists">Settings → Lists</Link>.</>}>
    {!rows.length ? <EmptyState bare headingLevel={3} title="No list fits yet" hint={`It must be ${c.clientName}’s, of this kind of call, and in no other campaign.`} />
      : <fieldset className={own.listChoices} disabled={busy || archived}><legend className="fx-sr-only">Lists this campaign calls</legend>
        {rows.map(l => <label key={l.id} className={own.choice}><input type="checkbox" checked={chosen.includes(l.id)} onChange={e => { setChosen(e.target.checked ? [...chosen, l.id] : chosen.filter(x => x !== l.id)); setConfirming(false); setError(null); }} />
          <span><b>{l.name}</b><small>{l.remaining === null ? "Being checked" : `${count(l.remaining)} ${l.remaining === 1 ? "lead" : "leads"} not closed`}{l.held ? " · in this campaign" : ""}</small></span></label>)}
      </fieldset>}
    {confirming && leaving.length > 0 && <div className={own.confirm} role="group" aria-label="Take lists out">
      {leaving.map(l => <p key={l.id}>Taking “{l.name}” out puts its leads back on plain preview, under the list’s own rules. {l.resting > 0
        ? <><b>{l.resting === 1 ? "1 lead is" : `${count(l.resting)} leads are`} resting until a next try</b>: {l.resting === 1 ? "it loses that wait and can be called" : "they lose that wait and can be called"} straight away, and this campaign’s caps and retry rules stop applying.</>
        : "No lead of it is resting, so no planned wait is lost; this campaign’s caps and retry rules stop applying to its leads."} A lead an agent is holding right now loses its plan too: its next call then follows only the list’s own rules. Leads already closed stay closed.</p>)}
      <div className={own.keys}><button type="button" className="fx-btn fx-btn-danger fx-btn-sm" disabled={busy} onClick={() => void save()}>{leaving.length === 1 ? "Take it out" : "Take them out"}</button>
        <button type="button" className="fx-btn fx-btn-sm" disabled={busy} onClick={() => { setConfirming(false); setChosen(mine); }}>Keep {leaving.length === 1 ? "it" : "them"}</button></div>
    </div>}
    <Refusal error={error} />
    {!archived && rows.length > 0 && <div className={styles.actions}>
      <button type="button" className="fx-btn fx-btn-primary" disabled={busy || !dirty || confirming} onClick={() => leaving.length ? setConfirming(true) : void save()}>{busy ? "Saving…" : "Save lists"}</button>
      <span className={styles.saveState} data-dirty={dirty || undefined}>{dirty ? "Unsaved changes" : ""}</span>
    </div>}
  </SettingsSection>;
}

type LeadFilter = "all" | CampaignLeadState;
const FILTERS: [LeadFilter, string][] = [["all", "All"], ["new", "Not called"], ["resting", "Resting"], ["previewing", "With an agent"], ["blocked", "Held"], ["done", "Closed"]];
function leadState(l: CampaignLeadRow): ReactNode {
  if (l.heldReason || l.state === "blocked") return <><b className={own.held}>Held for someone to check</b><span className={own.why}>{LEAD_HELD_WORDS[l.heldReason ?? "unresolved"]}</span></>;
  if (l.state === "done") return <><b>Closed</b><span className={own.why}>{l.closeReason ? LEAD_CLOSE_WORDS[l.closeReason] : "—"}</span></>;
  if (l.state === "resting") return l.nextEligibleAt && Date.parse(l.nextEligibleAt) > Date.now() ? <b>Resting</b> : <b>Due now</b>;
  return <b>{l.state === "new" ? "Not called yet" : "With an agent now"}</b>;
}

/** The campaign's leads, 100 a page, with where the retry rules left each — and a held lead released by a person, with a reason. */
function Leads({ c }: { c: CampaignDetail }) {
  const [filter, setFilter] = useState<LeadFilter>("all");
  const [page, setPage] = useState(1);
  const query = new URLSearchParams({ ...(filter === "all" ? {} : { state: filter }), page: String(page) });
  const resource = useResource<CampaignLeadsPage>(`${API}/${encodeURIComponent(c.id)}/leads?${query}&v=${c.version}`);
  const data = resource.data;
  return <SettingsSection aria-labelledby="campaign-leads" title={<><span id="campaign-leads">Leads</span></>} description="Where each lead stands: when it can next be called and on which number, and why it is held or closed.">
    <div role="group" aria-label="Show leads" className={own.segments}>
      {FILTERS.map(([f, label]) => <button key={f} type="button" aria-pressed={filter === f} onClick={() => { setFilter(f); setPage(1); }}>{label}</button>)}
    </div>
    {!data ? <Loading resource={resource} shape="inline" /> : !data.leads.length ? <EmptyState bare filtered={filter !== "all"} headingLevel={3} title={filter === "all" ? "No leads yet: add a list above." : "No leads here."} />
      : <Table stack className={own.leads} caption="The campaign’s leads and where each stands">
        <THead><Tr><Th>Row</Th><Th>Name</Th><Th>Where it stands</Th><Th>Next call</Th><Th>Calls</Th></Tr></THead>
        <TBody>{data.leads.map(l => <LeadRow key={l.id} campaignId={c.id} lead={l} onReleased={next => resource.setData(d => d ? { ...d, leads: d.leads.map(x => x.id === next.id ? next : x) } : d)} />)}</TBody>
      </Table>}
    {data && <div className={styles.pager}>
      {data.pages > 1 && <button type="button" className="fx-btn fx-btn-sm" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>Previous</button>}
      <span className={styles.mono}>Page {data.page} of {data.pages} · {count(data.total)} leads</span>
      {data.pages > 1 && <button type="button" className="fx-btn fx-btn-sm" disabled={page >= data.pages} onClick={() => setPage(p => p + 1)}>Next</button>}
    </div>}
  </SettingsSection>;
}

function LeadRow({ campaignId, lead, onReleased }: { campaignId: string; lead: CampaignLeadRow; onReleased: (l: CampaignLeadRow) => void }) {
  const [releasing, setReleasing] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const held = !!lead.heldReason || lead.state === "blocked";
  async function release(event: FormEvent) {
    event.preventDefault();
    if (reason.trim().length < 3 || busy) return;
    setBusy(true); setError(null);
    try {
      onReleased((await request<{ lead: CampaignLeadRow }>(`${API}/${encodeURIComponent(campaignId)}/leads/${encodeURIComponent(lead.id)}`, "PATCH", { release: { reason: reason.trim() } })).lead); setReleasing(false); setReason("");
      toast(`${lead.name} released`, { tone: "success" });
    }
    catch (failure) { setError(failure); } finally { setBusy(false); }
  }
  const next = lead.state === "done" ? "—" : lead.nextEligibleAt ? `${Date.parse(lead.nextEligibleAt) > Date.now() ? `From ${when(lead.nextEligibleAt)}` : "Now"}${lead.nextNumber ? ` · ${lead.nextNumber}` : ""}`
    : lead.state === "new" ? "Now" : "—";
  return <tr data-state={lead.state} data-held={held || undefined}>
    <td className={styles.mono} data-label="Row">{lead.row}</td>
    <td data-label="Name">{lead.name}</td>
    <td data-label="Where it stands"><span className={own.leadState}>{leadState(lead)}</span>
      {held && !releasing && <button type="button" className="fx-btn fx-btn-sm" onClick={() => { setReleasing(true); setError(null); }}>Release {lead.name}…</button>}
      {releasing && <form className={own.release} aria-label={`Release ${lead.name}`} onSubmit={event => void release(event)}>
        <label>Why it may be called again<textarea className="fx-textarea" rows={2} maxLength={300} value={reason} onChange={e => { setReason(e.target.value); setError(null); }}
          placeholder="Checked in the provider’s portal: the call never rang." /></label>
        <div className={own.keys}><button className="fx-btn fx-btn-primary fx-btn-sm" disabled={busy || reason.trim().length < 3}>{busy ? "Releasing…" : "Release"}</button>
          <button type="button" className="fx-btn fx-btn-sm" disabled={busy} onClick={() => { setReleasing(false); setError(null); }}>Cancel</button>
          {reason.trim().length < 3 && <span className={styles.hint}>Say why, in a few words. It is kept in the access log.</span>}</div>
        <Refusal error={error} />
      </form>}</td>
    <td className={own.next} data-label="Next call">{next}</td>
    <td className={own.calls} data-label="Calls"><b>{lead.attempts}</b>{lead.lastAttemptAt && <span className={own.why}>last {when(lead.lastAttemptAt)}</span>}</td>
  </tr>;
}
