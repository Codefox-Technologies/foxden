"use client";

import { attempt } from "@/lib/ui/attempt";
import { useState } from "react";
import { ArrowLeft, ArrowRight, Copy, Globe, Link2, Lock, LockOpen, Pencil, Settings2, Share2, Trash2, UserRound } from "lucide-react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { sentForApproval, useMaybeConfigure, verb } from "./configure/useConfigure";
import { sharedKeyFor } from "@/lib/ui/view-keys";
import type { BoardView, ViewDefinition } from "@/lib/core/views/types";
import { copyText } from "@/packages/brand/react/copy";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { RowActions, type RowAction } from "@/packages/brand/react/RowActions";
import { toast } from "@/packages/brand/react/Toaster";
import { deletePersonalViewAction, lockViewAction, publishPersonalViewAction, savePersonalViewAction, saveViewAction } from "@/app/(work)/actions";

const ShareDialog = dynamic(() => import("./ShareDialog").then((m) => m.ShareDialog), { ssr: false });

/**
 * A shared view is renamed, duplicated and deleted through the board's configure path: owner or admin at once,
 * anyone else proposes.
 */
type Props = {
  boardKey: string;
  view: BoardView;
  /** The screen's definition (the URL state over the saved view). */
  definition: ViewDefinition;
  canKeepPersonal: boolean;
  canLockViews: boolean;
  onGo: (key: string | null) => void;
  /** The board's shared view keys (a duplicate's key must be free; the last one can't be deleted). */
  sharedKeys?: readonly string[];
  /** Starts the tab's own rename box; absent when this person can't rename the view. */
  onRename?: () => void;
  onSaveAsMine: () => void;
  onSettings?: () => void;
  /** Absent ends: the tab is first or last. */
  onMove?: { left?: () => void; right?: () => void };
};

export function ViewMenu({ boardKey, view, definition, canKeepPersonal, canLockViews, onGo, sharedKeys = [], onRename, onSaveAsMine, onSettings, onMove }: Props) {
  const cfg = useMaybeConfigure();
  const router = useRouter();
  const shared = !view.personal && !!view.id && !!cfg?.canPropose;
  const [sharing, setSharing] = useState(false);

  async function copyLink() {
    const url = `${location.origin}/b/${boardKey}?view=${view.key}`;
    const ok = await copyText(url);
    toast(ok
      ? view.personal ? "Link copied. It opens this view only for you." : "Link copied. It opens only for people who can already see this board."
      : "Couldn't copy the link.", { tone: ok ? "success" : "danger" });
  }

  const actions: RowAction[] = [
    // No ellipsis: the name edits in place on the tab, not in a dialog.
    { label: view.personal || !cfg ? "Rename" : verb(cfg.instant.board, "Rename view"), icon: <Pencil size={16} />, run: () => onRename?.(), hidden: !onRename },
    { label: "View settings…", icon: <Settings2 size={16} />, run: () => onSettings?.(), hidden: !onSettings },
    { label: "Move left", icon: <ArrowLeft size={16} />, run: () => onMove?.left?.(), hidden: !onMove?.left },
    { label: "Move right", icon: <ArrowRight size={16} />, run: () => onMove?.right?.(), hidden: !onMove?.right },
    { label: "Save as my view…", icon: <UserRound size={16} />, run: () => onSaveAsMine(), hidden: !canKeepPersonal },
    { label: "Copy link", icon: <Link2 size={16} />, run: () => copyLink() },
    {
      label: cfg ? verb(cfg.instant.board, "Duplicate view") : "Duplicate view", icon: <Copy size={16} />, hidden: !shared,
      run: async () => {
        const key = sharedKeyFor(`${view.name} copy`, new Set(sharedKeys));
        const out = await cfg!.change([{ op: "create_view", board: boardKey, key, name: `${view.name} copy`, kind: view.kind, definition }], { summary: `Duplicated view ${view.name}` });
        if (out.status === "applied") onGo(key);
      },
    },
    {
      label: view.locked ? "Unlock view" : "Lock view", icon: view.locked ? <LockOpen size={16} /> : <Lock size={16} />,
      hidden: view.personal || !view.id || !canLockViews,
      run: async () => {
        const res = await attempt(lockViewAction({ board: boardKey, key: view.key, locked: !view.locked }));
        if (res.ok) { toast(view.locked ? `"${view.name}" is unlocked.` : `"${view.name}" is locked: only the board's owner and managers can change it.`, { tone: "success" }); onGo(view.key); }
        return res;
      },
    },
    // A shared table or kanban view's public link; the board's owner or an admin (the dialog says which).
    {
      label: "Share publicly…", icon: <Globe size={16} />,
      hidden: view.personal || !canLockViews || (view.kind !== "table" && view.kind !== "kanban"),
      run: async () => {
        // A new board's own tabs aren't stored until something is saved on them, and a link shares a stored view.
        if (!view.id) {
          const res = await attempt(saveViewAction({ board: boardKey, key: view.key, name: view.name, kind: view.kind, definition: view.definition }));
          if (!res.ok) return res;
          if (!res.data) return void toast(sentForApproval(res.details?.needs), { tone: "success" });
          router.refresh();
        }
        setSharing(true);
      },
    },
    {
      label: "Share with the board", icon: <Share2 size={16} />, hidden: !view.personal,
      run: async () => {
        const res = await attempt(publishPersonalViewAction({ board: boardKey, key: view.key }));
        if (res.ok && res.data) { toast(`"${res.data.name}" is now a shared view.`, { tone: "success" }); onGo(res.data.key); }
        else if (res.ok && res.details?.proposalId) toast(sentForApproval(res.details.needs, " Your view stays until then."), { tone: "success" });
        return res;
      },
    },
    {
      label: cfg ? verb(cfg.instant.board, "Delete view") : "Delete view", icon: <Trash2 size={16} />, tone: "danger", hidden: !shared || sharedKeys.length < 2,
      confirm: { title: `Delete "${view.name}"?`, message: "It goes for everyone on this board. Undo or the board's history brings it back.", confirmLabel: "Delete" },
      run: async () => {
        const out = await cfg!.change([{ op: "archive_view", board: boardKey, key: view.key }], { summary: `Deleted view ${view.name}` });
        if (out.status === "applied") onGo(null);
      },
    },
    {
      label: "Delete view", icon: <Trash2 size={16} />, tone: "danger", hidden: !view.personal,
      confirm: { title: `Delete "${view.name}"?`, message: "It's your personal view; nobody else has it.", confirmLabel: "Delete" },
      run: async () => {
        const res = await attempt(deletePersonalViewAction({ board: boardKey, key: view.key }));
        if (res.ok) { toast(`Deleted "${view.name}".`); onGo(null); }
        return res;
      },
    },
  ];

  return (
    <>
      <RowActions label={`Actions for the view ${view.name}`} actions={actions} size="xs" className="sx-vtab-menu" />
      {sharing && <ShareDialog boardKey={boardKey} viewKey={view.key} viewName={view.name} open={sharing} onOpenChange={setSharing} />}
    </>
  );
}

export function SaveAsMineDialog({ boardKey, view, definition, open, onOpenChange, onGo }: {
  boardKey: string; view: BoardView; definition: ViewDefinition; open: boolean; onOpenChange: (open: boolean) => void; onGo: (key: string | null) => void;
}) {
  const [name, setName] = useState(view.personal ? `${view.name} copy` : `My ${view.name.toLowerCase()}`);
  const [busy, setBusy] = useState(false);
  async function submit() {
    const n = name.trim();
    if (!n) return;
    setBusy(true);
    const res = await attempt(savePersonalViewAction({ board: boardKey, name: n, kind: view.kind, definition }));
    setBusy(false);
    if (!res.ok || !res.data) return void toast(res.error ?? "The view wasn't saved.", { tone: "danger" });
    onOpenChange(false);
    toast(`Saved "${res.data.name}" as your view. Only you can see it.`, { tone: "success" });
    onGo(res.data.key);
  }
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !busy) onOpenChange(false); }}>
      <DialogContent size="sm" closeLabel="Close" dismissible={!busy}>
        <DialogTitle>Save as your view</DialogTitle>
        <DialogDescription>A personal view: only you see it, and it needs nobody&apos;s approval. Share it with the board later from its menu.</DialogDescription>
        <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <label className="fx-label" htmlFor="wl-view-name">Name</label>
          <input id="wl-view-name" className="fx-input" value={name} maxLength={200} autoFocus onChange={(e) => setName(e.target.value)} />
          <DialogFooter>
            <button type="button" className="fx-btn fx-btn-ghost" disabled={busy} onClick={() => onOpenChange(false)}>Cancel</button>
            <button type="submit" className="fx-btn fx-btn-primary" disabled={busy || !name.trim()}>{busy ? "Saving…" : "Save"}</button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
