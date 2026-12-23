"use client";

import { useState } from "react";
import { ArrowDown, ArrowUp, EyeOff, GitBranch, GripVertical, Link2, Lock, Plus, X } from "lucide-react";
import type { FieldDef } from "@/lib/core/types";
import { FORM_CHOICE_TYPES, type FormCondition, type FormSettings } from "@/lib/core/views/types";
import { readersOf, redirectAllowed, redirectUrl } from "@/lib/core/views/form-logic";
import type { FormData } from "@/lib/ui/view-data";
import { Segmented } from "@/packages/brand/react/Filter";
import { DateSelect } from "@/components/ui/FormDateTime";
import { formatDate, formatDateTime } from "@codefox/shared/format/index.ts";
import type { FormEditorExtras } from "./FormView";
import { kindLabel } from "@/lib/ui/board-builder";
import { moved } from "@/lib/ui/sortable";
import { useSortable } from "@/components/dnd/sortable";
import { Select } from "@/components/ui/Select";
import { ICON_SM } from "@/components/ui/icons";
import { InlineActions, InlineError, useInlineEdit, type InlineResult } from "@/components/ui/inline-edit";

/**
 * Each change saves the form view at once through Save view's path. A required column can't be taken off: a
 * submission would be refused without it. A question others read stays on the form, above them, until their
 * condition changes.
 */
type Save = (patch: Partial<FormSettings>) => Promise<string | null | false>;

const asInline = async (p: Promise<string | null | false>): Promise<InlineResult> => {
  const r = await p;
  return r === null ? { status: "saved" } : r === false ? { status: "sent" } : { status: "refused", error: r };
};

function Words({ value, label, placeholder, onSave, multiline = false, required = false, className = "" }: {
  value: string; label: string; placeholder?: string; onSave: (next: string) => Promise<InlineResult>; multiline?: boolean; required?: boolean; className?: string;
}) {
  const edit = useInlineEdit({ value, version: value, onSave, multiline, required, emptyMessage: "Type some words, or press Escape." });
  if (!edit.editing) {
    return (
      <button ref={edit.homeRef} type="button" className={`sx-fe-words ${className}`} data-empty={edit.shown ? undefined : ""} data-flash={edit.flash || undefined}
        aria-label={`${label}: ${edit.shown || "none"}. Press to edit.`} onClick={(e) => edit.start(e.currentTarget)}>
        {edit.shown || placeholder}
      </button>
    );
  }
  return (
    <span className="sx-inline sx-fe-edit" {...(multiline ? edit.wrap : {})}>
      {multiline
        ? <textarea className="fx-textarea" rows={3} aria-label={label} maxLength={500} {...edit.field} />
        : <input className="fx-input fx-input-sm" aria-label={label} maxLength={200} {...edit.field} />}
      <InlineError edit={edit} />
      {multiline && <InlineActions edit={edit} />}
    </span>
  );
}

export function FormEditor({ form, askable, onSettings, onDone, extras }: {
  form: FormData;
  askable: readonly FieldDef[];
  onSettings: Save;
  onDone: () => void;
  extras?: FormEditorExtras;
}) {
  const { settings } = form;
  const [status, setStatus] = useState<string | null>(null);
  const byKey = new Map(askable.map((f) => [f.key, f]));
  const asked = settings.fields.filter((k) => byKey.has(k));
  const rest = askable.filter((f) => !asked.includes(f.key));
  const wording = (k: string) => settings.labels?.[k] ?? byKey.get(k)?.name ?? k;

  const run = async (patch: Partial<FormSettings>, what: string) => {
    setStatus("Saving…");
    const r = await onSettings(patch);
    setStatus(r === null ? `${what}: saved.` : r === false ? `${what}: sent for approval.` : r);
    return r;
  };
  const setFields = (fields: string[], what: string) => run({ fields }, what);
  const setWords = (which: "labels" | "help", key: string, next: string) => {
    const map = { ...(settings[which] ?? {}) };
    if (next) map[key] = next; else delete map[key];
    return asInline(onSettings({ [which]: map }));
  };
  const sort = useSortable({ kind: "sx-fe-q", ids: asked, axis: "vertical", onMove: async (k, to) => (await setFields(moved(asked, k, to), "Order")) === null });
  const hiddenOn = (k: string) => !!settings.prefill && !!settings.hidden?.includes(k);
  const toggleIn = (list: readonly string[] | undefined, k: string, on: boolean) => on ? [...(list ?? []).filter((x) => x !== k), k] : (list ?? []).filter((x) => x !== k);
  const setCondition = (k: string, c: FormCondition | null, what: string) => {
    const next = { ...(settings.conditions ?? {}) };
    if (c) next[k] = c; else delete next[k];
    return run({ conditions: next }, what);
  };

  return (
    <div className="sx-fe">
      <div className="sx-fe-bar">
        <p className="sx-fe-lead">Editing the form. Press any words to change them; drag a question to move it.</p>
        <button type="button" className="fx-btn fx-btn-primary fx-btn-sm" onClick={onDone}>Done</button>
      </div>
      <ol ref={sort.listRef} className="sx-fe-list" aria-label="Questions" data-sorting={sort.sorting || undefined}>
        <li className="sx-fe-q" data-fixed="">
          <span className="sx-fe-grip" aria-hidden title="The title is always asked first"><Lock {...ICON_SM} /></span>
          <div className="sx-fe-main">
            <div className="sx-fe-head">
              <Words value={settings.titleLabel} label="Wording of the title question" required onSave={(t) => asInline(onSettings({ titleLabel: t }))} className="sx-fe-label" />
              <span className="sx-fe-tag">Title · required</span>
            </div>
            <Words value={settings.help?.title ?? ""} label="Help under the title question" placeholder="Add help" multiline
              onSave={(t) => setWords("help", "title", t)} className="sx-fe-help" />
          </div>
        </li>
        {asked.map((k, i) => {
          const f = byKey.get(k)!;
          const readers = readersOf(settings.conditions, k).map(wording);
          return (
            <li key={k} className="sx-fe-q" data-hidden={hiddenOn(k) || undefined} {...sort.item(k)}>
              <span ref={sort.handle(k)} className="sx-fe-grip" aria-hidden title="Drag to move"><GripVertical {...ICON_SM} /></span>
              <div className="sx-fe-main">
                <div className="sx-fe-head">
                  <Words value={wording(k)} label={`Wording of ${f.name}`} required onSave={(t) => setWords("labels", k, t === f.name ? "" : t)} className="sx-fe-label" />
                  <span className="sx-fe-tag">{kindLabel(f.type)}{f.required ? " · required" : ""}</span>
                </div>
                <Words value={settings.help?.[k] ?? ""} label={`Help under ${wording(k)}`} placeholder="Add help" multiline
                  onSave={(t) => setWords("help", k, t)} className="sx-fe-help" />
                <QuestionLogic f={f} name={wording(k)} settings={settings} earlier={asked.slice(0, i).map((x) => byKey.get(x)!)} stages={form.stages}
                  mustAsk={!!form.mustAsk?.includes(k)} hidden={hiddenOn(k)}
                  onRequired={(on) => run({ required: toggleIn(settings.required, k, on) }, on ? `${wording(k)} is required` : `${wording(k)} is optional`)}
                  onHidden={(on) => run({ hidden: toggleIn(settings.hidden, k, on), ...(on ? { required: (settings.required ?? []).filter((x) => x !== k) } : {}) }, on ? `${wording(k)} is hidden` : `${wording(k)} shows`)}
                  onCondition={(c, what) => setCondition(k, c, what)} />
              </div>
              <div className="sx-fe-tools">
                <button type="button" className="sx-icon-btn sx-icon-btn-xs" aria-label={`Move ${wording(k)} up`} disabled={i === 0} onClick={() => void setFields(moved(asked, k, i - 1), "Order")}><ArrowUp aria-hidden /></button>
                <button type="button" className="sx-icon-btn sx-icon-btn-xs" aria-label={`Move ${wording(k)} down`} disabled={i === asked.length - 1} onClick={() => void setFields(moved(asked, k, i + 1), "Order")}><ArrowDown aria-hidden /></button>
                <button type="button" className="sx-icon-btn sx-icon-btn-xs" aria-label={`Take ${wording(k)} off the form`} disabled={f.required || readers.length > 0}
                  title={f.required ? "Required: a submission needs it" : readers.length ? `${readers.join(", ")} ${readers.length === 1 ? "is" : "are"} asked after this answer` : "Take off the form"}
                  onClick={() => void setFields(asked.filter((x) => x !== k), `${wording(k)} taken off`)}><X aria-hidden /></button>
              </div>
            </li>
          );
        })}
      </ol>
      {rest.length > 0 && (
        <div className="sx-fe-add">
          <Plus {...ICON_SM} aria-hidden />
          <Select label="Add a question" placeholder="Add a question…" value="" options={rest.map((f) => ({ id: f.key, label: f.name }))}
            onChange={(v) => { if (v) void setFields([...asked, v], `${byKey.get(v)?.name ?? "Question"} added`); }} />
        </div>
      )}
      <div className="sx-fe-end">
        <div className="sx-fe-row"><span className="sx-fe-key">Button</span>
          <Words value={settings.submitLabel} label="The send button's words" required onSave={(t) => asInline(onSettings({ submitLabel: t }))} className="sx-fe-button" />
        </div>
        <div className="sx-fe-row"><span className="sx-fe-key">After sending</span>
          <Words value={settings.thanks} label="Thank-you message" required multiline onSave={(t) => asInline(onSettings({ thanks: t }))} className="sx-fe-thanks" />
        </div>
        <FormSettingsRows settings={settings} extras={extras} asked={asked.map((k) => byKey.get(k)!)} run={run} />
      </div>
      <p className="sx-fe-status" role="status" aria-live="polite">{status ?? ""}</p>
    </div>
  );
}

const isChoice = (f: FieldDef) => (FORM_CHOICE_TYPES as readonly string[]).includes(f.type);
const choicesOf = (f: FieldDef, stages: FormData["stages"]) => f.type === "status"
  ? (stages[f.key] ?? []).map((s) => ({ id: s.key, label: s.label, colour: null as string | null }))
  : (f.options.choices ?? []).filter((c) => !c.archived).map((c) => ({ id: c.id, label: c.label, colour: c.colour ?? null }));
const OP_WORDS = (f: FieldDef): Array<{ id: FormCondition["op"]; label: string }> => [
  ...(isChoice(f) ? [{ id: "is" as const, label: "is" }, { id: "is_not" as const, label: "isn't" }] : []),
  { id: "answered", label: f.type === "checkbox" ? "is ticked" : "is answered" },
  { id: "unanswered", label: f.type === "checkbox" ? "isn't ticked" : "isn't answered" },
];

/**
 * A question the board requires is always asked and always required, so it offers neither a condition nor
 * hiding.
 */
function QuestionLogic({ f, name, settings, earlier, stages, mustAsk, hidden, onRequired, onHidden, onCondition }: {
  f: FieldDef; name: string; settings: FormSettings; earlier: readonly FieldDef[]; stages: FormData["stages"]; mustAsk: boolean; hidden: boolean;
  onRequired: (on: boolean) => void; onHidden: (on: boolean) => void; onCondition: (c: FormCondition | null, what: string) => void;
}) {
  const c = settings.conditions?.[f.key];
  const src = c ? earlier.find((e) => e.key === c.field) : undefined;
  const nameOf = (x: FieldDef) => settings.labels?.[x.key] ?? x.name;
  const required = f.required || !!settings.required?.includes(f.key);
  const choices = src ? choicesOf(src, stages) : [];
  const values = c && "values" in c ? c.values : [];
  return (
    <div className="sx-fe-logic">
      <div className="sx-fe-logic-row">
        <label className="sx-switch-row sx-fe-toggle">
          <span>Required</span>
          <button type="button" role="switch" className="sx-switch" aria-checked={required} aria-label={`${name}: required`} disabled={f.required || hidden}
            title={f.required ? "The board requires it" : hidden ? "A hidden question can't be required" : undefined} onClick={() => onRequired(!required)} />
        </label>
        {settings.prefill && !mustAsk && (
          <label className="sx-switch-row sx-fe-toggle">
            <span><EyeOff size={14} strokeWidth={1.75} aria-hidden /> Hidden</span>
            <button type="button" role="switch" className="sx-switch" aria-checked={hidden} aria-label={`${name}: hidden, filled from the link`} onClick={() => onHidden(!hidden)} />
          </label>
        )}
        {earlier.length > 0 && !mustAsk && (
          <span className="sx-fe-ask">
            <span className="sx-fe-logic-row sx-fe-note"><GitBranch size={14} strokeWidth={1.75} aria-hidden /> Ask</span>
            <Select label={`When to ask ${name}`} value={c?.field ?? ""} placeholder="Always" clearable
              options={earlier.map((e) => ({ id: e.key, label: `After ${nameOf(e)}` }))}
              onChange={(v) => onCondition(v ? { field: v, op: "answered" } : null, v ? `${name} is asked after ${nameOf(earlier.find((e) => e.key === v)!)}` : `${name} is always asked`)} />
          </span>
        )}
        {settings.prefill && <code className="sx-fe-logic-row sx-fe-note" title="Add this to the form's address to fill it in"><Link2 size={12} strokeWidth={1.75} aria-hidden />?{f.key}=</code>}
      </div>
      {c && src && (
        <div className="sx-fe-logic-row sx-fe-cond" role="group" aria-label={`When ${name} is asked`}>
          <span className="sx-fe-logic-row sx-fe-note">when <strong>{nameOf(src)}</strong></span>
          <Select label={`How ${nameOf(src)}'s answer is tested`} value={c.op} options={OP_WORDS(src)}
            onChange={(op) => {
              const o = op as FormCondition["op"];
              if (o === "is" || o === "is_not") onCondition({ field: src.key, op: o, values: values.length ? values : choices.slice(0, 1).map((x) => x.id) }, `${name}'s condition`);
              else onCondition({ field: src.key, op: o }, `${name}'s condition`);
            }} />
          {"values" in c && (
            <fieldset className="wl-form-set sx-choice sx-fe-values">
              <legend className="fx-sr-only">Answers to {nameOf(src)} that ask {name}</legend>
              {choices.map((x) => {
                const on = values.includes(x.id);
                return (
                  <label key={x.id} className="sx-choice-opt" data-colour={x.colour ?? undefined}>
                    <input type="checkbox" checked={on} disabled={on && values.length === 1}
                      onChange={() => onCondition({ ...c, values: on ? values.filter((v) => v !== x.id) : [...values, x.id] }, `${name}'s condition`)} />
                    <span>{x.label}</span>
                  </label>
                );
              })}
            </fieldset>
          )}
        </div>
      )}
    </div>
  );
}

const pad = (n: number) => String(n).padStart(2, "0");
/** An instant as this browser's wall time (YYYY-MM-DDTHH:mm), as the date picker holds it. */
const wallOf = (iso: string) => { const t = new Date(iso); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}T${pad(t.getHours())}:${pad(t.getMinutes())}`; };

function FormSettingsRows({ settings, extras, asked, run }: {
  settings: FormSettings; extras?: FormEditorExtras; asked: readonly FieldDef[];
  run: (patch: Partial<FormSettings>, what: string) => Promise<string | null | false>;
}) {
  const [toSite, setToSite] = useState(!!settings.redirect);
  const [byDate, setByDate] = useState(!!settings.closesAt);
  const [byCount, setByCount] = useState(!!settings.maxResponses);
  const origins = extras?.redirectOrigins ?? [];
  const redirectOk = !settings.redirect || redirectAllowed(settings.redirect, origins);
  const example = asked.slice(0, 2).map((f) => `${f.key}=${encodeURIComponent(choicesOf(f, {})[0]?.label ?? "…")}`).join("&");
  const asResult = async (p: Promise<string | null | false>): Promise<InlineResult> => { const r = await p; return r === null ? { status: "saved" } : r === false ? { status: "sent" } : { status: "refused", error: r }; };
  return (
    <>
      <div className="sx-fe-row"><span className="sx-fe-key">Then</span>
        <div className="sx-fe-stack">
          <Segmented label="After sending" size="sm" value={toSite ? "site" : "message"}
            options={[{ value: "message", label: "Show the message" }, { value: "site", label: "Go to a site" }]}
            onValueChange={(v) => { setToSite(v === "site"); if (v === "message" && settings.redirect) void run({ redirect: undefined }, "Visitors see the message"); }} />
          {toSite && (
            <>
              <Words value={settings.redirect ?? ""} label="The address visitors go to after sending" placeholder="https://example.com/thanks" className="sx-fe-help"
                onSave={async (t) => {
                  if (!t) return asResult(run({ redirect: undefined }, "Visitors see the message"));
                  const u = redirectUrl(t);
                  if (!u) return { status: "refused", error: "Type a full address, like https://example.com/thanks." };
                  if (!redirectAllowed(u, origins)) return { status: "refused", error: `${new URL(u).origin} isn't on the workspace's list of sites. A manager adds it in Settings, Sharing.` };
                  return asResult(run({ redirect: u }, "Visitors go on after sending"));
                }} />
              <p className="sx-fe-note">{!redirectOk
                ? "That site isn't on the workspace's list any more, so visitors see the message instead."
                : origins.length ? `Only on the public link. Allowed sites: ${origins.map((o) => new URL(o).host).join(", ")}.` : "No sites are allowed yet. A manager adds them in Settings, Sharing."}</p>
            </>
          )}
        </div>
      </div>
      <div className="sx-fe-row"><span className="sx-fe-key">From the link</span>
        <div className="sx-fe-stack">
          <label className="sx-switch-row sx-fe-toggle">
            <span>Fill in answers from the link&apos;s address</span>
            <button type="button" role="switch" className="sx-switch" aria-checked={!!settings.prefill} aria-label="Fill in answers from the link's address"
              onClick={() => void run({ prefill: !settings.prefill }, settings.prefill ? "Links no longer fill in answers" : "Links can fill in answers")} />
          </label>
          {settings.prefill && <p className="sx-fe-note">Add answers to the address: <code>{extras?.publicUrl ?? "/f/…"}?title=…{example ? `&${example}` : ""}</code>. A hidden question is answered only this way, and every answer is still checked.</p>}
        </div>
      </div>
      <div className="sx-fe-row"><span className="sx-fe-key">Closes</span>
        <div className="sx-fe-stack">
          <div className="sx-fe-logic-row">
            <label className="sx-switch-row sx-fe-toggle">
              <span>On a date</span>
              <button type="button" role="switch" className="sx-switch" aria-checked={byDate} aria-label="Close the form on a date"
                onClick={() => { setByDate(!byDate); if (byDate && settings.closesAt) void run({ closesAt: undefined }, "No closing date"); }} />
            </label>
            {byDate && <DateSelect label="When the form closes" withTime value={settings.closesAt ? wallOf(settings.closesAt) : ""} placeholder="Pick a date and time"
              onChange={(v) => { if (v) void run({ closesAt: new Date(v).toISOString() }, `Closes ${formatDateTime(new Date(v))}`); else void run({ closesAt: undefined }, "No closing date"); }} />}
          </div>
          <div className="sx-fe-logic-row">
            <label className="sx-switch-row sx-fe-toggle">
              <span>After a number of responses</span>
              <button type="button" role="switch" className="sx-switch" aria-checked={byCount} aria-label="Close the form after a number of responses"
                onClick={() => { setByCount(!byCount); if (byCount && settings.maxResponses) void run({ maxResponses: undefined }, "No response limit"); }} />
            </label>
            {byCount && <Words value={settings.maxResponses ? String(settings.maxResponses) : ""} label="How many responses the form takes" placeholder="How many?" className="sx-fe-help"
              onSave={async (t) => {
                const n = Number(t.replace(/[,\s]/g, ""));
                if (!Number.isInteger(n) || n < 1) return { status: "refused", error: "Type a whole number, like 100." };
                return asResult(run({ maxResponses: n }, `Closes after ${n.toLocaleString("en-GB")} response${n === 1 ? "" : "s"}`));
              }} />}
          </div>
          <p className="sx-fe-note" aria-live="polite">{extras?.responses
            ? `${extras.responses.count.toLocaleString("en-GB")} response${extras.responses.count === 1 ? "" : "s"} counted since ${formatDate(extras.responses.since)}.`
            : "No responses counted yet."}</p>
          {(byDate || byCount) && (
            <Words value={settings.closedMessage ?? ""} label="What the form says while closed" placeholder="This form isn't taking responses." multiline
              onSave={(t) => asResult(run({ closedMessage: t || undefined }, "The closed message"))} className="sx-fe-help" />
          )}
        </div>
      </div>
    </>
  );
}
