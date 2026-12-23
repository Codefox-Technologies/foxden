import { recordWords } from "@/lib/record-words";
import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { Layers } from "lucide-react";
import { formatCentimes } from "@/common/money";
import type { PipelineByStage } from "@/modules/reporting/service";
import { EmptyState } from "@brand/react/feedback";
import { Aside, Legend, Panel, ValueBars } from "../viz";

/** `pipelineName` is null on an instance with no pipeline. */
export async function PipelineByStagePanel({
  pipeline,
  pipelineName,
  clock,
}: {
  pipeline: PipelineByStage;
  pipelineName: string | null;
  clock?: ReactNode;
}) {
  const t = await getTranslations("dashboardPage");
  // `stages` can be full while the bars are empty. One flag drives both halves, counted rather than summed:
  // a stage whose open deals carry no value is still open.
  const anyOpen = pipeline.stages.some((s) => s.openCount > 0);
  // Null on a pipeline whose open deals have no value: a dash rather than a zero in the wrong currency.
  const pipelineCurrency = pipeline.totalOpen[0]?.currency ?? null;
  return (
    <Panel
      icon={Layers}
      title="Open pipeline by stage"
      aside={
        <Aside>
          {clock}
          {pipelineName ? <span>{pipelineName}</span> : null}
        </Aside>
      }
    >
      {anyOpen ? (
        <div className="mb-3">
          <Legend items={[{ tone: "rest", label: t("openValue") }, { tone: "focus", label: t("weightedValue") }]} />
        </div>
      ) : null}
      {/*
       * One row per stage per currency. The grey bar is the open value, the accent inside it the value after the
       * stage's probability.
       */}
      <ValueBars
        rows={pipeline.stages.flatMap((stage) => {
          // An empty stage has no currency row, so it is drawn at zero, and only while the pipeline has something
          // open somewhere.
          if (stage.values.length === 0)
            return anyOpen
              ? [
                  {
                    key: stage.stageSlug,
                    label: stage.stageName,
                    value: 0,
                    part: 0,
                    valueLabel: pipelineCurrency ? formatCentimes("0", pipelineCurrency) : "—",
                    meta: <span className="text-muted-foreground/60">{stage.openCount} open</span>,
                    tip: `${stage.openCount} open\n${stage.stageName}`,
                  },
                ]
              : [];
          return stage.values.map((v) => {
            const weighted = stage.weightedValues.find((w) => w.currency === v.currency)?.valueCentimes ?? "0";
            const label = stage.values.length > 1 ? `${stage.stageName} · ${v.currency}` : stage.stageName;
            return {
              key: `${stage.stageSlug}-${v.currency}`,
              label,
              value: Number(v.valueCentimes),
              part: Number(weighted),
              valueLabel: formatCentimes(v.valueCentimes, v.currency),
              meta: (
                <span>
                  {stage.openCount} open ·{" "}
                  {stage.probability !== null ? (
                    <>weighted at {stage.probability}%</>
                  ) : (
                    <span className="text-muted-foreground/60">no probability set</span>
                  )}
                </span>
              ),
              tip: `${formatCentimes(weighted, v.currency)} weighted of ${formatCentimes(v.valueCentimes, v.currency)}\n${label}`,
            };
          });
        })}
      />
      {!anyOpen ? (
        <EmptyState
          bare
          title={(await recordWords())("No open opportunities")}
          hint={
            pipelineName !== null
              ? t("nothingOpenHint", { pipeline: pipelineName })
              : "This instance has no pipeline yet. Run npm run db:bootstrap on its server to set one up."
          }
        />
      ) : null}
    </Panel>
  );
}
