"use client";
import { formatString } from "@codefoxai/pampas-core";
import { useStrings } from "./context";
export function PageNav({ index, total, canBack, isLast, busy, onBack, onNext, progressStyle, outline }: { index: number; total: number; canBack: boolean; isLast: boolean; busy: boolean; onBack(): void; onNext(): void; progressStyle: "bar" | "steps" | "time" | "none"; outline?: boolean }) {
  const s = useStrings();
  const hasVisibleText = progressStyle === "steps" || progressStyle === "time";
  const progress = formatString(s.progress, { page: index + 1, total });
  const primaryClass = `pf-button${outline ? " pf-button--outline" : ""}`;
  return (
    <div className="pf-nav">
      {progressStyle !== "none" && total > 1 && (
        <div className={`pf-progress${progressStyle === "bar" ? "" : " pf-progress--text"}`} role="progressbar" aria-valuemin={1} aria-valuemax={total} aria-valuenow={index + 1} aria-label={progress}>
          {progressStyle === "bar" ? <span className="pf-progress-bar" style={{ width: `${((index + 1) / total) * 100}%` }} /> : <span className="pf-progress-text">{progress}</span>}
        </div>
      )}
      {total > 1 && !hasVisibleText && <span className="pf-sr-only">{progress}</span>}
      <div className="pf-nav-buttons">
        {canBack && <button type="button" className="pf-button pf-button--secondary" onClick={onBack} disabled={busy}>{s.back}</button>}
        {/*
         * The submit button must never carry its own onClick: a submit-type click fires both its handler and
         * the form's native submit, so it would submit twice.
         * The distinct keys matter: without them React reuses one DOM node for Next and Submit, so clicking
         * Next on the second-to-last page turns that node into type="submit" during the click, and the
         * browser submits the form with the last page unanswered.
         */}
        {isLast ? <button key="submit" type="submit" className={primaryClass} disabled={busy}>{busy ? s.submitting : s.submit}</button>
                : <button key="next" type="button" className={primaryClass} onClick={onNext} disabled={busy}>{s.next}</button>}
      </div>
    </div>
  );
}
