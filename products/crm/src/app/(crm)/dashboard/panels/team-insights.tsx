import type { ReactNode } from "react";
import Link from "next/link";
import { Lightbulb, Sparkles } from "lucide-react";
import { MachineLine } from "@brand/react/MachineLine";
import type { TeamNarrative } from "@/modules/insights/service";
import type { PredictionAccuracy, TargetProgress } from "@/modules/reporting/service";
import { cx } from "@/components/ui";
import { repsWithSeveralTargets, teamLikelihood, type CoverageBands } from "../targets";
import { Aside, Panel, ValueBars } from "../viz";
import { pctLabel } from "./format";

const toneClass = (tone: "good" | "warning" | "serious" | "neutral") =>
  ({
    good: "text-success-700",
    warning: "text-accent-700",
    serious: "text-danger-700",
    neutral: "text-foreground",
  })[tone];

/**
 * Team insights (brief §12, §13, §26), computed from the targets the page
 * already fetched. The AI's narrative and its prediction accuracy are the AI
 * parts, drawn only while `ai` is on. Its "largest funnel constraint" is gone:
 * it ranked the activity panel's conversions, which compare a different group
 * at each step (Bastian's PRD, section 8 item 3); conversion comes only
 * from the Sales cycle funnel now.
 */
export function TeamInsightsPanel({
  ai,
  narrative,
  accuracy,
  targets,
  period,
  repHref,
  clock,
  bands,
  bandsEdit,
}: {
  ai: boolean;
  narrative: TeamNarrative | null;
  accuracy: PredictionAccuracy | null;
  targets: TargetProgress;
  period: number;
  /** Where a rep's name leads: the same page with the funnel on that rep. */
  repHref: (ownerId: string) => string;
  clock?: ReactNode;
  /** What counts as on track and at risk (`coverage_bands`). */
  bands: CoverageBands;
  /** An admin's pencil for the bands. */
  bandsEdit?: ReactNode;
}) {
  const underCoveredReps = targets.reps.filter(
    (r) => r.pipelineCoveragePct !== null && r.pipelineCoveragePct < bands.onTrack,
  );
  const severalTargets = repsWithSeveralTargets(targets.reps);
  const likelihood = teamLikelihood(targets.teamByCurrency, bands);
  return (
    <Panel icon={ai ? Sparkles : Lightbulb} title={ai ? "AI team insights" : "Team insights"} aside={clock ? <Aside>{clock}</Aside> : undefined}>
      {ai && narrative && (
        // Machine-written, so it says so in the suite's one voice for it (den canon v9, 7.6), and under
        // v9 it sits on the panel: a machine's text has no colour of its own, and the accent is never one.
        <div className="mb-4 rounded-lg border-l-2 border-l-[var(--fx-accent)] bg-[var(--fx-accent-soft)] px-3 py-2 v9:border-l-[var(--fx-line-strong)] v9:bg-[var(--fx-panel)]">
          <p className="text-sm leading-relaxed text-foreground">{narrative.narrative}</p>
          <MachineLine className="mt-1" when={narrative.generatedOn}>from the team&apos;s targets and pipeline</MachineLine>
        </div>
      )}
      <dl className="space-y-4 text-sm">
        <div>
          <dt className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>Target attainment likelihood · on track from {bands.onTrack}% coverage, at risk from {bands.atRisk}%</span>
            {bandsEdit}
          </dt>
          {likelihood.length === 0 ? (
            <dd className="font-medium">No team target set</dd>
          ) : (
            likelihood.map((l) => (
              <dd key={l.currency} className={cx("font-medium", toneClass(l.tone))}>
                {l.label}
              </dd>
            ))
          )}
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Reps with insufficient coverage</dt>
          <dd>
            {underCoveredReps.length === 0 ? (
              "All covered"
            ) : (
              // Each name is a link that pivots the funnel onto that rep,
              // which is the next thing anybody reading this row wants.
              <span className="flex flex-wrap gap-1.5">
                {underCoveredReps.map((r) => (
                  <Link
                    key={`${r.ownerId}|${r.currency}`}
                    href={repHref(r.ownerId ?? "")}
                    scroll={false}
                    className="fx-press inline-flex items-center gap-1 rounded-full border border-border bg-card px-2 py-0.5 text-xs hover:border-accent-300 hover:text-accent-700"
                  >
                    {r.name ?? r.ownerId}
                    {severalTargets.has(r.ownerId) ? (
                      <span className="text-muted-foreground">{r.currency}</span>
                    ) : null}
                    <span className="tabular-nums text-muted-foreground">
                      {pctLabel(r.pipelineCoveragePct)}
                    </span>
                  </Link>
                ))}
              </span>
            )}
          </dd>
        </div>
        {ai && accuracy ? (
          <div>
            <dt className="mb-2 text-xs text-muted-foreground">Prediction accuracy ({period}d)</dt>
            <dd>
              {accuracy.scoredDeals === 0 ? (
                "No closed deals scored yet"
              ) : (
                <>
                  {/* The calibration gap is the story: what Claude gave the
                      deals we won against what it gave the ones we lost.
                      Both are percentages on the same 0–100 rail, so the
                      distance between the two bars IS the gap. */}
                  {(accuracy.avgProbWon ?? 0) + (accuracy.avgProbLost ?? 0) <= 0 ? (
                    <p className="text-xs text-muted-foreground">{accuracy.scoredDeals} scored, no probabilities recorded.</p>
                  ) : (
                    <ValueBars
                      max={100}
                      rows={[
                        {
                          key: "won",
                          label: "Predicted on deals we won",
                          value: accuracy.avgProbWon ?? 0,
                          valueLabel: pctLabel(accuracy.avgProbWon),
                          tone: "good",
                          // An average over one deal draws exactly like the
                          // same average over forty, so each bar carries its n.
                          meta: `${accuracy.wonCount} ${accuracy.wonCount === 1 ? "deal" : "deals"}`,
                          tip: `${pctLabel(accuracy.avgProbWon)}\nPredicted on deals we won`,
                        },
                        {
                          key: "lost",
                          label: "Predicted on deals we lost",
                          value: accuracy.avgProbLost ?? 0,
                          valueLabel: pctLabel(accuracy.avgProbLost),
                          tone: "bad",
                          meta: `${accuracy.lostCount} ${accuracy.lostCount === 1 ? "deal" : "deals"}`,
                          tip: `${pctLabel(accuracy.avgProbLost)}\nPredicted on deals we lost`,
                        },
                      ]}
                    />
                  )}
                  <p className="mt-2 text-xs text-muted-foreground">
                    {accuracy.avgProbWon !== null && accuracy.avgProbLost !== null
                      ? `${Math.round(accuracy.avgProbWon - accuracy.avgProbLost)} points apart · `
                      : ""}
                    Brier {accuracy.brierScore ?? "—"} (lower is better) · {accuracy.scoredDeals} deals
                  </p>
                </>
              )}
            </dd>
          </div>
        ) : null}
      </dl>
    </Panel>
  );
}
