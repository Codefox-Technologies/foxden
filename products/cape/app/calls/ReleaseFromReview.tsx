"use client";

import { type FormEvent, useState } from "react";
import { ShieldAlert } from "lucide-react";
import styles from "./ReleaseFromReview.module.css";
import { toast } from "@/packages/brand/react/Toaster";
import { toastFailure } from "../admin/ui";

const REFUSED: Record<string, string> = {
  not_held_for_review: "This recording is no longer held for review. Refresh the call.",
  reason_required: "Say why it can be released.",
  not_found: "This recording could not be found.",
};

/**
 * Stage 5d review I5 on call detail: an admin's **Release from review** of a recording held for review (the deck's own
 * note above says why it is held: the provider recorded during a pause, or a paused stretch wasn't found). It asks why
 * it may be released — `POST /api/admin/recordings/{segmentId}/release`, access-logged with the reason. Released, the
 * call's agent and leads can play it; it is still never sent to AI.
 */
export default function ReleaseFromReview({ segmentId, onReleased }: { segmentId: string; onReleased: () => void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function release(): Promise<void> {
    const response = await fetch(`/api/admin/recordings/${encodeURIComponent(segmentId)}/release`, { method: "POST", credentials: "same-origin", cache: "no-store",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ reason: reason.trim() }) });
    const body = await response.json().catch(() => ({})) as { code?: string };
    if (response.ok) { setOpen(false); toast("Recording released from review", { tone: "success", description: "The call’s agent and leads can play it now. It is still never sent to AI." }); onReleased(); return; }
    // CC-32: a missing reason stays under the field; any other refusal is a toast.
    if (body.code === "reason_required") setError(REFUSED.reason_required);
    else toast("Recording not released", { tone: "danger", description: REFUSED[body.code ?? ""] ?? "Try again." });
  }
  async function run(work: () => Promise<void>) {
    setBusy(true); setError(null);
    try { await work(); } catch (failure) { toastFailure("Recording not released", failure); } finally { setBusy(false); }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!reason.trim()) { setError(REFUSED.reason_required); return; }
    void run(release);
  }

  return <section className={styles.panel} aria-label="Held for review" data-held-review>
    <p className={styles.why}><ShieldAlert size={16} aria-hidden /><span><b>Held for review.</b> Once you have listened and no card or ID details are in it, you can release it.</span></p>
    {!open ? <button type="button" className="fx-btn fx-btn-sm" onClick={() => setOpen(true)}>Release from review</button>
      : <form className={styles.form} onSubmit={submit} aria-label="Release from review">
        <label className={styles.field}><span>Why can it be released?</span>
          <textarea className="fx-textarea" rows={2} maxLength={500} value={reason} disabled={busy} onChange={e => setReason(e.target.value)}
            placeholder="I listened: no card or ID details were said in the paused stretch." /></label>
        <p className={styles.small}>Released, the call’s agent and leads can play it. It is still never sent to AI. The release and your reason are logged.</p>
        {error && <p className={styles.problem} role="alert">{error}</p>}
        <div className={styles.row}>
          <button className="fx-btn fx-btn-primary fx-btn-sm" disabled={busy}>{busy ? "Releasing…" : "Release from review"}</button>
          <button type="button" className="fx-btn fx-btn-sm" disabled={busy} onClick={() => { setOpen(false); setError(null); }}>Cancel</button>
        </div>
      </form>}
  </section>;
}
