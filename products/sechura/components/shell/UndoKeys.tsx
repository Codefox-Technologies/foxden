"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { ConflictChoice, UndoDirection } from "@/lib/core/undo/undo";
import type { UiState } from "@/lib/ui/run";
import type { ConflictView, UndoResult } from "@/lib/ui/undo";
import { modalBlocksUndo, RECORDS_CHANGED, UNDO_REQUEST, UNDO_TOAST, undoChord, type RecordsChangedDetail, type UndoRequestDetail } from "@/lib/ui/undo-keys";
import { toast } from "@/packages/brand/react/Toaster";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";

export interface UndoApi {
  undo: (input: { direction: UndoDirection; choices?: Record<string, ConflictChoice>; entryId?: number }) => Promise<UiState<UndoResult>>;
  skip: (direction: UndoDirection) => Promise<UiState<boolean>>;
}

/** `entryId` when the conflict came from undoing one entry (a board's activity panel). */
type Conflicted = Extract<UndoResult, { status: "conflict" }> & { fromEntry?: number };

/**
 * When someone else has changed a field since, nothing is written until the person picks, field by field,
 * whose value to keep. `entryId` undoes one entry; that undo is then the person's newest action, so the
 * toast's Redo is the next undo of the stack.
 */
export function UndoKeys({ api }: { api: UndoApi }) {
  const router = useRouter();
  const busy = useRef(false);
  const [conflict, setConflict] = useState<Conflicted | null>(null);
  const [choices, setChoices] = useState<Record<string, ConflictChoice>>({});

  /** `as`: the words the toast uses (a panel undo's Redo is an undo of the stack, said as a redo). */
  async function press(direction: UndoDirection, picked?: Record<string, ConflictChoice>, entryId?: number, as: UndoDirection = direction) {
    if (busy.current) return;
    busy.current = true;
    try {
      handle(direction, await api.undo({ direction, ...(picked ? { choices: picked } : {}), ...(entryId !== undefined ? { entryId } : {}) }), entryId, as);
    } finally {
      busy.current = false;
    }
  }

  function handle(direction: UndoDirection, res: UiState<UndoResult>, entryId: number | undefined, as: UndoDirection) {
    if (!res.ok || !res.data) {
      if (entryId !== undefined) toast(res.error ?? "That didn't work. Please try again.", { tone: "danger", id: UNDO_TOAST });
      else if (res.code === "not_found") {
        toast(`That can't be ${direction === "undo" ? "undone" : "redone"}.`, {
          tone: "danger", id: UNDO_TOAST, description: res.error,
          action: { label: "Skip it", onClick: () => void skip(direction) },
        });
      } else toast(res.error ?? "That didn't work. Please try again.", { tone: "danger", id: UNDO_TOAST });
      return;
    }
    const o = res.data;
    if (o.status === "empty") return void toast(direction === "undo" ? "Nothing to undo." : "Nothing to redo.", { id: UNDO_TOAST });
    if (o.status === "conflict") {
      setChoices(Object.fromEntries(o.conflicts.map((c) => [c.key, "keep" as const])));
      return setConflict({ ...o, ...(entryId !== undefined ? { fromEntry: entryId } : {}) });
    }
    const back: UndoDirection = as === "undo" ? "redo" : "undo";
    toast(`${as === "undo" ? "Undone" : "Redone"}: ${o.label.action} on ${o.label.target}.`, {
      id: UNDO_TOAST, description: o.bookingClash, action: { label: back === "redo" ? "Redo" : "Undo",
        // A panel undo is the newest entry: undoing it is its redo. Anything else reverses the stack's way.
        onClick: () => void (entryId !== undefined ? press("undo", undefined, undefined, "redo") : press(back)) },
    });
    window.dispatchEvent(new CustomEvent<RecordsChangedDetail>(RECORDS_CHANGED, { detail: { recordIds: o.recordIds } }));
    router.refresh();
  }

  async function skip(direction: UndoDirection) {
    const res = await api.skip(direction);
    if (!res.ok) return void toast(res.error ?? "That didn't work. Please try again.", { tone: "danger", id: UNDO_TOAST });
    toast(`Skipped. The next ${direction} goes further back.`, { id: UNDO_TOAST });
  }

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const direction = undoChord(e);
      if (!direction || modalBlocksUndo()) return;
      e.preventDefault();
      void press(direction);
    }
    const onRequest = (e: Event) => {
      const entryId = (e as CustomEvent<UndoRequestDetail | undefined>).detail?.entryId;
      void press("undo", undefined, entryId);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener(UNDO_REQUEST, onRequest);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener(UNDO_REQUEST, onRequest); };
  }); // re-bound each render: `press` closes over the current api and router

  if (!conflict) return null;
  const verb = conflict.direction === "undo" ? "undo" : "redo";
  const close = () => setConflict(null);
  return (
    <Dialog open onClose={close}>
      <DialogContent aria-label={`Changed since: ${verb}`}>
        <DialogTitle>Someone changed this since</DialogTitle>
        <DialogDescription>
          Your {verb} of the {conflict.label.action} on {conflict.label.target} would replace newer changes. Choose what to keep, field by field. Nothing is changed until you apply.
        </DialogDescription>
        <ul className="wl-undo-conflicts">
          {conflict.conflicts.map((c) => (
            <ConflictRow key={c.key} c={c} verb={verb} choice={choices[c.key] ?? "keep"} onChoice={(v) => setChoices((s) => ({ ...s, [c.key]: v }))} />
          ))}
        </ul>
        <DialogFooter>
          <button type="button" className="fx-btn fx-btn-ghost" onClick={close}>Cancel</button>
          <button type="button" className="fx-btn fx-btn-primary" onClick={() => { const { direction, fromEntry } = conflict; close(); void press(direction, choices, fromEntry); }}>
            Apply
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ConflictRow({ c, verb, choice, onChoice }: { c: ConflictView; verb: string; choice: ConflictChoice; onChoice: (v: ConflictChoice) => void }) {
  const name = `undo-${c.key}`;
  return (
    <li className="wl-undo-conflict">
      <div><strong>{c.displayId}</strong> · {c.field}</div>
      {c.currentText !== undefined
        ? <div className="wl-muted">Now: {c.currentText}. Your {verb} would set: {c.wantedText}.</div>
        : <div className="wl-muted">{c.fieldKey === "board_id" ? "Someone has moved it to another board since."
          : c.fieldKey === "rank" ? "Someone has moved it in the board's order since." : "Someone has linked another record here since."}</div>}
      <div role="radiogroup" aria-label={`${c.displayId} ${c.field}`} className="wl-undo-choice">
        <label><input type="radio" name={name} checked={choice === "keep"} onChange={() => onChoice("keep")} /> Keep the newer value</label>
        <label><input type="radio" name={name} checked={choice === "overwrite"} onChange={() => onChoice("overwrite")} /> Use mine</label>
      </div>
    </li>
  );
}
