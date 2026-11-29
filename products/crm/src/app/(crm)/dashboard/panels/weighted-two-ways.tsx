import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { Scale } from "lucide-react";
import { formatCentimes } from "@/common/money";
import type { CurrencyTotal, PipelineForecastComparison } from "@/modules/reporting/service";
import { EmptyState } from "@brand/react/feedback";
import { Aside, Legend, Panel, ValueBars } from "../viz";

/**
 * The two weightings against the same open pipeline: the stage probabilities
 * and the AI's. An AI panel: the page draws it only while AI is on.
 */
export async function WeightedTwoWaysPanel({ comparison, clock }: { comparison: PipelineForecastComparison; clock?: ReactNode }) {
  const t = await getTranslations("dashboardPage");
  return (
    <Panel
      icon={Scale}
      title="Open pipeline, weighted two ways"
      aside={
        <Aside>
          {clock}
          {comparison.openValues.length > 0 ? (
            <Legend items={[{ tone: "rest", label: t("openValue") }, { tone: "focus", label: t("weightedValue") }]} />
          ) : null}
        </Aside>
      }
    >
      {comparison.openValues.length > 0 ? (
        /* One chart per currency. The bars share one scale, so two currencies
           in the same chart made a ZAR pipeline's bars longer than a USD one's
           purely because a rand centime is a smaller unit — a comparison of
           two different things. Within a currency the pair still shares an
           `open` value, which is the whole point: the gap between the two
           accent bars is the disagreement between stage probability and the AI. */
        <div className="space-y-4">
          {comparison.openValues.map((open) => {
            const openValue = Number(open.valueCentimes);
            const find = (vs: CurrencyTotal[]) => vs.find((v) => v.currency === open.currency)?.valueCentimes ?? "0";
            const stageWeighted = find(comparison.standardWeightedValues);
            const claude = find(comparison.claudePredictedValues);
            return (
              <div key={open.currency}>
                {comparison.openValues.length > 1 ? (
                  <p className="mb-1.5 text-xs font-semibold text-muted-foreground">{open.currency}</p>
                ) : null}
                <ValueBars
                  rows={[
                    {
                      key: "stage",
                      label: "by stage probability",
                      value: openValue,
                      part: Number(stageWeighted),
                      valueLabel: formatCentimes(stageWeighted, open.currency),
                      meta: <>of {formatCentimes(open.valueCentimes, open.currency)} open</>,
                      tip: `${formatCentimes(stageWeighted, open.currency)}\nby stage probability`,
                    },
                    {
                      key: "ai",
                      label: "by AI",
                      value: openValue,
                      part: Number(claude),
                      valueLabel: formatCentimes(claude, open.currency),
                      meta: <>{comparison.predictionCoveragePct}% of open deals scored</>,
                      tip: `${formatCentimes(claude, open.currency)}\nby AI`,
                    },
                  ]}
                />
              </div>
            );
          })}
        </div>
      ) : (
        <EmptyState bare title="Nothing open to weight" hint="This pipeline has no open deals yet." />
      )}
    </Panel>
  );
}
