import { recordWords } from "@/lib/record-words";
import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { Layers } from "lucide-react";
import { formatCentimes } from "@/common/money";
import type { PipelineByStage } from "@/modules/reporting/service";
import { EmptyState } from "@brand/react/feedback";
import { Aside, Legend, Panel, ValueBars } from "../viz";

/**
 * One pipeline's open value by stage, against what it is worth after each
 * stage's probability. `pipelineName` is null on an instance with no pipeline.
 */
export async function PipelineByStagePanel({
  pipeline,
  pipelineName,
  clock,
}: {
  pipeline: PipelineByStage;
  pipelineName: string | null;
  /** Which clock it reads, as a chip: now. */
  clock?: ReactNode;
}) {
  const t = await getTranslations("dashboardPage");
  // A stage with nothing open contributes no currency row, so `stages` can be
  // full while the bars are empty: a pipeline whose deals are all won/lost, or a
  // freshly stood-up instance, painted the heading and the legend over blank
  // space. One flag drives both halves, so they can never both render —
  // counted rather than summed, since a stage whose open deals carry no value
  // yet has an empty `values` too and is still open.
  const anyOpen = pipeline.stages.some((s) => s.openCount > 0);
  // The currency to print a zero in. Null on a pipeline whose open deals have no
  // value at all — better a dash than "$0.00" on a workspace that bills in ZAR.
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
      {/* One row per stage per currency: a bar that mixed ZAR and USD would
          be a length nobody could read. The grey bar is the open value, the
          accent inside it what it is worth after the stage's probability — the
          gap between them is the answer to "how much of that do we believe". */}
      <ValueBars
        rows={pipeline.stages.flatMap((stage) => {
          // An empty stage has no currency row at all, so it used to vanish
          // from the chart — a funnel missing a step reads as a funnel that
          // hasn't got one. Draw it at zero, and only while the pipeline has
          // something open somewhere; otherwise the card falls through to
          // the empty state below rather than to a row of blank rails.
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
