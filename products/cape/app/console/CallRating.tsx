"use client";
import { useEffect, useState } from "react";
import { ToggleGroup } from "@/packages/brand/react/Toggle";
import { ISSUE_WORDS, RATING_ISSUES, SCORE_WORDS, type RatingIssue } from "@/lib/calls/rating";
import styles from "./CallRating.module.css";

type Rated = { score: number; issues: RatingIssue[] };

/**
 * Anselm: at wrap-up, how the call sounded (1 to 5) and what was wrong, filed as she picks
 * (`POST /api/agent/call-rating`, which keeps her latest). Optional and mouse-only: the number keys choose the outcome.
 * What she picked is kept in this tab per call, so a re-render or a reload of the wrap-up shows it again.
 */
export function CallRating({ interactionId, disabled }: { interactionId: string; disabled?: boolean }) {
  const key = `cape-call-rating:${interactionId}`;
  const [rated, setRated] = useState<Rated | null>(null);
  const [state, setState] = useState<"idle" | "saved" | "failed">("idle");
  useEffect(() => {
    try { const kept = sessionStorage.getItem(key); setRated(kept ? JSON.parse(kept) as Rated : null); } catch { setRated(null); }
  }, [key]);

  function file(next: Rated) {
    setRated(next);
    try { sessionStorage.setItem(key, JSON.stringify(next)); } catch { /* a private window keeps it on screen only */ }
    void fetch("/api/agent/call-rating", { method: "POST", credentials: "same-origin", keepalive: true,
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ interactionId, ...next }) })
      .then(r => setState(r.ok ? "saved" : "failed"), () => setState("failed"));
  }

  return <div className={styles.rating} data-call-rating>
    <span className={styles.ask}>How did the call sound?</span>
    <ToggleGroup type="single" size="sm" label="How the call sounded, 1 to 5" disabled={disabled}
      items={SCORE_WORDS.map((word, i) => ({ value: String(i + 1), label: `${i + 1} ${word}` }))}
      value={rated ? String(rated.score) : ""} onValueChange={v => { if (v) file({ score: Number(v), issues: rated?.issues ?? [] }); }} />
    {rated && <ToggleGroup type="multiple" size="sm" label="What was wrong with the sound" disabled={disabled}
      items={RATING_ISSUES.map(issue => ({ value: issue, label: ISSUE_WORDS[issue] }))}
      value={rated.issues} onValueChange={v => file({ score: rated.score, issues: v as RatingIssue[] })} />}
    {state !== "idle" && <span className={styles.status} role="status">{state === "saved" ? "Rating saved" : "Rating not saved"}</span>}
  </div>;
}
