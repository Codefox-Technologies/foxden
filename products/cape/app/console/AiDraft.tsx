"use client";

import { Sparkles } from "lucide-react";
import type { WrapupDraft } from "@/lib/ai/draft-types";
import { Button } from "@/packages/brand/react/controls";
import { MachineLine } from "@/packages/brand/react/MachineLine";
import styles from "./AiDraft.module.css";

/**
 * The wrap-up's AI draft (plan 05 A3), quiet by design: the wrap-up opens exactly as it always has and the agent never
 * waits for it (D20). It sits beside the note, so the wrap-up grows no taller. While the summary is on its way it is
 * one line — how long it usually takes from hang-up on this line's calls. When it lands it fills in: the suggested
 * outcome with "Use AI suggestion" first, then the summary ("Insert summary", on the note's own row, puts it in the
 * note). **The keys stay unchosen**: a suggestion is never a choice until the §2.5 acceptance rule has passed for that
 * outcome — then the wrap-up chooses it, once, and says so here. Nothing here is a status or an alert: the console's
 * one `role="status"` is the phase pill.
 */
export default function AiDraft({ draft, chosen, used, disabled, onUse }: {
  draft: Exclude<WrapupDraft, { state: "none" }>; chosen: string; used: boolean; disabled: boolean; onUse: () => void;
}) {
  if (draft.state === "pending") return <div className={styles.cell}><section className={styles.draft} data-ai-draft="pending" aria-label="AI draft">
    <MachineLine by="AI draft" className={styles.waiting}><span>{draft.typicalSeconds ? `usually ready ~${draft.typicalSeconds} s after the call` : "on its way after the call"} · you don’t need to wait</span></MachineLine>
  </section></div>;
  const { hint } = draft, picked = !!hint && chosen === hint.outcome;
  return <div className={styles.cell}><section className={styles.draft} data-ai-draft="ready" aria-label="AI draft" aria-live="polite">
    <div className={styles.head}>
      <p className={styles.kicker}><Sparkles size={13} aria-hidden /><b>AI draft</b></p>
      {hint ? <p className={styles.hint} data-ai-hint={hint.outcome}>
        <span className={styles.hintWords}>AI suggests <b>{hint.label}</b> <span className={styles.confidence}>· {Math.round(hint.confidence * 100)}%</span></span>
        {draft.prefill && picked && used ? <span className={styles.prefilled}>Chosen for you; change it if it’s wrong</span>
          : <Button type="button" size="sm" disabled={disabled || picked} onClick={onUse}>{picked ? "Suggestion chosen" : "Use AI suggestion"}</Button>}
      </p> : <p className={styles.hintWords}>No outcome suggested</p>}
    </div>
    <ul className={styles.summary}>{draft.summary.map((line, i) => <li key={i}>{line}</li>)}</ul>
    {draft.followUp && <p className={styles.followUp}><span>Follow-up</span>{draft.followUp}</p>}
    <MachineLine by={`AI-generated · ${draft.model}`} className={styles.model} />
  </section></div>;
}
