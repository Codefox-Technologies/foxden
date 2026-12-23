import { getTranslations } from "next-intl/server";
import { formatDays, type RecordCycle } from "@/modules/reporting/cycle-times";
import { Badge, cx, formatDate } from "@/components/ui";
import { barFraction } from "@codefox/shared/charts/geometry";
import type { VizFamily } from "@/common/tones";
import { RecordCard } from "./parts";

/** `family`: whose stages these are; the current one's bar wears that hue, the pipeline's by default. */
export async function StageTimesCard({ cycle, locale, family }: { cycle: RecordCycle; locale?: string; family?: VizFamily }) {
  if (cycle.steps.length === 0) return null;
  const t = await getTranslations("record.stageTimes");
  const peak = Math.max(0, ...cycle.steps.map((s) => s.days));
  const startedOn = formatDate(cycle.startedAt, locale);
  const startLabel = cycle.steps.find((s) => s.key === cycle.start)?.label;
  const from = cycle.start === "opened" || !startLabel ? t("fromOpening", { date: startedOn }) : t("fromStep", { step: startLabel, date: startedOn });
  const to = cycle.endedAt
    ? t(cycle.outcome === "won" ? "toWon" : cycle.outcome === "lost" ? "toLost" : "until", { date: formatDate(cycle.endedAt, locale) })
    : null;
  return (
    <RecordCard title={t("title")} id="stage-times">
      <ol data-viz={family} className="space-y-2.5 px-5 py-4">
        {cycle.steps.map((step) => (
          <li key={step.key}>
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className={cx("flex min-w-0 items-center gap-1.5", step.current ? "font-semibold" : "text-foreground/80")}>
                <span className="truncate">{step.label}</span>
                {step.current ? <Badge tone="outline">{t("now")}</Badge> : null}
              </span>
              <span className="shrink-0 font-medium tabular-nums">{t("days", { n: formatDays(step.days) })}</span>
            </div>
            {peak > 0 ? (
              <div aria-hidden className="mt-1 h-1 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full"
                  style={{
                    width: `${Math.max(barFraction(step.days, peak) * 100, step.days > 0 ? 2 : 0)}%`,
                    background: step.current ? "var(--viz-focus)" : "var(--chart-4)",
                  }}
                />
              </div>
            ) : null}
          </li>
        ))}
      </ol>
      <div className="border-t border-border px-5 py-3">
        <p className="flex items-baseline justify-between gap-3 text-sm">
          <span className="text-muted-foreground">{cycle.endedAt ? t("total") : t("totalSoFar")}</span>
          <strong className="tabular-nums">{t("days", { n: formatDays(cycle.totalDays) })}</strong>
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          {from}
          {to ? ` ${to}` : null}
        </p>
      </div>
    </RecordCard>
  );
}
