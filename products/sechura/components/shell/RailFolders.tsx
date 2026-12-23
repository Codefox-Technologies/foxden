"use client";

import { Alert } from "@/packages/brand/react/Notice";
import { useState } from "react";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { ICON_SM } from "@/components/ui/icons";
import type { Folder } from "@/lib/core/workspace/folders";
import { useWorkspaceChange } from "./workspace-change";

export function folderKey(name: string, taken: ReadonlySet<string>): string {
  const base = (name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "folder").replace(/^(\d)/, "f_$1").slice(0, 40);
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base}_${n}`;
  return key;
}

/** Removing a folder archives it: its boards stand under Boards until it is restored. */
export function FoldersDialog({ folders: all, onClose }: { folders: readonly Folder[]; onClose: () => void }) {
  const submit = useWorkspaceChange();
  // A proposal leaves the list unchanged, so it is said here too.
  const [notice, setNotice] = useState("");
  const change = async (operations: Array<Record<string, unknown>>, summary: string) => {
    setNotice("");
    const result = await submit(operations, summary);
    if (result.status === "proposed") setNotice("Sent for approval. The folder list will change once approved.");
    if (result.status === "error") setNotice(result.error ?? "That change didn’t save. Try again.");
    return result;
  };
  const [name, setName] = useState("");
  // An archived folder keeps its key (it can be restored), so a new one never takes it.
  const taken = new Set(all.map((f) => f.key));
  const folders = all.filter((f) => !f.archived);
  const add = async () => {
    const n = name.trim();
    if (!n) return;
    const r = await change([{ op: "create_folder", key: folderKey(n, taken), name: n }], `Added the folder ${n}`);
    if (r.status !== "error") setName("");
  };
  const move = (i: number, by: -1 | 1) => {
    const order = [...folders];
    const [f] = order.splice(i, 1);
    order.splice(i + by, 0, f!);
    void change(order.map((x, p) => ({ op: "update_folder", key: x.key, set: { position: p + 1 } })), `Moved the folder ${f!.name} ${by < 0 ? "up" : "down"}`);
  };
  return (
    <Dialog open onClose={onClose}>
      <DialogContent closeLabel="Close" className="sx-folders-dialog">
        <DialogTitle>Folders</DialogTitle>
        <DialogDescription>Folders group boards in the sidebar for everyone. To move a board, choose Move to folder in its menu.</DialogDescription>
        {folders.length > 0 && (
          <ul className="sx-rows sx-folder-list" aria-label="Folders">
            {folders.map((f, i) => (
              <li key={f.key} className="sx-row sx-folder-row">
                <input className="fx-input fx-input-sm" aria-label={`Name of the folder ${f.name}`} defaultValue={f.name} maxLength={200} key={f.name}
                  onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                  onBlur={async (e) => {
                    const input = e.currentTarget;
                    const n = input.value.trim();
                    if (!n || n === f.name) { input.value = f.name; return; }
                    const result = await change([{ op: "update_folder", key: f.key, set: { name: n } }], `Renamed the folder ${f.name} to ${n}`);
                    if (result.status !== "applied" && input.value.trim() === n) input.value = f.name;
                  }} />
                <span className="sx-row-side">
                  <button type="button" className="sx-icon-btn" aria-label={`Move ${f.name} up`} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp {...ICON_SM} aria-hidden /></button>
                  <button type="button" className="sx-icon-btn" aria-label={`Move ${f.name} down`} disabled={i === folders.length - 1} onClick={() => move(i, 1)}><ArrowDown {...ICON_SM} aria-hidden /></button>
                  <button type="button" className="sx-icon-btn" aria-label={`Remove the folder ${f.name}`}
                    onClick={() => void change([{ op: "archive_folder", key: f.key }], `Removed the folder ${f.name}`)}><Trash2 {...ICON_SM} aria-hidden /></button>
                </span>
              </li>
            ))}
          </ul>
        )}
        {all.some((f) => f.archived) && (
          <details className="wl-deps">
            <summary>Archived folders</summary>
            <ul className="sx-rows" aria-label="Archived folders">
              {all.filter((f) => f.archived).map((f) => (
                <li className="sx-row" key={f.key}>{f.name}
                  <button type="button" className="fx-btn fx-btn-sm" aria-label={`Restore ${f.name}`}
                    onClick={() => void change([{ op: "restore_folder", key: f.key }], `Restored the folder ${f.name}`)}>Restore</button>
                </li>
              ))}
            </ul>
          </details>
        )}
        <p className="sx-panel-note">To reorder boards in a folder, focus a board in the sidebar and press Alt + Shift + ↑ or ↓. On touchscreens, hold a board and drag it.</p>
        <form id="sx-new-folder" className="sx-folder-new" onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <label className="sx-field-label" htmlFor="sx-folder-name">New folder</label>
          <input id="sx-folder-name" className="fx-input" value={name} maxLength={200} autoFocus placeholder="Operations" onChange={(e) => setName(e.target.value)} />
        </form>
        {notice && <Alert tone="info" size="sm">{notice}</Alert>}
        <DialogFooter>
          <button type="button" className="fx-btn fx-btn-ghost" onClick={onClose}>Done</button>
          <button type="submit" form="sx-new-folder" className="fx-btn fx-btn-primary" disabled={!name.trim()}>Add folder</button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function MoveToFolderDialog({ board, folders, onClose }: {
  board: { key: string; name: string; folderId: string | null };
  folders: readonly Folder[];
  onClose: () => void;
}) {
  const change = useWorkspaceChange();
  const current = folders.find((f) => f.id === board.folderId)?.key ?? "";
  const [pick, setPick] = useState(current);
  const save = async () => {
    if (pick === current) return onClose();
    const name = folders.find((f) => f.key === pick)?.name;
    const r = await change([{ op: "update_board", key: board.key, set: { folder: pick || null } }], pick ? `Moved ${board.name} into ${name}` : `Took ${board.name} out of its folder`);
    if (r.status !== "error") onClose();
  };
  return (
    <Dialog open onClose={onClose}>
      <DialogContent closeLabel="Close">
        <DialogTitle>Move to folder</DialogTitle>
        <DialogDescription>Choose where {board.name} appears in the sidebar for everyone.</DialogDescription>
        <form id="sx-move-folder" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <fieldset className="sx-dup-what">
            <legend className="sx-field-label">Folder</legend>
            <label><input type="radio" name="sx-folder" checked={pick === ""} onChange={() => setPick("")} /> No folder (under Boards)</label>
            {folders.map((f) => <label key={f.key}><input type="radio" name="sx-folder" checked={pick === f.key} onChange={() => setPick(f.key)} /> {f.name}</label>)}
          </fieldset>
        </form>
        <DialogFooter>
          <button type="button" className="fx-btn fx-btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" form="sx-move-folder" className="fx-btn fx-btn-primary">Move</button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
