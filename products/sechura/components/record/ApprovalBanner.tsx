"use client";

import { attempt } from "@/lib/ui/attempt";
import { LoadFailed } from "@/components/ui/LoadFailed";
import { ApprovalReview } from "./ApprovalReview";
import { useEffect, useRef, useState } from "react";
import { Check, History, Hourglass, X } from "lucide-react";
import type { Id } from "@/lib/core/types";
import { decideApprovalAction, loadCardApprovalsAction, type CardApproval } from "@/app/(work)/records/card-actions";
import { formatDateTime, formatRelativeTime } from "@codefox/shared/format/index.ts";
import { toast } from "@/packages/brand/react/Toaster";
import { SUBMIT_CHORD_ARIA, SubmitChordHint, useChordFormSubmit } from "@/packages/brand/react/submit-chord";

/**
 * Approve and Reject are bound to the generation shown. Nothing is drawn when there has never been an
 * approval.
 */
export function ApprovalBanner({ recordId, tick = 0, onDecided }: { recordId: Id; tick?: number; onDecided: () => void }) {
  const [{ open: items, closed }, setApprovals] = useState<{ open: CardApproval[]; closed: number }>({ open: [], closed: 0 });
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [mine, setMine] = useState(0);
  const [failed, setFailed] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const reasonBox = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (rejecting) reasonBox.current?.focus(); }, [rejecting]);
  const chord = useChordFormSubmit(!!rejecting && busy === null);
  useEffect(() => {
    let live = true;
    void attempt(loadCardApprovalsAction(recordId)).then((res) => {
      if (!live) return;
      setFailed(res.ok ? null : res.error ?? "");
      if (res.ok && res.data) setApprovals(res.data);
    });
    return () => { live = false; };
  }, [recordId, tick, mine]);

  async function decide(a: CardApproval, decision: "approve" | "reject", comment?: string) {
    setBusy(a.id);
    const res = await attempt(decideApprovalAction({ approvalId: a.id, generation: a.generation, decision, ...(comment?.trim() ? { comment } : {}) }));
    setBusy(null);
    if (!res.ok) return void toast(res.error ?? "That decision wasn't recorded.", { tone: "danger" });
    if (!res.data?.stale) { setRejecting(null); setReason(""); }
    if (res.data?.stale) toast("The record changed since you looked. Review it again before deciding.", { tone: "info" });
    else toast(decision === "approve" ? `Approved: ${a.policy}.` : `Rejected: ${a.policy}.${comment?.trim() ? " Your reason is on the approval." : ""}`, { tone: "success" });
    setMine((n) => n + 1);
    onDecided();
    // Its buttons go: the keyboard stays on the record.
    if (document.activeElement === document.body) document.querySelector<HTMLElement>("article.sx-rec")?.focus({ preventScroll: true });
  }

  function stopRejecting(id: string) {
    setRejecting(null);
    requestAnimationFrame(() => {
      const now = document.activeElement;
      if (!now || now === document.body || !now.isConnected) document.querySelector<HTMLElement>(`[data-approval="${id}"] .sx-btn-reject`)?.focus({ preventScroll: true });
    });
  }

  if (!items.length && failed !== null) return <LoadFailed what="Approvals" why={failed} onRetry={() => setMine((n) => n + 1)} />;
  if (!items.length && !closed) return null;
  return (
    <>
      {reviewing && <ApprovalReview recordId={recordId} onClose={() => setReviewing(false)} onDecided={() => { setMine((n) => n + 1); onDecided(); }} />}
      {!items.length && <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={() => setReviewing(true)}><History size={14} strokeWidth={1.75} aria-hidden />{closed} past approval{closed === 1 ? "" : "s"}</button>}
      {items.map((a) => {
        const due = new Date(a.dueAt);
        const late = due.getTime() < Date.now();
        return (
          <div key={a.id} className="sx-rec-banner sx-appr-banner" data-asked={a.asked || undefined} role="region" aria-label={`Approval: ${a.policy}`} data-approval={a.id}>
            <Hourglass size={20} strokeWidth={1.75} aria-hidden className="sx-appr-banner-icon" />
            <div className="sx-appr-banner-text">
              <strong>{a.asked ? `Waiting for your approval: ${a.policy}` : `Waiting for approval: ${a.policy}`}</strong>
              <span>
                {a.step && <>{a.step}</>}
                {a.waitingOn.length > 0 && <>{a.step ? " · " : ""}waiting on {a.waitingOn.slice(0, 3).join(", ")}{a.waitingOn.length > 3 ? ` and ${a.waitingOn.length - 3} more` : ""}</>}
                {" · "}<span className="sx-appr-due" data-late={late || undefined} title={formatDateTime(due)}>{late ? "overdue, " : "due "}{formatRelativeTime(due)}</span>
              </span>
            </div>
            <span className="wl-spacer" />
            <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={() => setReviewing(true)}>Review</button>
            {a.asked && !a.commentOnly && rejecting !== a.id && (<>
              <button type="button" className="fx-btn fx-btn-sm sx-btn-reject" disabled={busy === a.id} onClick={() => { setReason(""); setRejecting(a.id); }}><X size={14} strokeWidth={2} aria-hidden />Reject</button>
              <button type="button" className="fx-btn fx-btn-primary fx-btn-sm" disabled={busy === a.id} onClick={() => void decide(a, "approve")}><Check size={14} strokeWidth={2} aria-hidden />Approve</button>
            </>)}
            {rejecting === a.id && (
              <form className="sx-appr-reason" aria-label={`Reject ${a.policy}`} onKeyDown={chord} onSubmit={(e) => { e.preventDefault(); void decide(a, "reject", reason); }}>
                <label className="sx-appr-reason-label" htmlFor={`reject-${a.id}`}>Why are you rejecting it? The requester sees your reason.</label>
                <textarea ref={reasonBox} id={`reject-${a.id}`} className="fx-textarea" rows={2} maxLength={4000} placeholder="A reason (optional)" value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); stopRejecting(a.id); } }} />
                <div className="sx-appr-reason-foot">
                  <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" disabled={busy === a.id} onClick={() => stopRejecting(a.id)}>Cancel</button>
                  <SubmitChordHint className="fx-kbd" />
                  <button type="submit" className="fx-btn fx-btn-sm sx-btn-reject-go" disabled={busy === a.id} aria-keyshortcuts={SUBMIT_CHORD_ARIA}><X size={14} strokeWidth={2} aria-hidden />{busy === a.id ? "Rejecting…" : "Reject"}</button>
                </div>
              </form>
            )}
          </div>
        );
      })}
    </>
  );
}
