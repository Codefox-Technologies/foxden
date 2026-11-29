import type { CSSProperties, ReactNode } from "react";
import Link from "next/link";
import { Check, X, type LucideIcon } from "lucide-react";
import { cx, formatDate } from "@/components/ui";
import {
  NOT_PROCEEDING,
  ON_HOLD,
  REFERRAL_PHASES,
  endedPhaseIndex,
  referralPhase,
  type ReferralPhase,
  type RungWords,
} from "@/modules/portal/ladder";
import type { PortalReferral } from "@/modules/portal/repository";
import styles from "../portal.module.css";

/*
 * The pieces every signed-in portal screen draws the same way: a card with its
 * head, a strip of numbers, and the four-step journey at two sizes.
 */

/** A card: its title, what it offers beside it, then the body. */
export function Section({
  title,
  aside,
  id,
  children,
  className,
}: {
  title: ReactNode;
  aside?: ReactNode;
  id?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section id={id} className={cx("fx-card overflow-hidden", id && "scroll-mt-24", className)}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border px-5 py-3.5">
        <h2 className="text-base font-semibold">{title}</h2>
        {aside ? <div className="text-sm text-muted-foreground">{aside}</div> : null}
      </div>
      {children}
    </section>
  );
}

interface StripItem {
  key: string;
  icon: LucideIcon;
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  href?: string;
}

/** Numbers in one strip, drawn like the CRM's record pages: the accent rule on top. */
export function Strip({ label, items }: { label: string; items: StripItem[] }) {
  return (
    <section
      aria-label={label}
      className={cx("fx-card overflow-hidden", styles.strip)}
      style={{ "--cols": items.length } as CSSProperties}
    >
      {items.map((m) => {
        const body = (
          <>
            <div className={styles.stripLabel}>
              <m.icon size={15} aria-hidden />
              {m.label}
            </div>
            <div className={styles.stripValue}>{m.value}</div>
            {m.hint ? <div className={styles.stripHint}>{m.hint}</div> : null}
          </>
        );
        return m.href ? (
          <Link key={m.key} href={m.href} data-metric={m.key} className={cx(styles.stripLink, "block transition-colors")}>
            {body}
          </Link>
        ) : (
          <div key={m.key} data-metric={m.key}>
            {body}
          </div>
        );
      })}
    </section>
  );
}

type StepState = "done" | "current" | "upcoming" | "won" | "lost";

interface JourneyStep {
  phase: ReferralPhase;
  state: StepState;
  /** The date we recorded for it, where we have one. Never guessed. */
  date: string | null;
  /** Under the current step: the finer stage it is at ("Proposal & commercials"). */
  detail: string | null;
}

/**
 * Where one referral is on the four steps. The phase it is in is current, the
 * ones before it done. A won referral ends green; one that stopped ends red,
 * after the furthest step we can prove it reached (`endedPhaseIndex`).
 */
export function journeySteps(
  referral: PortalReferral,
  words: RungWords,
  rungWord: (stage: string) => string,
): JourneyStep[] {
  const ended = referral.stage === NOT_PROCEEDING;
  const won = referral.stage === "won";
  const at = ended ? endedPhaseIndex(referral) : REFERRAL_PHASES.indexOf(referralPhase(referral.stage) as never);
  const dates: Record<string, string | null> = {
    submitted: referral.reachedOn.received ?? null,
    contacted: null,
    discussion: referral.reachedOn.discovery_held ?? referral.reachedOn.qualified ?? null,
    won: referral.reachedOn.won ?? null,
  };
  // The step it sits at, in the instance's word for it, where that says more
  // than the phase does: "Proposal & commercials" under In discussion.
  const detail =
    referral.stage === ON_HOLD
      ? rungWord(ON_HOLD)
      : referralPhase(referral.stage) === "submitted" || referral.stage === "in_contact" || won || ended
        ? null
        : (referral.stageName ?? words[referral.stage] ?? rungWord(referral.stage));
  return REFERRAL_PHASES.map((phase, i): JourneyStep => {
    if (won) return { phase, state: i === 3 ? "won" : "done", date: dates[phase] ?? null, detail: null };
    if (ended) {
      if (i === 3) return { phase: NOT_PROCEEDING, state: "lost", date: referral.endedOn, detail: null };
      return { phase, state: i <= at ? "done" : "upcoming", date: i <= at ? (dates[phase] ?? null) : null, detail: null };
    }
    return {
      phase,
      state: i < at ? "done" : i === at ? "current" : "upcoming",
      date: i <= at ? (dates[phase] ?? null) : null,
      detail: i === at ? detail : null,
    };
  });
}

/** The four steps, large: on a referral's own page. */
export function Journey({
  label,
  steps,
  phaseWord,
}: {
  label: string;
  steps: JourneyStep[];
  phaseWord: (phase: ReferralPhase) => string;
}) {
  return (
    <ol className={styles.journey} aria-label={label}>
      {steps.map((s, i) => (
        <li
          key={s.phase}
          className={styles.step}
          data-state={s.state}
          data-line={i > 0 && s.state !== "upcoming" && s.state !== "lost" ? "solid" : undefined}
          aria-current={s.state === "current" ? "step" : undefined}
        >
          <span className={styles.marker} aria-hidden>
            {s.state === "done" || s.state === "won" ? (
              <Check size={14} strokeWidth={2.5} />
            ) : s.state === "lost" ? (
              <X size={14} strokeWidth={2.5} />
            ) : (
              i + 1
            )}
          </span>
          <div className={styles.stepLabel}>{phaseWord(s.phase)}</div>
          {s.detail ? <div className={styles.stepMeta}>{s.detail}</div> : null}
          {s.date ? <div className={styles.stepMeta}>{formatDate(s.date)}</div> : null}
        </li>
      ))}
    </ol>
  );
}

/** The four steps at row size, with the step's name beside them. */
export function MiniJourney({ steps, label }: { steps: JourneyStep[]; label: string }) {
  return (
    <span className={styles.mini} role="img" aria-label={label}>
      {steps.map((s) => (
        <span
          key={s.phase}
          data-on={s.state === "done" || s.state === "current" ? "" : undefined}
          data-won={s.state === "won" ? "" : undefined}
          data-lost={s.state === "lost" ? "" : undefined}
        />
      ))}
    </span>
  );
}

/** Where a referral stands, in one phrase: the step, or the finer stage within it. */
export function standing(steps: JourneyStep[], phaseWord: (phase: ReferralPhase) => string): string {
  const last = steps[steps.length - 1]!;
  if (last.state === "won" || last.state === "lost") return phaseWord(last.phase);
  const current = steps.find((s) => s.state === "current") ?? steps[0]!;
  return current.detail ? `${phaseWord(current.phase)} · ${current.detail}` : phaseWord(current.phase);
}
