"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { Checkbox, RadioCards } from "@/packages/brand/react/Choice";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle, useConfirm } from "@/packages/brand/react/Dialog";
import { FileDrop } from "@/packages/brand/react/FileDrop";
import { Steps } from "@/packages/brand/react/Navigation";
import { Alert, Progress } from "@/packages/brand/react/Notice";
import { Table, THead, TBody, Tr, Th, Td } from "@/packages/brand/react/Table";
import { toast } from "@/packages/brand/react/Toaster";
import { adminRefusal } from "../admin/refusals";
import { ApiError, Feedback, Field, FieldErrorsProvider, issueFields, request, toastFailure } from "../admin/ui";
import { LIST_MAX_BYTES, UPLOAD_WORDS, type ListDetail, type ListMapping, type ListPurpose, type ListsResponse, type ListSummary,
  type MappingPut, type SalesBasis, type UploadRefusal } from "@/lib/lists/types";
import { API, count, megabytes, PURPOSES, purposeWords } from "./ManageLists";
import styles from "../admin/Admin.module.css";
import own from "./Lists.module.css";

type Uploaded = { status: number; body: { list?: ListSummary; code?: string } };
function send(file: File, name: string, onProgress: (fraction: number) => void): Promise<Uploaded> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API}/upload`);
    xhr.setRequestHeader("content-type", file.type || "application/octet-stream");
    xhr.setRequestHeader("x-cape-file-name", encodeURIComponent(file.name));
    xhr.setRequestHeader("x-cape-list-name", encodeURIComponent(name));
    xhr.upload.onprogress = event => { if (event.lengthComputable) onProgress(event.loaded / event.total); };
    xhr.onload = () => { let body = {}; try { body = JSON.parse(xhr.responseText); } catch { /* No body. */ } resolve({ status: xhr.status, body }); };
    xhr.onerror = () => reject(new Error("network"));
    xhr.send(file);
  });
}

type Phone = { column: number | null; label: string };
type MapDraft = { templateId: string; fields: Record<Exclude<keyof ListMapping, "phones" | "extra">, number | null>; phones: Phone[]; extra: number[];
  purpose: ListPurpose | ""; salesBasis: SalesBasis | ""; dedupe: "list" | "client"; clientId: string; numberId: string; importCustomers: boolean; saveTemplate: string };
const FIELDS: [keyof MapDraft["fields"], string, string?][] = [["name", "Full name"], ["firstName", "First name"], ["lastName", "Last name"], ["company", "Company"],
  ["email", "Email"], ["reference", "Customer reference", "An account, invoice or contract number."]];
const fromMapping = (m: ListMapping | null) => ({
  fields: Object.fromEntries(FIELDS.map(([key]) => [key, m?.[key] ?? null])) as MapDraft["fields"],
  phones: m?.phones.length ? m.phones.map(p => ({ column: p.column, label: p.label ?? "" })) : [{ column: null, label: "" }],
  extra: m?.extra ?? [] });
type Step = "file" | "reading" | "columns" | "purpose" | "done";
const STEPS: [Step[], string][] = [[["file", "reading"], "The file"], [["columns"], "Columns"], [["purpose"], "What it is for"], [["done"], "Done"]];

export function UploadDialog({ listId, catalog, onClose, onChanged, onOpen }: { listId?: string; catalog: ListsResponse; onClose: () => void; onChanged: (list: ListSummary) => void; onOpen: (id: string) => void }) {
  const confirm = useConfirm();
  const [step, setStep] = useState<Step>(listId ? "reading" : "file");
  const [id, setId] = useState(listId ?? null);
  const [list, setList] = useState<ListDetail | null>(null);
  const [name, setName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [draft, setDraft] = useState<MapDraft | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (step !== "reading" || !id) return;
    let stopped = false, timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      try {
        const next = (await request<{ list: ListDetail }>(`${API}/${encodeURIComponent(id)}`)).list;
        if (stopped) return;
        if (next.state === "mapping" && next.headers) {
          const template = catalog.templates.find(t => t.id === next.suggestedTemplateId) ?? null;
          setList(next); onChanged(next);
          setDraft({ templateId: template?.id ?? "", ...fromMapping(template?.mapping ?? next.suggestedMapping), purpose: "", salesBasis: "", dedupe: "list",
            clientId: catalog.clients.length === 1 ? catalog.clients[0].id : "", numberId: "", importCustomers: false, saveTemplate: "" });
          setStep("columns");
        } else if (next.state === "failed") {
          const words = next.error || "This file couldn’t be read.";
          setList(next); onChanged(next); setStep("file"); setError(new ApiError(400, "invalid_request", [{ path: "file", message: words }]));
          toast("File not read", { tone: "danger", description: words });
        }
        else if (next.state !== "uploaded") { setList(next); setStep("done"); }
        else timer = setTimeout(read, 1000);
      } catch (failure) { if (!stopped) { setError(failure); setStep("file"); toastFailure("File not read", failure); } }
    };
    void read();
    return () => { stopped = true; clearTimeout(timer); };
  }, [step, id, catalog, onChanged]);
  const halfWay = step === "columns" || step === "purpose";
  async function close() {
    if (halfWay && !(await confirm({ title: "Stop here?", message: "The file stays under Call lists as “Columns not matched”, and you can finish from there. What you chose in this window is lost.",
      confirmLabel: "Stop here", cancelLabel: "Keep going", tone: "danger" }).catch(() => false))) return;
    onClose();
  }
  async function uploadFile() {
    if (!name.trim()) { setError(new ApiError(400, "invalid_request", [{ path: "name", message: UPLOAD_WORDS.name_required }])); return; }
    if (!file) { setError(new ApiError(400, "invalid_request", [{ path: "file", message: "Choose a file to upload." }])); return; }
    if (/\.xls$/i.test(file.name)) { setError(new ApiError(400, "invalid_request", [{ path: "file", message: UPLOAD_WORDS.old_excel }])); return; }
    setError(null); setProgress(0);
    try {
      const result = await send(file, name.trim(), setProgress);
      if (result.status === 201 && result.body.list) { onChanged(result.body.list); setId(result.body.list.id); setStep("reading"); }
      else {
        const words = UPLOAD_WORDS[result.body.code as UploadRefusal] ?? (result.status === 403 && result.body.code !== "cross_origin" ? "You do not have permission to upload lists."
          : adminRefusal(result.status, result.body.code, result.body as Record<string, unknown>));
        setError(new ApiError(400, "invalid_request", [{ path: result.body.code === "name_required" ? "name" : "file", message: words }]));
        toast("File not uploaded", { tone: "danger", description: words });
      }
    } catch {
      const words = "The connection was lost during the upload. Try again.";
      setError(new ApiError(400, "invalid_request", [{ path: "file", message: words }]));
      toast("File not uploaded", { tone: "danger", description: words });
    }
    finally { setProgress(null); }
  }
  async function check() {
    if (!draft || !id || busy) return;
    const phones = draft.phones.filter(p => p.column !== null);
    const body: MappingPut = { purpose: draft.purpose as ListPurpose, ...(draft.purpose === "sales" ? { salesBasis: draft.salesBasis as SalesBasis } : {}), dedupe: draft.dedupe,
      clientId: draft.clientId, numberId: draft.numberId || null, importCustomers: draft.fields.reference !== null && draft.importCustomers,
      mapping: { ...draft.fields, phones: phones.map(p => ({ column: p.column!, label: p.label.trim() || null })), extra: draft.extra }, saveTemplate: draft.saveTemplate.trim() || null };
    setBusy(true); setError(null);
    try {
      const next = (await request<{ list: ListDetail }>(`${API}/${encodeURIComponent(id)}/mapping`, "PUT", body)).list;
      setList(next); onChanged(next); setStep("done");
      toast(`Checking “${next.name}”`, { tone: "success", description: "It is ready to call once every row is checked." });
    } catch (failure) {
      const words = failure instanceof ApiError && failure.code === "not_mapping" ? "This list has already been checked. Close this window to see it."
        : failure instanceof ApiError && failure.code === "own_b2b_unavailable" ? "Sales calls to other businesses aren’t switched on for this client. Switch them on in Calling rules, or choose recorded agreement."
        : failure instanceof ApiError && failure.code === "no_line" ? "That number can’t be used for this client’s calls. Choose another." : null;
      setError(words ? new ApiError(409, failure instanceof ApiError ? failure.code : "", [], { message: words }) : failure);
      toastFailure("The list wasn’t checked", words ? new ApiError(409, "", [], { message: words }) : failure);
    } finally { setBusy(false); }
  }
  const at = STEPS.findIndex(([steps]) => steps.includes(step));
  const errors = error instanceof ApiError ? issueFields(error.issues) : {};
  const named = !!draft && (draft.fields.name !== null || draft.fields.firstName !== null || draft.fields.lastName !== null || draft.fields.company !== null);
  const phones = draft?.phones.filter(p => p.column !== null) ?? [];
  const columnsDone = named && phones.length > 0;
  const purposeDone = !!draft?.purpose && !!draft.clientId && (draft.purpose !== "sales" || !!draft.salesBasis);
  const why = step === "columns" ? (!named ? "Choose a column with a name first." : !phones.length ? "Choose the phone number column." : null)
    : step === "purpose" ? (!draft?.purpose ? "Choose what the list is for." : !draft.clientId ? "Choose the client." : draft.purpose === "sales" && !draft.salesBasis ? "Choose who may be called for sales." : null) : null;
  return <Dialog open onOpenChange={next => { if (!next) void close(); }}>
    <DialogContent size="lg" closeLabel="Close">
      <DialogTitle>{list ? `Upload a list: ${list.name}` : "Upload a list"}</DialogTitle>
      <DialogDescription>Every row is checked before anyone can call it.</DialogDescription>
      <Steps className={own.steps} items={STEPS.map(([, label], i) => ({ label, status: i < at || step === "done" ? "done" : i === at ? "current" : "upcoming" }))} />
      <FieldErrorsProvider value={errors}><div className={own.dialogBody}>
        {step === "file" && <fieldset className={styles.fields} disabled={progress !== null}>
          <Field name="name" label="List name" hint="What your team sees when they choose a list to work through.">{props =>
            <input {...props} className="fx-input" maxLength={120} autoComplete="off" value={name} onChange={e => { setName(e.target.value); setError(null); }} />}</Field>
          <Field name="file" label="Spreadsheet" hint={`CSV, TSV or Excel (.xlsx) with a header row, up to ${Math.round(catalog.limits.maxBytes / (1024 * 1024))} MB and ${count(catalog.limits.maxRows)} rows.`}>{() =>
            <FileDrop accept=".csv,.tsv,.txt,.xlsx" maxSize={catalog.limits.maxBytes || LIST_MAX_BYTES} uploading={progress !== null} label="Drop a spreadsheet here"
              onFiles={files => { setFile(files[0] ?? null); setError(null); if (!name.trim() && files[0]) setName(files[0].name.replace(/\.[^.]+$/, "")); }}
              onReject={() => setError(new ApiError(400, "invalid_request", [{ path: "file", message: UPLOAD_WORDS.too_large }]))} />}</Field>
          {file && <p className={styles.muted}>Chosen: <b>{file.name}</b>, {megabytes(file.size)}.</p>}
          {progress !== null && <Progress label="Uploading" value={Math.round(progress * 100)} showValue />}
        </fieldset>}
        {step === "reading" && <Progress indeterminate label="Reading the file’s first rows…" />}
        {step === "columns" && draft && list?.headers && <ColumnsStep list={list} catalog={catalog} draft={draft} set={patch => { setDraft({ ...draft, ...patch }); setError(null); }} named={named} />}
        {step === "purpose" && draft && <PurposeStep catalog={catalog} draft={draft} set={patch => { setDraft({ ...draft, ...patch }); setError(null); }} />}
        {step === "done" && list && <div className={styles.stack}>
          <Alert tone="success" title={list.state === "ready" ? "The list is ready to call" : "Checking every row"}>
            {list.state === "ready" ? `${count(list.rows.accepted)} people can be called.` : "Most lists take a few seconds. You can close this window: the list shows Ready to call when it is done."}</Alert>
        </div>}
        {!(error instanceof ApiError && error.status === 400) && <Feedback error={error} />}
      </div></FieldErrorsProvider>
      <DialogFooter className={styles.dialogFoot}>
        <span role="status" className={styles.saveState}>{why ?? ""}</span>
        {step === "done" ? <>
          <button type="button" className="fx-btn" onClick={onClose}>Close</button>
          {id && <button type="button" className="fx-btn fx-btn-primary" onClick={() => onOpen(id)}>Open the list</button>}
        </> : <>
          {step === "purpose" && <button type="button" className="fx-btn" disabled={busy} onClick={() => setStep("columns")}>Back</button>}
          <button type="button" className="fx-btn" onClick={() => void close()}>Cancel</button>
          {step === "file" && <button type="button" className="fx-btn fx-btn-primary" disabled={progress !== null} onClick={() => void uploadFile()}>{progress !== null ? "Uploading…" : "Upload"}</button>}
          {step === "columns" && <button type="button" className="fx-btn fx-btn-primary" disabled={!columnsDone} onClick={() => setStep("purpose")}>Next</button>}
          {step === "purpose" && <button type="button" className="fx-btn fx-btn-primary" disabled={busy || !purposeDone} onClick={() => void check()}>{busy ? "Starting…" : "Check the list"}</button>}
        </>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

function ColumnsStep({ list, catalog, draft, set, named }: { list: ListDetail; catalog: ListsResponse; draft: MapDraft; set: (patch: Partial<MapDraft>) => void; named: boolean }) {
  const headers = list.headers!;
  const column = (i: number) => headers[i]?.trim() || `Column ${i < 26 ? String.fromCharCode(65 + i) : i + 1}`;
  const template = catalog.templates.find(t => t.id === list.suggestedTemplateId) ?? null;
  const select = (value: number | null, onChange: (v: number | null) => void, props: object) =>
    <select {...props} className="fx-select" value={value === null ? "" : String(value)} onChange={e => onChange(e.target.value === "" ? null : Number(e.target.value))}>
      <option value="">Not in this file</option>{headers.map((_, i) => <option key={i} value={i}>{column(i)}</option>)}</select>;
  return <div className={styles.stack}>
    <p className={styles.explain}>Your file’s first rows. Say which column holds what.</p>
    <Table stack caption="The first rows of the file">
      <THead><Tr>{headers.map((_, i) => <Th key={i}>{column(i)}</Th>)}</Tr></THead>
      <TBody>{(list.sample ?? []).map((row, r) => <Tr key={r}>{headers.map((_, i) => <Td key={i} label={column(i)}>{row[i] ?? ""}</Td>)}</Tr>)}</TBody>
    </Table>
    {catalog.templates.length > 0 && <Field name="template" label="Use columns you saved before" width="medium" hint={template ? `“${template.name}” fits this file’s headings.` : undefined}>{props =>
      <select {...props} className="fx-select" value={draft.templateId} onChange={e => { const t = catalog.templates.find(x => x.id === e.target.value);
        set({ templateId: e.target.value, ...(t ? fromMapping({ ...t.mapping, phones: t.mapping.phones.filter(p => p.column < headers.length) }) : {}) }); }}>
        <option value="">None</option>{catalog.templates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select>}</Field>}
    <div className={own.grid}>
      {FIELDS.map(([key, label, hint]) => <Field key={key} name={`mapping.${key}`} label={label} hint={hint}>{props =>
        select(draft.fields[key], v => set({ fields: { ...draft.fields, [key]: v }, ...(key === "reference" && v === null ? { importCustomers: false } : {}) }), props)}</Field>)}
    </div>
    {!named && <Alert tone="warning" live="polite">Choose a full name, first and last name, or company column. Rows with nothing in it can’t be used.</Alert>}
    <div className={own.phones} role="group" aria-label="Phone number columns">
      {draft.phones.map((p, i) => <div key={i} className={own.grid}>
        <Field name={`mapping.phones.${i}.column`} label={i === 0 ? "Phone number" : `Phone number ${i + 1}`} hint={i === 0 ? "Tried first." : "Tried when the one before doesn’t answer."}>{props =>
          select(p.column, v => set({ phones: draft.phones.map((x, j) => j === i ? { ...x, column: v } : x) }), props)}</Field>
        <Field name={`mapping.phones.${i}.label`} label="Called" hint={i === 0 ? "What agents see beside it, like Mobile or Office." : undefined}>{props =>
          <input {...props} className="fx-input" maxLength={40} autoComplete="off" placeholder="Mobile" value={p.label} onChange={e => set({ phones: draft.phones.map((x, j) => j === i ? { ...x, label: e.target.value } : x) })} />}</Field>
      </div>)}
      {draft.phones.length < 3 && <button type="button" className={`fx-btn fx-btn-sm ${styles.addOption}`} onClick={() => set({ phones: [...draft.phones, { column: null, label: "" }] })}>Add another phone number column</button>}
    </div>
    <fieldset className={own.extra}><legend>Also show agents these columns <span className={styles.muted}>(up to 8)</span></legend>
      <div className={own.extraGrid}>{headers.map((_, i) => <Checkbox key={i} size="sm" label={column(i)} checked={draft.extra.includes(i)} disabled={!draft.extra.includes(i) && draft.extra.length >= 8}
        onChange={e => set({ extra: e.target.checked ? [...draft.extra, i].sort((a, b) => a - b) : draft.extra.filter(x => x !== i) })} />)}</div>
    </fieldset>
    <Field name="saveTemplate" label="Remember these columns as (optional)" width="medium" hint="The next file with the same headings starts from them.">{props =>
      <input {...props} className="fx-input" maxLength={80} autoComplete="off" value={draft.saveTemplate} onChange={e => set({ saveTemplate: e.target.value })} />}</Field>
  </div>;
}

function PurposeStep({ catalog, draft, set }: { catalog: ListsResponse; draft: MapDraft; set: (patch: Partial<MapDraft>) => void }) {
  const client = catalog.clients.find(c => c.id === draft.clientId) ?? null;
  const d9 = catalog.ownB2b;
  const d9Why = !d9.on ? "Switch it on under Calling rules first." : !draft.clientId ? "Choose the client first." : d9.clientId !== draft.clientId ? "It is switched on for another client." : null;
  const allowed = draft.purpose && (catalog.purposes.agent.includes(draft.purpose) || catalog.purposes.lead.includes(draft.purpose));
  return <div className={styles.stack}>
    <RadioCards legend="What is the list for?" value={draft.purpose} onValueChange={value => set({ purpose: value as ListPurpose, ...(value !== "sales" ? { salesBasis: "" } : {}) })} options={PURPOSES} />
    {draft.purpose && !allowed && <Alert tone="warning" live="polite">Nobody may make {purposeWords(draft.purpose).toLowerCase()} yet. The list can still be checked; switch them on for a role under <Link href="/admin/calling#who">Calling rules</Link>.</Alert>}
    {draft.purpose === "sales" && <RadioCards legend="Who may be called for sales?" value={draft.salesBasis} onValueChange={value => set({ salesBasis: value as SalesBasis })} options={[
      { value: "evidence", label: "People who agreed on an earlier call", description: "Only people whose agreement to sales calls was recorded on a call. Everyone else on the list is left out." },
      // Offered only where the instance allows it (CAPE_OWN_B2B_SALES=allowed): elsewhere it is not a choice at all, not a
      // greyed one.
      ...(d9.allowed ? [{ value: "own-b2b", label: "Other businesses, without recorded agreement", description: d9Why ?? "The legal hours and the do-not-call list still apply.", disabled: !!d9Why }] : []),
    ]} />}
    <div className={own.grid}>
      {catalog.clients.length > 1 ? <Field name="clientId" label="Client">{props => <select {...props} className="fx-select" value={draft.clientId}
        onChange={e => set({ clientId: e.target.value, numberId: "", ...(draft.salesBasis === "own-b2b" ? { salesBasis: "" } : {}) })}>
        <option value="" disabled>Choose a client</option>{catalog.clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}</Field> : null}
      <Field name="numberId" label="Calling from" hint="The number people see when you call.">{props => <select {...props} className="fx-select" value={draft.numberId} onChange={e => set({ numberId: e.target.value })}>
        <option value="">Your number in their country, or the cheapest</option>{(client?.lines ?? []).map(l => <option key={l.id} value={l.id}>{l.label ? `${l.label} (${l.number})` : l.number}</option>)}</select>}</Field>
    </div>
    <Checkbox label="Skip people already on another of your lists" description="A number someone is already due to call from another list is left out of this one. A number twice in this file is always kept once."
      checked={draft.dedupe === "client"} onChange={e => set({ dedupe: e.target.checked ? "client" : "list" })} />
    {draft.fields.reference !== null && <Checkbox label="Add these people as existing customers" checked={draft.importCustomers} onChange={e => set({ importCustomers: e.target.checked })}
      description={`Each row with a customer reference is added to Customers and consent as an existing customer of ${client?.name ?? "this client"}, with that reference. Agreement to sales calls can’t come from a file: only from a call.`} />}
  </div>;
}
