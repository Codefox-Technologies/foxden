"use client";

import { attempt } from "@/lib/ui/attempt";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { BoardRow } from "@/lib/core/types";
import { duplicateBoardAction } from "@/app/(work)/table-actions";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle, useConfirm } from "@/packages/brand/react/Dialog";
import { toast } from "@/packages/brand/react/Toaster";

/**
 * The structure is one change set; items are copied only once it is applied, as a batch: in the background
 * past 100, after a confirm past 500.
 */
export function DuplicateBoard({ board, onClose }: { board: BoardRow; onClose: () => void }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [name, setName] = useState(`${board.name} (copy)`);
  const [withItems, setWithItems] = useState(false);
  const [busy, setBusy] = useState(false);
  async function go(confirmed = false): Promise<void> {
    setBusy(true);
    const res = await attempt(duplicateBoardAction({ board: board.key, name, withItems, confirmed }));
    setBusy(false);
    if (!res.ok || !res.data) return void toast(res.error ?? "The board wasn't duplicated.", { tone: "danger" });
    const d = res.data;
    if (d.status === "confirm") {
      if (await confirm({ title: `Copy ${d.count.toLocaleString("en-GB")} records too?`, message: "A board this big copies its records in the background.", confirmLabel: "Duplicate" })) await go(true);
      return;
    }
    onClose();
    if (d.status === "proposed") return void toast(`Sent for approval: a new board needs ${d.needs}.`, { tone: "info" });
    const items = d.items?.status === "queued" ? ` Its ${d.items.count.toLocaleString("en-GB")} records are being copied.` : d.items?.status === "done" ? ` ${d.items.summary.changed.toLocaleString("en-GB")} records copied.` : "";
    toast(`"${name}" is ready.${items}`, { tone: "success" });
    router.push(`/b/${d.key}`);
  }
  return (
    <Dialog open onClose={onClose}>
      <DialogContent closeLabel="Close">
        <DialogTitle>Duplicate board</DialogTitle>
        <DialogDescription>A new board for the same kind of record, with this board&apos;s shared views. Automations, members and history aren&apos;t copied.</DialogDescription>
        <form id="sx-dup-board" className="sx-dup-board" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void go(); }}>
          <label className="sx-field-label" htmlFor="sx-dup-name">Name</label>
          <input id="sx-dup-name" className="fx-input" value={name} maxLength={200} autoFocus onChange={(e) => setName(e.target.value)} />
          <fieldset className="sx-dup-what">
            <legend className="sx-field-label">What to copy</legend>
            <label><input type="radio" name="sx-dup-what" checked={!withItems} onChange={() => setWithItems(false)} /> Structure only</label>
            <label><input type="radio" name="sx-dup-what" checked={withItems} onChange={() => setWithItems(true)} /> Structure and records</label>
          </fieldset>
        </form>
        <DialogFooter>
          <button type="button" className="fx-btn fx-btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" form="sx-dup-board" className="fx-btn fx-btn-primary" disabled={busy || !name.trim()}>{busy ? "Duplicating…" : "Duplicate"}</button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
