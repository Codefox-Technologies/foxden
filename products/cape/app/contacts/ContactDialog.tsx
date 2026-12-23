"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Button, IconButton, Select } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { toast } from "@/packages/brand/react/toast-store";
import { ApiError, request } from "../admin/ui";
import type { ClientOption, ContactDetail } from "@/lib/contacts/contacts";
import { NUMBER_LABELS, type NumberLabel } from "@/lib/contacts/input";
import styles from "./Contacts.module.css";

type Row = { key: number; number: string; label: NumberLabel };
let rowKey = 0;
const row = (number = "", label: NumberLabel = "Mobile"): Row => ({ key: ++rowKey, number, label });

let clientsOnce: Promise<ClientOption[]> | null = null;
function loadClients(): Promise<ClientOption[]> {
  clientsOnce ??= request<{ clients: ClientOption[] }>("/api/contacts/search", "POST", { page: 1 }).then(r => r.clients).catch(error => { clientsOnce = null; throw error; });
  return clientsOnce;
}

export const contactHref = (id: string) => `/contacts?contact=${encodeURIComponent(id)}`;

const saves = new Set<() => void>();
export function onContactSaved(listener: () => void): () => void { saves.add(listener); return () => { saves.delete(listener); }; }

export function ContactDialog({ open, onOpenChange, contact, prefill, clients: given, onArchive, onSaved }: {
  open: boolean; onOpenChange: (open: boolean) => void;
  contact?: ContactDetail;
  prefill?: { number?: string; name?: string; clientId?: string };
  clients?: ClientOption[];
  onArchive?: () => void;
  onSaved?: (id: string, saved: { name: string; company: string | null }) => void;
}) {
  const editing = !!contact;
  const [name, setName] = useState("");
  const [rows, setRows] = useState<Row[]>([row()]);
  const [company, setCompany] = useState("");
  const [email, setEmail] = useState("");
  const [notes, setNotes] = useState("");
  const [clientId, setClientId] = useState("");
  const [clients, setClients] = useState<ClientOption[] | null>(given ?? null);
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  // Each opening starts from the contact (or the prefill), never from a draft left by the last one.
  useEffect(() => {
    if (!open) return;
    setName(contact?.name ?? prefill?.name ?? "");
    setRows(contact?.numbers.length ? contact.numbers.map(n => row(n.display, n.label)) : [row(prefill?.number ?? "")]);
    setCompany(contact?.company ?? ""); setEmail(contact?.email ?? ""); setNotes(contact?.notes ?? "");
    setClientId(prefill?.clientId ?? ""); setIssues({});
  }, [open, contact, prefill?.number, prefill?.name, prefill?.clientId]);
  useEffect(() => { if (given) setClients(given); }, [given]);
  useEffect(() => { if (open && !editing && !clients) loadClients().then(setClients, () => setClients([])); }, [open, editing, clients]);

  const choosesClient = !editing && (clients?.length ?? 0) > 1;
  const setRow = (key: number, patch: Partial<Row>) => setRows(all => all.map(r => r.key === key ? { ...r, ...patch } : r));

  async function save(event: FormEvent) {
    event.preventDefault();
    const local: Record<string, string> = {};
    if (!name.trim()) local.name = "Type a name.";
    rows.forEach((r, i) => { if (!r.number.trim()) local[`numbers.${i}.number`] = "Type a number, or remove this row."; });
    if (choosesClient && !clientId) local.clientId = "Choose a client.";
    setIssues(local);
    if (Object.keys(local).length) { (document.querySelector("[aria-invalid=true]") as HTMLElement | null)?.focus(); return; }
    const body = { name: name.trim(), numbers: rows.map(r => ({ number: r.number.trim(), label: r.label })), company: company.trim() || null,
      email: email.trim() || null, notes: notes.trim() || null, ...(!editing && clientId ? { clientId } : {}) };
    setSaving(true);
    try {
      const id = editing ? (await request(`/api/contacts/${encodeURIComponent(contact.id)}`, "PATCH", body), contact.id)
        : (await request<{ id: string }>("/api/contacts", "POST", body)).id;
      toast(editing ? "Contact saved" : `${body.name} saved as a contact`, { tone: "success" });
      onOpenChange(false);
      onSaved?.(id, { name: body.name, company: body.company });
      for (const listener of saves) listener();
    } catch (error) {
      const found = error instanceof ApiError && Array.isArray(error.issues)
        ? Object.fromEntries((error.issues as { path: string; message: string }[]).map(i => [i.path, i.message])) : {};
      if (error instanceof ApiError && error.code === "number_taken") found.numbers = error.message;
      setIssues(found);
      const taken = error instanceof ApiError && typeof error.body.contactId === "string" ? error.body.contactId : null;
      toast(editing ? "Contact not saved" : "Contact not added", { tone: "danger", description: error instanceof Error ? error.message : undefined,
        ...(taken ? { action: { label: "Open that contact", onClick: () => window.location.assign(contactHref(taken)) } } : {}) });
    } finally { setSaving(false); }
  }

  return <Dialog open={open} onOpenChange={next => { if (!saving) onOpenChange(next); }}>
    <DialogContent size="md" closeLabel="Close" dismissible={!saving}>
      <form onSubmit={save} noValidate className={styles.form}>
        <DialogTitle>{editing ? `Edit ${contact.name}` : "New contact"}</DialogTitle>
        <DialogDescription>{editing ? "Change what colleagues see for this person." : "Save a person and their numbers, so everyone sees their name when they call."}</DialogDescription>
        <Field label="Name" required error={issues.name}>
          <Input name="name" autoComplete="off" value={name} onValueChange={setName} autoFocus />
        </Field>
        <fieldset className={styles.numbers} aria-describedby={issues.numbers ? "contact-numbers-error" : undefined}>
          <legend className={styles.legend}>Numbers</legend>
          {rows.map((r, i) => <div key={r.key} className={styles.numberRow}>
            <Field label={i === 0 ? "Number" : `Number ${i + 1}`} error={issues[`numbers.${i}.number`]}>
              <Input type="tel" inputMode="tel" autoComplete="off" value={r.number} onValueChange={number => setRow(r.key, { number })} />
            </Field>
            <Field label="Kind">
              <Select value={r.label} search={false} onChange={e => setRow(r.key, { label: e.target.value as NumberLabel })}>
                {NUMBER_LABELS.map(l => <option key={l} value={l}>{l}</option>)}
              </Select>
            </Field>
            {rows.length > 1 && <IconButton className={styles.removeNumber} aria-label={`Remove number ${i + 1}`}
              onClick={() => setRows(all => all.filter(x => x.key !== r.key))}><Icon name="x" /></IconButton>}
          </div>)}
          {issues.numbers && <p id="contact-numbers-error" className={`fx-error ${styles.flush}`} role="alert">{issues.numbers}</p>}
          {rows.length < 10 && <Button type="button" size="sm" variant="ghost" leading={<Icon name="plus" />} onClick={() => setRows(all => [...all, row("", "Work")])}>Add another number</Button>}
        </fieldset>
        {choosesClient && <Field label="Client" required hint="Whose customer this person is." error={issues.clientId}>
          <Select value={clientId} search={false} onChange={e => setClientId(e.target.value)}>
            <option value="">Choose a client</option>
            {clients!.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>}
        <Field label="Company" optional error={issues.company}><Input value={company} onValueChange={setCompany} autoComplete="off" /></Field>
        <Field label="Email" optional error={issues.email}><Input type="email" value={email} onValueChange={setEmail} autoComplete="off" /></Field>
        <Field label="Notes" optional hint="Anything a colleague should know before calling." error={issues.notes}>
          <Textarea value={notes} onValueChange={setNotes} rows={3} />
        </Field>
        <DialogFooter>
          {editing && onArchive && <Button type="button" variant="ghost" leading={<Icon name="archive" />} disabled={saving} onClick={onArchive}>Archive</Button>}
          <Button type="button" disabled={saving} onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="submit" variant="primary" loading={saving}>{editing ? "Save changes" : "Save contact"}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

export function NewContactButton({ clients, onSaved }: { clients?: ClientOption[]; onSaved: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button variant="primary" leading={<Icon name="user-plus" />} onClick={() => setOpen(true)}>New contact</Button>
    <ContactDialog open={open} onOpenChange={setOpen} clients={clients} onSaved={onSaved} />
  </>;
}
