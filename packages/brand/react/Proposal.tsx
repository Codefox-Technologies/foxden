import type { ComponentProps, ReactNode } from "react";
import { cx } from "./cx";
import { MachineIcon } from "./MachineLine";
import { VersionDiff } from "./VersionDiff";

/**
 * Nothing is changed by drawing it: the product changes its field only when Use it is pressed. Hook-free, so a
 * server component renders it.
 */
export interface ProposalProps extends Omit<ComponentProps<"section">, "children"> {
  /** The head's words: who wrote it. */
  label?: ReactNode;
  /** The head's mark; the machine mark by default. */
  icon?: ReactNode;
  /** At the head's end: a count, a network's mark, a cost. */
  meta?: ReactNode;
  /** What the proposal says (when no `diff` is given, or beside it). */
  children?: ReactNode;
  /** What would change: the person's words before and the proposal's after, drawn inline. */
  diff?: { before: string; after: string };
  /** Takes the proposal; drawn when given. */
  onUse?: () => void;
  /** The take button's words; "Use it" by default. */
  useLabel?: ReactNode;
  /** Leaves it, keeping the person's words; drawn when given. */
  onKeep?: () => void;
  /** The leave button's words; "Keep mine" by default. */
  keepLabel?: ReactNode;
  /** Replaces the two buttons (more actions, or a form). */
  actions?: ReactNode;
  /** While the person's choice is being saved: the buttons are off. */
  busy?: boolean;
}

/** A machine's proposed words beside a person's field, on a dashed edge, until Use it or Keep mine. Changes nothing itself. */
export function Proposal({ label = "Written by the model", icon = <MachineIcon />, meta, children, diff, onUse, useLabel = "Use it", onKeep, keepLabel = "Keep mine", actions, busy = false, className, ...props }: ProposalProps) {
  const buttons =
    actions ??
    (onUse || onKeep ? (
      <>
        {onUse ? (
          <button type="button" className="fx-btn fx-btn-primary fx-btn-sm" onClick={onUse} disabled={busy}>
            {useLabel}
          </button>
        ) : null}
        {onKeep ? (
          <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={onKeep} disabled={busy}>
            {keepLabel}
          </button>
        ) : null}
      </>
    ) : null);
  return (
    <section {...props} className={cx("fx-proposal", className)} aria-busy={busy || undefined}>
      <div className="fx-proposal-head">
        <span className="fx-proposal-by">
          {icon}
          {label}
        </span>
        {meta != null ? <span className="fx-proposal-meta">{meta}</span> : null}
      </div>
      {diff ? <VersionDiff className="fx-proposal-diff" before={diff.before} after={diff.after} summary={false} /> : null}
      {children != null ? <div className="fx-proposal-body">{children}</div> : null}
      {buttons ? <div className="fx-proposal-actions">{buttons}</div> : null}
    </section>
  );
}
