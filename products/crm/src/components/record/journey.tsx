"use client";

import type { CSSProperties, ReactNode } from "react";
import { Check, ChevronDown, History, Minus, X } from "lucide-react";
import { Menu, MenuContent, MenuTrigger } from "@brand/react/Popover";
import { buttonClass } from "@brand/react/controls";
import { cx } from "@/components/ui";
import type { JourneyState } from "@/modules/leads/detail-summary";
import styles from "./record.module.css";

/** Where a step stands; `won` and `lost` are an opportunity's outcome. */
export type TrackState = JourneyState | "won" | "lost";

export interface TrackStep {
  key: string;
  /** The stage's name, as this instance calls it, printed as written. */
  label: ReactNode;
  state: TrackState;
  /** The stage's fixed weight, 0 to 100, beside its name. */
  weight?: number | null;
  /** "24 Sept · 14d": when the record reached it and how long it stayed. */
  meta?: ReactNode;
  /** A line in red under it: where a lost opportunity left the pipeline. */
  alert?: string | null;
}

// The line into a step: solid once the record has been there, dashed into a
// stage it skipped. The phone draws the same line out of the step above.
const line = (state: TrackState) =>
  state === "done" || state === "current" || state === "won" ? "solid" : state === "skipped" ? "skipped" : "todo";

/**
 * The stage journey both record pages draw at the foot of their header: each
 * stage with the day the record reached it and how long it stayed, then where
 * the stages lead (the opportunity, or the outcome). It only shows; the way
 * forward sits beside it (`StageControls`).
 */
export function JourneyTrack({ label, steps, pending }: { label: string; steps: TrackStep[]; pending?: boolean }) {
  return (
    <ol
      className={cx(styles.steps, "xl:flex-1", pending && "opacity-60")}
      style={{ "--steps": steps.length } as CSSProperties}
      aria-label={label}
    >
      {steps.map((s, i) => (
        <li
          key={s.key}
          className={styles.step}
          data-state={s.state}
          data-line={i === 0 ? undefined : line(s.state)}
          data-next={i + 1 < steps.length ? line(steps[i + 1]!.state) : undefined}
          aria-current={s.state === "current" ? "step" : undefined}
        >
          <div className={styles.stepHead}>
            <span className={styles.marker} aria-hidden>
              {s.state === "done" || s.state === "won" ? (
                <Check size={14} strokeWidth={2.5} />
              ) : s.state === "lost" ? (
                <X size={14} strokeWidth={2.5} />
              ) : s.state === "skipped" ? (
                <Minus size={14} />
              ) : (
                i + 1
              )}
            </span>
            <span className={styles.stepLabel}>
              {s.label}
              {s.weight != null ? <span className={styles.weight}>{s.weight}%</span> : null}
            </span>
          </div>
          {s.meta ? <div className={styles.stepMeta}>{s.meta}</div> : null}
          {s.alert ? <p className={cx(styles.stepMeta, styles.lostHere)}>{s.alert}</p> : null}
        </li>
      ))}
    </ol>
  );
}

/**
 * The way forward beside the journey, the same on both pages: the next move as
 * one button, every other stage in "Change stage", and History.
 */
export function StageControls({
  primary,
  change,
  history,
  pending,
}: {
  /** The next move: "Move to <stage>", or Convert. */
  primary?: ReactNode;
  /** The menu's name and its items. */
  change?: { label: string; items: ReactNode } | null;
  history?: { label: string; open: () => void } | null;
  pending?: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 xl:min-w-56 xl:flex-col xl:items-stretch">
      {primary}
      <div className="flex flex-wrap gap-2 xl:[&>*]:flex-1">
        {change ? (
          <Menu>
            <MenuTrigger className={buttonClass({ size: "sm", className: "whitespace-nowrap" })} disabled={pending}>
              {change.label}
              <ChevronDown className="size-3.5" aria-hidden />
            </MenuTrigger>
            <MenuContent align="end" aria-label={change.label}>
              {change.items}
            </MenuContent>
          </Menu>
        ) : null}
        {history ? (
          <button
            type="button"
            className={buttonClass({ size: "sm", variant: "ghost", className: "whitespace-nowrap" })}
            onClick={history.open}
          >
            <History className="size-3.5" aria-hidden />
            {history.label}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The steps as they will read once a move to step `to` lands: drawn while the
 * move saves, so the track answers the click at once (Dorian: actions
 * that need the network "feel sluggish and jerky"). The page the move sends
 * back replaces them, and a refused move puts the old ones back by itself.
 */
export function movedTo<S extends { state: TrackState; meta?: ReactNode }>(steps: S[], to: number): S[] {
  const at = steps.findIndex((s) => s.state === "current");
  return steps.map((s, i) =>
    i > to
      ? ({ ...s, state: "upcoming", meta: null } as S)
      : i === to
        ? ({ ...s, state: "current", meta: null } as S)
        : ({ ...s, state: i === at || s.state === "done" ? "done" : s.state === "upcoming" ? "skipped" : s.state } as S),
  );
}
