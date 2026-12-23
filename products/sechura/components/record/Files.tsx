"use client";

import { useRef, useState } from "react";
import { Plus, UploadCloud } from "lucide-react";
import type { FieldDef, Id } from "@/lib/core/types";
import type { CardExtras } from "@/lib/ui/card-extras";
import { MAX_FILE_BYTES } from "@/lib/core/files/kinds";
import { formatBytes, formatDateTime, formatRelativeTime } from "@codefox/shared/format/index.ts";
import { toast } from "@/packages/brand/react/Toaster";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { useFileDrop } from "@/components/dnd/files";
import { FileThumb } from "@/components/files/FileThumb";
import { FileLightbox, type LightboxItem } from "@/components/files/Lightbox";
import { NESTED } from "./nested";

/**
 * The record's files route decides who may attach and who may read. Dropping a file whose name is already in
 * that place asks whether it is a new version or a second file.
 */
type FileRow = CardExtras["files"][number];

type Home = { field: FieldDef | null };

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** `replaces` makes a file a new version of the file with that id. */
export async function attachFiles(recordId: Id, files: readonly File[], opts: { field?: string; replaces?: ReadonlyMap<File, Id> } = {}): Promise<Array<{ id: Id; name: string; contentType: string; version?: number }>> {
  const out: Array<{ id: Id; name: string; contentType: string; version?: number }> = [];
  // Named each time: with several files at once, "that file type isn't allowed" didn't say which.
  const refused = (file: File, why?: string) => toast(`${file.name} wasn't attached.`, { tone: "danger", description: why });
  for (const file of files) {
    // Asked here first, so nobody waits for an upload the server will refuse.
    if (file.size > MAX_FILE_BYTES) { refused(file, "Files can be up to 25 MB."); continue; }
    const form = new FormData();
    form.set("file", file);
    if (opts.field) form.set("field", opts.field);
    const replaces = opts.replaces?.get(file);
    if (replaces) form.set("replaces", replaces);
    const res = await fetch(`/api/records/${recordId}/files`, { method: "POST", body: form }).catch(() => null);
    if (!res?.ok) {
      const msg = await res?.json().then((j: { error?: { message?: string } }) => j.error?.message).catch(() => undefined);
      refused(file, msg);
      continue;
    }
    const made = await res.json().catch(() => null) as { id?: Id; name?: string; version?: number } | null;
    out.push({ id: made?.id ?? ("" as Id), name: made?.name ?? file.name, contentType: file.type, version: made?.version });
  }
  return out;
}

export function Files({ recordId, files, archived, onAttached, fields = [], canEdit = false }: {
  recordId: Id; files: CardExtras["files"]; archived: boolean; onAttached: () => void;
  /** The record's files fields the reader can see (read-only ones marked). */
  fields?: readonly FieldDef[];
  /** Whether the reader may change the record's fields (the server decides again). */
  canEdit?: boolean;
}) {
  const [busy, setBusy] = useState(0);
  const [open, setOpen] = useState<Id | null>(null);
  const [asking, setAsking] = useState<{ names: string[]; answer: (a: "version" | "both" | null) => void } | null>(null);

  const fileFields = fields.filter((f) => f.type === "file" && !f.archivedAt);
  const fieldOf = (row: FileRow) => fileFields.find((f) => f.id === row.fieldId) ?? null;
  /** The files an upload to `home` may replace: the current ones there (a field's, only those it still holds). */
  const currentIn = (home: Home) => home.field
    ? files.filter((x) => x.fieldId === home.field!.id && x.held)
    : files.filter((x) => !x.fieldId && !x.commentId);
  const mayAdd = (home: Home) => !archived && (home.field ? canEdit && !home.field.readOnly : true);

  async function upload(list: File[], home: Home) {
    if (!list.length) return;
    const here = currentIn(home);
    const matches = new Map<File, Id>();
    for (const f of list) { const m = here.find((x) => sameName(x.name, f.name)); if (m) matches.set(f, m.id); }
    let replaces: Map<File, Id> | undefined;
    if (matches.size) {
      const answer = await new Promise<"version" | "both" | null>((resolve) => setAsking({ names: [...matches.keys()].map((f) => f.name), answer: resolve }));
      setAsking(null);
      if (!answer) return;
      if (answer === "version") replaces = matches;
    }
    setBusy((n) => n + list.length);
    const made = await attachFiles(recordId, list, { field: home.field?.key, replaces });
    setBusy((n) => n - list.length);
    if (made.length) {
      const versions = made.filter((m) => (m.version ?? 1) > 1);
      toast(made.length === 1
        ? versions.length ? `${made[0]!.name} is now version ${versions[0]!.version}.` : `${made[0]!.name} attached${home.field ? ` to ${home.field.name}` : ""}.`
        : versions.length ? `${made.length} files uploaded, ${versions.length} as ${versions.length === 1 ? "a new version" : "new versions"}.` : `${made.length} files attached.`, { tone: "success" });
      onAttached();
    }
  }
  // The zone wakes as soon as files are dragged over the page.
  const zone = useFileDrop(!archived, (list) => void upload(list, { field: null }));

  const groups: Array<{ key: string; label: string; home: Home | null; rows: FileRow[] }> = [
    ...fileFields.map((f) => ({ key: f.key, label: f.name, home: { field: f } as Home, rows: files.filter((x) => x.fieldId === f.id) })),
    { key: "card", label: "On the card", home: { field: null }, rows: files.filter((x) => !x.fieldId && !x.commentId) },
    { key: "updates", label: "In updates", home: null, rows: files.filter((x) => !!x.commentId) },
  ];
  const headed = fileFields.length > 0 || groups[groups.length - 1]!.rows.length > 0;
  const shown = groups.filter((g) => g.rows.length || (headed && g.home?.field && mayAdd(g.home)));
  const ordered = shown.flatMap((g) => g.rows);
  const placeOf = (row: FileRow) => (row.commentId ? "In an update" : fieldOf(row)?.name ?? "On the card");
  const items: LightboxItem[] = ordered.map((row) => ({
    id: row.id, lineageId: row.lineageId, name: row.name, contentType: row.contentType, sizeBytes: row.sizeBytes, createdAt: row.createdAt,
    uploadedByName: row.uploadedByName, version: row.version, versionCount: row.versionCount, place: headed ? placeOf(row) : undefined,
    versioned: !row.commentId,
    changeable: !row.commentId && mayAdd({ field: fieldOf(row) }) && (!row.fieldId || row.held),
  }));

  return (
    <div className="sx-files">
      {!archived && (
        <label ref={zone.ref} className="sx-drop" data-ready={zone.ready || undefined} data-over={zone.over || undefined} data-busy={busy > 0 || undefined}>
          <UploadCloud size={24} strokeWidth={1.75} aria-hidden />
          <span className="sx-drop-text">
            <strong>{busy ? `Attaching ${busy === 1 ? "a file" : `${busy} files`}…` : zone.over ? "Let go to attach" : "Drop files here"}</strong>
            <span>{zone.ready && !zone.over ? "Bring them here" : headed ? "or click to choose: they go on the card" : "or click to choose"}</span>
          </span>
          <input type="file" multiple className="fx-sr-only" disabled={busy > 0} aria-label="Attach files"
            onChange={(e) => { const list = [...(e.currentTarget.files ?? [])]; e.currentTarget.value = ""; void upload(list, { field: null }); }} />
        </label>
      )}
      {shown.map((g) => (
        <section key={g.key} className="sx-file-group" aria-label={headed ? g.label : undefined}>
          {headed && (
            <div className="sx-file-group-head">
              <h4>{g.label}<span className="sx-file-count">{g.rows.length}</span></h4>
              {g.home?.field && mayAdd(g.home) && <AddTo field={g.home.field} disabled={busy > 0} onPick={(list) => void upload(list, g.home!)} />}
            </div>
          )}
          {g.rows.length > 0 ? (
            <ul className="sx-file-grid" aria-label={headed ? `${g.label} files` : "Attached files"}>
              {g.rows.map((f) => (
                <li key={f.id} className="sx-file">
                  <button type="button" className="sx-file-thumb" aria-label={`Preview ${f.name}`} onClick={() => setOpen(f.lineageId)}>
                    <FileThumb file={f} />
                    {f.versionCount > 1 && <span className="sx-file-version" aria-label={`version ${f.version}`}>v{f.version}</span>}
                  </button>
                  <a className="sx-file-name" href={`/api/files/${f.id}`} download={f.name} title={f.name}>{f.name}</a>
                  <span className="sx-file-meta" title={formatDateTime(f.createdAt)}>{formatBytes(f.sizeBytes)} · {formatRelativeTime(f.createdAt, { dateAfterDays: 7 })}</span>
                </li>
              ))}
            </ul>
          ) : <p className="wl-muted sx-rec-none">Nothing in {g.label} yet.</p>}
        </section>
      ))}
      {!files.length && archived && <p className="wl-muted sx-rec-none">No files.</p>}
      {open && (
        <FileLightbox items={items} start={open} onClose={() => setOpen(null)} onChanged={onAttached}
          uploadVersion={async (item, file) => {
            const row = files.find((x) => x.lineageId === item.lineageId);
            if (!row) return false;
            const made = await attachFiles(recordId, [file], { field: fieldOf(row)?.key, replaces: new Map([[file, row.id]]) });
            if (made[0]) toast(`${made[0].name} is now version ${made[0].version ?? 2}.`, { tone: "success" });
            return made.length > 0;
          }} />
      )}
      {asking && (
        <Dialog open onClose={() => asking.answer(null)}>
          <DialogContent {...NESTED} size="sm" role="alertdialog">
            <DialogTitle>{asking.names.length === 1 ? `${asking.names[0]} is already here` : `${asking.names.length} of these files are already here`}</DialogTitle>
            <DialogDescription>
              {asking.names.length === 1 ? "Upload it as a new version of that file, or keep both as separate files?" : `${asking.names.join(", ")}. Upload them as new versions of those files, or keep both?`}
              {" "}Earlier versions are kept, and can be restored.
            </DialogDescription>
            <DialogFooter>
              <button type="button" className="fx-btn fx-btn-ghost" onClick={() => asking.answer(null)}>Cancel</button>
              <button type="button" className="fx-btn" onClick={() => asking.answer("both")}>Keep both</button>
              <button type="button" className="fx-btn fx-btn-primary" data-autofocus onClick={() => asking.answer("version")}>Upload as new version{asking.names.length === 1 ? "" : "s"}</button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

function AddTo({ field, disabled, onPick }: { field: FieldDef; disabled: boolean; onPick: (list: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className="fx-btn fx-btn-xs" disabled={disabled} onClick={() => input.current?.click()} aria-label={`Add files to ${field.name}`}>
        <Plus size={14} strokeWidth={1.75} aria-hidden />Add
      </button>
      <input ref={input} type="file" multiple hidden tabIndex={-1} aria-label={`Choose files for ${field.name}`}
        onChange={(e) => { const list = [...(e.currentTarget.files ?? [])]; e.currentTarget.value = ""; onPick(list); }} />
    </>
  );
}
