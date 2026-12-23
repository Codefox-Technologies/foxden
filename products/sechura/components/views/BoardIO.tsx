"use client";

import { Select } from "@/packages/brand/react/controls";
import { useState, type ReactNode } from "react";
import { Download, Upload } from "lucide-react";
import type { ObjectTypeDef } from "@/lib/core/types";
import type { ViewDefinition } from "@/lib/core/views/types";
import type { ExportJobView } from "@/lib/io/export-jobs";
import type { ImportView } from "@/lib/io/import";
import type { MappingTarget } from "@/lib/io/mapping";
import { holdsValue } from "@/lib/ui/field-kinds";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/packages/brand/react/Popover";
import { errorMessage, isOffline, toast } from "@/packages/brand/react/Toaster";

async function call<T>(url: string, init: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const msg = await res.json().then((j: { error?: { message?: string } }) => j.error?.message).catch(() => undefined);
    throw new Error(msg ?? "That didn't work. Please try again.");
  }
  return res.json() as Promise<T>;
}

/** Polls `get` (1 s apart, up to 30 min) until `done` holds; `each` sees every intermediate result. A dropped connection is waited out: the worker carries on without us. */
async function pollUntil<T>(get: () => Promise<T>, done: (v: T) => boolean, each?: (v: T) => void): Promise<T> {
  const until = Date.now() + 30 * 60_000;
  for (;;) {
    const v = await get().catch((e) => { if (isOffline(e)) return null; throw e; });
    if (v) each?.(v);
    if (v && done(v)) return v;
    if (Date.now() > until) throw new Error("This is taking longer than expected. It carries on in the background; check back later.");
    await new Promise((r) => setTimeout(r, 1000));
  }
}

export function useExport({ boardKey, viewName, definition, searching }: { boardKey: string; viewName: string; definition: ViewDefinition; searching: boolean }) {
  const [busy, setBusy] = useState(false);
  async function run(format: "csv" | "xlsx") {
    setBusy(true);
    try {
      // The worker builds the file; wait for it, then follow its signed link (a download, not a page).
      let job = await call<ExportJobView>(`/api/io/boards/${boardKey}/export`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ format, view: definition, name: viewName }),
      });
      job = await pollUntil(() => call<ExportJobView>(`/api/io/exports/${job.id}`, { method: "GET" }), (j) => j.status === "done" || j.status === "failed");
      if (job.status === "failed" || !job.downloadUrl) throw new Error(job.failure ?? "The export didn't work.");
      Object.assign(document.createElement("a"), { href: job.downloadUrl, download: job.fileName ?? `${boardKey}.${format}` }).click();
      if (searching) toast("Exported the view's filter; the search box isn't applied to exports.", { tone: "info" });
    } catch (e) {
      toast(errorMessage(e), { tone: "danger" });
    } finally {
      setBusy(false);
    }
  }
  return { busy, run };
}

export function ExportMenu({ boardKey, viewName, definition, searching, label, icon }: {
  boardKey: string; viewName: string; definition: ViewDefinition; searching: boolean;
  label?: string; icon?: ReactNode;
}) {
  const { busy, run } = useExport({ boardKey, viewName, definition, searching });
  return (
    <Menu>
      {label ? <MenuTrigger className="fx-btn fx-btn-ghost fx-btn-sm sx-btn-shrink" disabled={busy} aria-label={label} title={label} data-busy={busy || undefined}>{icon}<span className="sx-btn-word">Export</span></MenuTrigger>
        : <MenuTrigger className="sx-icon-btn" disabled={busy} aria-label="Export view" title={busy ? "Exporting…" : "Export view"} data-busy={busy || undefined}><Download size={16} strokeWidth={1.75} aria-hidden /></MenuTrigger>}
      <MenuContent aria-label="Export format">
        <MenuItem onSelect={() => void run("csv")}>CSV</MenuItem>
        <MenuItem onSelect={() => void run("xlsx")}>Excel (XLSX)</MenuItem>
      </MenuContent>
    </Menu>
  );
}

const targetKey = (t: MappingTarget): string => (t === null ? "" : t === "title" ? "title" : `f:${t.field}`);
const targetFrom = (k: string): MappingTarget => (k === "" ? null : k === "title" ? "title" : { field: k.slice(2) });

export function ImportButton({ boardKey, defs, onDone, open: openProp, onOpenChange }: {
  boardKey: string; defs: ObjectTypeDef; onDone: () => void;
  /** No trigger of its own is drawn when it is opened from a menu. */
  open?: boolean; onOpenChange?: (open: boolean) => void;
}) {
  const [own, setOwn] = useState(false);
  const controlled = openProp !== undefined;
  const open = controlled ? openProp : own;
  const setOpen = (o: boolean) => { if (!controlled) setOwn(o); onOpenChange?.(o); };
  const [job, setJob] = useState<ImportView | null>(null);
  const [mapping, setMapping] = useState<MappingTarget[]>([]);
  const [busy, setBusy] = useState(false);
  const fields = defs.fields.filter((f) => !f.archivedAt && holdsValue(f) && f.type !== "file");

  async function step(fn: () => Promise<ImportView>) {
    setBusy(true);
    try {
      const v = await fn();
      setJob(v);
      return v;
    } catch (e) {
      toast(errorMessage(e), { tone: "danger" });
      return null;
    } finally {
      setBusy(false);
    }
  }
  async function upload(file: File) {
    const form = new FormData();
    form.set("file", file);
    const v = await step(() => call<ImportView>(`/api/io/boards/${boardKey}/imports`, { method: "POST", body: form }));
    if (v) setMapping(v.mapping?.columns ?? v.suggestedMapping.columns);
  }
  const dryRun = () => step(() => call<ImportView>(`/api/io/imports/${job!.id}/dry-run`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mapping: { columns: mapping } }),
  }));
  async function start() {
    const v = await step(async () => {
      const started = await call<ImportView>(`/api/io/imports/${job!.id}/start`, { method: "POST" });
      setJob(started);
      return pollUntil(() => call<ImportView>(`/api/io/imports/${started.id}`, { method: "GET" }), (x) => x.status !== "running", setJob);
    });
    if (v?.status === "failed") toast(v.failure ?? "The import stopped.", { tone: "danger" });
    if (v?.status === "done") { toast(`Imported ${v.created.toLocaleString("en-GB")} record${v.created === 1 ? "" : "s"}${v.failed ? `; ${v.failed} failed` : ""}.`, { tone: v.failed ? "info" : "success" }); onDone(); }
  }
  function close() { setOpen(false); setJob(null); setMapping([]); }

  const errors = job?.status === "done" ? job.errors : job?.dryRun?.errors ?? [];
  return (
    <Dialog open={open} onOpenChange={(o) => (o ? setOpen(true) : close())}>
      {!controlled && <button type="button" className="sx-icon-btn" aria-label="Import CSV/XLSX" title="Import CSV/XLSX" onClick={() => setOpen(true)}><Upload size={16} strokeWidth={1.75} aria-hidden /></button>}
      <DialogContent size="lg" closeLabel="Close" dismissible={!busy}>
        <DialogTitle>Import into {defs.name.toLowerCase()} records</DialogTitle>
        {!job ? (
          <>
            <DialogDescription>A CSV or Excel file with a header row, up to 20 MB. You map its columns next; nothing is written until you start.</DialogDescription>
            <label className="sx-dropzone" aria-disabled={busy}>
              <Upload size={24} strokeWidth={1.5} aria-hidden />
              <span className="sx-dropzone-title">{busy ? "Reading…" : "Drop a CSV or Excel file here"}</span>
              <span className="fx-btn fx-btn-primary fx-btn-sm" aria-hidden>Choose a file</span>
              <input type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="sx-dropzone-input" disabled={busy}
                onChange={(e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ""; if (f) void upload(f); }} />
            </label>
          </>
        ) : (
          <>
            <DialogDescription>
              {job.fileName} · {job.rowCount.toLocaleString("en-GB")} row{job.rowCount === 1 ? "" : "s"}
              {job.dryRun && job.status !== "done" && <> · dry run: {job.dryRun.valid} ready, {job.dryRun.invalid} with problems</>}
              {job.status === "done" && <> · {job.created} created, {job.failed} failed</>}
            </DialogDescription>
            {job.status !== "done" && (
              <dl className="wl-kv" aria-label="Column mapping">
                {job.headers.map((h, i) => (
                  <div key={i} style={{ display: "contents" }}>
                    <dt><label htmlFor={`wl-map-${i}`}>{h || `Column ${i + 1}`}</label></dt>
                    <dd>
                      <Select id={`wl-map-${i}`} className="fx-input-sm" value={targetKey(mapping[i] ?? null)} disabled={busy}
                        onChange={(e) => { const next = [...mapping]; next[i] = targetFrom(e.target.value); setMapping(next); if (job.dryRun) setJob({ ...job, dryRun: null }); }}>
                        <option value="">Skip</option>
                        <option value="title">Title</option>
                        {fields.map((f) => <option key={f.id} value={`f:${f.key}`}>{f.name}</option>)}
                      </Select>
                    </dd>
                  </div>
                ))}
              </dl>
            )}
            {errors.length > 0 && job.status !== "done" && (
              <p className="wl-muted">Rows with problems are left out. To bring them in too, correct the file, or set that column to Skip.</p>
            )}
            {errors.length > 0 && (
              <ul className="wl-refs" aria-label="Problems">
                {errors.slice(0, 20).map((e, i) => <li key={i} className="wl-muted">Row {e.row}{e.column ? `, ${e.column}` : ""}: {e.message}</li>)}
                {errors.length > 20 && <li className="wl-muted">…and {errors.length - 20} more.</li>}
              </ul>
            )}
          </>
        )}
        <DialogFooter>
          <button type="button" className="fx-btn fx-btn-ghost" onClick={close} disabled={busy}>{job?.status === "done" ? "Close" : "Cancel"}</button>
          {job && job.status !== "done" && (!job.dryRun
            ? <button type="button" className="fx-btn fx-btn-primary" disabled={busy} onClick={() => void dryRun()}>{busy ? "Checking…" : "Check rows"}</button>
            : <button type="button" className="fx-btn fx-btn-primary" disabled={busy || job.dryRun.valid === 0} onClick={() => void start()}>
                {busy ? "Importing…" : `Import ${job.dryRun.valid.toLocaleString("en-GB")} row${job.dryRun.valid === 1 ? "" : "s"}`}
              </button>)}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
