"use client";

import { useEffect, useRef, useState } from "react";
import { ActionForm, SubmitButton } from "@/packages/brand/react/ActionForm";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/packages/brand/react/Dialog";
import { SubmitChordHint } from "@/packages/brand/react/submit-chord";
import { toast } from "@/packages/brand/react/Toaster";
import { decideAction, type PortalActionState } from "../(in)/actions";

/**
 * The vote is bound to the generation the page showed: if the record changed since, nothing is recorded and
 * the client is asked to look again.
 */
export function DecideButtons({ approvalId, generation, label, size = "default" }: {
  approvalId: string; generation: number; label: string; size?: "default" | "touch";
}) {
  return (
    <div className="px-ask-actions">
      <Decide approvalId={approvalId} generation={generation} label={label} decision="reject" size={size} />
      <Decide approvalId={approvalId} generation={generation} label={label} decision="approve" size={size} />
    </div>
  );
}

function Decide({ approvalId, generation, label, decision, size }: {
  approvalId: string; generation: number; label: string; decision: "approve" | "reject"; size: "default" | "touch";
}) {
  const [open, setOpen] = useState(false);
  // The answered card leaves the page with its buttons: focus goes to the page.
  const decided = useRef(false);
  useEffect(() => () => {
    if (decided.current) requestAnimationFrame(() => { if (document.activeElement === document.body) document.querySelector<HTMLElement>(".px-main")?.focus({ preventScroll: true }); });
  }, []);
  // Said here, not in onSuccess: the answer takes this card (and its form) away before that runs.
  const decide = async (prev: PortalActionState, data: FormData) => {
    const s = await decideAction(prev, data);
    if (!s.error) { decided.current = true; toast(s.notice ?? (approve ? "Approved" : "Sent back"), { tone: "success" }); }
    return s;
  };
  const approve = decision === "approve";
  const touch = size === "touch" ? " fx-btn-touch" : "";
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger className={`fx-btn${approve ? " fx-btn-primary" : ""}${touch}`}>{approve ? "Approve" : "Reject"}</DialogTrigger>
      <DialogContent size="sm" closeLabel="Close">
        <DialogTitle>{approve ? "Approve this?" : "Send this back?"}</DialogTitle>
        <DialogDescription>{label}</DialogDescription>
        <ActionForm<PortalActionState>
          action={decide}
          className="px-dialog-body"
          errorClassName="px-error"
          noticeClassName="px-ok"
          onSuccess={() => setOpen(false)}
        >
          <input type="hidden" name="approvalId" value={approvalId} />
          <input type="hidden" name="generation" value={generation} />
          <input type="hidden" name="decision" value={decision} />
          <label className="fx-label">
            {approve ? "A note for the team (optional)" : "What should change? (optional, but it helps)"}
            <textarea className="fx-textarea" name="comment" maxLength={4000} data-autofocus placeholder={approve ? "Looks great." : "The colour on the feature wall is too dark."} />
          </label>
          <div className="fx-dialog-foot">
            <SubmitChordHint className="fx-kbd" />
            <button type="button" className="fx-btn fx-btn-ghost" onClick={() => setOpen(false)}>Cancel</button>
            <SubmitButton className={`fx-btn${approve ? " fx-btn-primary" : " fx-btn-danger"}`} pendingLabel={approve ? "Approving…" : "Sending…"}>
              {approve ? "Approve" : "Reject"}
            </SubmitButton>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}
