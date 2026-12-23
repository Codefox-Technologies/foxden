"use client";

import { useEffect, useState } from "react";
import { Check, X } from "lucide-react";
import { decideApprovalAction, loadApprovalReviewAction, revokeApprovalLinksAction } from "@/app/(work)/records/card-actions";
import { ColourChip } from "@/components/fields/ColourDot";
import { AgentTag, Face, Who } from "@/components/people/Who";
import { ICON_SM } from "@/components/ui/icons";
import { LoadFailed } from "@/components/ui/LoadFailed";
import type { ApprovalView } from "@/lib/core/approvals/read";
import type { ShownValue } from "@/lib/core/approvals/shown";
import type { Id } from "@/lib/core/types";
import { attempt } from "@/lib/ui/attempt";
import { Drawer, DrawerHeader } from "@/packages/brand/react/Dialog";
import { toast } from "@/packages/brand/react/Toaster";
import { formatDateTime, formatRelativeTime } from "@codefox/shared/format/index.ts";

const STATE: Record<string, { label: string; colour: string }> = {
  open: { label: "Open", colour: "sky" }, approved: { label: "Approved", colour: "moss" }, rejected: { label: "Rejected", colour: "rose" },
  timed_out: { label: "Timed out", colour: "sand" }, cancelled: { label: "Cancelled", colour: "grey" },
  pending: { label: "Not started", colour: "grey" }, active: { label: "Deciding", colour: "sky" }, declined: { label: "Rejected", colour: "rose" },
  skipped: { label: "Skipped", colour: "grey" },
};
const stateOf = (s: string) => STATE[s] ?? { label: s.replace(/_/g, " "), colour: "grey" };
const VERB: Record<string, string> = { approve: "approved", reject: "rejected", comment: "commented" };

/** Sand once the policy's reminder has gone out (`remindAfter`), not after a fixed number of days. */
function Due({ at, remindAt, open }: { at: Date; remindAt: Date; open: boolean }) {
  if (!open) return <span className="sx-due">Original deadline {formatDateTime(at)}</span>;
  const now = Date.now();
  const left = at.getTime() - now;
  const tone = left < 0 ? "late" : now >= remindAt.getTime() ? "soon" : undefined;
  return <span className="sx-due" data-tone={tone} title={at.toLocaleString("en-GB")}>{left < 0 ? "Overdue " : "Due "}{formatRelativeTime(at)}</span>;
}

function Shown({ v }: { v: ShownValue }) {
  if (v.people?.length) return <span className="sx-appr-people">{v.people.map((p, i) => <Who key={i} name={p.name} agent={p.agent} size="xs" compact />)}</span>;
  if (v.chips?.length) return <span className="sx-appr-chips">{v.chips.map((c, i) => <ColourChip key={i} colour={c.colour} label={c.label} />)}</span>;
  if (!v.text) return <span className="wl-muted">Empty</span>;
  return <span className={["currency", "number", "percent", "duration"].includes(v.type) ? "fx-num" : v.type === "long_text" ? "sx-appr-long" : undefined}>{v.text}</span>;
}

/** The reader's decision is bound to the generation shown. */
export function ApprovalReview({ recordId, onClose, onDecided }: { recordId: Id; onClose: () => void; onDecided: () => void }) {
  const [items, setItems] = useState<ApprovalView[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    void attempt(loadApprovalReviewAction(recordId)).then((res) => {
      if (!live) return;
      setFailed(res.ok ? null : res.error ?? "");
      if (res.ok && res.data) setItems(res.data);
    });
    return () => { live = false; };
  }, [recordId, tick]);
  const changed = () => { setTick((n) => n + 1); onDecided(); };
  return (
    <Drawer open onClose={onClose} size="lg">
      <DrawerHeader title="Approvals" />
      {failed !== null ? <LoadFailed what="Approvals" why={failed} onRetry={() => setTick((n) => n + 1)} />
        : !items ? <p role="status" className="wl-muted">Loading…</p>
        : items.map((a) => <Approval key={a.id} a={a} onChanged={changed} />)}
    </Drawer>
  );
}

function Approval({ a, onChanged }: { a: ApprovalView; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [comment, setComment] = useState("");
  const st = stateOf(a.state);
  const current = a.votes.filter((v) => v.valid);
  // An approver is a principal, or an email address with none.
  const voteOf = (ordinal: number, who: { principalId: string | null; email: string | null }) =>
    current.find((v) => v.ordinal === ordinal && v.decision !== "comment"
      && (who.principalId ? v.voterId === who.principalId || v.onBehalfOf === who.principalId : !!who.email && v.voterEmail === who.email));

  async function decide(decision: "approve" | "reject" | "comment") {
    setBusy(true);
    const res = await attempt(decideApprovalAction({ approvalId: a.id, generation: a.generation, decision, ...(comment.trim() ? { comment } : {}) }));
    setBusy(false);
    if (!res.ok) return void toast(res.error ?? "That decision wasn't recorded.", { tone: "danger" });
    if (res.data?.stale) toast("The record changed since you looked. Review it again before deciding.", { tone: "info" });
    else { setComment(""); toast(decision === "comment" ? "Comment added." : decision === "approve" ? `Approved: ${a.policy}.` : `Rejected: ${a.policy}.`, { tone: "success" }); }
    onChanged();
  }
  async function revoke() {
    setBusy(true);
    const res = await attempt(revokeApprovalLinksAction(a.id));
    setBusy(false);
    if (!res.ok) return void toast(res.error ?? "The links weren't revoked.", { tone: "danger" });
    toast("The links already sent no longer work. A change to the record sends new ones.", { tone: "success" });
    onChanged();
  }

  return (
    <article className="sx-appr-card" aria-label={`Approval ${a.policy}`}>
      <header className="sx-appr-head">
        <div className="sx-appr-head-text">
          <h2 className="sx-appr-title">{a.policy}</h2>
          <p className="sx-appr-facts">
            <ColourChip colour={st.colour} label={st.label} />
            <Due at={a.dueAt} remindAt={a.remindAt} open={a.state === "open"} />
          </p>
        </div>
      </header>
      <div className="sx-appr-body">
        <section className="sx-appr-section">
          <h3 className="sx-appr-sub">What was submitted</h3>
          <dl className="sx-kv">
            {a.snapshot.shown.map((v) => (<div key={v.key}><dt>{v.name}</dt><dd><Shown v={v} /></dd></div>))}
            {a.snapshot.files.map((f) => (<div key={f.id}><dt>File</dt><dd>{f.name} <span className="wl-mono wl-muted">{f.sha256.slice(0, 12)}</span></dd></div>))}
          </dl>
        </section>
        <section className="sx-appr-section">
          <h3 className="sx-appr-sub">Steps</h3>
          <ol className="sx-steps">
            {a.steps.map((s) => {
              const ss = stateOf(s.state);
              return (
                <li key={s.ordinal} className="sx-step" data-state={s.state}>
                  <span className="sx-step-node" aria-hidden />
                  <div className="sx-step-main">
                    <div className="sx-step-head">
                      <strong>{s.name}</strong>
                      <ColourChip colour={ss.colour} label={ss.label} />
                      <span className="wl-muted sx-step-rule">{s.min} of {s.approvers.length} · {s.ordering.replace(/_/g, " ")}</span>
                    </div>
                    <ul className="sx-step-people">
                      {s.approvers.map((p) => {
                        const v = voteOf(s.ordinal, p);
                        return (
                          <li key={p.principalId ?? `email:${p.email}`} data-vote={v?.decision}>
                            <Who name={p.name} agent={p.agent} detail={[
                              p.kind !== "required" ? p.kind.replace(/_/g, " ") : null,
                              v ? VERB[v.decision] : p.requested ? "asked" : "not asked yet",
                            ].filter(Boolean).join(" · ")} />
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
        {a.votes.length > 0 && (
          <section className="sx-appr-section">
            <h3 className="sx-appr-sub">Decisions</h3>
            <ul className="sx-appr-votes" aria-label="Decisions">
              {a.votes.map((v, i) => (
                <li key={i} className="sx-appr-vote" data-void={!v.valid || undefined} data-vote={v.decision}>
                  <Face name={v.voter} agent={v.agent} size="sm" />
                  <div>
                    <p className="sx-appr-vote-line"><strong>{v.voter}</strong>{v.agent && <> <AgentTag compact /></>} {VERB[v.decision] ?? v.decision}{v.channel === "link" ? " by email link" : v.channel === "portal" ? " in the client portal" : ""}{v.valid ? "" : " (earlier generation, no longer counts)"} <span className="wl-muted">{formatRelativeTime(v.at)}</span></p>
                    {v.comment ? <p className="sx-appr-vote-quote">{v.comment}</p> : null}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
        {a.canRevokeLinks && (
          <section className="sx-appr-section">
            <h3 className="sx-appr-sub">Emailed links</h3>
            <div className="sx-appr-decide-row">
              <span className="wl-muted sx-appr-decide-hint">Outside approvers were emailed approve and reject links. Revoking stops the ones already sent from working.</span>
              <button type="button" className="fx-btn fx-btn-sm" disabled={busy} onClick={() => void revoke()}>Revoke emailed links</button>
            </div>
          </section>
        )}
      </div>
      {a.myTurn.asked && (
        <div className="sx-appr-decide" role="group" aria-label="Your decision">
          <label className="fx-sr-only" htmlFor={`comment-${a.id}`}>Comment</label>
          <textarea className="fx-textarea" id={`comment-${a.id}`} rows={2} maxLength={4000} value={comment} onChange={(e) => setComment(e.target.value)}
            placeholder={a.myTurn.kind === "comment_only" ? "Write a comment" : "A comment (optional)"} />
          <div className="sx-appr-decide-row">
            <span className="wl-muted sx-appr-decide-hint">If the record changes, you’ll be asked to review it again.</span>
            <button type="button" className="fx-btn fx-btn-ghost" disabled={busy || !comment.trim()} onClick={() => void decide("comment")}>Comment</button>
            {a.myTurn.kind !== "comment_only" && <button type="button" className="fx-btn sx-btn-reject" disabled={busy} onClick={() => void decide("reject")}><X {...ICON_SM} aria-hidden />Reject</button>}
            {a.myTurn.kind !== "comment_only" && <button type="button" className="fx-btn fx-btn-primary" disabled={busy} onClick={() => void decide("approve")}><Check {...ICON_SM} aria-hidden />Approve</button>}
          </div>
        </div>
      )}
    </article>
  );
}
