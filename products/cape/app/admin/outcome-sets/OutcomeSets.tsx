"use client";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { ListChecks, Plus, TriangleAlert } from "lucide-react";
import AdminPage from "../AdminPage";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Chip } from "@/packages/brand/react/controls";
import { Kbd } from "@/packages/brand/react/Kbd";
import { Table, THead, TBody, Tr, Th, Td } from "@/packages/brand/react/Table";
import { EmptyState } from "../../components/States";
import { ApiError, Field, FieldErrorsProvider, issueFields, Loading, request, toastFailure, useDirty, useResource } from "../ui";
import { toast } from "@/packages/brand/react/Toaster";
import { refusalWords } from "../campaigns/refusal";
import { OUTCOME_FLAG_KEYS, OUTCOME_FLAG_WORDS, OUTCOME_SET_LIMITS, type OutcomeDef, type OutcomeFlagKey, type OutcomeFlags, type OutcomeSetDefinition,
  type OutcomeSetDetail, type OutcomeSetPatch, type OutcomeSetPost, type OutcomeSetSummary } from "@/lib/campaigns/types";
import { codeFrom, setFlag } from "./flags";
import { wrapupKeys } from "../../console/outcome-keys";
import styles from "../Admin.module.css";
import own from "./OutcomeSets.module.css";

const API = "/api/admin/outcome-sets";
const KEYS = [..."123456789", "0", ..."abcdefghijklmnopqrstuvwxyz"];
/** Each flag's short name on a checkbox; `OUTCOME_FLAG_WORDS` says what it does, once, above the outcomes. */
const FLAG_NAMES: Record<OutcomeFlagKey, string> = { humanAnswered: "Person answered", contact: "Right person", success: "Success", optOut: "Do not call",
  terminal: "Never call again", callback: "Callback", machine: "Machine" };
const NO_FLAGS: OutcomeFlags = { humanAnswered: false, contact: false, success: false, optOut: false, terminal: false, callback: false, machine: false };
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const outcomesIn = (d: OutcomeSetDefinition) => d.groups.reduce((n, g) => n + g.outcomes.length, 0);

function Refusal({ error }: { error: unknown }) {
  if (!error || (error instanceof ApiError && error.status === 400)) return null;
  return <p className={own.notice} role="alert"><TriangleAlert size={16} aria-hidden />{refusalWords(error)}</p>;
}

/**
 * Plan 03 P7 (stage 8b-2): Settings → Outcome sets. The outcomes an agent picks at wrap-up, two levels deep — groups, each holding
 * outcomes — every outcome with the flags that decide what happens next: whether a person answered, whether it is a success,
 * whether the person asked not to be called (every number of the lead goes on the do-not-call list), whether the lead is never
 * called again, whether it opens the callback picker. The two built-in sets never change; an admin copies one and changes the
 * copy. Every save is a new version, and a call keeps the version it was dialled under, so history never changes meaning.
 */
export default function OutcomeSets() {
  const resource = useResource<{ sets: OutcomeSetSummary[] }>(API);
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const sets = resource.data?.sets;
  const own_ = sets?.filter(s => !s.builtin && !s.archived) ?? [];
  const header = (body?: ReactNode) => <AdminPage title="Outcome sets" description="The outcomes agents choose at wrap-up, in groups, and what each one does next. A call keeps the version of its set it was dialled under."
    actions={sets && <Link className="fx-btn" href="/admin/campaigns">Campaigns</Link>}>{body}</AdminPage>;
  if (!sets) return header(<Loading resource={resource} />);
  const replace = (s: OutcomeSetDetail) => resource.setData(d => d ? { sets: d.sets.some(x => x.id === s.id) ? d.sets.map(x => x.id === s.id ? s : x) : [...d.sets, s] } : d);
  return header(<>
    <SectionHead id="sets-title" title="Sets" count={sets.length}
      actions={!creating && <button type="button" className="fx-btn fx-btn-primary" onClick={() => { setCreating(true); setSelected(null); }}><Plus size={15} aria-hidden />New outcome set</button>} />
    {creating && <NewSet sets={sets} onCancel={() => setCreating(false)} onCreated={s => { replace(s); setCreating(false); setSelected(s.id); }} />}
    <ul className={own.rows} aria-labelledby="sets-title">{sets.map(s => <li key={s.id} className={own.row} data-selected={s.id === selected || undefined} data-archived={s.archived || undefined}>
      <button type="button" className={own.rowOpen} aria-expanded={s.id === selected} onClick={() => { setSelected(s.id === selected ? null : s.id); setCreating(false); }}>
        <span className={own.rowName}><ListChecks size={16} aria-hidden />{s.name}</span>
        <span className={own.rowSub}>{s.direction === "outbound" ? "Calls out" : "Calls in"} · {s.outcomes} outcomes</span>
      </button>
      <span>{s.builtin ? <Chip tone="quiet">Built-in</Chip> : <span className={own.version}>Version {s.version}</span>}</span>
      <span className={own.rowSub}>{s.archived ? "Archived" : s.usedBy === 1 ? "Used by 1 campaign" : s.usedBy ? `Used by ${s.usedBy} campaigns` : "No campaign uses it"}</span>
    </li>)}</ul>
    {!own_.length && !creating && <EmptyState headingLevel={3} title="No sets of your own yet." hint="Make one from the built-in outbound set, then change its outcomes." />}
    {selected && sets.some(s => s.id === selected) && <SetPanel key={selected} id={selected} onChanged={s => { replace(s); resource.refresh(); }} onCopied={s => { replace(s); setSelected(s.id); }} />}
  </>);
}

function NewSet({ sets, onCreated, onCancel }: { sets: OutcomeSetSummary[]; onCreated: (s: OutcomeSetDetail) => void; onCancel: () => void }) {
  const sources = sets.filter(s => s.direction === "outbound" && !s.archived);
  const [name, setName] = useState("");
  const [from, setFrom] = useState(sources[0]?.id ?? "");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || !from || busy) return;
    setBusy(true); setError(null);
    try {
      const made = (await request<{ set: OutcomeSetDetail }>(API, "POST", { name: name.trim(), fromSetId: from } satisfies OutcomeSetPost)).set;
      toast(`Outcome set “${made.name}” made`, { tone: "success" }); onCreated(made);
    }
    catch (failure) { setError(failure); } finally { setBusy(false); }
  }
  return <form aria-label="New outcome set" onSubmit={event => void submit(event)}><SettingsSection title="New outcome set" description="It starts as a copy of another set; nothing uses it until a campaign is given it.">
    <FieldErrorsProvider value={error instanceof ApiError ? issueFields(error.issues) : {}}>
      <fieldset className={own.newGrid} disabled={busy}>
        <Field name="name" label="Name">{props => <input {...props} className="fx-input" maxLength={OUTCOME_SET_LIMITS.name} autoComplete="off" value={name} onChange={e => { setName(e.target.value); setError(null); }} />}</Field>
        <Field name="fromSetId" label="Start from">{props => <select {...props} className="fx-select" value={from} onChange={e => setFrom(e.target.value)}>
          {sources.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select>}</Field>
      </fieldset>
    </FieldErrorsProvider>
    <Refusal error={error} />
    <div className={styles.actions}>
      <button className="fx-btn fx-btn-primary" disabled={busy || !name.trim() || !from}>{busy ? "Making…" : "Make the set"}</button>
      <button type="button" className="fx-btn" disabled={busy} onClick={onCancel}>Cancel</button>
    </div>
  </SettingsSection></form>;
}

function SetPanel({ id, onChanged, onCopied }: { id: string; onChanged: (s: OutcomeSetDetail) => void; onCopied: (s: OutcomeSetDetail) => void }) {
  const resource = useResource<{ set: OutcomeSetDetail }>(`${API}/${encodeURIComponent(id)}`);
  const s = resource.data?.set;
  if (!s) return <section aria-label="The outcome set"><Loading resource={resource} /></section>;
  const replace = (next: OutcomeSetDetail) => { resource.setData({ set: next }); onChanged(next); };
  return <section className={own.panel} aria-labelledby="set-title">
    <SettingsSection title={<span id="set-title">{s.name}</span>} actions={s.builtin ? <Chip tone="quiet">Built-in</Chip> : <span className={own.version}>Version {s.version}</span>}
      description={<>{s.builtin ? "Built-in: it never changes. Copy it to make one you can change." : `Version ${s.version}, ${s.archived ? "archived" : `saved ${day(s.updatedAt)}`}.`}
          {" "}{s.campaigns.length ? <>Used by {s.campaigns.map((c, i) => <span key={c.id}>{i ? ", " : ""}<b>{c.name}</b>{c.state === "archived" ? " (archived)" : ""}</span>)}.</> : "No campaign uses it."}</>} />
    {s.builtin ? <><SetView set={s} />{s.direction === "outbound" ? <CopyForm set={s} onCopied={onCopied} />
      : <p className={own.quiet}>Every call in is wrapped up with this set. It can’t be copied or changed yet: only sets for calls out can.</p>}</>
      : s.archived ? <><SetView set={s} /><Archive set={s} onSaved={replace} /></>
      : <><Editor key={s.version} set={s} onSaved={replace} /><Archive set={s} onSaved={replace} /></>}
    {s.versions.length > 1 && <SettingsSection aria-labelledby="set-versions" title={<><span id="set-versions">Versions</span></>} description="Kept for good: a call is filed in the version it was dialled under.">
      <ol className={own.versions}>{s.versions.map(v => <li key={v.version}><b>Version {v.version}</b><span>{day(v.createdAt)}{v.createdBy ? ` · ${v.createdBy}` : ""}</span></li>)}</ol></SettingsSection>}
  </section>;
}

function FlagChips({ flags }: { flags: OutcomeFlags }) {
  const on = OUTCOME_FLAG_KEYS.filter(k => flags[k]);
  return on.length ? <span className={own.chips}>{on.map(k => <Chip key={k} tone={k === "optOut" ? "danger" : "quiet"}>{FLAG_NAMES[k]}</Chip>)}</span>
    : <span className={styles.muted}>No flags</span>;
}

/** A set read-only: its groups, each outcome with its key, its meaning and its flags. */
function SetView({ set }: { set: OutcomeSetDetail }) {
  // 8b-2 review M2: the keys the console gives (`wrapupKeys`) — an outcome whose position another took as its own key has none.
  const keys = new Map(wrapupKeys({ id: set.id, version: set.version, name: set.name, builtin: set.builtin, direction: set.direction, groups: set.definition.groups })
    .map(k => [k.code, k.key]));
  return <SettingsSection aria-label="Its outcomes" title="What each outcome does">
    {set.definition.groups.map(g => <div key={g.code} className={own.viewGroup}>
      <h3 className={own.step}>{g.label}</h3>
      <Table stack caption={g.label}>
        <THead><Tr><Th>Key</Th><Th>Outcome</Th><Th>What it means</Th><Th>What it does</Th></Tr></THead>
        <TBody>{g.outcomes.map(o => <Tr key={o.code}>
          <Td><Kbd>{keys.get(o.code) ?? "—"}</Kbd></Td>
          <Td><b>{o.label}</b><span className={own.code}>{o.code}</span></Td>
          <Td>{o.description ?? <span className={styles.muted}>—</span>}</Td>
          <Td><FlagChips flags={o.flags} /></Td></Tr>)}</TBody>
      </Table>
    </div>)}
  </SettingsSection>;
}

function CopyForm({ set, onCopied }: { set: OutcomeSetDetail; onCopied: (s: OutcomeSetDetail) => void }) {
  const [name, setName] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true); setError(null);
    try {
      const copy = (await request<{ set: OutcomeSetDetail }>(API, "POST", { name: name.trim(), fromSetId: set.id } satisfies OutcomeSetPost)).set;
      toast(`Outcome set “${copy.name}” made`, { tone: "success", description: `A copy of ${set.name}.` }); onCopied(copy);
    }
    catch (failure) { setError(failure); } finally { setBusy(false); }
  }
  return <form aria-label="Copy this set" onSubmit={event => void submit(event)}><SettingsSection title="Make a copy to change">
    <FieldErrorsProvider value={error instanceof ApiError ? issueFields(error.issues) : {}}>
      <fieldset className={styles.fields} disabled={busy}>
        <Field name="name" label="Name of the copy" width="medium">{props => <input {...props} className="fx-input" maxLength={OUTCOME_SET_LIMITS.name} autoComplete="off" value={name} onChange={e => { setName(e.target.value); setError(null); }} />}</Field>
      </fieldset>
    </FieldErrorsProvider>
    <Refusal error={error} />
    <div className={styles.actions}><button className="fx-btn fx-btn-primary" disabled={busy || !name.trim()}>{busy ? "Copying…" : "Make a copy"}</button></div>
  </SettingsSection></form>;
}

type OutcomeDraft = OutcomeDef & { fresh?: boolean; codeTouched?: boolean };
type GroupDraft = { code: string; label: string; fresh?: boolean; outcomes: OutcomeDraft[] };
type Draft = { name: string; groups: GroupDraft[] };
const toDefinition = (d: Draft): OutcomeSetDefinition => ({ groups: d.groups.map(g => ({ code: g.code, label: g.label.trim(),
  outcomes: g.outcomes.map(o => ({ code: o.code, label: o.label.trim(), description: o.description?.trim() || null, category: o.category, hotkey: o.hotkey, flags: o.flags })) })) });

/** A set of the admin's own, changed in place; Save makes the next version. */
function Editor({ set, onSaved }: { set: OutcomeSetDetail; onSaved: (s: OutcomeSetDetail) => void }) {
  const initial: Draft = { name: set.name, groups: set.definition.groups.map(g => ({ ...g, outcomes: g.outcomes.map(o => ({ ...o })) })) };
  const [draft, setDraft] = useState<Draft>(initial);
  const [baseline] = useState(() => JSON.stringify(initial));
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(draft) !== baseline;
  useDirty(dirty);
  const errors = error instanceof ApiError ? issueFields(error.issues) : {};
  const codes = draft.groups.flatMap(g => g.outcomes.map(o => o.code));
  const total = codes.length;
  const optOut = draft.groups.some(g => g.outcomes.some(o => o.flags.optOut));
  const change = (next: Draft) => { setDraft(next); setError(null); };
  const group = (gi: number, patch: Partial<GroupDraft>) => change({ ...draft, groups: draft.groups.map((g, i) => i === gi ? { ...g, ...patch } : g) });
  const outcome = (gi: number, oi: number, patch: Partial<OutcomeDraft>) => group(gi, { outcomes: draft.groups[gi].outcomes.map((o, i) => i === oi ? { ...o, ...patch } : o) });
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !dirty) return;
    setBusy(true); setError(null);
    try {
      const body: OutcomeSetPatch = { version: set.version, ...(draft.name.trim() !== set.name ? { name: draft.name.trim() } : {}), definition: toDefinition(draft) };
      const next = (await request<{ set: OutcomeSetDetail }>(`${API}/${encodeURIComponent(set.id)}`, "PATCH", body)).set;
      toast(`“${next.name}” saved as version ${next.version}.`, { tone: "success" }); onSaved(next);
    } catch (failure) { setError(failure); } finally { setBusy(false); }
  }
  const setLevel = Object.entries(errors).filter(([k]) => k === "definition" || k === "definition.groups" || /^definition\.groups\.\d+$/.test(k));
  return <form aria-label="Change the outcomes" onSubmit={event => void submit(event)}><SettingsSection title="Outcomes" description={<>Saving makes version {set.version + 1}. Calls already dialled keep version {set.version}; campaigns using this set take the new version from their next call.</>}>
    <details className={own.flagsKey}><summary>What each flag does</summary>
      <dl>{OUTCOME_FLAG_KEYS.map(k => <div key={k}><dt>{FLAG_NAMES[k]}</dt><dd>{OUTCOME_FLAG_WORDS[k]}</dd></div>)}</dl></details>
    <FieldErrorsProvider value={errors}>
      <fieldset className={styles.fields} disabled={busy}>
        <Field name="name" label="Name" width="medium">{props => <input {...props} className="fx-input" maxLength={OUTCOME_SET_LIMITS.name} autoComplete="off" value={draft.name} onChange={e => change({ ...draft, name: e.target.value })} />}</Field>
        {!optOut && <p className={own.notice} role="note"><TriangleAlert size={16} aria-hidden />Give agents a way to record “do not call”: tick Do not call on at least one outcome.</p>}
        {setLevel.map(([k, m]) => <p key={k} className={own.notice} role="alert"><TriangleAlert size={16} aria-hidden />{m}</p>)}
        {draft.groups.map((g, gi) => <fieldset key={gi} className={own.group}>
          <legend className="fx-sr-only">Group {gi + 1}: {g.label || "unnamed"}</legend>
          <div className={own.groupHead}>
            <Field name={`definition.groups.${gi}.label`} label={`Group ${gi + 1} name`} width="medium">{props => <input {...props} className="fx-input" maxLength={OUTCOME_SET_LIMITS.label} autoComplete="off" value={g.label}
              onChange={e => group(gi, { label: e.target.value, ...(g.fresh ? { code: codeFrom(e.target.value, draft.groups.filter((_, i) => i !== gi).map(x => x.code)) } : {}) })} />}</Field>
            {draft.groups.length > 1 && <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost" onClick={() => change({ ...draft, groups: draft.groups.filter((_, i) => i !== gi) })}>Remove group {gi + 1}</button>}
          </div>
          <ol className={own.outcomes}>{g.outcomes.map((o, oi) => {
            const at = `definition.groups.${gi}.outcomes.${oi}`;
            const mine = Object.entries(errors).filter(([k]) => k.startsWith(`${at}.flags`) || k === at);
            return <li key={oi} className={own.outcome} aria-label={o.label || `Outcome ${oi + 1}`}>
              <div className={own.outcomeFields}>
                <Field name={`${at}.label`} label="Outcome">{props => <input {...props} className="fx-input" maxLength={OUTCOME_SET_LIMITS.label} autoComplete="off" value={o.label}
                  onChange={e => outcome(gi, oi, { label: e.target.value, ...(o.fresh && !o.codeTouched ? { code: codeFrom(e.target.value, codes.filter(c => c !== o.code)) } : {}) })} />}</Field>
                <Field name={`${at}.hotkey`} label="Key" width="short">{props => <select {...props} className="fx-select" value={o.hotkey ?? ""} onChange={e => outcome(gi, oi, { hotkey: e.target.value || null })}>
                  <option value="">By position</option>{KEYS.map(k => <option key={k} value={k}>{k}</option>)}</select>}</Field>
                {o.fresh ? <Field name={`${at}.code`} label="Code" width="medium" hint="How reports and rules name it. It can’t change once saved.">{props =>
                  <input {...props} className={`fx-input ${own.mono}`} maxLength={40} autoComplete="off" value={o.code} onChange={e => outcome(gi, oi, { code: e.target.value.toLowerCase(), codeTouched: true })} />}</Field>
                  : <p className={own.fixed}><span>Code</span><b className={own.code}>{o.code}</b></p>}
                <Field name={`${at}.description`} label="What it means (optional)" hint="Agents see it; the AI summary reads it as the outcome’s meaning.">{props =>
                  <input {...props} className="fx-input" maxLength={OUTCOME_SET_LIMITS.description} autoComplete="off" value={o.description ?? ""} onChange={e => outcome(gi, oi, { description: e.target.value })} />}</Field>
              </div>
              <fieldset className={own.flags}><legend>What it does</legend>
                {OUTCOME_FLAG_KEYS.map(k => <label key={k} className={`${styles.check} ${own.flag}`} data-flag={k}>
                  <input type="checkbox" checked={o.flags[k]} disabled={k === "callback" && o.flags.optOut}
                    onChange={e => outcome(gi, oi, { flags: setFlag(o.flags, k, e.target.checked) })} />{FLAG_NAMES[k]}</label>)}
                {/* 8b-2 review M3: never both — said, not just greyed. */}
                {o.flags.optOut && <span className={own.flagNote}>No callback: the person asked not to be called.</span>}
              </fieldset>
              {mine.map(([k, m]) => <span key={k} className={styles.fieldError}>{m}</span>)}
              {total > 1 && <button type="button" className={`fx-btn fx-btn-sm fx-btn-ghost ${own.remove}`} onClick={() => group(gi, { outcomes: g.outcomes.filter((_, i) => i !== oi) })}
                disabled={g.outcomes.length === 1}>Remove {o.label || "this outcome"}</button>}
            </li>;
          })}</ol>
          {g.outcomes.length < OUTCOME_SET_LIMITS.outcomesPerGroup && total < OUTCOME_SET_LIMITS.outcomes && <button type="button" className="fx-btn fx-btn-sm"
            onClick={() => group(gi, { outcomes: [...g.outcomes, { code: codeFrom("New outcome", codes), label: "", description: null, category: g.code, hotkey: null, flags: { ...NO_FLAGS }, fresh: true }] })}>
            Add an outcome to {g.label || `group ${gi + 1}`}</button>}
        </fieldset>)}
        {draft.groups.length < OUTCOME_SET_LIMITS.groups && total < OUTCOME_SET_LIMITS.outcomes && <button type="button" className={`fx-btn fx-btn-sm ${own.addGroup}`}
          onClick={() => change({ ...draft, groups: [...draft.groups, { code: codeFrom("New group", draft.groups.map(x => x.code)), label: "", fresh: true,
            outcomes: [{ code: codeFrom("New outcome", codes), label: "", description: null, category: "outcome", hotkey: null, flags: { ...NO_FLAGS }, fresh: true }] }] })}>Add a group</button>}
      </fieldset>
    </FieldErrorsProvider>
    <Refusal error={error} />
    {error instanceof ApiError && error.status === 400 && <p className={own.notice} role="alert"><TriangleAlert size={16} aria-hidden />Check the outcomes marked above and try again.</p>}
    <div className={styles.actions}>
      <button className="fx-btn fx-btn-primary" disabled={busy || !dirty}>{busy ? "Saving…" : `Save as version ${set.version + 1}`}</button>
      <span role="status" className={styles.saveState} data-dirty={dirty || undefined}>{dirty ? `Unsaved changes · ${outcomesIn(toDefinition(draft))} outcomes` : ""}</span>
    </div>
  </SettingsSection></form>;
}

/** Archive and bring back, each the other's Undo: the set is changed against the version the last change produced. */
async function archiveSet(from: OutcomeSetDetail, archived: boolean, onSaved: (s: OutcomeSetDetail) => void, undo = true) {
  try {
    const next = (await request<{ set: OutcomeSetDetail }>(`${API}/${encodeURIComponent(from.id)}`, "PATCH", { version: from.version, archived } satisfies OutcomeSetPatch)).set;
    onSaved(next);
    toast(archived ? `“${next.name}” archived` : `“${next.name}” brought back`, { tone: "success",
      ...(undo ? { action: { label: "Undo", onClick: () => void archiveSet(next, !archived, onSaved, false) } } : {}) });
  } catch (failure) { toastFailure(archived ? `“${from.name}” wasn’t archived` : `“${from.name}” wasn’t brought back`, failure, refusalWords); }
}

function Archive({ set, onSaved }: { set: OutcomeSetDetail; onSaved: (s: OutcomeSetDetail) => void }) {
  const [busy, setBusy] = useState(false);
  async function save(archived: boolean) {
    setBusy(true);
    try { await archiveSet(set, archived, onSaved); } finally { setBusy(false); }
  }
  return <div className={own.archive}>
    {set.archived ? <><span>Archived: no campaign can be given it.</span><button type="button" className="fx-btn fx-btn-sm" disabled={busy} onClick={() => void save(false)}>Bring it back</button></>
      : <><span>{set.usedBy ? "A set a campaign uses can’t be archived." : "Archive it when no campaign should use it again. Its versions stay."}</span>
        <button type="button" className="fx-btn fx-btn-sm" disabled={busy} onClick={() => void save(true)}>Archive this set</button></>}
  </div>;
}
