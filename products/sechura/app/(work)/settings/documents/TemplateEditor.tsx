"use client";

import { keepDraftOnError } from "@/components/config/keep-draft";
import { useActionState, useState } from "react";
import { createTemplateAction, previewTemplateAction, publishTemplateAction, setTemplateArchivedAction, type TemplateState } from "./actions";
import { FormSelect, Select } from "@/components/ui/Select";
import { ChordTextarea } from "@/components/ui/ChordTextarea";
import { SubmitChordHint } from "@/packages/brand/react/submit-chord";
import { attempting } from "@/lib/ui/attempt";
import { Alert } from "@/packages/brand/react/Notice";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";

export interface EditorProps {
  templateId: string;
  body: string; css: string;
  page: { format: string; landscape: boolean; margin: string; pageNumbers: boolean };
  records: Array<{ id: string; label: string }>;
  archived: boolean;
}

const FORMATS = ["A4", "Letter", "Legal", "A3", "A5"];

export function TemplateEditor({ templateId, body, css, page, records, archived }: EditorProps) {
  const [preview, previewAction, previewing] = useActionState<TemplateState, FormData>(attempting(previewTemplateAction), {});
  const [published, publishAction, publishing] = useActionState<TemplateState, FormData>(attempting(publishTemplateAction), {});
  const [src, setSrc] = useState(body);
  const [style, setStyle] = useState(css);
  const [recordId, setRecordId] = useState(records[0]?.id ?? "");
  const [sample, setSample] = useState<{ src: string; style: string; recordId: string }>();
  const stale = sample && (sample.src !== src || sample.style !== style || sample.recordId !== recordId);
  return (
    <div className="sx-doc-editor">
      <form action={publishAction} onReset={keepDraftOnError(published)} className="wl-form" aria-label="Template source">
        <h2 className="sx-pane-subtitle">Source</h2>
        <input type="hidden" name="templateId" value={templateId} />
        <label className="wl-form-q">Template
          <ChordTextarea className="fx-input wl-mono" name="body" rows={18} value={src} onChange={(e) => setSrc(e.currentTarget.value)} spellCheck={false} />
        </label>
        <p className="sx-doc-help">
          {"{{record.title}}"}, {"{{record.display_id}}"}, {"{{record.fields.<key>}}"} insert values (escaped); {"{{{record.fields.<key>}}}"} keeps rich text;
          {" {{#list}}…{{/list}}"} repeats over sub-records, links, time or bookings, and shows a part only when a value is set; {"{{^x}}…{{/x}}"} when it isn&apos;t.
          Images come from file fields as {"{{data_uri}}"}.
        </p>
        <label className="wl-form-q">Stylesheet
          <ChordTextarea className="fx-input wl-mono" name="css" rows={6} value={style} onChange={(e) => setStyle(e.currentTarget.value)} spellCheck={false} />
        </label>
        <fieldset className="wl-form-set"><legend>Page</legend>
          <div className="wl-row">
            <FormSelect name="format" label="Paper size" defaultValue={page.format} options={FORMATS.map((f) => ({ id: f, label: f }))} />
            <label className="wl-row"><input type="checkbox" name="landscape" defaultChecked={page.landscape} /> Landscape</label>
            <label className="wl-row">Margin<input className="fx-input fx-input-sm" name="margin" defaultValue={page.margin} /></label>
            <label className="wl-row"><input type="checkbox" name="pageNumbers" defaultChecked={page.pageNumbers} /> Page numbers</label>
          </div>
        </fieldset>
        <div className="wl-row">
          <button className="fx-btn fx-btn-primary" type="submit" disabled={publishing || archived}>{publishing ? "Publishing…" : "Publish new version"}</button>
          <SubmitChordHint className="fx-kbd" />
        </div>
        {published.error && <Alert tone="danger" live="assertive">{published.error}</Alert>}
        {published.notice && <Alert tone="success">{published.notice}</Alert>}
      </form>

      <form action={previewAction} onSubmit={() => setSample({ src, style, recordId })} className="wl-form" aria-label="Preview">
        <input type="hidden" name="templateId" value={templateId} />
        <input type="hidden" name="body" value={src} />
        <input type="hidden" name="css" value={style} />
        <h2 className="sx-pane-subtitle">Preview</h2>
        <div className="wl-row">
          {records.length ? (
            <>
              <input type="hidden" name="recordId" value={recordId} />
              <Select label="Preview with record" value={recordId} onChange={setRecordId} options={records.map((r) => ({ id: r.id, label: r.label }))} />
            </>
          ) : <span className="wl-muted">No records of this type you can read to preview with.</span>}
          <button className="fx-btn" type="submit" disabled={previewing || !records.length}>{previewing ? "Previewing…" : "Preview"}</button>
        </div>
        {!stale && !previewing && preview.error && <Alert tone="danger" live="assertive">{preview.error}</Alert>}
        {stale ? (
          <p role="status" className="sx-doc-empty">The template or record changed. Preview again to see the result.</p>
        ) : !previewing && preview.html ? (
          // sandbox with no allowances: no scripts, no forms, no navigation, a unique origin.
          <iframe title="Document preview" sandbox="" srcDoc={preview.html} className="sx-doc-frame" />
        ) : <p className="sx-doc-empty">{previewing ? "Rendering the preview…" : "Preview the template against a record to see the page it makes."}</p>}
      </form>
    </div>
  );
}

export function NewTemplateForm({ types }: { types: Array<{ key: string; name: string }> }) {
  const [state, action, pending] = useActionState<TemplateState, FormData>(attempting(createTemplateAction), {});
  return (
    <form action={action} onReset={keepDraftOnError(state)} className="wl-form" aria-label="New document template">
      <Field label="Name"><Input name="name" required maxLength={200} placeholder="Job sheet" /></Field>
      <Field label="Key" optional><Input name="key" pattern="[a-z][a-z0-9_]*" placeholder="made from the name" /></Field>
      <label className="wl-form-q">For records of type
        <FormSelect name="objectType" label="For records of type" defaultValue={types[0]?.key ?? ""} options={types.map((t) => ({ id: t.key, label: t.name }))} />
      </label>
      <div className="wl-row"><button className="fx-btn fx-btn-primary" type="submit" disabled={pending}>Create template</button></div>
      {state.error && <Alert tone="danger" live="assertive">{state.error}</Alert>}
    </form>
  );
}

export function ArchiveTemplateButton({ templateId, archived }: { templateId: string; archived: boolean }) {
  const [state, action, pending] = useActionState<TemplateState, FormData>(attempting(setTemplateArchivedAction), {});
  return (
    <form action={action} onReset={keepDraftOnError(state)} style={{ display: "inline" }}>
      <input type="hidden" name="templateId" value={templateId} />
      <input type="hidden" name="archived" value={archived ? "0" : "1"} />
      <button className="fx-btn fx-btn-ghost fx-btn-sm" type="submit" disabled={pending}>{archived ? "Restore" : "Archive"}</button>
      {state.error && <Alert tone="danger" live="assertive">{state.error}</Alert>}
    </form>
  );
}
