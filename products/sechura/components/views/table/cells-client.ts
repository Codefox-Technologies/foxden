"use client";

import { attempt } from "@/lib/ui/attempt";
import type { ObjectTypeDef } from "@/lib/core/types";
import type { Confirm } from "@/packages/brand/react/Dialog";
import { toast } from "@/packages/brand/react/Toaster";
import { UNDO_REQUEST, UNDO_TOAST } from "@/lib/ui/undo-keys";
import { whileSaving } from "@/lib/ui/in-flight";
import { duplicateGroupAction, pasteAction } from "@/app/(work)/table-actions";
import type { useConfigure } from "../configure/useConfigure";
import type { CellsRequest } from "./TableView";

/** Loaded on first use, so the table's first paint carries none of it. */
export interface CellsContext {
  board: string; params: Record<string, string>; grouped: boolean; defs: ObjectTypeDef;
  confirm: Confirm; configure: ReturnType<typeof useConfigure>["change"]; refresh: () => void;
  setFailedCells: (cells: ReadonlySet<string>) => void;
}

const n = (x: number) => x.toLocaleString("en-GB");

export async function writeCells(c: CellsContext, req: CellsRequest, confirmed = false): Promise<void> {
  if (req.dropped) toast(`${n(req.dropped)} pasted row${req.dropped === 1 ? "" : "s"} left out: load the rest of the ${c.grouped ? "group" : "board"} first.`, { tone: "info" });
  if (!req.grid.length) return;
  // A reload while it is out asks first (lib/ui/in-flight.ts).
  const res = await whileSaving(attempt(pasteAction({ board: c.board, params: c.params, recordIds: req.recordIds, columns: req.columns, grid: req.grid, ...(req.group ? { group: req.group } : {}), confirmed })));
  if (!res.ok || !res.data) return void toast(res.error ?? "That didn't paste.", { tone: "danger" });
  const d = res.data;
  if (d.status === "confirm") {
    if (await c.confirm({ title: `Add ${n(d.creates)} new ${c.defs.name.toLowerCase()}s?`, message: "The pasted rows run past the end, so each extra row becomes a new record.", confirmLabel: "Paste" })) await writeCells(c, req, true);
    return;
  }
  // Cells that weren't pasted stay outlined (and the first reason is in the toast) until the next paste.
  c.setFailedCells(new Set(d.failed.flatMap((f) => { const id = req.recordIds[f.row]; return id ? [`${id}:${req.columns[f.col]}`] : []; })));
  const verb = req.kind === "paste" ? "Pasted into" : req.kind === "fill" ? "Filled" : req.kind === "cut" ? "Cut from" : "Cleared";
  const parts = [d.changed ? `${verb} ${n(d.changed)} record${d.changed === 1 ? "" : "s"}` : "", d.created.length ? `added ${n(d.created.length)}` : ""].filter(Boolean);
  toast(`${parts.join(", ") || "Nothing changed"}${d.failed.length ? `; ${n(d.failed.length)} cell${d.failed.length === 1 ? "" : "s"} not pasted` : ""}.`, {
    tone: d.failed.length ? "info" : "success", id: UNDO_TOAST, description: d.failed[0] ? d.failed[0].message : undefined,
    action: d.changed || d.created.length ? { label: "Undo", onClick: () => window.dispatchEvent(new Event(UNDO_REQUEST)) } : undefined,
  });
  // A select's missing labels are never added by a paste; the person can add them through the change-set path.
  for (const m of d.missingOptions) {
    const f = c.defs.fields.find((x) => x.key === m.field);
    if (!f) continue;
    toast(`${m.labels.length} ${f.name} option${m.labels.length === 1 ? " doesn't" : "s don't"} exist: ${m.labels.slice(0, 3).join(", ")}${m.labels.length > 3 ? "…" : ""}.`, {
      id: `missing-${f.key}`, tone: "info", action: { label: `Add the ${m.labels.length} missing`, onClick: () => void c.configure([{
        op: "update_field", objectType: c.defs.key, key: f.key,
        set: { choices: [...(f.options.choices ?? []).map((x) => ({ id: x.id, label: x.label, colour: x.colour ?? "grey", ...(x.archived ? { archived: true } : {}) })), ...m.labels.map((label) => ({ label }))] },
      }], { summary: `Added ${m.labels.length} ${f.name} option${m.labels.length === 1 ? "" : "s"}` }) },
    });
  }
  if (d.changed || d.created.length) c.refresh();
}

export async function duplicateGroup(c: CellsContext, key: unknown, confirmed = false): Promise<void> {
  const res = await attempt(duplicateGroupAction({ board: c.board, params: c.params, key, confirmed }));
  if (!res.ok || !res.data) return void toast(res.error ?? "The group wasn't duplicated.", { tone: "danger" });
  const d = res.data;
  if (d.status === "proposed") return void toast(`Sent for approval: the new group needs ${d.needs}. Nothing was copied yet.`, { tone: "info" });
  // Asked before the new group is added, so a cancel leaves nothing behind.
  if (d.status === "confirm") {
    if (await c.confirm({ title: `Duplicate this group with its ${n(d.count)} records?`, message: "A group this big copies in the background.", confirmLabel: "Copy" })) await duplicateGroup(c, key, true);
    return;
  }
  if (d.bulk.status === "confirm") return; // not reached: the server asks first
  toast(d.bulk.status === "queued" ? `"${d.label}" added; its ${n(d.bulk.count)} records are being copied.` : `"${d.label}" added with ${n(d.bulk.summary.changed)} records.`, { tone: "success" });
  c.refresh();
}
