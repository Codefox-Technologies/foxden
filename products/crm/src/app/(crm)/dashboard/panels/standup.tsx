import type { ReactNode } from "react";
import { Target, type LucideIcon } from "lucide-react";
import { formatCentimes } from "@/common/money";
import type { StandupBuiltinId, StandupData, StandupFigure } from "@/modules/dashboards/standup";
import { Metric } from "../viz";
import { pctLabel } from "./format";

const ICONS: Record<StandupBuiltinId, LucideIcon> = {
  pipeline_coverage: Target,
};


/** "6 Oct" or "6 to 10 Oct": the days a figure counts, as the dashboards print them. */
function daysLabel(period: { from: string; to: string }): string {
  const day = (date: string, month: boolean) =>
    new Intl.DateTimeFormat("en-GB", { day: "numeric", ...(month ? { month: "short" } : {}), timeZone: "UTC" }).format(
      new Date(`${date}T00:00:00Z`),
    );
  if (period.from === period.to) return day(period.from, true);
  const sameMonth = period.from.slice(0, 7) === period.to.slice(0, 7);
  return `${day(period.from, !sameMonth)} to ${day(period.to, true)}`;
}

function figureText(figure: StandupFigure): string {
  if (figure.coverage) {
    // One per target currency: there is no rate to fold an AED target into a USD one.
    return figure.coverage.length ? figure.coverage.map((c) => (c.pct === null ? "Target met" : pctLabel(c.pct))).join(" · ") : "No target set";
  }
  return (figure.value ?? 0).toLocaleString("en-GB");
}

/** The change in percent of the earlier count; none for coverage, or from zero. */
function standupChange(now: StandupFigure, before: StandupFigure | undefined): number | null {
  if (!before || now.value === null || before.value === null || before.value === 0) return null;
  return Math.round(((now.value - before.value) / before.value) * 100);
}

/** One of the weekly standup's numbers, under its own title, against the same working days before when compared. */
export function StandupPanel({ data, title, aside }: { data: StandupData; title: string; aside?: ReactNode }) {
  const before = data.previous;
  const coverage = data.coverage;
  const hint = coverage
    ? coverage
        .map((c) => `${formatCentimes(c.closingCentimes, c.currency)} closing of ${formatCentimes(c.remainingCentimes, c.currency)} still to win`)
        .join(" · ") || "Set a quarterly target on Settings, Sales targets"
    : before
      ? `${daysLabel(before.period)}: ${figureText(before)}`
      : undefined;
  return (
    <Metric
      label={title}
      icon={ICONS[data.builtin]}
      value={figureText(data)}
      {...(before && data.value !== null ? { delta: { value: standupChange(data, before), suffix: "%" } } : {})}
      hint={hint}
      href={data.href}
      aside={aside}
    />
  );
}
