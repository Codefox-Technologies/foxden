"use client";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Download, FileSpreadsheet, TriangleAlert, Upload } from "lucide-react";
import AdminPage from "../AdminPage";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Chip } from "@/packages/brand/react/controls";
import { Table, THead, TBody, Tr, Th, Td } from "@/packages/brand/react/Table";
import { EmptyState } from "../../components/States";
import { ApiError, errorMessage, Field, Loading, request, toastFailure, useResource } from "../ui";
import { toast } from "@/packages/brand/react/Toaster";
import { Readout } from "../Instruments";
import { adminRefusal } from "../refusals";
import OutboundOff from "../OutboundOff";
import { PURPOSE_WORDS } from "@/lib/outbound/rule-words";
import { LIST_MAX_BYTES, ROW_REASON_NAMES, ROW_REASON_WORDS, UPLOAD_WORDS, type DedupeMode, type ListDetail, type ListMapping, type ListPurpose,
  type ListsResponse, type ListState, type ListSummary, type MappingPut, type ReportPage, type RowReason, type SalesBasis, type UploadRefusal } from "@/lib/lists/types";
import styles from "../Admin.module.css";
import own from "./Lists.module.css";

const API = "/api/admin/lists";
const PURPOSES: ListPurpose[] = ["reply", "service", "sales"];
const count = (n: number) => new Intl.NumberFormat("en-GB").format(n);
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const megabytes = (bytes: number) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
const TRANSIENT: ListState[] = ["uploaded", "queued", "processing"];
const PURPOSE_HINT: Record<ListPurpose, string> = {
  reply: "People who rang this client in the last 30 days.",
  service: "Existing customers of this client, or people who rang in the last 90 days.",
  sales: "Selling to them. Needs a basis for every call, a number in the home country (Settings → Calling), and South African sales hours for South African numbers.",
};

/** A list's state in words; while it is being checked, how far it has got. */
function stateWords(list: ListSummary): string {
  if (list.state === "processing") return list.rows.total === null ? `Checking ${count(list.rows.done)} rows` : `Checking ${count(list.rows.done)} of ${count(list.rows.total)} rows`;
  return { uploaded: "Reading the file", mapping: "Needs its columns", queued: "Waiting to be checked", processing: "Checking", ready: "Ready to call",
    failed: "Couldn’t be checked", archived: "Archived" }[list.state];
}

/**
 * Plan 03 P6: Settings → Lists. Upload a file of people to call (CSV, TSV or Excel); say which column is which; and Cape
 * checks every row — a number it can dial, duplicates, the do-not-call list, the country, and whether this kind of
 * call has a basis for that person — before anyone may call it. The report says, row by row, what was kept and what
 * was left out and why; the rows left out download as they were uploaded. A list is not dialable until its check has
 * finished, and every call from it is checked again when it is dialled.
 */
export default function Lists() {
  const [selected, setSelected] = useState<string | null>(null);
  const [poll, setPoll] = useState(0);
  const resource = useResource<ListsResponse & { outboundOn?: boolean }>(API, poll);
  const data = resource.data;
  const off = data?.outboundOn === false;
  const busy = !!data?.lists.some(l => TRANSIENT.includes(l.state));
  useEffect(() => { setPoll(busy ? 2000 : 0); }, [busy]);
  useEffect(() => {
    if (!data || selected) return;
    const first = data.lists.find(l => l.state === "mapping") ?? data.lists.find(l => TRANSIENT.includes(l.state));
    if (first) setSelected(first.id);
  }, [data, selected]);
  const ready = data?.lists.filter(l => l.state === "ready") ?? [];
  const header = (body?: ReactNode) => <AdminPage title="Lists" description="People to call, uploaded as a file. Every row is checked before anyone can call it, and every call is checked again when it is dialled."
    scope={data && <Readout value={ready.length} label={ready.length === 1 ? "list ready" : "lists ready"}
      detail={off ? "Outbound calling is off on this server" : `${count(ready.reduce((sum, l) => sum + (l.remaining ?? 0), 0))} people left to call`} />}>{body}</AdminPage>;
  if (!data) return header(<Loading resource={resource} />);
  return header(<>
    <OutboundOff on={data.outboundOn} />
    <UploadCard limits={data.limits} onUploaded={list => { resource.setData(current => current ? { ...current, lists: [list, ...current.lists] } : current); setSelected(list.id); setPoll(2000); }} />
    <div className={styles.stack}><SectionHead id="lists-title" title="Lists" count={data.lists.length} />
    {!data.lists.length ? <EmptyState headingLevel={3} title="No lists yet." hint="Upload one above." />
      : <ul className={own.lists} aria-labelledby="lists-title">{data.lists.map(list => <li key={list.id} className={own.listRow} data-state={list.state} data-selected={list.id === selected || undefined}>
        <button type="button" className={own.listOpen} aria-expanded={list.id === selected} onClick={() => setSelected(list.id === selected ? null : list.id)}>
          <span className={own.listName}><FileSpreadsheet size={16} aria-hidden />{list.name}</span>
          <span className={own.listFile}>{list.fileName} · {megabytes(list.bytes)}</span>
        </button>
        <span className={own.listKind}>{list.purpose ? PURPOSE_WORDS[list.purpose] : "—"}{list.clientLabel ? ` · ${list.clientLabel}` : ""}</span>
        <span className={own.listState} data-state={list.state}>{stateWords(list)}</span>
        <span className={own.listCounts}>{list.rows.total !== null || list.rows.done ? <><b>{count(list.rows.accepted)}</b> kept · <b>{count(list.rows.rejected)}</b> left out</> : "—"}</span>
        <span className={own.listLeft}>{list.state === "ready" && list.remaining !== null ? `${count(list.remaining)} to call` : ""}</span>
        <span className={own.listWhen}>{day(list.createdAt)} · {list.createdBy}</span>
      </li>)}</ul>}</div>
    {selected && data.lists.some(l => l.id === selected) && <ListPanel key={selected} id={selected} catalog={data} onChanged={() => { resource.refresh(); setPoll(2000); }} />}
  </>);
}

type Uploaded = { status: number; body: { list?: ListSummary; code?: string } };
/** The file goes up as the request's body, streamed to disk by the server; XHR for its progress. */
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

function UploadCard({ limits, onUploaded }: { limits: ListsResponse["limits"]; onUploaded: (list: ListSummary) => void }) {
  const [name, setName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [inputKey, setInputKey] = useState(0);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) { setError(UPLOAD_WORDS.name_required); return; }
    if (!file) { setError("Choose a file to upload."); return; }
    if (/\.xls$/i.test(file.name)) { setError(UPLOAD_WORDS.old_excel); return; }
    if (file.size > (limits.maxBytes || LIST_MAX_BYTES)) { setError(UPLOAD_WORDS.too_large); return; }
    setError(null); setProgress(0);
    try {
      const result = await send(file, name.trim(), setProgress);
      if (result.status === 201 && result.body.list) {
        onUploaded(result.body.list);
        toast(`Uploaded “${result.body.list.name}”`, { tone: "success", description: "Cape is reading it. Choose its columns below." });
        setName(""); setFile(null); setInputKey(k => k + 1);
      } else setError(UPLOAD_WORDS[result.body.code as UploadRefusal] ?? (result.status === 403 && result.body.code !== "cross_origin" ? "You do not have permission to upload lists."
        // Signed out, no organisation yet, a proxy's page: the shared admin words, so "try again" is said only where it can help.
        : adminRefusal(result.status, result.body.code as string | undefined, result.body as Record<string, unknown>)));
    } catch { setError("Connection lost during the upload. Try again."); }
    finally { setProgress(null); }
  }
  const uploading = progress !== null;
  return <form aria-label="Upload a list" onSubmit={event => void submit(event)}><SettingsSection title="Upload a list" description={<>A CSV, TSV or Excel (.xlsx) file with a header row, up to {Math.round(limits.maxBytes / (1024 * 1024))} MB and {count(limits.maxRows)} rows. Nobody can call from it until it has been checked.</>}>
    <fieldset className={own.uploadGrid} disabled={uploading}>
      <Field name="name" label="List name" hint="What agents see on the Preview card.">{props =>
        <input {...props} className="fx-input" maxLength={120} autoComplete="off" value={name} onChange={e => { setName(e.target.value); setError(null); }} />}</Field>
      <Field name="file" label="File">{props =>
        <input {...props} key={inputKey} className={`fx-input ${own.file}`} type="file" accept=".csv,.tsv,.txt,.xlsx,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          onChange={e => { setFile(e.target.files?.[0] ?? null); setError(null); }} />}</Field>
    </fieldset>
    {error && <p className={own.notice} role="alert">{error}</p>}
    <div className={styles.actions}>
      <button className="fx-btn fx-btn-primary" disabled={uploading}><Upload size={15} aria-hidden />{uploading ? "Uploading…" : "Upload"}</button>
      {uploading && <span className={own.uploadBar} role="progressbar" aria-label="Upload" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
        <i style={{ width: `${Math.round(progress * 100)}%` }} /></span>}
      <span role="status" className={styles.saveState}>{uploading ? `${Math.round(progress * 100)}%` : ""}</span>
    </div>
  </SettingsSection></form>;
}

/** The selected list: its columns while it waits for them, its progress while it is checked, its report once it has been. */
function ListPanel({ id, catalog, onChanged }: { id: string; catalog: ListsResponse; onChanged: () => void }) {
  const [poll, setPoll] = useState(2000);
  const resource = useResource<{ list: ListDetail }>(`${API}/${encodeURIComponent(id)}`, poll);
  const list = resource.data?.list;
  const transient = !!list && TRANSIENT.includes(list.state);
  useEffect(() => { if (list) setPoll(transient ? 2000 : 0); }, [list, transient]);
  const [previous, setPrevious] = useState<ListState | null>(null);
  useEffect(() => { if (list && previous && previous !== list.state) onChanged(); if (list) setPrevious(list.state); }, [list, previous, onChanged]);
  if (!list) return <section aria-label="The list"><Loading resource={resource} /></section>;
  const replace = (next: ListDetail) => { resource.setData({ list: next }); onChanged(); };
  return <SettingsSection className={own.panel} aria-labelledby="list-title" title={<span id="list-title">{list.name}</span>}
    description={`${list.fileName} · ${megabytes(list.bytes)} · uploaded ${day(list.createdAt)} by ${list.createdBy}`}
    actions={<span className={own.listState} data-state={list.state}>{stateWords(list)}</span>}>
    {list.state === "uploaded" && <p className={styles.explain} role="status">Reading the file’s header row…</p>}
    {list.state === "mapping" && list.headers && <MappingForm list={list} catalog={catalog} onSaved={replace} />}
    {(list.state === "queued" || list.state === "processing") && <Checking list={list} />}
    {list.state === "failed" && <p className={own.notice} role="note"><TriangleAlert size={16} aria-hidden />{list.error || "The file couldn’t be read."} Upload it again once it’s fixed.</p>}
    {(list.state === "ready" || list.state === "archived") && <Report list={list} />}
    {list.state !== "processing" && list.state !== "archived" && <Archive list={list} onArchived={replace} />}
  </SettingsSection>;
}

function Checking({ list }: { list: ListDetail }) {
  const total = list.rows.total, done = list.rows.done;
  const fraction = total ? Math.min(1, done / total) : 0;
  return <div className={own.checking}>
    <p className={own.notDialable} role="note"><TriangleAlert size={16} aria-hidden />Not dialable until the check finishes.</p>
    <div className={own.meter} role="progressbar" aria-label="Rows checked" aria-valuemin={0} aria-valuemax={total ?? 100} aria-valuenow={total ? done : undefined}
      aria-valuetext={stateWords(list)}><i style={{ width: `${Math.round(fraction * 100)}%` }} /></div>
    <p className={own.checkingText}>{list.state === "queued" ? "Waiting to be checked." : stateWords(list)}{done > 0 && <> · <b>{count(list.rows.accepted)}</b> kept · <b>{count(list.rows.rejected)}</b> left out so far</>}</p>
  </div>;
}

type Phone = { column: number | null; label: string };
type Draft = { templateId: string; fields: Record<Exclude<keyof ListMapping, "phones" | "extra">, number | null>; phones: Phone[]; extra: number[];
  purpose: ListPurpose | ""; salesBasis: SalesBasis | ""; dedupe: DedupeMode; clientId: string; numberId: string; importCustomers: boolean; saveTemplate: string };
const FIELDS: [keyof Draft["fields"], string, string?][] = [["name", "Full name"], ["firstName", "First name"], ["lastName", "Last name"], ["company", "Company"],
  ["email", "Email"], ["reference", "Customer reference", "An account, invoice or contract number"]];
const fromMapping = (m: ListMapping | null) => ({
  fields: Object.fromEntries(FIELDS.map(([key]) => [key, m?.[key] ?? null])) as Draft["fields"],
  phones: m?.phones.length ? m.phones.map(p => ({ column: p.column, label: p.label ?? "" })) : [{ column: null, label: "" }],
  extra: m?.extra ?? [] });

function MappingForm({ list, catalog, onSaved }: { list: ListDetail; catalog: ListsResponse; onSaved: (list: ListDetail) => void }) {
  const headers = list.headers!;
  const template = catalog.templates.find(t => t.id === list.suggestedTemplateId) ?? null;
  const [draft, setDraft] = useState<Draft>(() => ({ templateId: template?.id ?? "", ...fromMapping(template?.mapping ?? list.suggestedMapping), purpose: "", salesBasis: "",
    dedupe: "list", clientId: catalog.clients.length === 1 ? catalog.clients[0].id : "", numberId: "", importCustomers: false, saveTemplate: "" }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issues, setIssues] = useState<string[]>([]);
  const set = (patch: Partial<Draft>) => { setDraft(d => ({ ...d, ...patch })); setError(null); setIssues([]); };
  const column = (i: number) => headers[i]?.trim() || `Column ${i < 26 ? String.fromCharCode(65 + i) : i + 1}`;
  const client = catalog.clients.find(c => c.id === draft.clientId) ?? null;
  const d9 = catalog.ownB2b;
  const d9Why = !d9.allowed ? "Not available on this instance." : !d9.on ? "Switch it on for this client in Settings → Calling first."
    : !draft.clientId ? "Choose the client first." : d9.clientId !== draft.clientId ? "It covers another client." : null;
  const enabled = draft.purpose && (catalog.purposes.agent.includes(draft.purpose) || catalog.purposes.lead.includes(draft.purpose));
  const hasReference = draft.fields.reference !== null;
  const named = draft.fields.name !== null || draft.fields.firstName !== null || draft.fields.lastName !== null || draft.fields.company !== null;
  const phones = draft.phones.filter(p => p.column !== null);
  // A name column is required: the server refuses a mapping without one (`lib/lists/admin.ts`), so the button waits for it.
  const ready = !!draft.purpose && phones.length > 0 && named && !!draft.clientId && (draft.purpose !== "sales" || !!draft.salesBasis);
  function chooseTemplate(id: string) {
    const t = catalog.templates.find(x => x.id === id);
    set({ templateId: id, ...(t ? fromMapping({ ...t.mapping, phones: t.mapping.phones.filter(p => p.column < headers.length) }) : {}) });
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready || busy) return;
    const body: MappingPut = {
      purpose: draft.purpose as ListPurpose, ...(draft.purpose === "sales" ? { salesBasis: draft.salesBasis as SalesBasis } : {}), dedupe: draft.dedupe,
      clientId: draft.clientId, numberId: draft.numberId || null, importCustomers: hasReference && draft.importCustomers,
      mapping: { ...draft.fields, phones: phones.map(p => ({ column: p.column!, label: p.label.trim() || null })), extra: draft.extra },
      saveTemplate: draft.saveTemplate.trim() || null };
    setBusy(true); setError(null); setIssues([]);
    try { onSaved((await request<{ list: ListDetail }>(`${API}/${encodeURIComponent(list.id)}/mapping`, "PUT", body)).list); toast(`Columns saved for “${list.name}”`, { tone: "success", description: "Cape checks every row before anyone can call it." }); }
    catch (failure) {
      if (failure instanceof ApiError && failure.code === "not_mapping") setError("This list has already been checked. Refresh the page.");
      else if (failure instanceof ApiError && failure.code === "own_b2b_unavailable") setError("Codefox’s own B2B sales isn’t on for this client. Switch it on in Settings → Calling, or choose the evidence ledger.");
      else if (failure instanceof ApiError && failure.code === "no_line") setError("That line can’t be used for this client’s calls.");
      else {
        setError(errorMessage(failure));
        if (failure instanceof ApiError && Array.isArray(failure.issues)) setIssues(failure.issues.map((i: { path?: unknown; message?: unknown }) => `${String(i.path ?? "")}: ${String(i.message ?? "")}`));
      }
    } finally { setBusy(false); }
  }
  const select = (value: number | null, onChange: (v: number | null) => void, props: object) =>
    <select {...props} className="fx-select" value={value === null ? "" : String(value)} onChange={e => onChange(e.target.value === "" ? null : Number(e.target.value))}>
      <option value="">Not in this file</option>{headers.map((_, i) => <option key={i} value={i}>{column(i)}</option>)}</select>;
  return <form className={own.mapping} aria-label="Map the columns" onSubmit={event => void submit(event)}>
    <h3 className={own.step}>The file</h3>
    <Table stack caption="The header row and the first rows of the file">
      <THead><Tr>{headers.map((_, i) => <Th key={i}>{column(i)}</Th>)}</Tr></THead>
      <TBody>{(list.sample ?? []).map((row, r) => <Tr key={r}>{headers.map((_, i) => <Td key={i} label={column(i)}>{row[i] ?? ""}</Td>)}</Tr>)}</TBody>
    </Table>

    <h3 className={own.step}>Which column is which</h3>
    {catalog.templates.length > 0 && <Field name="template" label="Start from a template" width="medium" hint={template ? `“${template.name}” matches this file’s headers.` : undefined}>{props =>
      <select {...props} className="fx-select" value={draft.templateId} onChange={e => chooseTemplate(e.target.value)}>
        <option value="">No template</option>{catalog.templates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select>}</Field>}
    <div className={own.fieldGrid}>
      {FIELDS.map(([key, label, hint]) => <Field key={key} name={`mapping.${key}`} label={label} hint={hint}>{props =>
        select(draft.fields[key], v => set({ fields: { ...draft.fields, [key]: v }, ...(key === "reference" && v === null ? { importCustomers: false } : {}) }), props)}</Field>)}
    </div>
    {!named && <p className={own.quiet} role="note">Map a full name, first and last name, or company column first: a list can’t be checked without one. Rows that have no name in it are then left out.</p>}
    <div className={own.phones} role="group" aria-label="Phone columns">
      {draft.phones.map((p, i) => <div key={i} className={own.phoneRow}>
        <Field name={`mapping.phones.${i}.column`} label={`Phone ${i + 1}`} hint={i === 0 ? "Tried first." : undefined}>{props =>
          select(p.column, v => set({ phones: draft.phones.map((x, j) => j === i ? { ...x, column: v } : x) }), props)}</Field>
        <Field name={`mapping.phones.${i}.label`} label={`Phone ${i + 1} label`} hint={i === 0 ? "What agents see, like Mobile or Office." : undefined}>{props =>
          <input {...props} className="fx-input" maxLength={40} autoComplete="off" value={p.label} onChange={e => set({ phones: draft.phones.map((x, j) => j === i ? { ...x, label: e.target.value } : x) })} />}</Field>
      </div>)}
      {draft.phones.length < 3 && <button type="button" className="fx-btn fx-btn-sm" onClick={() => set({ phones: [...draft.phones, { column: null, label: "" }] })}>Add another phone column</button>}
    </div>
    <fieldset className={own.extra}>
      <legend>Also show on the Preview card <span className={styles.muted}>(up to 8)</span></legend>
      <div className={own.extraGrid}>{headers.map((_, i) => <label key={i} className={styles.check}>
        <input type="checkbox" checked={draft.extra.includes(i)} disabled={!draft.extra.includes(i) && draft.extra.length >= 8}
          onChange={e => set({ extra: e.target.checked ? [...draft.extra, i].sort((a, b) => a - b) : draft.extra.filter(x => x !== i) })} />{column(i)}</label>)}</div>
    </fieldset>

    <h3 className={own.step}>The calls</h3>
    <fieldset className={own.choices}><legend>Kind of call</legend>
      {PURPOSES.map(p => <label key={p} className={own.choice}><input type="radio" name="purpose" value={p} checked={draft.purpose === p}
        onChange={() => set({ purpose: p, ...(p !== "sales" ? { salesBasis: "" } : {}) })} /><span><b>{PURPOSE_WORDS[p]}</b><small>{PURPOSE_HINT[p]}</small></span></label>)}
    </fieldset>
    {draft.purpose && !enabled && <p className={own.notice} role="note"><TriangleAlert size={16} aria-hidden />Nobody may make {PURPOSE_WORDS[draft.purpose].toLowerCase()} calls yet; a manager turns that on in Settings → Calling. The list can still be checked.</p>}
    {draft.purpose === "sales" && <fieldset className={own.choices}><legend>What sales calls rest on</legend>
      <label className={own.choice}><input type="radio" name="salesBasis" value="evidence" checked={draft.salesBasis === "evidence"} onChange={() => set({ salesBasis: "evidence" })} />
        <span><b>Consent and customer records (the evidence ledger)</b><small>Only people who agreed to sales calls on a recorded call, or existing customers the national opt-out registry has cleared.</small></span></label>
      {/* D9 is Codefox's own instance's alone (CAPE_OWN_B2B_SALES=allowed): elsewhere it is not a choice at all, not a greyed one. */}
      {d9.allowed && <label className={own.choice} data-disabled={d9Why ? true : undefined}><input type="radio" name="salesBasis" value="own-b2b" checked={draft.salesBasis === "own-b2b"} disabled={!!d9Why}
        onChange={() => set({ salesBasis: "own-b2b" })} />
        <span><b>Codefox’s own B2B sales (D9)</b><small>{d9Why ?? "Codefox calling other businesses to sell its own services. The sales hours and do not call still apply."}</small></span></label>}
    </fieldset>}
    <fieldset className={own.choices}><legend>Duplicates</legend>
      <label className={own.choice}><input type="radio" name="dedupe" value="list" checked={draft.dedupe === "list"} onChange={() => set({ dedupe: "list" })} />
        <span><b>Within this file</b><small>A number on two rows keeps the first.</small></span></label>
      <label className={own.choice}><input type="radio" name="dedupe" value="client" checked={draft.dedupe === "client"} onChange={() => set({ dedupe: "client" })} />
        <span><b>Also against this client’s other lists</b><small>A number someone is already due to call from another list is left out.</small></span></label>
    </fieldset>
    <div className={own.fieldGrid}>
      {catalog.clients.length > 1 ? <Field name="clientId" label="Client">{props => <select {...props} className="fx-select" value={draft.clientId}
        onChange={e => set({ clientId: e.target.value, numberId: "", ...(draft.salesBasis === "own-b2b" ? { salesBasis: "" } : {}) })}>
        <option value="" disabled>Choose a client</option>{catalog.clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}</Field>
        : <p className={own.fixed}><span>Client</span><b>{client?.name ?? "No client"}</b></p>}
      <Field name="numberId" label="Call from" hint="The line the calls show as.">{props => <select {...props} className="fx-select" value={draft.numberId} onChange={e => set({ numberId: e.target.value })}>
        <option value="">Automatic: a line in each number’s country, else the cheapest</option>{(client?.lines ?? []).map(l => <option key={l.id} value={l.id}>{l.label ? `${l.label} · ${l.number}` : l.number}</option>)}</select>}</Field>
    </div>
    {hasReference && <div className={own.evidence}>
      <label className={styles.check}><input type="checkbox" checked={draft.importCustomers} onChange={e => set({ importCustomers: e.target.checked })} />
        Record the customer reference column as existing customers of {client?.name ?? "this client"}</label>
      <p className={styles.explain}>This is the only evidence a file can add: each row with a reference is recorded as an existing customer, with that reference, in the evidence ledger (Settings → Calling), and the change is logged. Consent can’t come from a file, it is only ever recorded on a call.</p>
    </div>}
    <Field name="saveTemplate" label="Save as a template (optional)" width="medium" hint="The next file with these headers starts from this mapping.">{props =>
      <input {...props} className="fx-input" maxLength={80} autoComplete="off" value={draft.saveTemplate} onChange={e => set({ saveTemplate: e.target.value })} />}</Field>
    {error && <p className={own.notice} role="alert">{error}</p>}
    {issues.length > 0 && <ul className={styles.issues}>{issues.map(i => <li key={i}>{i}</li>)}</ul>}
    <div className={styles.actions}>
      <button className="fx-btn fx-btn-primary" disabled={!ready || busy}>{busy ? "Starting…" : "Check the list"}</button>
      <span className={styles.saveState}>{!draft.purpose ? "Choose the kind of call." : !phones.length ? "Choose the phone column." : !draft.clientId ? "Choose the client."
        : draft.purpose === "sales" && !draft.salesBasis ? "Choose what sales calls rest on." : "Every row is checked before anyone can call it."}</span>
    </div>
  </form>;
}

type Filter = "all" | "accepted" | "rejected";
function Report({ list }: { list: ListDetail }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [reason, setReason] = useState<RowReason | null>(null);
  const [page, setPage] = useState(1);
  const query = new URLSearchParams({ filter, ...(reason ? { reason } : {}), page: String(page) });
  const resource = useResource<ReportPage>(`${API}/${encodeURIComponent(list.id)}/rows?${query}`);
  const reasons = (Object.entries(list.rejectedBy) as [RowReason, number][]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  const inactive = (Object.entries(list.inactiveNumbersBy) as [RowReason, number][]).filter(([, n]) => n > 0);
  const choose = (next: Filter, why: RowReason | null = null) => { setFilter(next); setReason(why); setPage(1); };
  const report = resource.data;
  return <div className={own.report} aria-label="Row by row">
    <h3 className={own.step}>Row by row</h3>
    <dl className={own.tally}>
      <div><dt>Rows</dt><dd>{count(list.rows.total ?? list.rows.done)}</dd></div>
      <div data-tone="kept"><dt>Kept</dt><dd>{count(list.rows.accepted)}</dd></div>
      <div data-tone="out"><dt>Left out</dt><dd>{count(list.rows.rejected)}</dd></div>
      {list.state === "ready" && list.remaining !== null && <div><dt>Left to call</dt><dd>{count(list.remaining)}</dd></div>}
    </dl>
    {inactive.length > 0 && <p className={styles.explain}>Numbers left off rows that were kept: {inactive.map(([r, n]) => `${count(n)} ${ROW_REASON_NAMES[r].toLowerCase()}`).join(", ")}.</p>}
    {list.customersRecorded > 0 && <p className={styles.explain}>{count(list.customersRecorded)} existing {list.customersRecorded === 1 ? "customer" : "customers"} recorded from the reference column.</p>}
    <div className={own.filters}>
      <div role="group" aria-label="Show" className={own.segments}>
        {(["all", "accepted", "rejected"] as Filter[]).map(f => <button key={f} type="button" aria-pressed={filter === f && !reason} onClick={() => choose(f)}>
          {f === "all" ? "All" : f === "accepted" ? "Kept" : "Left out"}</button>)}
      </div>
      {reasons.length > 0 && <div role="group" aria-label="Why rows were left out" className={own.reasons}>
        {reasons.map(([r, n]) => <button key={r} type="button" className={own.reasonChip} aria-pressed={reason === r} onClick={() => choose("rejected", reason === r ? null : r)}>
          {ROW_REASON_NAMES[r]} <span className={styles.mono}>{count(n)}</span></button>)}
      </div>}
      {list.rows.rejected > 0 && <a className="fx-btn fx-btn-sm" href={`${API}/${encodeURIComponent(list.id)}/rejected`} download><Download size={14} aria-hidden />Download rejected rows</a>}
    </div>
    {!report ? <Loading resource={resource} shape="inline" /> : !report.rows.length ? <EmptyState bare filtered={filter !== "all"} headingLevel={3} title="No rows to show." />
      : <Table stack caption="Each row of the file and what became of it">
        <THead><Tr><Th>Row</Th><Th>Status</Th><Th>Name</Th><Th>Numbers</Th><Th>Why</Th></Tr></THead>
        <TBody>{report.rows.map(row => <Tr key={row.row} data-status={row.status} data-row={row.row}>
          <Td className={styles.mono}>{row.row}</Td>
          <Td><Chip tone={row.status === "accepted" ? "success" : "danger"}>{row.status === "accepted" ? "Kept" : "Left out"}</Chip></Td>
          <Td>{row.name ?? <span className={styles.muted}>No name</span>}</Td>
          <Td><ul className={own.rowNumbers}>{row.numbers.map((n, i) => <li key={i} data-active={n.active || undefined}><span className={own.digits}>{n.display}</span>
            {!n.active && n.reason && <small>{ROW_REASON_NAMES[n.reason]}</small>}</li>)}</ul></Td>
          <Td>{row.reason && <b className={own.why}>{ROW_REASON_WORDS[row.reason]}</b>}{row.detail && <span className={own.detail}>{row.detail}</span>}
            {row.warnings.map(w => <span key={w} className={own.warning}>{w}</span>)}</Td>
        </Tr>)}</TBody>
      </Table>}
    {report && <div className={styles.pager}>
      {report.pages > 1 && <button type="button" className="fx-btn fx-btn-sm" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>Previous</button>}
      <span className={styles.mono}>Page {report.page} of {report.pages} · {count(report.total)} rows</span>
      {report.pages > 1 && <button type="button" className="fx-btn fx-btn-sm" disabled={page >= report.pages} onClick={() => setPage(p => p + 1)}>Next</button>}
    </div>}
  </div>;
}

function Archive({ list, onArchived }: { list: ListDetail; onArchived: (list: ListDetail) => void }) {
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  async function archive() {
    if (!await confirm({ title: `Archive “${list.name}”?`, message: "Nobody can call from it again, and the leads still to call on it are not called. Its report stays.", confirmLabel: "Confirm archive", cancelLabel: "Keep", tone: "danger" })) return;
    setBusy(true);
    try { onArchived((await request<{ list: ListDetail }>(`${API}/${encodeURIComponent(list.id)}/archive`, "POST", {})).list); toast(`“${list.name}” archived`, { tone: "success" }); }
    catch (failure) { toastFailure(`“${list.name}” wasn’t archived`, failure); }
    finally { setBusy(false); }
  }
  return <div className={own.archive}>
    <button type="button" className="fx-btn fx-btn-sm" disabled={busy} onClick={() => void archive()}>Archive this list</button>
  </div>;
}
