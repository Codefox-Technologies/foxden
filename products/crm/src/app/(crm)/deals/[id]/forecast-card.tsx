import type { ReactNode } from "react";
import { MachineLine } from "@brand/react/MachineLine";
import { getTranslations } from "next-intl/server";
import type { DealPredictionRow } from "@/modules/predictions/service";
import { Badge, type BadgeTone, formatDate, timeAgo } from "@/components/ui";
import { FluidDelta, FluidGauge, FluidSpark } from "@brand/react/FluidCharts";
import { RecordCard } from "@/components/record/parts";

const RISK_TONE: Record<string, BadgeTone> = {
  low: "good",
  medium: "warning",
  high: "serious",
};

const GAUGE_TONE = { low: "success", medium: "warning", high: "danger" } as const;

/**
 * What Claude makes of this opportunity.
 *
 * The prediction has existed since the dashboard was built: it feeds the
 * riskiest-deals panel and three MCP tools, and the one page it was never
 * shown on is the deal's own. So a rep saw "this deal is at risk" on a
 * dashboard and had nowhere to go and read why.
 *
 * The number that matters is not the probability on its own but the gap
 * between it and what the stage says — "the model reads 62% where Discovery is
 * fixed at 40%" is a reason to act; "62%" is a fact to nod at. Hence the
 * delta against `stageProbability` rather than a bare dial, and the sparkline
 * of the readings before it, so a deal quietly sliding for a month looks
 * different from one that has always been a coin toss.
 */
export async function ForecastCard({
  predictions,
  stageName,
  stageProbability,
  locale,
  edit,
}: {
  /** Newest first, as `listPredictions` returns them. */
  predictions: DealPredictionRow[];
  stageName: string;
  stageProbability: number | null;
  locale: string;
  /** An admin's pencil for the model and its variation (REP-15); null for anyone else. */
  edit?: ReactNode;
}) {
  const t = await getTranslations("deals.forecast");
  const latest = predictions[0];

  if (!latest) {
    return (
      <RecordCard title={t("title")} head={edit}>
        <p className="px-5 py-4 text-sm text-muted-foreground">
          <span className="font-medium text-foreground">{t("empty")}.</span> {t("emptyHint")}
        </p>
      </RecordCard>
    );
  }

  const tone = GAUGE_TONE[latest.riskLevel as keyof typeof GAUGE_TONE] ?? "accent";
  // Oldest first, so the line reads left to right like every other trend on
  // the app. One reading is a dot, not a trend — `Spark` draws nothing.
  const drift = [...predictions].reverse().map((p) => p.closeProbability);

  return (
    <RecordCard title={t("title")} head={<><Badge tone={RISK_TONE[latest.riskLevel] ?? "neutral"}>{t(`risk.${latest.riskLevel}`)}</Badge>{edit}</>}>
      <div className="space-y-3 px-5 py-4">

      <FluidGauge pct={latest.closeProbability} tone={tone} caption={t("closeProbability")} />

      <div className="flex flex-wrap items-center justify-center gap-2 text-xs text-muted-foreground">
        {stageProbability !== null ? (
          <>
            <FluidDelta value={latest.closeProbability - stageProbability} suffix="%" />
            <span>{t("versusStage", { stage: stageName, pct: stageProbability })}</span>
          </>
        ) : (
          <span>{t("noStageWeight", { stage: stageName })}</span>
        )}
      </div>

      {drift.length > 1 ? (
        <div>
          <FluidSpark values={drift} tone={tone} label={t("drift", { count: drift.length })} />
          <p className="mt-1 text-xs text-muted-foreground">{t("drift", { count: drift.length })}</p>
        </div>
      ) : null}

      <p className="text-xs text-muted-foreground">
        {latest.predictedClose
          ? t("predictedClose", { date: formatDate(latest.predictedClose, locale) })
          : t("noPredictedClose")}
      </p>

      {latest.topRiskFactors.length > 0 ? (
        <FactorList title={t("risks")} items={latest.topRiskFactors} mark="text-danger-600" />
      ) : null}
      {latest.topPositiveFactors.length > 0 ? (
        <FactorList title={t("positives")} items={latest.topPositiveFactors} mark="text-success-600" />
      ) : null}

      {latest.recommendedAction ? (
        <div className="border-t border-border pt-3">
          <p className="text-xs font-medium text-muted-foreground">{t("action")}</p>
          <p className="mt-0.5 text-sm text-foreground">{latest.recommendedAction}</p>
        </div>
      ) : null}

      {/* The forecast is machine-written: the suite's one voice for it (den canon v9, 7.6). */}
      <MachineLine when={t("asOf", { ago: timeAgo(latest.createdAt, locale) })} dateTime={new Date(latest.createdAt).toISOString()}>
        {t("confidence", { level: latest.confidence })}
      </MachineLine>
      </div>
    </RecordCard>
  );
}

function FactorList({ title, items, mark }: { title: string; items: string[]; mark: string }) {
  return (
    <div>
      <p className="text-xs font-medium text-muted-foreground">{title}</p>
      <ul className="mt-1 space-y-0.5">
        {items.map((item) => (
          <li key={item} className="flex gap-1.5 text-xs text-foreground/80">
            <span aria-hidden className={mark}>
              •
            </span>
            <span className="min-w-0">{item}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
