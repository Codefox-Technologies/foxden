"use client";

import { useCallback, useEffect, useState } from "react";
import { Mail } from "lucide-react";
import type { Id } from "@/lib/core/types";
import { LoadFailed } from "@/components/ui/LoadFailed";
import type { HeldEmailView } from "@/lib/ai/step/drafts";
import { formatRelativeTime } from "@codefox/shared/format/index.ts";
import { toast } from "@/packages/brand/react/Toaster";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Chip } from "@/packages/brand/react/controls";
import { ICON_SM } from "@/components/ui/icons";
import { AiMark } from "@/components/automations/AiFlow";

/** The worker sends a draft at most once, to the addresses in the record's field. */
type View = Omit<HeldEmailView, "createdAt" | "decidedAt"> & { createdAt: string; decidedAt: string | null };

const STATE: Record<View["state"], { label: string; tone: "accent" | "success" | "warning" | "danger" | "quiet" | "neutral" }> = {
  held: { label: "Waiting for you", tone: "accent" }, queued: { label: "Sending", tone: "quiet" }, sending: { label: "Sending", tone: "quiet" },
  sent: { label: "Sent", tone: "success" }, uncertain: { label: "May have been sent", tone: "warning" }, failed: { label: "Not sent", tone: "danger" },
  discarded: { label: "Discarded", tone: "neutral" },
};

/** `reread`: moves when the card reads itself again. A prop, not a key: drawn afresh, a draft being edited went back to the model's words. */
export function HeldEmails({ recordId, reread = 0 }: { recordId: Id; reread?: number }) {
  const [drafts, setDrafts] = useState<View[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    let live = true;
    void fetch(`/api/records/${recordId}/ai-drafts`).then(async (res) => {
      const j = await res.json().catch(() => null);
      if (!live) return;
      setFailed(!res.ok || !j);
      if (res.ok && j) setDrafts(j.drafts);
    }).catch(() => live && setFailed(true));
    return () => { live = false; };
  }, [recordId, tick, reread]);
  if (failed && !drafts) return <section className="sx-held"><LoadFailed what="Emails to review" onRetry={refresh} /></section>;
  if (!drafts?.length) return null;
  return (
    <section className="sx-held" aria-label="AI-drafted emails">
      <h3 className="sx-held-title"><Mail {...ICON_SM} aria-hidden /> Emails to review <span className="wl-muted">{drafts.filter((d) => d.state === "held").length || ""}</span></h3>
      <ol className="sx-held-list">{drafts.map((d) => <li key={d.id}><HeldEmail d={d} recordId={recordId} onChanged={refresh} /></li>)}</ol>
    </section>
  );
}

/** Enough rows to show the whole draft (about 52 characters a line at the card's width), 5 to 16. */
const rowsFor = (body: string) => Math.min(16, Math.max(5, body.split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 52)), 0) + 1));

function HeldEmail({ d, recordId, onChanged }: { d: View; recordId: Id; onChanged: () => void }) {
  const [subject, setSubject] = useState(d.subject);
  const [body, setBody] = useState(d.body);
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  const s = STATE[d.state];
  async function act(action: "send" | "discard") {
    if (action === "discard" && !(await confirm({ title: "Discard this draft?", message: "Nothing is sent. The draft stays on the record as discarded.", confirmLabel: "Discard" }))) return;
    setBusy(true);
    const res = await fetch(`/api/records/${recordId}/ai-drafts`, {
      method: "POST", headers: { "content-type": "application/json" },
      // `to`: who the person was shown; the server refuses if the field holds others by now (AS-3).
      body: JSON.stringify(action === "send" ? { draft: d.id, action, subject, body, to: d.to } : { draft: d.id, action }),
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      const msg = await res?.json().then((j: { error?: { message?: string } }) => j.error?.message).catch(() => undefined);
      onChanged(); // show the addresses as they are now
      return void toast(msg ?? "That didn't work.", { tone: "danger" });
    }
    toast(action === "send" ? `Sending to ${d.to.join(", ")}.` : "Draft discarded.", { tone: "success" });
    onChanged();
    if (action === "send") for (const ms of [1500, 4000]) setTimeout(onChanged, ms);
  }
  const editable = d.canDecide;
  return (
    // Escape in an edited draft puts the model's words back and keeps the card open.
    <article className="sx-held-item" data-state={d.state}
      onKeyDown={(e) => { if (e.key === "Escape" && (subject !== d.subject || body !== d.body)) { e.preventDefault(); e.stopPropagation(); setSubject(d.subject); setBody(d.body); } }}>
      <header className="sx-held-head">
        <AiMark label="AI draft" />
        <span className="sx-held-from" title={d.automation}>from <strong>{d.automation}</strong> · {formatRelativeTime(new Date(d.createdAt))}</span>
        <Chip tone={s.tone}>{s.label}</Chip>
      </header>
      <dl className="sx-held-meta">
        <dt>To</dt><dd>{d.to.length ? d.to.join(", ") : <span className="wl-muted">No address in {d.toField}</span>} <span className="wl-muted">({d.toField})</span></dd>
        <dt>Subject</dt>
        <dd>{editable ? <input className="fx-input" value={subject} maxLength={200} aria-label="Subject" onChange={(e) => setSubject(e.target.value)} /> : d.subject}</dd>
      </dl>
      {editable
        ? <textarea className="fx-textarea sx-held-body" rows={rowsFor(body)} value={body} aria-label="Email body" onChange={(e) => setBody(e.target.value)} />
        : <p className="sx-held-text">{d.body}</p>}
      {editable ? (
        <footer className="sx-held-foot">
          <span className="sx-ai-hint">A model wrote this: read it, change anything, then send it yourself.</span>
          <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost" disabled={busy} onClick={() => void act("discard")}>Discard</button>
          <button type="button" className="fx-btn fx-btn-sm fx-btn-primary" disabled={busy || !d.to.length || !subject.trim() || !body.trim()} onClick={() => void act("send")}>
            {busy ? "Sending…" : "Send"}
          </button>
        </footer>
      ) : d.decidedBy ? (
        <footer className="sx-held-foot sx-ai-hint">
          {d.state === "discarded" ? "Discarded" : "Sent"} by {d.decidedBy}{d.decidedAt ? ` ${formatRelativeTime(new Date(d.decidedAt))}` : ""}{d.edited ? ", edited first" : ""}{d.error ? ` · ${d.error}` : ""}
        </footer>
      ) : null}
    </article>
  );
}
