"use client";

import { attempt } from "@/lib/ui/attempt";
import { LoadFailed } from "@/components/ui/LoadFailed";
import { useEffect, useState } from "react";
import { NESTED } from "./nested";
import type { BoardRow, RecordRow } from "@/lib/core/types";
import { bulkAction, moveTargetsAction } from "@/app/(work)/table-actions";
import { Dialog, DialogContent, DialogFooter, DialogTitle, DialogClose } from "@/packages/brand/react/Dialog";
import { toast } from "@/packages/brand/react/Toaster";
import { UNDO_REQUEST, UNDO_TOAST } from "@/lib/ui/undo-keys";

/**
 * One record through the bulk path, so the same access checks and refusals; moveTargets offers only the boards
 * that path accepts.
 */
export function MoveToBoard({ board, record, onClose }: { board: BoardRow; record: RecordRow; onClose: () => void }) {
  const [targets, setTargets] = useState<Array<{ key: string; name: string }> | string | null>(null);
  const [pick, setPick] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    setTargets(null);
    void attempt(moveTargetsAction(board.key)).then((res) => setTargets(res.ok && res.data ? res.data : res.error ?? "Couldn't load the boards."));
  }, [board.key, tries]);

  async function move() {
    if (!pick) return;
    setBusy(true);
    const res = await attempt(bulkAction({ board: board.key, params: {}, selection: { ids: [record.id] }, op: { kind: "move_board", board: pick } }));
    setBusy(false);
    const done = res.ok && res.data?.status === "done" ? res.data.summary : null;
    if (!done || done.changed !== 1) return void toast(done?.skipped[0]?.message ?? res.error ?? "It wasn't moved.", { tone: "danger" });
    const name = (targets as Array<{ key: string; name: string }>).find((t) => t.key === pick)?.name ?? "the board";
    toast(`${record.displayId} moved to ${name}.`, {
      tone: "success", id: UNDO_TOAST, action: done.undoable ? { label: "Undo", onClick: () => window.dispatchEvent(new Event(UNDO_REQUEST)) } : undefined,
    });
    onClose();
  }

  return (
    <Dialog open onClose={onClose}>
      <DialogContent {...NESTED} aria-label="Move to board" size="sm">
        <DialogTitle>Move {record.displayId} to another board</DialogTitle>
        {targets === null ? <p className="wl-muted" role="status">Loading boards…</p>
          : typeof targets === "string" ? <LoadFailed what="The list of boards" why={targets} onRetry={() => setTries((n) => n + 1)} />
          : targets.length === 0 ? <p className="wl-muted">No other board of this kind takes it.</p>
          : (
            <ul className="sx-move-list" role="radiogroup" aria-label="Board">
              {targets.map((t) => (
                <li key={t.key}>
                  <label className="sx-move-option">
                    <input type="radio" name="sx-move-board" value={t.key} checked={pick === t.key} onChange={() => setPick(t.key)} />
                    {t.name}
                  </label>
                </li>
              ))}
            </ul>
          )}
        <DialogFooter>
          <DialogClose className="fx-btn fx-btn-ghost">Cancel</DialogClose>
          <button type="button" className="fx-btn fx-btn-primary" disabled={!pick || busy} onClick={() => void move()}>{busy ? "Moving…" : "Move"}</button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
