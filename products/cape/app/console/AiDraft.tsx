"use client";

import { Sparkles } from "lucide-react";
import type { WrapupDraft } from "@/lib/ai/draft-types";
import { Button } from "@/packages/brand/react/controls";
import { MachineLine } from "@/packages/brand/react/MachineLine";
import styles from "./AiDraft.module.css";

/**
 * The wrap-up never waits for the AI draft, and the outcome keys stay unchosen: a suggestion is never a choice. Nothing here is
 * a status or an alert: the console's one `role="status"` is the phase pill.
 */
export default function AiDraft({ draft, chosen, disabled, onUse }: {
  draft: Exclude<WrapupDraft, { state: "none" }>; chosen: string; disabled: boolean; onUse: () => void;
}) {
  if (draft.state === "pending") return <div className={styles.cell}><section className={styles.draft} data-ai-draft="pending" aria-label="AI draft">
    <MachineLine by="Summary" className={styles.waiting}><span>{draft.typicalSeconds ? `A summary usually arrives about ${draft.typicalSeconds} seconds after the call.` : "A summary is on its way."} You don’t need to wait for it.</span></MachineLine>
  </section></div>;
  const { hint } = draft, picked = !!hint && chosen === hint.outcome;
  return <div className={styles.cell}><section className={styles.draft} data-ai-draft="ready" aria-label="AI draft" aria-live="polite">
    <div className={styles.head}>
      <p className={styles.kicker}><Sparkles size={13} aria-hidden /><b>Summary of the call</b></p>
      {hint ? <p className={styles.hint} data-ai-hint={hint.outcome}>
        <span className={styles.hintWords}>Suggested: <b>{hint.label}</b></span>
        <Button type="button" size="sm" disabled={disabled || picked} onClick={onUse}>{picked ? "Chosen" : "Use this"}</Button>
      </p> : <p className={styles.hintWords}>No outcome to suggest</p>}
    </div>
    <ul className={styles.summary}>{draft.summary.map((line, i) => <li key={i}>{line}</li>)}</ul>
    {draft.followUp && <p className={styles.followUp}><span>To do next</span>{draft.followUp}</p>}
    <MachineLine by={`AI-generated · ${draft.model}`} className={styles.model} />
  </section></div>;
}
