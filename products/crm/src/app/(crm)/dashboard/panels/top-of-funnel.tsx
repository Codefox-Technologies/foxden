import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { Activity } from "lucide-react";
import type { FunnelStageMetric, LeadsTrendPoint, TopOfFunnel } from "@/modules/reporting/service";
import { FluidSpark } from "@brand/react/FluidCharts";
import { Aside, ChangeRows, Legend, Panel, SplitBar, ValueBars } from "../viz";

/**
 * Activity in the period for one rep or the team (calls made and connected,
 * meetings booked and held, opportunities created), against the period before,
 * with twelve weeks of lead intake under it. It counts events, not companies:
 * each step is its own group, so it shows no conversion between them (Bastian's
 * PRD, section 8 item 3). Conversion is the Sales cycle funnel's.
 * Against the period before each step is Reports' dumbbell, on its own scale;
 * with nothing earlier to compare, plain bars.
 */
export async function TopOfFunnelPanel({
  funnel,
  trend,
  repLabel,
  period,
  clock,
}: {
  /** Its counts: the dashboard's builtin hands them over without the conversions. */
  funnel: Pick<TopOfFunnel, "earlierData"> & { stages: Array<Pick<FunnelStageMetric, "label" | "count" | "countDelta">> };
  trend: LeadsTrendPoint[];
  /** Whose funnel this is: a rep's name, or the team. */
  repLabel: string;
  period: number;
  /** Which dates it reads, as a chip. */
  clock?: ReactNode;
}) {
  // The built-in dashboard's namespace: `dashboard` is My Week's.
  const t = await getTranslations("dashboardPage");
  // Twelve weeks of intake, and how much of it has landed. `leadsTrend` returns
  // the converted count on every point and the panel used to drop it, which is
  // the difference between "we are capturing leads" and "any of it is working".
  const captured12 = trend.reduce((acc, w) => acc + w.captured, 0);
  const converted12 = trend.reduce((acc, w) => acc + w.converted, 0);
  const capturedByWeek = trend.map((w) => w.captured);
  // Before an instance's first record the earlier window holds nothing, so a
  // change would only repeat the count.
  const compared = funnel.earlierData && funnel.stages.every((s) => s.countDelta !== null);
  return (
    <Panel
      icon={Activity}
      title={t("activityTitle")}
      bodyClassName=""
      aside={
        <Aside>
          {clock}
          <span>
            {repLabel} · {funnel.earlierData ? t("funnelVsPrior", { days: period }) : t("funnelNoEarlierData")}
          </span>
        </Aside>
      }
    >
      {compared ? (
        <div className="py-2">
          <div className="px-5 py-2">
            <Legend items={[{ tone: "focus", label: t("thisPeriod") }, { tone: "ring", label: t("periodBefore") }]} />
          </div>
          <ChangeRows
            rows={funnel.stages.map((s) => {
              const previous = s.count - (s.countDelta ?? 0);
              return {
                key: s.label,
                label: s.label,
                current: s.count,
                previous,
                tip: t("stepTip", { count: s.count, previous, label: s.label }),
              };
            })}
          />
        </div>
      ) : (
        <div className="px-5 py-4">
          <ValueBars
            rows={funnel.stages.map((s) => ({
              key: s.label,
              label: s.label,
              value: s.count,
              valueLabel: s.count.toLocaleString("en-GB"),
              tip: `${s.count.toLocaleString("en-GB")}\n${s.label}`,
            }))}
          />
        </div>
      )}
      {capturedByWeek.length > 1 ? (
        <div className="space-y-3 border-t border-border px-5 py-4">
          <div>
            <div className="mb-1 flex items-baseline justify-between text-xs text-muted-foreground">
              <span>{t("capturedTitle")}</span>
              <span className="tabular-nums">{capturedByWeek[capturedByWeek.length - 1]} this week</span>
            </div>
            {/* The leads' own hue: the steps above are the pipeline's. */}
            <FluidSpark values={capturedByWeek} tone="leads" label={t("capturedLabel")} />
          </div>
          {/* The same twelve weeks as a cohort: a second sparkline would be
              normalised to its own scale and read as tall as the first,
              which is a lie about a number a tenth the size. */}
          {captured12 === 0 ? (
            <p className="text-xs text-muted-foreground">{t("capturedEmpty")}</p>
          ) : (
            <SplitBar
              label={t("capturedTitle")}
              parts={[
                { key: "converted", label: "Converted", count: converted12, tone: "good" },
                { key: "open", label: "Still in the bucket", count: captured12 - converted12, tone: "rest" },
              ]}
            />
          )}
        </div>
      ) : null}
    </Panel>
  );
}
