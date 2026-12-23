"use client";

import { VISIBILITY_COPY } from "@codefox/shared/access/copy.ts";
import { useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowDown, ArrowUp, AtSign, Building2, CheckSquare, Clock, Filter, Plus, ShieldCheck, Trash2, User, UserRoundCog, Users, X,
} from "lucide-react";
import type { FieldDef, ObjectTypeDef } from "@/lib/core/types";
import type { PolicyEditorData } from "@/lib/cfg/policy-editor";
import {
  anchorOf, blankDraft, check, definitionOf, draftOf, newStep, policyKey,
  type Approver, type ApproverKind, type Duration, type PolicyDraft, type StepDraft, type Target,
} from "@/lib/ui/policy-form";
import { countRules, type RuleSet } from "@/lib/ui/filter-rules";
import { CfgItem } from "@/components/config/CfgItem";
import { Select } from "@/components/ui/Select";
import { Face, personOptions } from "@/components/people/Who";
import { ICON_SM } from "@/components/ui/icons";
import { FilterBody } from "@/components/views/configure/ToolbarPanels";
import { Dialog, DialogContent, DrawerHeader } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { toast } from "@/packages/brand/react/Toaster";
import { configChangeAction } from "../cfg-actions";
import { LifecycleButton } from "../ConfigForm";
import { attempt } from "@/lib/ui/attempt";

/** Saving is a change set: applied for whoever holds the authority it needs, else proposed. */

export interface PolicyRow { id: string; key: string; name: string; objectType: string; objectTypeName: string; version: number; definition: unknown }

const KIND_WORDS: Record<ApproverKind, string> = { required: "Required", optional: "Optional", comment_only: "Comments only" };
const UNIT_WORDS: Record<Duration["unit"], [string, string]> = { minutes: ["minute", "minutes"], hours: ["hour", "hours"], days: ["day", "days"] };
const span = (d: Duration) => `${d.amount} ${UNIT_WORDS[d.unit][d.amount === 1 ? 0 : 1]}`;
const isPerson = (f: FieldDef) => (f.type === "person" || f.type === "people") && !f.archivedAt;

function useNames(data: PolicyEditorData) {
  return useMemo(() => {
    const defsOf = (key: string) => data.types.find((t) => t.key === key)?.defs ?? null;
    const byId = (id: string) => data.types.find((t) => t.defs.id === id)?.defs ?? null;
    const field = (defs: ObjectTypeDef | null, key: string) => defs?.fields.find((f) => f.key === key)?.name ?? key;
    const target = (type: string, t: Target | Approver): string => {
      const defs = defsOf(type);
      switch (t.by) {
        case "user": return data.people.find((p) => p.id === t.principal)?.name ?? "Someone no longer here";
        case "team": return `${data.teams.find((x) => x.key === t.team)?.name ?? t.team} team`;
        case "role": return t.role === "admin" ? VISIBILITY_COPY.admins.chip : "Members";
        case "person_field": return `The record's ${field(defs, t.field)}`;
        case "linked_person_field": {
          const link = defs?.fields.find((f) => f.key === t.link);
          const linked = link?.options.targetObjectTypeId ? byId(link.options.targetObjectTypeId) : null;
          return `${link?.name ?? t.link}: its ${field(linked, t.field)}`;
        }
        case "client": return "The record's client contacts";
        case "email": return t.address;
      }
    };
    return { defsOf, byId, target };
  }, [data]);
}

function summaryOf(p: PolicyRow, names: ReturnType<typeof useNames>): string {
  const d = draftOf(p);
  const steps = d.steps.map((s) => `${s.name} (${s.approvers.map((a) => names.target(p.objectType, a)).join(", ")}${s.min > 1 ? `, ${s.min} needed` : ""}${s.condition ? ", only sometimes" : ""})`);
  return `${steps.join(", then ")}. Reminds after ${span(d.remindAfter)}, escalates after ${span(d.escalateAfter)}, times out after ${span(d.timeout)}.`;
}

export function Policies({ policies, data }: { policies: PolicyRow[]; data: PolicyEditorData }) {
  const names = useNames(data);
  const [editing, setEditing] = useState<PolicyRow | "new" | null>(null);
  return (
    <>
      <div className="sx-pol-list">
        {policies.map((p) => (
          <CfgItem key={p.id} label={`Approval policy ${p.name}`} icon={CheckSquare} title={p.name} tags={[p.objectTypeName, `version ${p.version}`]}
            summary={summaryOf(p, names)}
            actions={<>
              <button type="button" className="fx-btn fx-btn-sm" onClick={() => setEditing(p)} aria-label={`Edit ${p.name}`}>Edit</button>
              <LifecycleButton op="archive_approval_policy" keyName={p.key} label="Archive" />
            </>} />
        ))}
        {data.types.length > 0 && (
          <button type="button" className="sx-pol-new" onClick={() => setEditing("new")}>
            <Plus {...ICON_SM} aria-hidden />New approval policy
          </button>
        )}
      </div>
      {editing && (
        <PolicyEditor key={editing === "new" ? "new" : editing.id} data={data} names={names} takenKeys={policies.map((p) => p.key)}
          policy={editing === "new" ? null : editing} onClose={() => setEditing(null)} />
      )}
    </>
  );
}

function Issue({ at, issues }: { at: string; issues: Record<string, string> }) {
  return issues[at] ? <p className="sx-pol-issue" role="alert" data-anchor={at}>{issues[at]}</p> : null;
}

function PolicyEditor({ data, names, policy, takenKeys, onClose }: {
  data: PolicyEditorData; names: ReturnType<typeof useNames>; policy: PolicyRow | null; takenKeys: string[]; onClose: () => void;
}) {
  const router = useRouter();
  const creating = !policy;
  const [d, setD] = useState<PolicyDraft>(() => (policy ? draftOf(policy) : blankDraft(data.types[0]!.key)));
  const [keyTouched, setKeyTouched] = useState(false);
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [reauth, setReauth] = useState(false);
  const [saving, setSaving] = useState(false);
  const defs = names.defsOf(d.objectType);
  const set = (patch: Partial<PolicyDraft>) => setD((x) => ({ ...x, ...patch }));
  const setStep = (i: number, patch: Partial<StepDraft>) => setD((x) => ({ ...x, steps: x.steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) }));
  const moveStep = (i: number, to: number) => setD((x) => {
    if (to < 0 || to >= x.steps.length) return x;
    const steps = [...x.steps];
    const [s] = steps.splice(i, 1);
    steps.splice(to, 0, s!);
    return { ...x, steps };
  });
  const key = creating ? (keyTouched ? d.key : policyKey(d.name, takenKeys)) : d.key;

  async function save() {
    const draft = { ...d, key };
    const found = check(draft, { creating });
    setIssues(found);
    setProblem(null);
    if (Object.keys(found).length) {
      requestAnimationFrame(() => document.querySelector<HTMLElement>(".sx-pol-issue")?.scrollIntoView({ block: "center", behavior: "smooth" }));
      return;
    }
    const form = new FormData();
    form.set("form", creating ? "approval.create" : "approval.update");
    form.set("key", key);
    form.set("name", draft.name.trim());
    if (creating) form.set("objectType", draft.objectType);
    form.set("definition", JSON.stringify(definitionOf(draft)));
    setSaving(true);
    const res = await attempt(configChangeAction({}, form));
    setSaving(false);
    setReauth(!!res.reauth);
    if (res.error) {
      const placed: Record<string, string> = {};
      const loose: string[] = [];
      for (const i of res.issues ?? []) {
        const a = anchorOf(i.path);
        if (a && a !== "definition") placed[a] = placed[a] ? `${placed[a]} ${i.message}` : i.message;
        else loose.push(i.message);
      }
      setIssues(placed);
      setProblem(Object.keys(placed).length ? (loose.length ? loose.join(" ") : null) : res.error);
      return;
    }
    toast(res.applied ? `Saved ${draft.name.trim()}.` : `${draft.name.trim()} was proposed.`, { tone: res.applied ? "success" : "info", ...(res.applied ? {} : { description: res.notice }) });
    router.refresh();
    onClose();
  }

  const personFields = (defs?.fields ?? []).filter(isPerson);
  const valueFields = (defs?.fields ?? []).filter((f) => !f.archivedAt && !["button", "formula", "lookup", "rollup", "ai", "status"].includes(f.type));

  return (
    <Dialog open onClose={onClose}>
      <DialogContent variant="drawer" side="right" size="lg" className="sx-pol">
        <DrawerHeader title={creating ? "New approval policy" : policy!.name} subtitle={creating ? "Who approves a record, in what order, and what happens when nobody does." : `${policy!.objectTypeName} records · version ${policy!.version}, open requests keep theirs`} />
        <form className="sx-pol-form" noValidate onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <section className="sx-pol-section" aria-labelledby="pol-about">
            <h3 id="pol-about" className="sx-pol-h">About</h3>
            <label className="sx-field-label">Name
              <input className="fx-input" value={d.name} maxLength={200} placeholder="Purchases over £5,000" aria-invalid={!!issues.name || undefined}
                onChange={(e) => set({ name: e.target.value })} autoFocus={creating} />
            </label>
            <Issue at="name" issues={issues} />
            {creating && (
              <div className="sx-pol-row">
                <div className="sx-field-label">For records of
                  <Select label="For records of" value={d.objectType} options={data.types.map((t) => ({ id: t.key, label: t.name }))}
                    onChange={(v) => set({ objectType: v, relevantFields: null, requesterField: "" })} />
                </div>
                <label className="sx-field-label">Key
                  <input className="fx-input wl-mono" value={key} maxLength={63} aria-invalid={!!issues.key || undefined}
                    onChange={(e) => { setKeyTouched(true); set({ key: e.target.value }); }} />
                </label>
              </div>
            )}
            <Issue at="key" issues={issues} />
          </section>

          <section className="sx-pol-section" aria-labelledby="pol-steps">
            <h3 id="pol-steps" className="sx-pol-h">Steps<span className="sx-pol-hint">Each step runs once the one before it has approved.</span></h3>
            <ol className="sx-pol-steps">
              {d.steps.map((s, i) => (
                <StepCard key={s.uid} i={i} s={s} count={d.steps.length} objectType={d.objectType} defs={defs} data={data} names={names} issues={issues}
                  set={(patch) => setStep(i, patch)} move={(to) => moveStep(i, to)}
                  remove={() => setD((x) => ({ ...x, steps: x.steps.filter((_, j) => j !== i) }))} />
              ))}
            </ol>
            <Issue at="steps" issues={issues} />
            <button type="button" className="sx-add-btn sx-pol-add-step" onClick={() => setD((x) => ({ ...x, steps: [...x.steps, newStep(`Step ${x.steps.length + 1}`)] }))}>
              <Plus {...ICON_SM} aria-hidden />Add a step
            </button>
          </section>

          <section className="sx-pol-section" aria-labelledby="pol-time">
            <h3 id="pol-time" className="sx-pol-h"><Clock {...ICON_SM} aria-hidden />When nobody decides</h3>
            <div className="sx-pol-times">
              <DurationField label="Remind the approvers after" value={d.remindAfter} onChange={(v) => set({ remindAfter: v })} at="remindAfter" issues={issues} />
              <DurationField label="Escalate after" value={d.escalateAfter} onChange={(v) => set({ escalateAfter: v })} at="escalateAfter" issues={issues} />
              <DurationField label="Time out after" value={d.timeout} onChange={(v) => set({ timeout: v })} at="timeout" issues={issues} />
            </div>
            <div className="sx-field-label">Escalate to</div>
            <WhoList who={d.escalateTo.map((t) => ({ ...t, kind: "required" as const }))} objectType={d.objectType} names={names} issues={issues} at="escalateTo"
              onRemove={(j) => set({ escalateTo: d.escalateTo.filter((_, k) => k !== j) })} />
            <Issue at="escalateTo" issues={issues} />
            <AddWho label="Add who it escalates to" data={data} defs={defs} names={names} internalOnly
              onAdd={(a) => set({ escalateTo: [...d.escalateTo, (({ kind: _k, ...t }) => t)(a) as Target] })} />
          </section>

          <details className="sx-pol-section sx-pol-more" open={!!(d.relevantFields || d.requesterField || d.agentVoters.length) || undefined}>
            <summary className="sx-pol-h">More settings</summary>
            <div className="sx-field-label">Edits that ask again
              <Segmented label="Edits that ask again" size="sm" value={d.relevantFields ? "chosen" : "any"}
                options={[{ value: "any", label: "Any change" }, { value: "chosen", label: "Only these fields" }]}
                onValueChange={(v) => set({ relevantFields: v === "any" ? null : d.relevantFields ?? [] })} />
            </div>
            <p className="sx-panel-note">{d.relevantFields ? "A change to one of these starts the approval again." : "A change to any field but a status or a calculated one starts the approval again."}</p>
            {d.relevantFields && (
              <div className="sx-pol-checks">
                {valueFields.map((f) => (
                  <label key={f.key} className="sx-check-row"><input type="checkbox" className="sx-check" checked={d.relevantFields!.includes(f.key)}
                    onChange={(e) => set({ relevantFields: e.target.checked ? [...d.relevantFields!, f.key] : d.relevantFields!.filter((k) => k !== f.key) })} />{f.name}</label>
                ))}
              </div>
            )}
            <Issue at="relevantFields" issues={issues} />
            <div className="sx-field-label">Who asked is in
              <Select label="Who asked is in" value={d.requesterField} clearable placeholder="Whoever asks for the approval"
                options={personFields.map((f) => ({ id: f.key, label: f.name }))} onChange={(v) => set({ requesterField: v })} />
            </div>
            <Issue at="requesterField" issues={issues} />
            <div className="sx-field-label">Agents who may vote
              <span className="sx-pol-hint">An agent never approves unless it is named here and asked in a step.</span>
            </div>
            <ul className="sx-pol-who">
              {d.agentVoters.map((id, j) => (
                <li key={id} className="sx-pol-who-row">
                  <Face name={data.people.find((p) => p.id === id)?.name ?? "Agent"} agent size="xs" />
                  <span className="sx-pol-who-name">{data.people.find((p) => p.id === id)?.name ?? "An agent no longer here"}</span>
                  <button type="button" className="sx-icon-btn sx-icon-btn-xs" aria-label={`Remove ${data.people.find((p) => p.id === id)?.name ?? "agent"}`}
                    onClick={() => set({ agentVoters: d.agentVoters.filter((x) => x !== id) })}><X {...ICON_SM} aria-hidden /></button>
                  <Issue at={`agentVoters.${j}`} issues={issues} />
                </li>
              ))}
            </ul>
            {data.people.some((p) => p.kind === "agent" && !d.agentVoters.includes(p.id)) && (
              <div className="sx-pol-add-inline">
                <Select label="Add an agent" value="" placeholder="Add an agent…"
                  options={personOptions(data.people.filter((p) => p.kind === "agent" && !d.agentVoters.includes(p.id)))}
                  onChange={(v) => v && set({ agentVoters: [...d.agentVoters, v] })} />
              </div>
            )}
          </details>

          {problem && <p className="sx-labels-error" role="alert">{problem}{reauth && <> <Link href="/reauth" target="_blank">Confirm it&apos;s you</Link></>}</p>}
          <div className="sx-pol-foot">
            <button type="button" className="fx-btn fx-btn-ghost" onClick={onClose} disabled={saving}>Cancel</button>
            <button type="submit" className="fx-btn fx-btn-primary" disabled={saving}>{saving ? "Saving…" : creating ? "Add policy" : "Save policy"}</button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function StepCard({ i, s, count, objectType, defs, data, names, issues, set, move, remove }: {
  i: number; s: StepDraft; count: number; objectType: string; defs: ObjectTypeDef | null; data: PolicyEditorData; names: ReturnType<typeof useNames>;
  issues: Record<string, string>; set: (patch: Partial<StepDraft>) => void; move: (to: number) => void; remove: () => void;
}) {
  const required = s.approvers.filter((a) => a.kind === "required").length;
  const rules = s.condition ? countRules(s.condition) : 0;
  return (
    <li className="sx-pol-step" aria-label={`Step ${i + 1}: ${s.name || "untitled"}`}>
      <div className="sx-pol-step-head">
        <span className="sx-pol-step-n" aria-hidden="true">{i + 1}</span>
        <input className="sx-pol-step-name" aria-label={`Name of step ${i + 1}`} value={s.name} maxLength={200} placeholder="Name this step"
          onChange={(e) => set({ name: e.target.value })} />
        <span className="sx-pol-step-tools">
          <button type="button" className="sx-icon-btn sx-icon-btn-xs" aria-label={`Move step ${i + 1} up`} disabled={i === 0} onClick={() => move(i - 1)}><ArrowUp {...ICON_SM} aria-hidden /></button>
          <button type="button" className="sx-icon-btn sx-icon-btn-xs" aria-label={`Move step ${i + 1} down`} disabled={i === count - 1} onClick={() => move(i + 1)}><ArrowDown {...ICON_SM} aria-hidden /></button>
          <button type="button" className="sx-icon-btn sx-icon-btn-xs" aria-label={`Remove step ${i + 1}`} disabled={count === 1} onClick={remove}><Trash2 {...ICON_SM} aria-hidden /></button>
        </span>
      </div>
      <Issue at={`steps.${i}`} issues={issues} />
      <div className="sx-field-label">Who approves</div>
      <WhoList who={s.approvers} objectType={objectType} names={names} issues={issues} at={`steps.${i}.approvers`}
        onKind={(j, kind) => set({ approvers: s.approvers.map((a, k) => (k === j ? { ...a, kind } : a)) })}
        onRemove={(j) => set({ approvers: s.approvers.filter((_, k) => k !== j) })} />
      <Issue at={`steps.${i}.approvers`} issues={issues} />
      <AddWho label={`Add an approver to step ${i + 1}`} data={data} defs={defs} names={names}
        onAdd={(a) => set({ approvers: [...s.approvers, a] })} />
      <div className="sx-pol-row sx-pol-step-rules">
        <label className="sx-field-label">Approvals needed
          <span className="sx-pol-min">
            <input className="fx-input fx-input-sm" type="number" min={1} max={50} value={s.min} aria-invalid={!!issues[`steps.${i}.min`] || undefined}
              onChange={(e) => set({ min: Math.trunc(Number(e.target.value)) })} />
            <span className="sx-pol-hint">{required === 1 && s.min === 1 ? "of 1 required approver" : `from the required approvers${s.approvers.some((a) => a.by === "team" || a.by === "role") ? " (a team or role counts each person)" : ""}`}</span>
          </span>
        </label>
        <div className="sx-field-label">Ask them
          <Segmented label={`Ask step ${i + 1}'s approvers`} size="sm" value={s.ordering}
            options={[{ value: "parallel", label: "All at once" }, { value: "sequential", label: "One after another" }]}
            onValueChange={(v) => set({ ordering: v as StepDraft["ordering"] })} />
        </div>
      </div>
      <Issue at={`steps.${i}.min`} issues={issues} />
      <div className="sx-pol-only">
        {s.condition ? (
          <div className="sx-pol-cond" role="group" aria-label={`Only if, step ${i + 1}`}>
            {defs ? <FilterBody defs={defs} people={data.people} bindings={false} title="Only ask when the record matches" set={s.condition}
              update={(c: RuleSet) => set({ condition: c })} />
              : <p className="sx-panel-note">This step has a condition on fields you can&apos;t see here; saving keeps it.</p>}
            <button type="button" className="fx-btn fx-btn-ghost fx-btn-xs" onClick={() => set({ condition: null })}>Always run this step</button>
          </div>
        ) : (
          <button type="button" className="sx-add-btn" onClick={() => set({ condition: { join: "all", items: [{ kind: "rule", left: "a.title", op: "contains", value: null }], rest: [] } })}>
            <Filter {...ICON_SM} aria-hidden />Only run this step when…
          </button>
        )}
        {s.condition && rules === 0 && <p className="sx-pol-hint">Add a rule, or the step always runs.</p>}
        <Issue at={`steps.${i}.condition`} issues={issues} />
      </div>
    </li>
  );
}

const ICONS: Record<string, typeof User> = { user: User, team: Users, role: ShieldCheck, person_field: UserRoundCog, linked_person_field: UserRoundCog, client: Building2, email: AtSign };

function WhoList({ who, objectType, names, issues, at, onKind, onRemove }: {
  who: Approver[]; objectType: string; names: ReturnType<typeof useNames>; issues: Record<string, string>; at: string;
  onKind?: (j: number, kind: ApproverKind) => void; onRemove: (j: number) => void;
}) {
  if (!who.length) return <p className="sx-pol-none">Nobody yet.</p>;
  return (
    <ul className="sx-pol-who">
      {who.map((a, j) => {
        const label = names.target(objectType, a);
        const Icon = ICONS[a.by] ?? User;
        const outside = a.by === "client" || a.by === "email";
        return (
          <li key={j} className="sx-pol-who-row" data-invalid={issues[`${at}.${j}`] ? "" : undefined}>
            {a.by === "user" ? <Face name={label} size="xs" /> : <span className="sx-pol-who-icon" aria-hidden="true"><Icon {...ICON_SM} /></span>}
            <span className="sx-pol-who-name">{label}{outside && <span className="sx-pol-outside">Outside, by email</span>}</span>
            {onKind && (
              <Select label={`How ${label} decides`} value={a.kind}
                options={(outside ? ["required", "optional"] as const : ["required", "optional", "comment_only"] as const).map((k) => ({ id: k, label: KIND_WORDS[k] }))}
                onChange={(v) => onKind(j, v as ApproverKind)} />
            )}
            <button type="button" className="sx-icon-btn sx-icon-btn-xs" aria-label={`Remove ${label}`} onClick={() => onRemove(j)}><X {...ICON_SM} aria-hidden /></button>
            <Issue at={`${at}.${j}`} issues={issues} />
          </li>
        );
      })}
    </ul>
  );
}

type AddKind = "user" | "team" | "role" | "person_field" | "linked_person_field" | "client" | "email";

/** An outside approver's address is written here, never read from the record. */
function AddWho({ label, data, defs, names, onAdd, internalOnly = false }: {
  label: string; data: PolicyEditorData; defs: ObjectTypeDef | null; names: ReturnType<typeof useNames>; onAdd: (a: Approver) => void; internalOnly?: boolean;
}) {
  const [kind, setKind] = useState<AddKind | null>(null);
  const [link, setLink] = useState("");
  const [address, setAddress] = useState("");
  const done = (a: Approver) => { onAdd(a); setKind(null); setLink(""); setAddress(""); };
  const personFields = (defs?.fields ?? []).filter(isPerson);
  const links = (defs?.fields ?? []).filter((f) => !f.archivedAt && f.type === "link" && f.options.targetObjectTypeId && names.byId(f.options.targetObjectTypeId)?.fields.some(isPerson));
  const kinds: Array<[AddKind, string]> = [
    ["user", "A person"], ["team", "A team"], ["role", "Everyone with a role"],
    ...(personFields.length ? [["person_field", "A person on the record"] as [AddKind, string]] : []),
    ...(links.length ? [["linked_person_field", "A person on a linked record"] as [AddKind, string]] : []),
    ...(internalOnly ? [] : [["client", "The record's client contacts"], ["email", "An outside email address"]] as Array<[AddKind, string]>),
  ];
  let picker: ReactNode = null;
  switch (kind) {
    case "user": picker = <Select label="Person" value="" placeholder="Choose a person…" options={personOptions(data.people.filter((p) => p.kind !== "agent"))}
      onChange={(v) => v && done({ by: "user", principal: v, kind: "required" })} />; break;
    case "team": picker = data.teams.length
      ? <Select label="Team" value="" placeholder="Choose a team…" options={data.teams.map((t) => ({ id: t.key, label: t.name }))} onChange={(v) => v && done({ by: "team", team: v, kind: "required" })} />
      : <p className="sx-pol-hint">This workspace has no teams yet: make one under Settings, Teams.</p>; break;
    case "role": picker = <Select label="Role" value="" placeholder="Choose a role…" options={[{ id: "admin", label: VISIBILITY_COPY.admins.chip }, { id: "member", label: "Members" }]}
      onChange={(v) => v && done({ by: "role", role: v as "admin" | "member", kind: "required" })} />; break;
    case "person_field": picker = <Select label="Person field" value="" placeholder="Choose a field…" options={personFields.map((f) => ({ id: f.key, label: f.name }))}
      onChange={(v) => v && done({ by: "person_field", field: v, kind: "required" })} />; break;
    case "linked_person_field": {
      const l = links.find((f) => f.key === link);
      const target = l?.options.targetObjectTypeId ? names.byId(l.options.targetObjectTypeId) : null;
      picker = <>
        <Select label="Linked record" value={link} placeholder="Through which link…" options={links.map((f) => ({ id: f.key, label: f.name }))} onChange={setLink} />
        {target && <Select label="Its person field" value="" placeholder="Its person field…" options={target.fields.filter(isPerson).map((f) => ({ id: f.key, label: f.name }))}
          onChange={(v) => v && done({ by: "linked_person_field", link, field: v, kind: "required" })} />}
      </>;
      break;
    }
    case "email": picker = <>
      <input className="fx-input fx-input-sm" type="email" aria-label="Their email address" placeholder="name@example.com" value={address} autoFocus
        onChange={(e) => setAddress(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (address.trim()) done({ by: "email", address: address.trim(), kind: "required" }); } }} />
      <button type="button" className="fx-btn fx-btn-sm" disabled={!address.trim()} onClick={() => done({ by: "email", address: address.trim(), kind: "required" })}>Add</button>
    </>; break;
    default: picker = null;
  }
  return (
    <div className="sx-pol-add">
      {kind === null ? (
        <Select label={label} value="" placeholder={internalOnly ? "Add who it escalates to…" : "Add an approver…"} options={kinds.map(([id, l]) => ({ id, label: l }))}
          onChange={(v) => { if (v === "client") done({ by: "client", kind: "required" }); else setKind(v as AddKind); }} />
      ) : (
        <div className="sx-pol-add-inline">
          {picker}
          <button type="button" className="fx-btn fx-btn-ghost fx-btn-xs" onClick={() => { setKind(null); setLink(""); }}>Cancel</button>
        </div>
      )}
      {kind === "email" && <p className="sx-pol-hint">They decide by an emailed link and see only what the record&apos;s board shows clients. The address is written in the policy, never read from the record.</p>}
    </div>
  );
}

function DurationField({ label, value, onChange, at, issues }: { label: string; value: Duration; onChange: (d: Duration) => void; at: string; issues: Record<string, string> }) {
  return (
    <div className="sx-pol-dur">
      <span className="sx-field-label">{label}</span>
      <span className="sx-pol-dur-row">
        <input className="fx-input fx-input-sm" type="number" min={1} max={10000} aria-label={`${label}: how many`} value={value.amount} aria-invalid={!!issues[at] || undefined}
          onChange={(e) => onChange({ ...value, amount: Math.trunc(Number(e.target.value)) })} />
        <Select label={`${label}: unit`} value={value.unit} options={[{ id: "minutes", label: "minutes" }, { id: "hours", label: "hours" }, { id: "days", label: "days" }]}
          onChange={(v) => onChange({ ...value, unit: v as Duration["unit"] })} />
      </span>
      <Issue at={at} issues={issues} />
    </div>
  );
}
