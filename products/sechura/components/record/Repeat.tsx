"use client";

import { useEffect, useState } from "react";
import { attempt } from "@/lib/ui/attempt";
import { REPEATS } from "@/lib/ui/repeat";
import { repeatAction, repeatBoardsAction } from "@/app/(work)/repeat-actions";
import { FormDateTime } from "@/components/ui/FormDateTime";
import { FormSelect } from "@/components/ui/Select";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { toast } from "@/packages/brand/react/Toaster";
import { NESTED } from "./nested";

export function Repeat({ recordId, onClose }: { recordId: string; onClose: () => void }) {
  const [boards, setBoards] = useState<Array<{ id: string; label: string }>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    void attempt(repeatBoardsAction(recordId)).then((r) => { if (live) { if (r.data) setBoards(r.data); else setError(r.error ?? "Your boards didn't load."); } });
    return () => { live = false; };
  }, [recordId]);
  return (
    <Dialog open onClose={onClose}>
      <DialogContent {...NESTED} aria-label="Repeat" size="sm">
        <DialogTitle>Repeat</DialogTitle>
        <form className="wl-form" onSubmit={async (e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          setBusy(true); setError("");
          const r = await attempt(repeatAction({ recordId, rrule: f.get("rrule"), first: f.get("first"), days: Number(f.get("days")), board: f.get("board") || undefined }));
          setBusy(false);
          if (!r.ok) return setError(r.error ?? "That didn't save.");
          toast(r.data ?? "Saved.", { tone: "success" });
          onClose();
        }}>
          <label className="wl-form-q">How often<FormSelect name="rrule" label="How often" defaultValue="FREQ=MONTHLY" options={REPEATS.map(([id, label]) => ({ id, label }))} /></label>
          <label className="wl-form-q">First date<FormDateTime name="first" label="First date" /></label>
          {boards && <label className="wl-form-q">Make each one on<FormSelect name="board" label="Make each one on" defaultValue={boards[0]?.id ?? ""} options={boards} /></label>}
          <Field label="Days before it is due"><Input name="days" type="number" min={0} max={365} defaultValue="0" /></Field>
          {error && <p role="alert" className="fx-error">{error}</p>}
          <DialogFooter>
            <DialogClose type="button" className="fx-btn fx-btn-ghost">Cancel</DialogClose>
            <button type="submit" className="fx-btn fx-btn-primary" disabled={busy || !boards}>{busy ? "Saving…" : "Repeat"}</button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
