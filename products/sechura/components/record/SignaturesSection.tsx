"use client";

import { useCallback, useEffect, useState } from "react";
import { Download, X } from "lucide-react";
import { formatDate } from "@codefox/shared/format/index.ts";
import { placeName } from "@codefox/shared/apps/places.ts";
import type { Id } from "@/lib/core/types";
import type { SignatureView, Signers, TemplateForm } from "@/lib/signatures/requests";
import { LoadFailed } from "@/components/ui/LoadFailed";
import { Select } from "@/components/ui/Select";
import { ICON_SM } from "@/components/ui/icons";
import { Chip, type ChipTone } from "@/packages/brand/react/controls";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, useConfirm } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { Combobox } from "@/packages/brand/react/Combobox";
import { Alert } from "@/packages/brand/react/Notice";
import { toast } from "@/packages/brand/react/Toaster";
import { AppAction, AppRecord } from "@/packages/brand/react/OtherApp";
import { NESTED } from "./nested";
import { madeInApp } from "@/packages/brand/react/made-in-app";

/**
 * Draws nothing on a server where the two are not linked, and nothing for somebody who can neither see a
 * document nor send one.
 */
const SIGNATURES = placeName("corsac", "Corsac");
const STANDS: Record<SignatureView["status"], string> = { sending: "Being sent", sent: "Waiting", completed: "Signed", declined: "Declined", voided: "Cancelled", expired: "Ran out" };
const TONE: Partial<Record<SignatureView["status"], ChipTone>> = { completed: "success", declined: "danger", expired: "warning" };
const TRY_AGAIN = "That didn't work. Try again.";

type Loaded = { linked: false } | { linked: true; canSend: boolean; canCancel: boolean; requests: SignatureView[] };

async function ask<T>(url: string, init?: { method: "POST" | "DELETE"; body: unknown }): Promise<{ ok: true; data: T } | { ok: false; why: string; answered: boolean }> {
  const res = await fetch(url, init && { method: init.method, headers: { "content-type": "application/json" }, body: JSON.stringify(init.body) }).catch(() => null);
  const j = (await res?.json().catch(() => null)) as (T & { error?: { message?: string } }) | null | undefined;
  return res?.ok && j ? { ok: true, data: j } : { ok: false, why: j?.error?.message ?? TRY_AGAIN, answered: !!j?.error };
}

function progress(r: SignatureView): string {
  const signers = r.people.filter((p) => p.signs);
  if (r.status !== "sent" && r.status !== "declined") return signers.map((p) => p.name).join(", ");
  return signers.map((p) => `${p.name} ${p.signed ? "signed" : p.declined ? "declined" : "has not signed"}`).join(" · ");
}

export function SignaturesSection({ recordId, archived }: { recordId: Id; archived: boolean }) {
  const [data, setData] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);
  const [sending, setSending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((t) => t + 1), []);
  const confirm = useConfirm();
  const base = `/api/records/${recordId}/signatures`;

  useEffect(() => {
    let live = true;
    void ask<Loaded>(base).then((res) => {
      if (!live) return;
      setFailed(!res.ok);
      if (res.ok) setData(res.data);
    });
    return () => { live = false; };
  }, [base, tick, archived]);

  async function cancel(r: SignatureView) {
    if (!(await confirm({ title: `Cancel “${r.title}”?`, message: `Nobody can sign it any more, and ${SIGNATURES} tells the people it was sent to.`, confirmLabel: "Cancel the request", cancelLabel: "Keep it" }))) return;
    setBusy(true);
    const res = await ask<{ status: SignatureView["status"] }>(base, { method: "DELETE", body: { id: r.id } });
    setBusy(false);
    if (!res.ok) toast(res.why, { tone: "danger" });
    else if (res.data.status !== "voided") toast(`It was not cancelled. It stands at: ${STANDS[res.data.status].toLowerCase()}.`);
    refresh();
  }

  if (!data) return failed ? <section className="sx-rec-section" aria-label="Signatures"><LoadFailed what="Signatures" onRetry={refresh} /></section> : null;
  if (!data.linked || (!data.requests.length && !data.canSend)) return null;
  return (
    <section className="sx-rec-section" aria-label="Signatures" data-slot="signatures">
      <h3 className="sx-rec-h">Signatures</h3>
      <div className="sx-docs">
        {data.requests.length > 0 && (
          <ul className="sx-docs-list">
            {data.requests.map((r) => (
              <li key={r.id} className="sx-doc sx-page">
                <AppRecord app="corsac" place={false} name={r.title} href={r.href}
                  detail={<>{progress(r)} · sent by {r.sentByName} · {formatDate(new Date(r.endedAt ?? r.createdAt))}</>}
                  state={<Chip tone={TONE[r.status]}>{STANDS[r.status]}</Chip>}
                  action={r.copy ? (
                    <a className="fx-btn fx-btn-ghost fx-btn-sm" href={`${base}/${r.id}`} download><Download {...ICON_SM} aria-hidden /> Signed copy</a>
                  ) : data.canCancel && r.status === "sent" && (
                    <button type="button" className="fx-btn fx-btn-ghost fx-btn-icon fx-btn-sm" aria-label={`Cancel ${r.title}`} title="Cancel the request" disabled={busy} onClick={() => void cancel(r)}><X {...ICON_SM} aria-hidden /></button>
                  )} />
              </li>
            ))}
          </ul>
        )}
        {data.canSend && <div className="sx-docs-render"><AppAction app="corsac" size="sm" onClick={() => setSending(true)}>Send for signature…</AppAction></div>}
      </div>
      {sending && <SendDialog base={base} onClose={() => { setSending(false); refresh(); }} />}
    </section>
  );
}

/** A fresh UUID. Not `randomUUID`, which a browser keeps to HTTPS. */
const newKey = () => {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("").replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
};

function SendDialog({ base, onClose }: { base: string; onClose: () => void }) {
  const [templates, setTemplates] = useState<Array<{ id: string; title: string }> | null>(null);
  const [template, setTemplate] = useState("");
  const [form, setForm] = useState<TemplateForm | null>(null);
  const [title, setTitle] = useState("");
  const [people, setPeople] = useState<Array<{ role: string; name: string; email: string }>>([]);
  const [signers, setSigners] = useState<Signers | null>(null);
  const [boxes, setBoxes] = useState<Record<string, string>>({});
  const [why, setWhy] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tries, setTries] = useState(0);
  // One press is one document: the same press sent again (an answer lost on the way) names the same one.
  const [key, setKey] = useState(newKey);

  useEffect(() => {
    let live = true;
    void ask<{ templates: Array<{ id: string; title: string }> }>(`${base}/templates`).then((res) => {
      if (!live) return;
      setWhy(res.ok ? null : res.why);
      if (res.ok) setTemplates(res.data.templates);
    });
    return () => { live = false; };
  }, [base, tries]);

  // Who the client's people are, asked beside the templates. No answer changes nothing: the names are typed.
  useEffect(() => {
    let live = true;
    void ask<{ signers: Signers | null }>(`${base}/people`).then((res) => { if (live && res.ok) setSigners(res.data.signers); });
    return () => { live = false; };
  }, [base]);

  useEffect(() => {
    if (!form || !signers) return;
    setPeople((all) => all.map((p, i) => {
      if (i > 0 || p.name) return p;
      const known = p.email ? signers.people.find((s) => s.email === p.email.trim().toLowerCase()) : signers.people.length === 1 ? signers.people[0] : undefined;
      return known ? { ...p, ...known } : p;
    }));
  }, [form, signers]);

  useEffect(() => {
    if (!template) return;
    let live = true;
    setForm(null);
    void ask<{ form: TemplateForm }>(`${base}/templates?id=${encodeURIComponent(template)}`).then((res) => {
      if (!live) return;
      setWhy(res.ok ? null : res.why);
      if (!res.ok) return;
      const f = res.data.form;
      setForm(f);
      setTitle(f.title);
      setPeople(f.roles.map((r) => ({ role: r.name, name: "", email: r.email })));
      setBoxes(Object.fromEntries(f.boxes.map((b) => [b.id, b.value])));
    });
    return () => { live = false; };
  }, [base, template, tries]);

  const person = (i: number, change: Partial<{ name: string; email: string }>) => setPeople((all) => all.map((p, n) => (n === i ? { ...p, ...change } : p)));

  async function send() {
    setBusy(true);
    setWhy(null);
    const res = await ask<{ status: SignatureView["status"]; emailed: boolean | null }>(base, { method: "POST", body: { id: key, template, title, people, boxes } });
    setBusy(false);
    if (!res.ok) {
      if (res.answered) setKey(newKey());
      return setWhy(res.why);
    }
    if (res.data.status === "sending") toast(`${SIGNATURES} did not say whether it was sent.`, { description: "This record shows what happened within a few minutes. Do not send it again before then." });
    else if (res.data.emailed !== false) madeInApp({ app: "corsac", says: "Sent for signature", name: title });
    else toast(`It is out, but ${SIGNATURES} sends no email on this server.`, { tone: "danger", description: `Open it in ${SIGNATURES} to copy each person's link.` });
    onClose();
  }

  return (
    <Dialog open onClose={busy ? () => {} : onClose}>
      <DialogContent {...NESTED} size="md">
        <DialogTitle>Send for signature</DialogTitle>
        <DialogDescription>{SIGNATURES} makes the document from a template and emails each person a link to it.</DialogDescription>
        <form id="sx-sign-form" className="sx-sign-form" onSubmit={(e) => { e.preventDefault(); if (form && !busy) void send(); }}>
          {templates && !templates.length ? <p className="sx-docs-none">No template is shared yet. Share one with everyone in {SIGNATURES}, then it is offered here.</p> : (
            <Field label="Template">
              <Select label="Template" value={template} onChange={setTemplate} disabled={!templates || busy} placeholder={templates || why ? "Choose a template" : "Loading…"} options={(templates ?? []).map((t) => ({ id: t.id, label: t.title }))} />
            </Field>
          )}
          {template && !form && !why && <p className="sx-docs-none" role="status">Loading the template…</p>}
          {form && (<>
            <Field label="Name of the document" required><Input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} /></Field>
            {people.map((p, i) => (
              <fieldset key={p.role} className="sx-sign-person">
                <legend>{p.role}{form.roles[i]!.signs ? "" : " (gets a copy)"}</legend>
                {signers && (
                  <Field className="sx-sign-known" label={`Somebody at ${signers.client}`} optional>
                    <Combobox placeholder="Choose a person" value={signers.people.find((s) => s.email === p.email)?.email ?? ""}
                      options={signers.people.map((s) => ({ value: s.email, label: s.name, detail: s.email }))}
                      onValueChange={(email) => person(i, signers.people.find((s) => s.email === email) ?? { name: "", email: "" })} />
                  </Field>
                )}
                <Field label="Name" required><Input value={p.name} maxLength={200} autoComplete="off" onChange={(e) => person(i, { name: e.target.value })} /></Field>
                <Field label="Email" required><Input type="email" value={p.email} maxLength={254} autoComplete="off" onChange={(e) => person(i, { email: e.target.value })} /></Field>
              </fieldset>
            ))}
            {form.boxes.map((b) => (
              <Field key={b.id} label={b.label} optional hint={b.locked ? undefined : "Whoever signs can change this."}>
                <Input value={boxes[b.id] ?? ""} maxLength={2000} onChange={(e) => setBoxes((all) => ({ ...all, [b.id]: e.target.value }))} />
              </Field>
            ))}
          </>)}
          {why && <Alert tone="danger" size="sm" live="assertive" action={form ? undefined : <button type="button" className="fx-btn fx-btn-sm" onClick={() => { setWhy(null); setTries((n) => n + 1); }}>Try again</button>}>{why}</Alert>}
        </form>
        <DialogFooter>
          <DialogClose className="fx-btn fx-btn-ghost" disabled={busy}>Cancel</DialogClose>
          <button type="submit" form="sx-sign-form" className="fx-btn fx-btn-primary" disabled={!form || busy}>{busy ? "Sending…" : "Send"}</button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
