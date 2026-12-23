"use client";

import { Alert } from "@/packages/brand/react/Notice";
import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { FieldDef } from "@/lib/core/types";
import type { UiState } from "@/lib/ui/run";
import type { FormData } from "@/lib/ui/view-data";
import { currencyDigits } from "@/components/fields/format";
import { readNumber } from "@/lib/core/fields/units";
import { Check, Lock, Pencil } from "lucide-react";
import dynamic from "next/dynamic";
import { Select } from "@/components/ui/Select";
import { DateSelect } from "@/components/ui/FormDateTime";
import { InlineNote, InlineTitle } from "@/components/ui/InlineTitle";
import type { FormSettings } from "@/lib/core/views/types";
import { activeQuestions, conditionHolds, formRequires, shownQuestions, type FormField, type FormRaw } from "@/lib/core/views/form-logic";

// The public form never carries the editor.
const FormEditor = dynamic(() => import("./FormEditor").then((m) => m.FormEditor), { ssr: false });

/**
 * `submit` is one createRecord on the server with the form's fields only; validation and access are the
 * command's. When an earlier answer stops matching a question's condition, its answer goes with it. A hidden
 * question is never drawn and holds what the link filled in.
 */
type Raw = FormRaw;
export interface FormSubmit { title: string; values: Record<string, unknown> }
type Props = {
  form: FormData; submit: (input: FormSubmit) => Promise<UiState<unknown>>;
  onSettings?: (patch: Partial<FormSettings>) => Promise<string | null | false>;
  askable?: readonly FieldDef[];
  embedded?: boolean;
  editorExtras?: FormEditorExtras;
};
export interface FormEditorExtras { responses: { count: number; since: string } | null; redirectOrigins: string[]; publicUrl: string | null }

/** A control's raw state → the API value the field's parse accepts, or undefined for "not answered". */
export function formValue(f: FormField, raw: Raw | undefined): unknown {
  if (raw === undefined || raw === "") return undefined;
  switch (f.type) {
    case "number": case "percent": case "rating": case "duration": { const n = readNumber(String(raw)); return Number.isFinite(n) ? n : raw; }
    case "currency": { const n = readNumber(String(raw)); return Number.isFinite(n) ? Math.round(n * 10 ** currencyDigits(f.options.currency ?? "GBP")) : raw; } // the board refuses words, naming the question
    case "checkbox": return raw === true;
    case "multi_select": case "tags": return (raw as string[]).length ? raw : undefined;
    case "datetime": return new Date(raw as string).toISOString();
    case "date_range": { const r = raw as { start: string; end: string }; return r.start && r.end ? r : undefined; }
    default: return raw;
  }
}

/** Up to this many choices show as tiles; more go in a picker. */
export const CHOICE_TILES = 6;

const controlId = (k: string) => `wl-form-${k}`;
function entered(form: HTMLFormElement, fields: FormField[]): { title: string; raw: Record<string, Raw> } {
  const at = (k: string) => form.querySelector(`[id="${controlId(k)}"]`);
  const raw: Record<string, Raw> = {};
  for (const f of fields) {
    const el = at(f.key);
    if (el instanceof HTMLFieldSetElement) { // choice tiles, multi-choice tiles, a date range
      const inputs = [...el.querySelectorAll("input")];
      const on = inputs.filter((i) => i.checked).map((i) => i.value);
      if (f.type === "date_range") { if (inputs.some((i) => i.value)) raw[f.key] = { start: inputs[0]?.value ?? "", end: inputs[1]?.value ?? "" }; }
      else if (on.length) raw[f.key] = f.type === "multi_select" || f.type === "tags" ? on : on[0]!;
    } else if (el instanceof HTMLInputElement && el.type === "checkbox") { if (el.checked) raw[f.key] = true; }
    else if ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.value) raw[f.key] = el.value;
  }
  const title = at("title");
  return { title: title instanceof HTMLInputElement ? title.value : "", raw };
}

export function FormView({ form, submit, onSettings, askable, embedded = false, editorExtras }: Props) {
  const { settings, fields, stages } = form;
  const must = new Set(form.mustAsk ?? []);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(form.prefill?.title ?? "");
  const [raw, setRaw] = useState<Record<string, Raw>>(form.prefill?.raw ?? {});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const [done, setDone] = useState(false);
  const [redirect, setRedirect] = useState<string | null>(null);
  const [refusal, setClosed] = useState<string | null>(null);
  const closed = form.closed ?? refusal;
  // The questions asked and drawn for the answers so far: a condition met brings its question in.
  const shown = shownQuestions(settings, raw, must);
  const active = activeQuestions(settings, raw, must);
  const required = (f: FormField) => f.required || formRequires(settings, f.key);
  const alertRef = useRef<HTMLDivElement>(null);
  const thanksRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const wasDone = useRef(false);
  useLayoutEffect(() => {
    if (done) thanksRef.current?.focus();
    else if (wasDone.current) formRef.current?.querySelector<HTMLInputElement>(`#${controlId("title")}`)?.focus();
    wasDone.current = done;
  }, [done]);
  const set = (k: string, v: Raw) => setRaw((r) => ({ ...r, [k]: v }));
  // The form is drawn on the server, so its controls take input before React holds them, and React doesn't
  // replay that: what they hold is taken in as it hydrates, or the next render wipes it.
  useLayoutEffect(() => {
    if (!formRef.current) return;
    const { title: typed, raw: picked } = entered(formRef.current, fields.filter((f) => shown.has(f.key)));
    if (typed) setTitle(typed);
    // Merged, not replaced: a hidden question's answer from the link has no control to read back.
    if (Object.keys(picked).length) setRaw((r) => ({ ...r, ...picked }));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // A refusal about one question is said under it, the question marked and focused; anything else on top.
  const refuse = (message: string, field?: string) => {
    setError({ message, field });
    requestAnimationFrame(() => {
      const el = field && formRef.current?.querySelector<HTMLElement>(`[id="${controlId(field)}"]`);
      (el ? (el.matches("fieldset") ? el.querySelector<HTMLElement>("input, button") : el) : alertRef.current)?.focus();
    });
  };
  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) return refuse("Fill this in to send the form.", "title");
    const unanswered = fields.find((f) => formRequires(settings, f.key) && shown.has(f.key) && !conditionHolds({ field: f.key, op: "answered" }, raw[f.key]));
    if (unanswered) return refuse("Please answer this.", unanswered.key);
    // Half a range was left out of what was sent, and nothing said so.
    const half = fields.find((f) => { const r = raw[f.key]; return f.type === "date_range" && active.has(f.key) && r && typeof r === "object" && "start" in r && !r.start !== !r.end; });
    if (half) return refuse("Give both dates, or clear the one that is filled in.", half.key);
    // Only the questions asked: an answer given before a condition stopped asking it goes nowhere.
    const values: Record<string, unknown> = {};
    for (const f of fields) { if (!active.has(f.key)) continue; const v = formValue(f, raw[f.key]); if (v !== undefined) values[f.key] = v; }
    setBusy(true);
    setError(null);
    const res = await submit({ title: title.trim(), values });
    setBusy(false);
    if (!res.ok) {
      if (res.details?.closed === true) { setClosed(res.error ?? "This form isn't taking responses."); return; }
      const field = typeof res.details?.field === "string" && (res.details.field === "title" || fields.some((f) => f.key === res.details!.field && shown.has(f.key))) ? res.details.field : undefined;
      return refuse(res.error ?? "That wasn't sent. Please try again.", field);
    }
    setDone(true);
    // A public form with a redirect takes the visitor on (inside another site's frame, they choose to go).
    if (form.redirectTo && res.data && typeof res.data === "object" && "redirectTo" in res.data && res.data.redirectTo === form.redirectTo) {
      setRedirect(form.redirectTo);
      if (!embedded) window.location.assign(form.redirectTo);
    }
  }

  if (editing && onSettings && askable) {
    return (
      <div className="wl-form sx-fe-form">
        <InlineTitle Tag="h2" className="wl-form-heading" value={settings.heading} label="Form heading" onSave={(heading) => onSettings({ heading })} />
        <InlineNote className="wl-form-intro" value={settings.intro} label="Form introduction" placeholder="Add a line that says what this form is for"
          onSave={(intro) => onSettings({ intro })} />
        <FormEditor form={form} askable={askable} onSettings={onSettings} onDone={() => setEditing(false)} extras={editorExtras} />
      </div>
    );
  }

  if (done) {
    const site = redirect ? new URL(redirect).host : null;
    return (
      <div className="wl-form wl-form-done" ref={thanksRef} tabIndex={-1} role="status">
        <span className="sx-form-tick" aria-hidden><Check size={24} strokeWidth={2.25} /></span>
        <p className="sx-form-thanks">{settings.thanks}</p>
        {redirect
          ? <a className="fx-btn fx-btn-primary fx-btn-sm" href={redirect} target={embedded ? "_top" : undefined} rel="noreferrer">{embedded ? `Continue to ${site}` : `Taking you to ${site}…`}</a>
          : <button type="button" className="fx-btn fx-btn-sm" onClick={() => { setDone(false); setTitle(form.prefill?.title ?? ""); setRaw(form.prefill?.raw ?? {}); }}>Send another</button>}
      </div>
    );
  }

  const edit = onSettings && askable && (
    <button type="button" className="fx-btn fx-btn-sm sx-fe-open" onClick={() => setEditing(true)}><Pencil size={16} strokeWidth={1.75} aria-hidden />Edit form</button>
  );
  if (closed) {
    return (
      <div className="wl-form wl-form-closed" role="status">
        {edit}
        <span className="sx-form-closed-mark" aria-hidden><Lock size={22} strokeWidth={2} /></span>
        <h2 className="wl-form-heading">{settings.heading}</h2>
        <p className="sx-form-thanks">{closed}</p>
      </div>
    );
  }

  const id = controlId;
  const invalid = (k: string) => (error?.field === k ? true : undefined);
  return (
    <form ref={formRef} className="wl-form" onSubmit={(e) => void onSubmit(e)} noValidate aria-label={settings.heading}>
      {edit}
      <InlineTitle Tag="h2" className="wl-form-heading" value={settings.heading} label="Form heading" onSave={onSettings && ((heading) => onSettings({ heading }))} />
      <InlineNote className="wl-form-intro" value={settings.intro} label="Form introduction" placeholder="Add a line that says what this form is for"
        onSave={onSettings && ((intro) => onSettings({ intro }))} />
      {error && !error.field && <Alert tone="danger" live="assertive" ref={alertRef}>{error.message}</Alert>}
      <div className="wl-form-q">
        <label htmlFor={id("title")}>{settings.titleLabel} <span aria-hidden>*</span></label>
        {settings.help?.title && <p id={`${id("title")}-help`} className="sx-form-help">{settings.help.title}</p>}
        <input id={id("title")} className="fx-input" required aria-required maxLength={500} value={title} aria-invalid={invalid("title")}
          aria-describedby={invalid("title") ? `${id("title")}-error` : settings.help?.title ? `${id("title")}-help` : undefined} onChange={(e) => { setTitle(e.target.value); if (error?.field === "title") setError(null); }} />
        <FieldError id={id("title")} error={error} field="title" />
      </div>
      {fields.filter((f) => shown.has(f.key)).map((f) => (
        <div key={f.key} className={`wl-form-q${settings.conditions?.[f.key] ? " sx-form-reveal" : ""}`}>
          <Question f={f} required={required(f)} name={settings.labels?.[f.key] ?? f.name} help={settings.help?.[f.key]} id={id(f.key)} value={raw[f.key]} set={(v) => { set(f.key, v); if (error?.field === f.key) setError(null); }} invalid={invalid(f.key)} stages={stages[f.key] ?? []} />
          <FieldError id={id(f.key)} error={error} field={f.key} />
        </div>
      ))}
      <div className="sx-form-foot">
        <button type="submit" className="fx-btn fx-btn-primary fx-btn-touch" disabled={busy}>{busy ? "Sending…" : settings.submitLabel}</button>
      </div>
    </form>
  );
}

/** The question points at it with aria-describedby. */
function FieldError({ id, error, field }: { id: string; error: { message: string; field?: string } | null; field: string }) {
  return error?.field === field ? <p id={`${id}-error`} className="fx-error wl-form-field-error" role="alert">{error.message}</p> : null;
}

/** `name` is the question's wording (its own, else the field's name); `help` a line under it. */
function Question({ f, required, name, help, id, value, set, invalid, stages }: {
  f: FormField; required: boolean; name: string; help?: string; id: string; value: Raw | undefined; set: (v: Raw) => void; invalid?: boolean; stages: Array<{ key: string; label: string }>;
}) {
  const helpLine = help ? <p id={`${id}-help`} className="sx-form-help">{help}</p> : null;
  const label = <><label htmlFor={id}>{name}{required && <span aria-hidden> *</span>}</label>{helpLine}</>;
  const common = { id, "aria-required": required || undefined, "aria-invalid": invalid, ...(invalid ? { "aria-describedby": `${id}-error` } : help ? { "aria-describedby": `${id}-help` } : {}) };
  const str = typeof value === "string" ? value : "";
  switch (f.type) {
    case "long_text":
      return <>{label}<textarea {...common} className="fx-textarea" rows={4} value={str} onChange={(e) => set(e.target.value)} /></>;
    case "number": case "percent": case "rating": case "duration": case "currency":
      return <>{label}<input {...common} className="fx-input" type="text" inputMode="decimal" value={str} onChange={(e) => set(e.target.value)}
        aria-describedby={[common["aria-describedby"], f.type === "duration" || f.type === "currency" ? `${id}-unit` : null].filter(Boolean).join(" ") || undefined} />
        {f.type === "duration" && <span id={`${id}-unit`} className="wl-muted">minutes</span>}
        {f.type === "currency" && <span id={`${id}-unit`} className="wl-muted">{f.options.currency ?? "GBP"}</span>}</>;
    case "select": case "status": {
      const opts = f.type === "status" ? stages.map((s) => ({ id: s.key, label: s.label, colour: null as string | null }))
        : (f.options.choices ?? []).filter((c) => !c.archived).map((c) => ({ id: c.id, label: c.label, colour: c.colour ?? null }));
      // A handful of choices are laid out as tiles to press (radios: arrow keys move between them);
      // a long list stays a picker.
      if (opts.length > CHOICE_TILES) return <>{label}<Select {...common} label={name} value={str} onChange={(v) => set(v)} options={opts} clearable={!required} /></>;
      return (
        <fieldset id={id} className="wl-form-set sx-choice" role="radiogroup" aria-required={required || undefined} aria-invalid={invalid}>
          <legend>{name}{required && <span aria-hidden> *</span>}</legend>{helpLine}
          {opts.map((o) => (
            <label key={o.id} className="sx-choice-opt" data-colour={o.colour ?? undefined}>
              <input type="radio" name={id} value={o.id} checked={str === o.id} onChange={() => set(o.id)} />
              <span>{o.label}</span>
            </label>
          ))}
        </fieldset>
      );
    }
    case "multi_select": case "tags": {
      const picked = Array.isArray(value) ? value : [];
      return (
        <fieldset id={id} className="wl-form-set sx-choice" aria-invalid={invalid}>
          <legend>{name}{required && <span aria-hidden> *</span>}</legend>{helpLine}
          {(f.options.choices ?? []).filter((c) => !c.archived).map((c) => (
            <label key={c.id} className="sx-choice-opt" data-colour={c.colour ?? undefined}>
              <input type="checkbox" value={c.id} checked={picked.includes(c.id)} onChange={() => set(picked.includes(c.id) ? picked.filter((x) => x !== c.id) : [...picked, c.id])} />
              <span>{c.label}</span>
            </label>
          ))}
        </fieldset>
      );
    }
    case "checkbox":
      return <><label className="wl-row"><input {...common} type="checkbox" checked={value === true} onChange={(e) => set(e.target.checked)} />{name}</label>{helpLine}</>;
    case "date": case "datetime":
      return <>{label}<DateSelect id={id} label={name} value={str} onChange={set} withTime={f.type === "datetime"} invalid={invalid} describedBy={invalid ? `${id}-error` : help ? `${id}-help` : undefined} /></>;
    case "date_range": {
      const r = (value as { start: string; end: string } | undefined) ?? { start: "", end: "" };
      return (
        <fieldset id={id} className="wl-form-set" aria-invalid={invalid}>
          <legend>{name}{required && <span aria-hidden> *</span>}</legend>{helpLine}
          <div className="wl-row">
            <div className="wl-form-range">From <DateSelect label={`${name}, from`} value={r.start} onChange={(start) => set({ ...r, start })} /></div>
            <div className="wl-form-range">To <DateSelect label={`${name}, to`} value={r.end} onChange={(end) => set({ ...r, end })} /></div>
          </div>
        </fieldset>
      );
    }
    default: // text, email, phone, url
      return <>{label}<input {...common} className="fx-input" type={f.type === "email" ? "email" : f.type === "phone" ? "tel" : f.type === "url" ? "url" : "text"}
        autoComplete={f.type === "email" ? "email" : f.type === "phone" ? "tel" : f.type === "url" ? "url" : undefined}
        value={str} onChange={(e) => set(e.target.value)} /></>;
  }
}
