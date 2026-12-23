"use client";

import { Alert } from "@/packages/brand/react/Notice";
import { useState } from "react";
import type { UiState } from "@/lib/ui/run";
import type { FormLinkInfo } from "@/lib/ui/forms";
import type { FormData } from "@/lib/ui/view-data";
import { CopyField } from "@/packages/brand/react/copy";
import { toast } from "@/packages/brand/react/Toaster";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { FormView, type FormSubmit, type FormEditorExtras } from "./FormView";
import type { FormSettings } from "@/lib/core/views/types";
import type { FieldDef } from "@/lib/core/types";

/**
 * The link lets anyone create through this form, as the admin who published it, re-checked on every
 * submission. It never reads.
 */
export function FormPanel({ form, canCreate, isAdmin, submit, publish, unpublish, saveEmbed, onSettings, askable }: {
  form: FormData & Partial<FormEditorExtras> & { publicToken: string | null; publicEmbed?: { origins: string[]; any: boolean } | null }; canCreate: boolean; isAdmin: boolean;
  onSettings?: (patch: Partial<FormSettings>) => Promise<string | null | false>;
  askable?: readonly FieldDef[];
  submit: (input: FormSubmit) => Promise<UiState<unknown>>;
  publish: () => Promise<UiState<{ token: string }>>;
  saveEmbed?: (input: Pick<FormLinkInfo, "embedOrigins" | "embedAny">) => Promise<UiState<FormLinkInfo>>;
  unpublish: () => Promise<UiState<null>>;
}) {
  const [token, setToken] = useState(form.publicToken);
  const [origins, setOrigins] = useState(form.publicEmbed?.origins.join("\n") ?? "");
  const [any, setAny] = useState(form.publicEmbed?.any ?? false);
  const [enabled, setEnabled] = useState(Boolean(form.publicEmbed?.any || form.publicEmbed?.origins.length));
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  const url = token ? `${typeof location === "undefined" ? "" : location.origin}/f/${token}` : null;

  async function run<T>(fn: () => Promise<UiState<T>>, then: (d: T | undefined) => void) {
    setBusy(true);
    const res = await fn();
    setBusy(false);
    if (!res.ok) return void toast(res.error ?? "That didn't work.", { tone: "danger" });
    then(res.data);
  }
  const replace = async () => {
    if (await confirm({ title: "Replace the public link?", message: "The link you shared stops working, and a new one takes its place.", confirmLabel: "Replace link", tone: "danger" }))
      void run(publish, (d) => { setToken(d!.token); toast("New link made. Share it again.", { tone: "success" }); });
  };
  const turnOff = async () => {
    if (await confirm({ title: "Turn off the public link?", message: "The link stops working. Only people signed in to this board can use the form.", confirmLabel: "Turn off", tone: "danger" }))
      void run(unpublish, () => { setToken(null); setEnabled(false); setAny(false); setOrigins(""); toast("Public link turned off.", { tone: "success" }); });
  };

  return (
    <div className="wl-form-panel">
      {canCreate ? <FormView form={form} submit={submit} onSettings={onSettings} askable={askable}
          editorExtras={{ responses: form.responses ?? null, redirectOrigins: form.redirectOrigins ?? [], publicUrl: url }} />
        : <Alert tone="info" size="sm">You can't add records to this board, so this form is read-only for you.</Alert>}
      {!isAdmin && onSettings && (
        <section className="wl-form-share" aria-labelledby="wl-form-share">
          <h2 id="wl-form-share" className="wl-form-heading">Public link</h2>
          <p className="wl-muted">Only a manager can make one, so that people outside can send this form. Ask one to open this page.</p>
        </section>
      )}
      {isAdmin && (
        <section className="wl-form-share" aria-labelledby="wl-form-share">
          <h2 id="wl-form-share" className="wl-form-heading">Public link</h2>
          {url ? <>
            <p className="wl-muted">Anyone with this link can send this form. Each response creates a record here, as you; nobody can read records through it.</p>
            <CopyField value={url} label="Public link" />
            {saveEmbed && <details>
              <summary>Embed form</summary>
              <div className="sx-settings-form">
                <label className="wl-row"><input type="checkbox" checked={any} onChange={(e) => setAny(e.target.checked)} /> Allow any site to embed this form</label>
                {!any && <label className="wl-form-q">Allowed sites, one HTTPS origin per line. Leave empty to turn off embedding.
                  <textarea className="fx-input" value={origins} placeholder="https://example.com" onChange={(e) => setOrigins(e.target.value)} />
                </label>}
                <button type="button" className="fx-btn fx-btn-sm" disabled={busy}
                  onClick={() => void run(() => saveEmbed({ embedAny: any, embedOrigins: any ? [] : origins.split(/[\s,]+/).filter(Boolean) }), (d) => {
                    if (!d) return;
                    setToken(d.token);
                    setEnabled(d.embedAny || d.embedOrigins.length > 0);
                    setOrigins(d.embedOrigins.join("\n"));
                    toast("Embedding settings saved.", { tone: "success" });
                  })}>Save embedding settings</button>
                {enabled && <CopyField label="Embed code" value={`<iframe src="${url}/embed" width="100%" height="600" title="Form" referrerpolicy="no-referrer"></iframe>`} />}
              </div>
            </details>}
            <div className="wl-row">
              <button type="button" className="fx-btn fx-btn-sm" disabled={busy} onClick={() => void replace()}>Replace link</button>
              <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" disabled={busy} onClick={() => void turnOff()}>Turn off</button>
            </div>
          </> : <>
            <p className="wl-muted">Only people signed in to this board can use this form.</p>
            <button type="button" className="fx-btn fx-btn-sm" disabled={busy} onClick={() => void run(publish, (d) => setToken(d!.token))}>Make a public link</button>
          </>}
        </section>
      )}
    </div>
  );
}
