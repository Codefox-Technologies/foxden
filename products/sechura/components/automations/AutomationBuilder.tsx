"use client";

import { useActionState, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { attempting } from "@/lib/ui/attempt";
import { Alert } from "@/packages/brand/react/Notice";
import { Card } from "@/packages/brand/react/controls";
import type { BuilderModel, BuilderField } from "@/lib/automations/view/builder";
import {
  actionLabel, actionsForType, definitionOf, draftGap, draftParts, EDITABLE_ACTIONS, freeStepName, keyFromName, LOOKUP_TYPES, newAction, NO_VALUE, OPERATORS, opOf,
  RESPONSE_FIELD_TYPES, stageFieldDefault, stagesFor, stepsFor, suiteEventId, suiteTrigger, triggerForType, TRIGGERS, withOnly,
  type Draft, type DraftCondition, type Json, type SuiteEventOption,
} from "@/lib/ui/automations";
import { proposeAutomationAction, type BuilderState } from "@/app/(work)/automations/actions";
import { Select } from "@/components/ui/Select";
import type { PickOption } from "@/components/ui/Picker";
import { personOptions } from "@/components/people/Who";
import { AiStepEditor } from "./AiStepEditor";
import { AiMark } from "./AiFlow";
import "./automations.css";

const opt = (id: string, label: string, hint?: string): PickOption => (hint ? { id, label, hint } : { id, label });
const proposeSafely = attempting(proposeAutomationAction);

/** Each step's own key, kept as it is edited and moved: by its place in the list, a moved step left its JSON behind on another. */
const stepKeys = new WeakMap<Json, number>();
let lastStepKey = 0;
function stepKey(a: Json): number {
  if (!stepKeys.has(a)) stepKeys.set(a, ++lastStepKey);
  return stepKeys.get(a)!;
}

/**
 * Saving publishes at once only when the person may approve it and nothing it carries needs reading first.
 * Steps the form can't edit in place are edited as JSON.
 */
export function AutomationBuilder({ model, initial, previous }: { model: BuilderModel; initial: Draft; previous?: { name: string; boards: string[] } }) {
  const [d, setD] = useState<Draft>(initial);
  const [keyTouched, setKeyTouched] = useState(initial.mode === "update");
  const [json, setJson] = useState<string | null>(null);
  const [saved, propose, saving] = useActionState<BuilderState, FormData>(proposeSafely, {});
  const type = model.types.find((t) => t.key === d.objectType);
  const fields = useMemo(() => type?.fields ?? [], [type]);
  const boards = model.boards.filter((b) => b.objectType === d.objectType);
  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }));

  let jsonError: string | null = null;
  let definition: Json;
  if (json !== null) {
    try { definition = JSON.parse(json) as Json; } catch { definition = {}; jsonError = "That isn't valid JSON."; }
  } else definition = definitionOf(d, fields);
  // Every board unticked means what the form says it does: each board of the type that isn't private.
  const every = !!previous?.boards.length && !d.boards.length;
  const op = opOf(every ? { ...d, boards: boards.filter((b) => !b.private).map((b) => b.key) } : d, fields, previous);
  if (json !== null && !jsonError) {
    if (op.op === "create_automation") op.definition = definition; else (op.set as Json).definition = definition;
  }
  // A button that can't be pressed says why, beside it and on hover; a blank still to fill is named.
  const gap = json === null && d.objectType ? draftGap(d) : null;
  const notReady = !d.objectType ? "Pick the record type first." : jsonError ? "Fix the JSON first." : gap ?? (!d.name.trim() ? "Name the automation first."
    : !d.key ? "Give it an ID first." : every && boards.every((b) => b.private) ? "Pick a board first." : null);
  const ready = !notReady;

  return (
    <div className="wl-auto-builder sx-recipe-builder">
      <Card className="sx-recipe">
        <div className="sx-recipe-title">
          <input className="sx-recipe-name" value={d.name} maxLength={200} required aria-label="Automation name" placeholder="Name this automation"
            onChange={(e) => set({ name: e.target.value, ...(keyTouched ? {} : { key: keyFromName(e.target.value) }) })} />
          <label className="sx-recipe-key" title="Made from the name; it names this automation in links and over MCP"><span aria-hidden>ID</span>
            <input className="fx-input fx-input-sm wl-mono" value={d.key} disabled={d.mode === "update"} pattern="[a-z][a-z0-9_]{0,62}" aria-label="Automation key" placeholder="made_from_the_name"
              onChange={(e) => { setKeyTouched(true); set({ key: e.target.value }); }} />
          </label>
        </div>

        {json === null ? (
          <ol className="sx-clauses">
            <li className="sx-clause" data-clause="when">
              <h2 className="sx-clause-badge">When</h2>
              <div className="sx-clause-body">
                <div className="sx-sentence">
                  <span className="sx-word">a</span>
                  <Select label="Record type" value={d.objectType} disabled={d.mode === "update"} options={model.types.map((t) => opt(t.key, t.name))}
                    onChange={(v) => { const f = model.types.find((t) => t.key === v)?.fields ?? []; set({ objectType: v, boards: [], conditions: [], trigger: triggerForType(d.trigger, f), actions: actionsForType(d.actions, f) }); }} />
                  <TriggerEditor trigger={d.trigger} fields={fields} model={model} objectType={d.objectType} onChange={(trigger) => set({ trigger })} />
                </div>
              </div>
            </li>
            <li className="sx-clause" data-clause="if">
              <h2 className="sx-clause-badge">Only if</h2>
              <div className="sx-clause-body">
                {d.customCondition ? (
                  <p className="wl-muted">This automation has a condition the form can&apos;t show. <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost" onClick={() => setJson(JSON.stringify(definition, null, 2))}>Edit it as JSON</button></p>
                ) : (
                  <Conditions d={d} fields={fields} people={model.people} set={set} />
                )}
              </div>
            </li>
            <li className="sx-clause" data-clause="then">
              <h2 className="sx-clause-badge">Then</h2>
              <div className="sx-clause-body">
                {d.actions.map((a, i) => (
                  <ActionCard key={stepKey(a)} a={a} i={i} count={d.actions.length} fields={fields} model={model} objectType={d.objectType} triggerKind={String(d.trigger.kind ?? "")}
                    earlier={d.actions.slice(0, i).map((x) => x.as).filter((x): x is string => typeof x === "string" && !!x)}
                    onChange={(x) => { stepKeys.set(x, stepKey(a)); set({ actions: d.actions.map((y, j) => (j === i ? x : y)) }); }}
                    onMove={(to) => { const xs = [...d.actions]; const [m] = xs.splice(i, 1); xs.splice(to, 0, m!); set({ actions: xs }); }}
                    onRemove={() => set({ actions: d.actions.filter((_, j) => j !== i) })} />
                ))}
                <div className="sx-sentence sx-add-step">
                  <Select label="Add a step" value="" placeholder={d.actions.length ? "Add another step" : "Add a step"} disabled={!d.objectType}
                    options={stepsFor(String(d.trigger.kind ?? "")).map(([k, l]) => opt(k, l))}
                    onChange={(v) => {
                      if (!v) return;
                      const a = newAction(v, fields);
                      set({ actions: [...d.actions, v === "ai_step" ? { ...a, as: freeStepName(d.actions) } : a] });
                    }} />
                </div>
              </div>
            </li>
          </ol>
        ) : (
          <div className="sx-recipe-json">
            <h2 className="wl-auto-section-head">Definition (JSON)</h2>
            <textarea className="fx-textarea wl-auto-json" rows={18} value={json} aria-label="Definition as JSON" onChange={(e) => setJson(e.target.value)} />
            {jsonError && <p role="alert" className="fx-error">{jsonError}</p>}
            <div className="wl-row">
              <button type="button" className="fx-btn fx-btn-sm" disabled={!!jsonError}
                onClick={() => { const p = draftParts(definition as never, fields); setD((x) => ({ ...x, ...p })); setJson(null); }}>Back to the form</button>
            </div>
          </div>
        )}

        {boards.length > 0 && (
          <div className="sx-recipe-live">
            <fieldset className="wl-auto-checks sx-choice sx-recipe-boards" aria-label="Boards">
              <legend className="sx-auto-legend">On these boards {!d.boards.length && <span className="wl-muted">(none picked: every board of this type that isn&apos;t private)</span>}</legend>
              {boards.map((b) => (
                <label key={b.key} className="sx-choice-opt">
                  <input type="checkbox" checked={d.boards.includes(b.key)} onChange={(e) => set({ boards: e.target.checked ? [...d.boards, b.key] : d.boards.filter((x) => x !== b.key) })} />
                  <span>{b.name}{b.private ? " (private)" : ""}</span>
                </label>
              ))}
            </fieldset>
          </div>
        )}
      </Card>

      {json === null && (
        <details className="sx-recipe-more">
          <summary className="wl-muted">Edit the whole definition as JSON</summary>
          <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost" onClick={() => setJson(JSON.stringify(definition, null, 2))}>Open the JSON editor</button>
        </details>
      )}

      {saved.error && (
        <Alert tone="danger" live="assertive" title={saved.error}>
          {saved.reauth && <Link href="/reauth" target="_blank">Confirm it&apos;s you</Link>}
          {saved.issues && saved.issues.length > 1 ? <ul className="wl-auto-issues">{saved.issues.slice(1).map((x, i) => <li key={i}>{x}</li>)}</ul> : null}
        </Alert>
      )}

      <div className="wl-auto-foot">
        <span className="wl-spacer" />
        {notReady && <span className="wl-muted sx-auto-why">{notReady}</span>}
        <form action={propose}>
          <input type="hidden" name="op" value={JSON.stringify(op)} />
          <input type="hidden" name="summary" value={`${d.mode === "create" ? "New automation" : "Change automation"}: ${d.name}`} />
          <button type="submit" className="fx-btn fx-btn-primary" disabled={!ready || saving} title={notReady ?? undefined}>{saving ? "Saving…" : "Save"}</button>
        </form>
      </div>
    </div>
  );
}

const statusFields = (fields: BuilderField[]) => fields.filter((f) => f.stages);

function TriggerEditor({ trigger, fields, model, objectType, onChange }: { trigger: Json; fields: BuilderField[]; model: BuilderModel; objectType: string; onChange: (t: Json) => void }) {
  const kind = String(trigger.kind ?? "");
  const set = (p: Json) => onChange({ ...trigger, ...p });
  const pick = (k: string): Json => {
    switch (k) {
      case "record.field_matches": return { kind: k, where: { op: "is_not_empty", left: { field: fields[0]?.key ?? "" } } };
      case "record.idle": return { kind: k, for: { amount: 3, unit: "days" } };
      case "date.reached": return { kind: k, field: fields.find((f) => f.type === "date" || f.type === "datetime")?.key ?? "" };
      case "record.stage_changed": { const field = stageFieldDefault(fields); return field ? { kind: k, field } : { kind: k }; }
      case "schedule": return { kind: k, cron: "0 9 * * 1-5" };
      case "manual": return { kind: k, label: "Run" };
      case "approval.resolved": return { kind: k, outcome: "approved" };
      case "webhook.received": return { kind: k, endpoint: model.endpoints[0] ?? "" };
      case "email.received": return { kind: k, mailbox: model.mailboxes[0] ?? "" };
      case "suite.event": return suiteTrigger(model.suiteEvents[0] ?? { source: "", event: "" });
      default: return { kind: k };
    }
  };
  // Another app's events come through Foxden Admin: without it the trigger is not offered (one already chosen still shows).
  // Nothing in the app presses a "manual" automation yet, so one made now could never run (one already chosen still shows).
  const offered = TRIGGERS.flatMap((g) => g.kinds.filter(([k]) => kind === k || (k === "suite.event" ? model.suiteEvents.length > 0 : k !== "manual")).map(([k, l]) => opt(k, l, g.group)));
  return (
    <div className="wl-auto-inline">
      <label>
        <Select label="Trigger" value={kind} disabled={!objectType} options={offered} onChange={(v) => onChange(pick(v))} />
      </label>
      {kind === "record.updated" && (
        <label>in
          <Select label="Changed field" value={(trigger.fields as string[] | undefined)?.[0] ?? ""}
            options={[opt("", "Any field"), ...fields.filter((f) => !f.computed).map((f) => opt(f.key, f.name))]}
            onChange={(v) => set({ fields: v ? [v] : undefined })} />
        </label>
      )}
      {kind === "record.stage_changed" && statusFields(fields).length > 1 && (
        <label>in
          <Select label="Status field" value={String(trigger.field ?? "")}
            options={[opt("", "Any status"), ...statusFields(fields).map((f) => opt(f.key, f.name))]}
            onChange={(v) => set({ field: v || undefined, from: undefined, to: undefined })} />
        </label>
      )}
      {kind === "record.stage_changed" && (["from", "to"] as const).map((side) => (
        <label key={side}>{side === "from" ? "from" : "to"}
          <Select label={side === "from" ? "From stage" : "To stage"} value={String(trigger[side] ?? "")}
            options={[opt("", "Any stage"), ...stagesFor(fields, trigger.field).map((s) => opt(s.key, s.label))]} onChange={(v) => set({ [side]: v || undefined })} />
        </label>
      ))}
      {kind === "record.field_matches" && !isLeaf(trigger.where, fields) && <span className="wl-muted">that the form can&apos;t show. Edit the whole definition as JSON, below, to change it.</span>}
      {kind === "record.field_matches" && isLeaf(trigger.where, fields) && (
        <ConditionRow c={leafOf(trigger.where, fields)} fields={fields} people={model.people} onChange={(c) => set({ where: leaf(c, fields) })} />
      )}
      {kind === "record.idle" && <DurationInput value={trigger.for as Json} onChange={(v) => set({ for: v })} />}
      {kind === "date.reached" && (
        <>
          <label>on its
            <Select label="Date field" value={String(trigger.field ?? "")} options={fields.filter((f) => f.type === "date" || f.type === "datetime").map((f) => opt(f.key, f.name))}
              onChange={(v) => set({ field: v })} />
          </label>
          <label>offset
            <input className="fx-input sx-input-short" value={String(trigger.offset ?? "")} aria-label="Offset" placeholder="-2bd, +3d, 4h" onChange={(e) => set({ offset: e.target.value || undefined })} />
          </label>
        </>
      )}
      {kind === "schedule" && <label>on the cron schedule<input className="fx-input wl-mono sx-input-short" value={String(trigger.cron ?? "")} aria-label="Cron" title="Workspace time" onChange={(e) => set({ cron: e.target.value })} /></label>}
      {kind === "manual" && <label>labelled<input className="fx-input" value={String(trigger.label ?? "")} aria-label="Button label" onChange={(e) => set({ label: e.target.value })} /></label>}
      {kind === "approval.resolved" && (
        <label>with outcome
          <Select label="Outcome" value={String(trigger.outcome ?? "any")} options={["any", "approved", "rejected", "timed_out", "cancelled"].map((o) => opt(o, o.replace("_", " ")))}
            onChange={(v) => set({ outcome: v })} />
        </label>
      )}
      {(kind === "sla.warning" || kind === "sla.breached") && (
        <label>under
          <Select label="SLA policy" value={String(trigger.policy ?? "")} options={[opt("", "Any"), ...model.slaPolicies.filter((p) => p.objectType === objectType).map((p) => opt(p.id, p.name))]}
            onChange={(v) => set({ policy: v || undefined })} />
        </label>
      )}
      {kind === "webhook.received" && <KeyPicker label="Endpoint" word="at" value={String(trigger.endpoint ?? "")} options={model.endpoints} onChange={(v) => set({ endpoint: v })} />}
      {kind === "email.received" && <KeyPicker label="Mailbox" word="at" value={String(trigger.mailbox ?? "")} options={model.mailboxes} onChange={(v) => set({ mailbox: v })} />}
      {(kind === "webhook.received" || kind === "email.received") && <p className="wl-muted">An inbound event comes from outside: its sender isn't verified, so don't route on it. A step's text can use {kind === "email.received" ? <><span className="wl-mono">{"{{trigger.subject}}"}</span> and <span className="wl-mono">{"{{trigger.text}}"}</span></> : <>a value it sends by its name, such as <span className="wl-mono">{"{{trigger.order_no}}"}</span></>}.</p>}
      {kind === "suite.event" && <SuiteEventEditor trigger={trigger} events={model.suiteEvents} onChange={onChange} />}
    </div>
  );
}

function SuiteEventEditor({ trigger, events, onChange }: { trigger: Json; events: SuiteEventOption[]; onChange: (t: Json) => void }) {
  const id = suiteEventId(trigger);
  const chosen = events.find((e) => suiteEventId(e) === id);
  const only = (trigger.only ?? {}) as Json;
  return (
    <>
      <label>namely
        <Select label="Event" value={id}
          options={[...events.map((e) => opt(suiteEventId(e), e.label)), ...(chosen || id === "." ? [] : [opt(id, `${String(trigger.event)} from ${String(trigger.source)}`)])]}
          onChange={(v) => { const e = events.find((x) => suiteEventId(x) === v); if (e) onChange(suiteTrigger(e)); }} />
      </label>
      {chosen?.filters.map((f) => (
        <label key={f.key}>{f.label}
          {f.choices
            ? <Select label={f.label} value={String(f.choices.findIndex((c) => c.value === only[f.key]))}
                options={[opt("-1", f.any), ...f.choices.map((c, i) => opt(String(i), c.label))]}
                onChange={(v) => onChange(withOnly(trigger, f.key, f.choices![Number(v)]?.value))} />
            : <input className="fx-input wl-mono sx-input-short" value={String(only[f.key] ?? "")} aria-label={f.label} placeholder={f.any}
                onChange={(e) => onChange(withOnly(trigger, f.key, e.target.value.trim()))} />}
        </label>
      ))}
      <p className="wl-muted">{chosen
        ? "The event carries ids, not names. A step reads them as {{trigger.id}} and, where the record has a page, {{trigger.url}}."
        : events.length ? "No app sends this event yet, so this automation does not run."
        : "Other apps' events come through Foxden Admin, and this server is not connected to it, so this automation does not run."}</p>
    </>
  );
}

function KeyPicker({ label, word = label, value, options, onChange }: { label: string; word?: string; value: string; options: string[]; onChange: (v: string) => void }) {
  return options.length ? (
    <label>{word}
      <Select label={label} value={value} options={options.map((o) => opt(o, o))} onChange={onChange} />
    </label>
  ) : <label>{word}<input className="fx-input wl-mono sx-input-short" value={value} aria-label={label} onChange={(e) => onChange(e.target.value)} /></label>;
}

function DurationInput({ value, onChange, units = ["minutes", "hours", "days", "business_days"] }: { value: Json | undefined; onChange: (v: Json) => void; units?: string[] }) {
  const v = value ?? { amount: 1, unit: "days" };
  return (
    <>
      <label>for<input className="fx-input sx-input-num" type="number" min={1} max={10000} value={Number(v.amount)} aria-label="Amount" onChange={(e) => onChange({ ...v, amount: Math.max(1, Number(e.target.value) || 1) })} /></label>
      <label>
        <Select label="Unit" value={String(v.unit)} options={units.map((u) => opt(u, u.replace("_", " ")))} onChange={(unit) => onChange({ ...v, unit })} />
      </label>
    </>
  );
}

function leafOf(c: unknown, fields: BuilderField[]): DraftCondition {
  return draftParts({ trigger: {}, conditions: c, actions: [] }, fields).conditions[0] ?? { field: fields[0]?.key ?? "", op: "is_not_empty", value: "" };
}
function isLeaf(c: unknown, fields: BuilderField[]): boolean {
  const p = draftParts({ trigger: {}, conditions: c, actions: [] }, fields);
  return !p.customCondition && p.conditions.length === 1;
}
function leaf(c: DraftCondition, fields: BuilderField[]): unknown {
  return (definitionOf({ conditions: [c], match: "all", customCondition: null, actions: [], trigger: {} } as unknown as Draft, fields).conditions);
}

function Conditions({ d, fields, people, set }: { d: Draft; fields: BuilderField[]; people: BuilderModel["people"]; set: (p: Partial<Draft>) => void }) {
  const joiner = d.match === "any" ? "or" : "and";
  return (
    <>
      {!d.conditions.length && <p className="sx-word sx-always">Every time, with no conditions.</p>}
      {d.conditions.length > 1 && (
        <div className="sx-sentence">
          <label>matching
            <Select label="Match" value={d.match} options={[opt("all", "all of these"), opt("any", "any of these")]} onChange={(v) => set({ match: v as "all" | "any" })} />
          </label>
        </div>
      )}
      {d.conditions.map((c, i) => (
        <div key={i} className="sx-sentence sx-cond">
          {i > 0 && <span className="sx-word sx-joiner">{joiner}</span>}
          <ConditionRow c={c} fields={fields} people={people} onChange={(x) => set({ conditions: d.conditions.map((y, j) => (j === i ? x : y)) })} />
          <button type="button" className="fx-btn fx-btn-xs fx-btn-ghost fx-btn-icon sx-cond-remove" aria-label="Remove condition" onClick={() => set({ conditions: d.conditions.filter((_, j) => j !== i) })}><Trash2 size={14} aria-hidden /></button>
        </div>
      ))}
      <div className="sx-sentence">
        <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost sx-add" disabled={!fields.length}
          onClick={() => set({ conditions: [...d.conditions, { field: fields[0]?.key ?? "", op: "eq", value: "" }] })}><Plus size={14} aria-hidden /> Add a condition</button>
      </div>
    </>
  );
}

function ValueInput({ f, value, onChange, label = "Value", allowTemplate = false, people }: { f: BuilderField | undefined; value: string; onChange: (v: string) => void; label?: string; allowTemplate?: boolean; people?: BuilderModel["people"] }) {
  // A condition on a person compares ids: typed text would never match.
  if (people && (f?.type === "person" || f?.type === "people")) return <Select label={label} value={value} clearable options={personOptions(people)} onChange={onChange} />;
  if (f?.stages) return <Select label={label} value={value} clearable options={f.stages.map((s) => opt(s.key, s.label))} onChange={onChange} />;
  if (f?.choices && !allowTemplate) return <Select label={label} value={value} clearable options={f.choices.map((c) => opt(c.label, c.label))} onChange={onChange} />;
  if (f?.type === "checkbox") return <Select label={label} value={value === "true" ? "true" : "false"} options={[opt("true", "Yes"), opt("false", "No")]} onChange={onChange} />;
  return <input className="fx-input" value={value} aria-label={label} placeholder={allowTemplate ? "Text, or {{record.title}}…" : undefined} onChange={(e) => onChange(e.target.value)} />;
}

function ConditionRow({ c, fields, people, onChange }: { c: DraftCondition; fields: BuilderField[]; people: BuilderModel["people"]; onChange: (c: DraftCondition) => void }) {
  const f = fields.find((x) => x.key === c.field);
  return (
    <div className="wl-auto-inline">
      <label>
        <Select label="Condition field" value={c.field} options={fields.filter((x) => x.type !== "link").map((x) => opt(x.key, `${x.name}${x.computed ? " (calculated)" : ""}`))}
          onChange={(v) => onChange({ ...c, field: v, value: fields.find((x) => x.key === v)?.type === "checkbox" ? "false" : "" })} />
      </label>
      <label>
        <Select label="Condition operator" value={c.op} options={OPERATORS.map(([k, l]) => opt(k, l))} onChange={(v) => onChange({ ...c, op: v })} />
      </label>
      {!NO_VALUE.has(c.op) && <label><ValueInput f={f} value={c.value} label="Condition value" people={people} onChange={(value) => onChange({ ...c, value })} /></label>}
    </div>
  );
}

function ActionCard({ a, i, count, fields, model, objectType, triggerKind, earlier, onChange, onMove, onRemove }: {
  a: Json; i: number; count: number; fields: BuilderField[]; model: BuilderModel; objectType: string; triggerKind: string; earlier: string[];
  onChange: (a: Json) => void; onMove: (to: number) => void; onRemove: () => void;
}) {
  const kind = String(a.kind);
  const [raw, setRaw] = useState<string | null>(EDITABLE_ACTIONS.has(kind) ? null : JSON.stringify(a, null, 2));
  const set = (p: Json) => onChange({ ...a, ...p });
  const field = (pred: (f: BuilderField) => boolean, value: string, onPick: (k: string) => void, label: string, word = "") => (
    <label>{word}
      <Select label={label} value={value} clearable options={fields.filter(pred).map((f) => opt(f.key, f.name))} onChange={onPick} />
    </label>
  );
  const personish = (f: BuilderField) => f.type === "person" || f.type === "people";
  const emptyValue = (k: string) => (fields.find((x) => x.key === k)?.type === "checkbox" ? "false" : "");
  let body: ReactNode;
  if (raw !== null) {
    body = (
      <>
        <textarea className="fx-textarea wl-auto-json" rows={8} value={raw} aria-label={`Step ${i + 1} as JSON`}
          onChange={(e) => { setRaw(e.target.value); try { onChange(JSON.parse(e.target.value) as Json); } catch { /* until it parses */ } }} />
        <p className="wl-muted">Edited as JSON: branches, loops and waits for events use the full automation language.</p>
      </>
    );
  } else {
    switch (kind) {
      case "set_field": {
        const f = fields.find((x) => x.key === a.field);
        body = <div className="wl-auto-inline">{field((x) => x.settable && x.type !== "status", String(a.field ?? ""), (k) => set({ field: k, value: emptyValue(k) }), "Field")}<label>to<ValueInput f={f} value={String(a.value ?? "")} allowTemplate onChange={(v) => set({ value: v })} /></label></div>;
        break;
      }
      case "clear_field": body = <div className="wl-auto-inline">{field((x) => x.settable && x.type !== "status", String(a.field ?? ""), (k) => set({ field: k }), "Field")}</div>; break;
      case "move_stage": body = (
        <div className="wl-auto-inline">
          {statusFields(fields).length > 1 && (
            <label>
              <Select label="Status field" value={String(a.field ?? "")} options={[opt("", "The first that has the stage"), ...statusFields(fields).map((f) => opt(f.key, f.name))]}
                onChange={(v) => set({ field: v || undefined, stage: stagesFor(fields, v || undefined)[0]?.key ?? "" })} />
            </label>
          )}
          <label>to
            <Select label="Stage" value={String(a.stage ?? "")} options={stagesFor(fields, a.field).map((s) => opt(s.key, s.label))} onChange={(v) => set({ stage: v })} />
          </label>
        </div>
      ); break;
      case "assign": body = (
        <div className="wl-auto-inline">
          {field(personish, String(a.field ?? ""), (k) => set({ field: k }), "Field")}
          <Recipient value={a.to as Json} fields={fields} model={model} onChange={(to) => set({ to })} />
        </div>
      ); break;
      case "notify": body = (
        <>
          <div className="wl-auto-inline">
            {((a.to as Json[] | undefined)?.length ? (a.to as Json[]) : [undefined]).map((x, j, all) => (
              <Recipient key={j} value={x} fields={fields} model={model} onChange={(to) => set({ to: all.map((y, k) => (k === j ? to : y)) })} />
            ))}
            <label><Select label="Channel" value={String(a.channel ?? "in_app")} options={[opt("in_app", "In the app"), opt("email", "By email")]} onChange={(v) => set({ channel: v })} /></label>
          </div>
          <label className="wl-muted">Message<textarea className="fx-textarea" rows={2} value={String(a.message ?? "")} aria-label="Message" onChange={(e) => set({ message: e.target.value })} /></label>
        </>
      ); break;
      case "create_linked_record": {
        const link = fields.find((f) => f.key === a.link);
        body = (
          <div className="wl-auto-inline">
            {field((f) => f.type === "link", String(a.link ?? ""), (k) => set({ link: k, board: "" }), "Through", "through")}
            <label>on<Select label="Board" value={String(a.board ?? "")} clearable options={model.boards.filter((b) => !link?.target || b.objectType === link.target).map((b) => opt(b.id, b.name))} onChange={(v) => set({ board: v })} /></label>
            <label>titled<input className="fx-input" value={String((a.fields as Json)?.title ?? "")} aria-label="Title" onChange={(e) => set({ fields: { ...(a.fields as Json), title: e.target.value } })} /></label>
          </div>
        );
        break;
      }
      case "create_record": body = (
        <div className="wl-auto-inline">
          <label>on<Select label="Board" value={String(a.board ?? "")} clearable options={model.boards.map((b) => opt(b.id, b.name))} onChange={(v) => { const b = model.boards.find((x) => x.id === v); set({ board: v, objectType: b?.objectType ?? "" }); }} /></label>
          <label>titled<input className="fx-input" value={String((a.fields as Json)?.title ?? "")} aria-label="Title" onChange={(e) => set({ fields: { ...(a.fields as Json), title: e.target.value } })} /></label>
        </div>
      ); break;
      case "create_checklist": body = (
        <label className="wl-muted"><span>One item per line. The items don&apos;t start automations that run when a record is created.</span>
          <Lines label="Checklist items" text={((a.items as string[]) ?? []).join("\n")} onLines={(lines) => set({ items: lines.map((x) => x.trim()).filter(Boolean) })} />
        </label>
      ); break;
      case "send_email": body = (
        <div className="wl-auto-inline">
          <label>using<Select label="Email template" value={String(a.template ?? "")} clearable options={model.emailTemplates.map((t) => opt(t.id, t.name))} onChange={(v) => set({ template: v })} /></label>
          {field((f) => ["email", "person", "people"].includes(f.type), String(a.to ?? ""), (k) => set({ to: k }), "To the address in", "to the address in")}
        </div>
      ); break;
      case "find_record": {
        const key = /trigger\.([a-z0-9_]+)/.exec(String(a.equals ?? ""))?.[1] ?? "";
        body = (
          <>
            <div className="wl-auto-inline">
              {field((f) => f.unique && !f.computed && LOOKUP_TYPES.has(f.type), String(a.field ?? ""), (k) => set({ field: k }), "Whose unique", "whose unique")}
              <label>equals the event&apos;s
                <input className="fx-input wl-mono" value={key} aria-label="Event value" placeholder="po_number"
                  onChange={(e) => set({ equals: `{{trigger.${e.target.value.trim().toLowerCase().replace(/[^a-z0-9_]/g, "_")}}}` })} />
              </label>
            </div>
            {triggerKind === "email.received"
              ? <Alert tone="warning" size="sm" live="assertive">An email&apos;s sender isn&apos;t verified, so nothing in an email can pick the record. This step won&apos;t publish, and a version that already has it fails here without looking anything up.</Alert>
              : <p className="wl-muted">Outside data picks the record: only records on this automation&apos;s own boards can be found, and none is found the same way whether or not one exists elsewhere. If there&apos;s none, {a.orCreate ? "one is made and the run goes on with it" : "the run stops here"}. Who sent the event can never be used.</p>}
          </>
        );
        break;
      }
      case "call_webhook": body = (
        <>
          <label className="wl-muted">URL<input className="fx-input" type="url" value={String(a.url ?? "")} aria-label="Webhook URL" onChange={(e) => set({ url: e.target.value })} /></label>
          <div className="wl-auto-inline">
            <label>keep the answer as
              <input className="fx-input wl-mono" value={String(a.as ?? "")} aria-label="Answer name" placeholder="erp"
                onChange={(e) => { const v = e.target.value.trim().toLowerCase().replace(/[^a-z0-9_]/g, "_"); const { as: _as, response: _r, ...rest } = a; onChange(v ? { ...rest, as: v, ...(a.response ? { response: a.response } : {}) } : rest); }} />
            </label>
          </div>
          {!!a.as && <AnswerFields name={String(a.as)} value={((a.response as Json | undefined)?.fields as Record<string, string>) ?? {}}
            onChange={(fields) => { const { response: _r, ...rest } = a; onChange(Object.keys(fields).length ? { ...rest, response: { fields } } : rest); }} />}
          {!!a.as && <p className="wl-muted">The answer is outside data: kept only if it&apos;s a JSON object under 64 KB (and of these types when listed), and never used as configuration.</p>}
          <label className="wl-muted"><span>Body (one <span className="wl-mono">key: value</span> per line)</span>
            <Lines label="Webhook body" mono text={Object.entries((a.body as Record<string, string>) ?? {}).map(([k, v]) => `${k}: ${v}`).join("\n")}
              onLines={(lines) => set({ body: Object.fromEntries(lines.map((l) => l.split(/:(.*)/s)).filter((p) => p[0]?.trim()).map((p) => [p[0]!.trim(), (p[1] ?? "").trim()])) })} />
          </label>
        </>
      ); break;
      case "request_approval": body = (
        <div className="wl-auto-inline"><label>under<Select label="Approval policy" value={String(a.policy ?? "")} clearable options={model.approvalPolicies.filter((p) => p.objectType === objectType).map((p) => opt(p.key, p.name))} onChange={(v) => set({ policy: v })} /></label></div>
      ); break;
      case "render_document": body = (
        <div className="wl-auto-inline"><label>from<Select label="Document template" value={String(a.template ?? "")} clearable options={model.documentTemplates.filter((p) => p.objectType === objectType).map((p) => opt(p.id, p.name))} onChange={(v) => set({ template: v })} /></label></div>
      ); break;
      case "wait": body = <div className="wl-auto-inline"><DurationInput value={a.for as Json} onChange={(v) => onChange({ kind: "wait", for: v })} /></div>; break;
      case "ai_step": body = <AiStepEditor a={a} fields={fields} model={model} earlier={earlier} onChange={onChange} />; break;
      default: body = null;
    }
  }
  return (
    <section className="wl-auto-action sx-rstep" data-kind={kind} aria-label={`Step ${i + 1}: ${actionLabel(kind)}`}>
      <span className="sx-rstep-n" aria-hidden="true">{i + 1}</span>
      <div className="sx-sentence sx-rstep-main">
        <strong className="sx-rstep-verb">{actionLabel(kind)}{kind === "ai_step" && <> <AiMark label={String(a.as ?? "AI")} /></>}</strong>
        {body}
      </div>
      <div className="sx-rstep-tools">
        {raw === null && <button type="button" className="fx-btn fx-btn-xs fx-btn-ghost" onClick={() => setRaw(JSON.stringify(a, null, 2))}>JSON</button>}
        <button type="button" className="fx-btn fx-btn-xs fx-btn-ghost fx-btn-icon" aria-label="Move up" disabled={i === 0} onClick={() => onMove(i - 1)}><ArrowUp size={14} aria-hidden /></button>
        <button type="button" className="fx-btn fx-btn-xs fx-btn-ghost fx-btn-icon" aria-label="Move down" disabled={i === count - 1} onClick={() => onMove(i + 1)}><ArrowDown size={14} aria-hidden /></button>
        <button type="button" className="fx-btn fx-btn-xs fx-btn-ghost fx-btn-icon" aria-label="Remove step" onClick={onRemove}><Trash2 size={14} aria-hidden /></button>
      </div>
    </section>
  );
}

/** A list typed one to a line. The box keeps the text as typed: written back from the list it makes, a space or a new line went as soon as it was typed. */
function Lines({ label, text, mono, onLines }: { label: string; text: string; mono?: boolean; onLines: (lines: string[]) => void }) {
  const [typed, setTyped] = useState(text);
  return <textarea className={`fx-textarea${mono ? " wl-mono" : ""}`} rows={3} value={typed} aria-label={label} onChange={(e) => { setTyped(e.target.value); onLines(e.target.value.split("\n")); }} />;
}

/** Rows being typed keep their place until they have a key; later steps read `{{step.<name>.<key>}}`. */
function AnswerFields({ name, value, onChange }: { name: string; value: Record<string, string>; onChange: (v: Record<string, string>) => void }) {
  const [rows, setRows] = useState<Array<[string, string]>>(() => Object.entries(value));
  const commit = (next: Array<[string, string]>) => { setRows(next); onChange(Object.fromEntries(next.filter(([k]) => k))); };
  const types = RESPONSE_FIELD_TYPES.map((t) => opt(t, t));
  return (
    <fieldset className="wl-auto-answer" aria-label="Answer fields">
      <span className="wl-muted">Answer fields: later steps read <span className="wl-mono">{`{{step.${name}.<key>}}`}</span>. Leave none to keep the whole answer.</span>
      {rows.map(([k, t], j) => (
        <div key={j} className="wl-auto-inline">
          <label>Key<input className="fx-input wl-mono" value={k} aria-label={`Answer field ${j + 1} key`} placeholder="order_no"
            onChange={(e) => commit(rows.map((r, x) => (x === j ? [e.target.value.trim().toLowerCase().replace(/[^a-z0-9_]/g, "_"), r[1]] : r)))} /></label>
          <label>Type<Select label={`Answer field ${j + 1} type`} value={t} options={types} onChange={(v) => commit(rows.map((r, x) => (x === j ? [r[0], v] : r)))} /></label>
          <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost" aria-label={`Remove answer field ${j + 1}`} onClick={() => commit(rows.filter((_, x) => x !== j))}><Trash2 size={14} aria-hidden /></button>
        </div>
      ))}
      <div className="wl-row">
        <button type="button" className="fx-btn fx-btn-sm" onClick={() => setRows([...rows, ["", "text"]])}><Plus size={14} aria-hidden /> Add an answer field</button>
      </div>
    </fieldset>
  );
}

function Recipient({ value, fields, model, onChange }: { value: Json | undefined; fields: BuilderField[]; model: BuilderModel; onChange: (v: Json) => void }) {
  const by = String(value?.by ?? "person_field");
  return (
    <>
      <label>
        <Select label="Who" value={by} options={[opt("person_field", "The person in a field"), opt("user", "A named person"), opt("role", "Whoever holds a role")]}
          onChange={(v) => onChange(v === "user" ? { by: "user", principal: model.people[0]?.id ?? "" } : v === "role" ? { by: "role", role: model.teams[0]?.key ?? "" } : { by: "person_field", field: fields.find((f) => f.type === "person" || f.type === "people")?.key ?? "" })} />
      </label>
      {by === "person_field" && (
        <label><Select label="Person field" value={String(value?.field ?? "")} options={fields.filter((f) => f.type === "person" || f.type === "people").map((f) => opt(f.key, f.name))} onChange={(v) => onChange({ by, field: v })} /></label>
      )}
      {by === "user" && (
        <label><Select label="Person" value={String(value?.principal ?? "")} options={personOptions(model.people)} onChange={(v) => onChange({ by, principal: v })} /></label>
      )}
      {by === "role" && (
        <label><Select label="Role" value={String(value?.role ?? "")} options={model.teams.map((t) => opt(t.key, t.name))} onChange={(v) => onChange({ by, role: v })} /></label>
      )}
    </>
  );
}
