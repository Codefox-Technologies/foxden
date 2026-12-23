"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { Chip } from "@/packages/brand/react/controls";
import { Checkbox } from "@/packages/brand/react/Choice";
import { Kbd } from "@/packages/brand/react/Kbd";
import { Alert } from "@/packages/brand/react/Notice";
import { Table, THead, TBody, Tr, Th, Td, IdentCell } from "@/packages/brand/react/Table";
import { RowActions } from "@/packages/brand/react/RowActions";
import { toast } from "@/packages/brand/react/Toaster";
import { NotFoundState } from "../../components/States";
import { ApiError, Editor, EditorDialog, Field, Loading, request, toastFailure, useResource } from "../ui";
import { refusalWords } from "../../outreach/refusal";
import { OUTCOME_SET_LIMITS, type OutcomeDef, type OutcomeFlagKey, type OutcomeFlags, type OutcomeSetDefinition, type OutcomeSetDetail,
  type OutcomeSetPatch, type OutcomeSetPost, type OutcomeSetSummary } from "@/lib/campaigns/types";
import { codeFrom, setFlag, setName } from "./outcome-flags";
import { wrapupKeys } from "../../console/outcome-keys";
import styles from "../Admin.module.css";
import own from "./OutcomeSets.module.css";

const API = "/api/admin/outcome-sets";
const BUILTIN_OUTBOUND = "ocs_builtinOutbound1";
const KEYS = [..."123456789", "0", ..."abcdefghijklmnopqrstuvwxyz"];
const FLAGS: [OutcomeFlagKey, string][] = [["contact", "Counts as reaching the person"], ["callback", "Ask for a callback time"], ["terminal", "Never call again"],
  ["success", "Counts as a success"], ["optOut", "Put them on the do-not-call list"], ["humanAnswered", "Someone answered"], ["machine", "Reached voicemail or a machine"]];
const NO_FLAGS: OutcomeFlags = { humanAnswered: false, contact: false, success: false, optOut: false, terminal: false, callback: false, machine: false };
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const APPLY = "Changes apply to new calls; past calls keep the outcome they were given.";

function inUse(s: OutcomeSetSummary, outside: string | null) {
  if (s.direction === "inbound") return "Every call in";
  const parts = [...(s.id === outside ? ["Calls outside a call list"] : []), ...(s.usedBy ? [s.usedBy === 1 ? "1 call list" : `${s.usedBy} call lists`] : [])];
  return parts.length ? parts.join(" and ") : null;
}

export default function OutcomeSets() {
  const params = useSearchParams(), router = useRouter();
  const openId = params.get("set");
  const resource = useResource<{ sets: OutcomeSetSummary[] }>(API);
  // Which set a call outside a campaign takes: Calling rules' setting (null: the standard set for calls out).
  const calling = useResource<{ settings: { outcomeSetId?: string | null } }>("/api/admin/calling");
  const [copying, setCopying] = useState<OutcomeSetSummary | "new" | null>(null);
  const sets = resource.data?.sets;
  const outside = calling.data ? calling.data.settings.outcomeSetId ?? BUILTIN_OUTBOUND : null;
  const mine = sets?.filter(s => !s.builtin && !s.archived).length ?? 0;
  if (!sets) return <Loading resource={resource} />;
  const replace = (s: OutcomeSetDetail) => resource.setData(d => d ? { sets: d.sets.some(x => x.id === s.id) ? d.sets.map(x => x.id === s.id ? s : x) : [...d.sets, s] } : d);
  const open = (id: string) => router.push(`/admin/calling?tab=outcomes&set=${encodeURIComponent(id)}`);
  const outbound = sets.filter(s => s.direction === "outbound" && !s.archived);
  const dialog = <EditorDialog key={copying === "new" ? "new" : copying?.id ?? "none"} open={!!copying} onClose={() => setCopying(null)}
    title={copying && copying !== "new" ? `Make a copy of ${setName(copying)}` : "New set of outcomes"}
    description="It starts as a copy. Nothing uses it until you choose it for a call list or for calls outside one."
    submitLabel="Make the set" savedLabel={null} initial={{ name: "", fromSetId: copying && copying !== "new" ? copying.id : outbound[0]?.id ?? "" }} save={async draft => {
      const made = (await request<{ set: OutcomeSetDetail }>(API, "POST", { name: draft.name.trim(), fromSetId: draft.fromSetId } satisfies OutcomeSetPost).catch(failure => {
        throw failure instanceof ApiError && failure.status === 409 ? new ApiError(400, "invalid_request", [{ path: "name", message: refusalWords(failure) }]) : failure; })).set;
      replace(made); toast(`“${made.name}” made`, { tone: "success", description: "Change its outcomes, then choose it where it should be used." });
      open(made.id);
      return draft;
    }}>{(draft, set) => <>
    <Field name="name" label="Name" hint="For example “Renewals”.">{props => <input {...props} className="fx-input" required maxLength={OUTCOME_SET_LIMITS.name} autoComplete="off" value={draft.name} onChange={e => set({ ...draft, name: e.target.value })} />}</Field>
    {copying === "new" && <Field name="fromSetId" label="Start from">{props => <select {...props} className="fx-select" value={draft.fromSetId} onChange={e => set({ ...draft, fromSetId: e.target.value })}>
      {outbound.map(s => <option key={s.id} value={s.id}>{setName(s)}</option>)}</select>}</Field>}
  </>}</EditorDialog>;
  if (openId) return <>
    <SetView key={openId} id={openId} outside={outside} onChanged={s => { replace(s); resource.refresh(); }} onCopy={s => setCopying(s)} />
    {dialog}
  </>;
  return <>
    {calling.data ? <Editor title="Calls outside a call list" description={`The outcomes agents choose after a call they make themselves, a follow-up or a callback. A call list has its own. ${APPLY}`}
      initial={{ outcomeSetId: outside === BUILTIN_OUTBOUND ? "" : outside ?? "" }} savedLabel="Outcomes for calls outside a call list saved."
      save={async draft => {
        const result = await request<{ settings: { outcomeSetId?: string | null } }>("/api/admin/calling", "PUT", { outcomeSetId: draft.outcomeSetId || null });
        calling.setData(current => current ? { ...current, settings: { ...current.settings, outcomeSetId: result.settings.outcomeSetId } } : current);
        return { outcomeSetId: result.settings.outcomeSetId ?? "" };
      }}>{(draft, set) =>
      <Field name="outcomeSetId" label="Outcomes to choose from" width="medium">{props =>
        <select {...props} className="fx-select" value={draft.outcomeSetId} onChange={e => set({ outcomeSetId: e.target.value })}>
          <option value="">{setName({ name: "", builtin: "outbound-p2" })}</option>
          {outbound.filter(s => s.id !== BUILTIN_OUTBOUND).map(s => <option key={s.id} value={s.id}>{setName(s)} ({s.outcomes} outcomes)</option>)}
        </select>}</Field>}</Editor>
      : <SettingsSection title="Calls outside a call list"><Loading resource={calling} shape="inline" /></SettingsSection>}

    <SettingsSection title="Sets of outcomes" description="Choose a set to read or change its outcomes. The two standard sets can’t change: make a copy to change."
      actions={<button type="button" className="fx-btn fx-btn-sm fx-btn-primary" onClick={() => setCopying("new")}>New set</button>}>
      <Table embedded stack caption="Sets of outcomes">
        <THead><Tr><Th>Set</Th><Th>In use for</Th><Th>Kind</Th><Th><span className="fx-sr-only">Actions</span></Th></Tr></THead>
        <TBody>{sets.map(s => { const use = inUse(s, outside); return <Tr key={s.id} onOpen={() => open(s.id)} data-archived={s.archived || undefined}>
          <Td><IdentCell title={setName(s)} sub={`${s.direction === "outbound" ? "Calls out" : "Calls in"} · ${s.outcomes} outcomes`} /></Td>
          <Td>{use ?? <span className={styles.muted}>Not in use</span>}</Td>
          <Td>{s.builtin ? <Chip tone="quiet" size="sm">Standard</Chip> : s.archived ? <Chip tone="quiet" size="sm">Archived</Chip> : <span>Yours, changed {day(s.updatedAt)}</span>}</Td>
          <Td align="end"><RowActions label={`Actions for ${setName(s)}`} actions={[
            { label: "Open", run: () => open(s.id) },
            ...(s.direction === "outbound" ? [{ label: "Make a copy", run: () => setCopying(s) }] : []),
            ...(!s.builtin && !s.archived && !s.usedBy && s.id !== outside ? [{ label: "Archive", tone: "danger" as const, run: () => archiveSet(s, true, replace) }] : []),
            ...(!s.builtin && s.archived ? [{ label: "Bring back", run: () => archiveSet(s, false, replace) }] : []),
          ]} /></Td>
        </Tr>; })}</TBody>
      </Table>
      {!mine && <p className={styles.muted}>No sets of your own yet. Make a copy of a standard set to change its outcomes.</p>}
    </SettingsSection>
    {dialog}
  </>;
}

async function archiveSet(from: OutcomeSetSummary, archived: boolean, onSaved: (s: OutcomeSetDetail) => void, undo = true) {
  try {
    const next = (await request<{ set: OutcomeSetDetail }>(`${API}/${encodeURIComponent(from.id)}`, "PATCH", { version: from.version, archived } satisfies OutcomeSetPatch)).set;
    onSaved(next);
    toast(archived ? `“${next.name}” archived` : `“${next.name}” brought back`, { tone: "success", description: archived ? "No call list can be given it until you bring it back." : undefined,
      ...(undo ? { action: { label: "Undo", onClick: () => void archiveSet(next, !archived, onSaved, false) } } : {}) });
  } catch (failure) { toastFailure(archived ? `“${from.name}” wasn’t archived` : `“${from.name}” wasn’t brought back`, failure, refusalWords); }
}

function SetView({ id, outside, onChanged, onCopy }: { id: string; outside: string | null; onChanged: (s: OutcomeSetDetail) => void; onCopy: (s: OutcomeSetSummary) => void }) {
  const resource = useResource<{ set: OutcomeSetDetail }>(`${API}/${encodeURIComponent(id)}`);
  const s = resource.data?.set;
  if (!s) return resource.error instanceof ApiError && resource.error.status === 404
    ? <NotFoundState title="This set isn’t here" message="It may have been removed, or the link is wrong." back={{ href: "/admin/calling?tab=outcomes", label: "All call outcomes" }} />
    : <Loading resource={resource} />;
  const replace = (next: OutcomeSetDetail) => { resource.setData({ set: next }); onChanged(next); };
  const use = inUse(s, outside);
  const editable = !s.builtin && !s.archived;
  return <>
    <SettingsSection title={<span className={own.title}><Link className="fx-btn fx-btn-sm fx-btn-ghost" href="/admin/calling?tab=outcomes">All call outcomes</Link><span>{setName(s)}</span>
        {s.builtin ? <Chip tone="quiet" size="sm">Standard</Chip> : s.archived ? <Chip tone="quiet" size="sm">Archived</Chip> : null}</span>}
      description={<>{s.builtin ? "A standard set: it never changes. Make a copy to change it." : s.archived ? "Archived: no call list can be given it." : `Yours, changed ${day(s.updatedAt)}.`}
        {" "}{use ? <>In use for {s.campaigns.length ? <>{s.id === outside ? "calls outside a call list and " : ""}{s.campaigns.map((c, i) => <span key={c.id}>{i ? ", " : ""}<b>{c.name}</b></span>)}</> : use.toLowerCase()}.</> : "Not in use."}</>}
      actions={<span className={own.actions}>
        {s.direction === "outbound" && <button type="button" className="fx-btn fx-btn-sm" onClick={() => onCopy(s)}>Make a copy</button>}
        {!s.builtin && (s.archived ? <button type="button" className="fx-btn fx-btn-sm" onClick={() => void archiveSet(s, false, replace)}>Bring back</button>
          : <button type="button" className="fx-btn fx-btn-sm" disabled={!!s.usedBy || s.id === outside} title={s.usedBy || s.id === outside ? "It is in use. Choose another set where it is used first." : undefined}
            onClick={() => void archiveSet(s, true, replace)}>Archive</button>)}
      </span>}>
      {s.direction === "inbound" && <p className={styles.muted}>Every call in is finished with this set. It can’t be copied or changed yet: only sets for calls out can.</p>}
    </SettingsSection>
    {editable ? <Outcomes set={s} onSaved={replace} /> : <ReadOnly set={s} />}
  </>;
}

function FlagChips({ flags }: { flags: OutcomeFlags }) {
  const on = FLAGS.filter(([k]) => flags[k]);
  return on.length ? <span className={own.chips}>{on.map(([k, words]) => <Chip key={k} size="sm" tone={k === "optOut" ? "danger" : "quiet"}>{words}</Chip>)}</span>
    : <span className={styles.muted}>Nothing else happens</span>;
}

function ReadOnly({ set }: { set: OutcomeSetDetail }) {
  // The keys the Phone gives (`wrapupKeys`): an outcome whose position another took as its own key has none.
  const keys = new Map(wrapupKeys({ id: set.id, version: set.version, name: set.name, builtin: set.builtin, direction: set.direction, groups: set.definition.groups }).map(k => [k.code, k.key]));
  return <SettingsSection title="Outcomes" description="In the order agents see them, with the key that picks each one.">
    <div className={styles.stack}>{set.definition.groups.map(g => <Table key={g.code} embedded stack caption={g.label} captionVisible>
      <THead><Tr><Th>Key</Th><Th>Outcome</Th><Th>What it does next</Th></Tr></THead>
      <TBody>{g.outcomes.map(o => <Tr key={o.code}>
        <Td>{keys.get(o.code) ? <Kbd>{keys.get(o.code)}</Kbd> : <span className={styles.muted}>None</span>}</Td>
        <Td><IdentCell title={o.label} sub={o.description ?? undefined} /></Td>
        <Td><FlagChips flags={o.flags} /></Td>
      </Tr>)}</TBody>
    </Table>)}</div>
  </SettingsSection>;
}

type OutcomeDraft = OutcomeDef & { fresh?: boolean };
type GroupDraft = { code: string; label: string; fresh?: boolean; outcomes: OutcomeDraft[] };
type Draft = { name: string; groups: GroupDraft[] };
const toDraft = (s: OutcomeSetDetail): Draft => ({ name: s.name, groups: s.definition.groups.map(g => ({ ...g, outcomes: g.outcomes.map(o => ({ ...o })) })) });
const toDefinition = (d: Draft): OutcomeSetDefinition => ({ groups: d.groups.map(g => ({ code: g.code, label: g.label.trim(),
  outcomes: g.outcomes.map(o => ({ code: o.code, label: o.label.trim(), description: o.description?.trim() || null, category: o.category, hotkey: o.hotkey, flags: o.flags })) })) });
const move = <T,>(list: T[], from: number, to: number) => { const next = [...list]; const [item] = next.splice(from, 1); next.splice(to, 0, item); return next; };

function Outcomes({ set, onSaved }: { set: OutcomeSetDetail; onSaved: (s: OutcomeSetDetail) => void }) {
  return <Editor key={set.id} title="Outcomes" savedLabel={`“${set.name}” saved. ${APPLY}`} submitLabel="Save outcomes"
    description={`In the order agents see them. ${APPLY}`} initial={toDraft(set)} save={async draft => {
      const next = (await request<{ set: OutcomeSetDetail }>(`${API}/${encodeURIComponent(set.id)}`, "PATCH",
        { version: set.version, ...(draft.name.trim() !== set.name ? { name: draft.name.trim() } : {}), definition: toDefinition(draft) } satisfies OutcomeSetPatch)
        .catch(failure => { throw failure instanceof ApiError && failure.status === 409 ? new ApiError(409, failure.code, failure.issues, { message: refusalWords(failure) }) : failure; })).set;
      onSaved(next);
      return toDraft(next);
    }}>{(draft, change) => {
    const codes = draft.groups.flatMap(g => g.outcomes.map(o => o.code)), total = codes.length;
    const optOut = draft.groups.some(g => g.outcomes.some(o => o.flags.optOut));
    const group = (gi: number, patch: Partial<GroupDraft>) => change({ ...draft, groups: draft.groups.map((g, i) => i === gi ? { ...g, ...patch } : g) });
    const outcome = (gi: number, oi: number, patch: Partial<OutcomeDraft>) => group(gi, { outcomes: draft.groups[gi].outcomes.map((o, i) => i === oi ? { ...o, ...patch } : o) });
    const blank = (category: string): OutcomeDraft => ({ code: codeFrom("New outcome", codes), label: "", description: null, category, hotkey: null, flags: { ...NO_FLAGS }, fresh: true });
    return <>
      <Field name="name" label="Name of the set" width="medium">{props => <input {...props} className="fx-input" required maxLength={OUTCOME_SET_LIMITS.name} autoComplete="off" value={draft.name} onChange={e => change({ ...draft, name: e.target.value })} />}</Field>
      {!optOut && <Alert tone="warning" live="polite">Give agents a way to record that someone asked not to be called: tick “Put them on the do-not-call list” on at least one outcome.</Alert>}
      {draft.groups.map((g, gi) => <fieldset key={gi} className={own.group}>
        <legend className="fx-sr-only">Heading {gi + 1}: {g.label || "no name yet"}</legend>
        <div className={own.groupHead}>
          <Field name={`definition.groups.${gi}.label`} label={`Heading ${gi + 1}`} width="medium" hint={gi === 0 ? "Agents see the outcomes under headings, like “Reached” and “Not reached”." : undefined}>{props =>
            <input {...props} className="fx-input" required maxLength={OUTCOME_SET_LIMITS.label} autoComplete="off" value={g.label}
              onChange={e => group(gi, { label: e.target.value, ...(g.fresh ? { code: codeFrom(e.target.value, draft.groups.filter((_, i) => i !== gi).map(x => x.code)) } : {}) })} />}</Field>
          {draft.groups.length > 1 && <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost" onClick={() => change({ ...draft, groups: draft.groups.filter((_, i) => i !== gi) })}>Remove heading {gi + 1}</button>}
        </div>
        <ol className={own.outcomes}>{g.outcomes.map((o, oi) => { const at = `definition.groups.${gi}.outcomes.${oi}`, name = o.label || `outcome ${oi + 1}`;
          return <li key={oi} className={own.outcome}>
            <div className={own.outcomeFields}>
              <Field name={`${at}.label`} label="Outcome">{props => <input {...props} className="fx-input" required maxLength={OUTCOME_SET_LIMITS.label} autoComplete="off" value={o.label}
                onChange={e => outcome(gi, oi, { label: e.target.value, ...(o.fresh ? { code: codeFrom(e.target.value, codes.filter(c => c !== o.code)) } : {}) })} />}</Field>
              <Field name={`${at}.hotkey`} label="Key" width="short">{props => <select {...props} className="fx-select" value={o.hotkey ?? ""} onChange={e => outcome(gi, oi, { hotkey: e.target.value || null })}>
                <option value="">By its place</option>{KEYS.map(k => <option key={k} value={k}>{k}</option>)}</select>}</Field>
              <Field name={`${at}.description`} label="What it means (optional)" hint={gi === 0 && oi === 0 ? "Agents see it. The AI summary reads it too." : undefined}>{props =>
                <input {...props} className="fx-input" maxLength={OUTCOME_SET_LIMITS.description} autoComplete="off" value={o.description ?? ""} onChange={e => outcome(gi, oi, { description: e.target.value })} />}</Field>
            </div>
            <Field name={`${at}.flags`} label="What it does next">{() => <div className={own.flags}>
              {FLAGS.map(([k, words]) => <Checkbox key={k} id={`flag-${gi}-${oi}-${k}`} size="sm" label={words} data-flag={k} checked={o.flags[k]} disabled={k === "callback" && o.flags.optOut}
                onChange={e => outcome(gi, oi, { flags: setFlag(o.flags, k, e.target.checked) })} />)}
              {o.flags.optOut && <span className={styles.muted}>No callback time: the person asked not to be called.</span>}
            </div>}</Field>
            <div className={own.outcomeActions}>
              <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost" disabled={oi === 0} aria-label={`Move ${name} up`} onClick={() => group(gi, { outcomes: move(g.outcomes, oi, oi - 1) })}>Move up</button>
              <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost" disabled={oi === g.outcomes.length - 1} aria-label={`Move ${name} down`} onClick={() => group(gi, { outcomes: move(g.outcomes, oi, oi + 1) })}>Move down</button>
              <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost" disabled={g.outcomes.length === 1} title={g.outcomes.length === 1 ? "A heading needs at least one outcome. Remove the heading instead." : undefined}
                aria-label={`Remove ${name}`} onClick={() => group(gi, { outcomes: g.outcomes.filter((_, i) => i !== oi) })}>Remove</button>
            </div>
          </li>; })}</ol>
        {g.outcomes.length < OUTCOME_SET_LIMITS.outcomesPerGroup && total < OUTCOME_SET_LIMITS.outcomes && <button type="button" className={`fx-btn fx-btn-sm ${styles.addOption}`}
          onClick={() => group(gi, { outcomes: [...g.outcomes, blank(g.code)] })}>Add an outcome under {g.label || `heading ${gi + 1}`}</button>}
      </fieldset>)}
      {draft.groups.length < OUTCOME_SET_LIMITS.groups && total < OUTCOME_SET_LIMITS.outcomes && <button type="button" className={`fx-btn fx-btn-sm ${styles.addOption}`}
        onClick={() => change({ ...draft, groups: [...draft.groups, { code: codeFrom("New group", draft.groups.map(x => x.code)), label: "", fresh: true, outcomes: [blank("outcome")] }] })}>Add a heading</button>}
    </>;
  }}</Editor>;
}
