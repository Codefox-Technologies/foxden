"use client";

import { useState } from "react";
import Link from "next/link";
import { DateSelect } from "@/components/ui/FormDateTime";
import { Fox } from "@/packages/brand/react/Fox";
import { ActionForm, SubmitButton } from "@/packages/brand/react/ActionForm";
import { SubmitChordHint } from "@/packages/brand/react/submit-chord";
import { errorMessage } from "@/packages/brand/react/toast-store";
import type { PortalFieldMeta } from "@/lib/portal/format";
import type { RequestFormMeta } from "@/lib/portal/views";
import { requestAction, type PortalActionState } from "../(in)/actions";
import { inputName } from "./request-values";
import { tone } from "./values";

/** The board is the page's and the account is the session's, never this form's. */
type RequestFormProps = { boardId: string; boardName: string; form: RequestFormMeta; fields: PortalFieldMeta[] };
const OUT_OF_DATE = { outdated: "This page is out of date after an update. Copy what you wrote, reload the page and send it again." };
const focusLink = (link: HTMLAnchorElement | null) => link?.focus();

export function RequestForm(props: RequestFormProps) {
  // React resets uncontrolled inputs even when the action returns a refusal.
  return (
    <div className="px-card px-card-pad" onReset={(e) => e.preventDefault()}>
      <RequestDraft {...props} />
    </div>
  );
}

function RequestDraft({ boardId, boardName, form, fields }: RequestFormProps) {
  const [done, setDone] = useState<PortalActionState | null>(null);
  const [key, setKey] = useState(0);
  if (done)
    return (
      <div className="px-done" role="status">
        <Fox moment="success" celebrates />
        <h2>Request sent</h2>
        <p>{done.notice}</p>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center", marginTop: 8 }}>
          {/* The form gave way to this, so focus moves to its first action rather than falling to the page. */}
          {done.visible && done.recordId && <Link className="fx-btn fx-btn-primary" href={`/portal/r/${done.recordId}`} ref={focusLink}>See your request</Link>}
          <button type="button" className="fx-btn" autoFocus={!(done.visible && done.recordId)} onClick={() => { setDone(null); setKey((k) => k + 1); }}>Raise another</button>
          <Link className="fx-btn fx-btn-ghost" href={`/portal/b/${boardId}`}>Back to {boardName}</Link>
        </div>
      </div>
    );
  // Only the browser knows which instant its datetime-local input means.
  async function submit(prev: PortalActionState, data: FormData) {
    for (const f of fields) {
      if (f.type !== "datetime") continue;
      const name = inputName(f);
      const value = data.get(name);
      if (typeof value !== "string" || !value) continue;
      const instant = new Date(value);
      if (!Number.isFinite(instant.getTime()) || instant.getHours() !== Number(value.slice(11, 13)))
        return { error: `Choose a valid local time for ${f.name}.` };
      data.set(name, instant.toISOString());
    }
    // Caught here, before ActionForm: it reloads a page older than the last deploy, and what was typed with it.
    return requestAction(prev, data).catch((e: unknown): PortalActionState => ({ error: errorMessage(e, OUT_OF_DATE) }));
  }
  const required = new Set(form.required);
  return (
    <ActionForm<PortalActionState> key={key} action={submit} className="px-form" errorClassName="px-error" onSuccess={(s) => setDone(s)}>
      <input type="hidden" name="boardId" value={boardId} />
      {fields.map((f) => <input key={f.id} type="hidden" name="asked" value={f.id} />)}
      <label className="fx-label" htmlFor="rq-title">
        <span>{form.titleLabel || "Title"}<span className="px-req" aria-hidden="true">*</span></span>
        <input autoFocus={key > 0} id="rq-title" className="fx-input fx-input-touch" name="title" required maxLength={500} autoComplete="off" />
      </label>
      {fields.map((f) => <FieldInput key={f.id} field={f} required={required.has(f.id)} />)}
      <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 8 }}>
        <SubmitChordHint className="fx-kbd" />
        <Link className="fx-btn fx-btn-ghost fx-btn-touch" href={`/portal/b/${boardId}`}>Cancel</Link>
        <SubmitButton className="fx-btn fx-btn-primary fx-btn-touch" pendingLabel="Sending…">{form.submitLabel || "Send request"}</SubmitButton>
      </div>
    </ActionForm>
  );
}

function FieldInput({ field: f, required }: { field: PortalFieldMeta; required: boolean }) {
  const name = inputName(f);
  const label = <span>{f.name}{required && <span className="px-req" aria-hidden="true">*</span>}</span>;
  const id = `rq-${f.id}`;
  const options = (f.type === "status" ? (f.display.stages ?? []).filter((s) => !s.archived && s.category !== "done" && s.category !== "cancelled") : (f.display.choices ?? []).filter((c) => !c.archived))
    .map((o) => ({ id: o.id, label: o.label, colour: o.colour }));
  switch (f.type) {
    case "long_text":
      return <label className="fx-label" htmlFor={id}>{label}<textarea id={id} className="fx-textarea" name={name} rows={5} required={required} maxLength={10000} /></label>;
    case "checkbox":
      return <label className="px-check-row"><input type="checkbox" name={name} />{f.name}</label>;
    case "select": case "status": case "multi_select": case "tags": {
      const many = f.type === "multi_select" || f.type === "tags";
      return (
        <fieldset className="fx-label" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend style={{ marginBottom: 6 }}>{label}</legend>
          <div className="px-options">
            {options.map((o) => (
              <label key={o.id} className={tone(o.colour)}>
                <input type={many ? "checkbox" : "radio"} name={name} value={o.id} required={required && !many} />
                <span>{o.label}</span>
              </label>
            ))}
          </div>
        </fieldset>
      );
    }
    case "date": case "datetime":
      return <div className="fx-label">{label}<RequestDate name={name} label={f.name} withTime={f.type === "datetime"} /></div>;
    case "date_range":
      return (
        <fieldset className="fx-label" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend style={{ marginBottom: 6 }}>{label}</legend>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <RequestDate name={`${name}_start`} label={`${f.name}: from`} />
            <RequestDate name={`${name}_end`} label={`${f.name}: to`} />
          </div>
        </fieldset>
      );
    default: {
      const numeric = ["number", "currency", "percent", "duration", "rating"].includes(f.type);
      const type = f.type === "email" ? "email" : f.type === "phone" ? "tel"
        : f.type === "url" ? "url" : "text";
      const hint = f.type === "currency" ? ` (${f.display.currency ?? "GBP"})` : f.type === "percent" ? " (%)" : f.type === "duration" ? " (minutes)" : "";
      return (
        <label className="fx-label" htmlFor={id}>
          <span>{f.name}{hint}{required && <span className="px-req" aria-hidden="true">*</span>}</span>
          <input id={id} className="fx-input fx-input-touch" type={type} inputMode={numeric ? "decimal" : undefined} name={name} required={required} />
        </label>
      );
    }
  }
}

function RequestDate({ name, label, withTime }: { name: string; label: string; withTime?: boolean }) {
  const [value, setValue] = useState("");
  return <>
    <DateSelect label={label} value={value} onChange={setValue} withTime={withTime} />
    <input type="hidden" name={name} value={value} />
  </>;
}
