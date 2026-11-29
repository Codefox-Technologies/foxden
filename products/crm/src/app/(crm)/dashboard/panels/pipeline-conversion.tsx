import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { GitBranch } from "lucide-react";
import { formatCentimes } from "@/common/money";
import type { PipelineWithStages, Stage } from "@/modules/pipelines/service";
import type { FunnelStage } from "@/modules/reporting/service";
import { EmptyState } from "@brand/react/feedback";
import { Aside, OutLink, Panel, ValueBars } from "../viz";

/**
 * One pipeline's stages in ladder order: what sits in each now, what it is
 * worth, and how many entered in the period (`funnelForPipeline`'s result).
 * Reports → Overview draws one per pipeline.
 */
export async function PipelineConversionPanel({
  pipeline,
  stages,
  period,
  clock,
}: {
  pipeline: Pick<PipelineWithStages, "name" | "slug" | "brandName"> & { stages: Pick<Stage, "id" | "slug">[] };
  stages: FunnelStage[];
  period: number;
  clock?: ReactNode;
}) {
  const t = await getTranslations("reports");
  // A pipeline and a stage slug are typed by a person in settings, so
  // they are encoded rather than pasted into the URL.
  const board = `/deals?pipeline=${encodeURIComponent(pipeline.slug)}`;
  const stageSlug = new Map(pipeline.stages.map((s) => [s.id, s.slug]));
  const openTotal = stages.reduce((sum, s) => sum + s.openCount, 0);
  return (
    <Panel
      icon={GitBranch}
      title={
        <>
          <span className="truncate">{pipeline.name}</span>
          <span className="text-sm font-normal text-muted-foreground">{t("pipelineDeals", { count: openTotal })}</span>
        </>
      }
      aside={
        <Aside>
          {clock}
          <span className="max-w-full truncate rounded-full border border-border px-2.5 py-0.5 font-medium">{pipeline.brandName}</span>
          <OutLink href={board}>{t("pipelineOpenBoard")}</OutLink>
        </Aside>
      }
    >
      {/* No rows would leave the heading and the note below it framing a hole. */}
      {stages.length === 0 ? (
        <EmptyState bare headingLevel={3} title={t("pipelineNoStages")} />
      ) : (
        /* Ladder order, so these are bars rather than a ranking: a pipeline
           read out of order is not a pipeline. The count and the money are
           live snapshots and only "entered" follows the period, which the
           card says rather than hiding in a hover tooltip. */
        <ValueBars
          rows={stages.map((stage) => {
            const meta = [
              // USD and AED are never added; both are shown.
              ...stage.values.map((v) => formatCentimes(v.valueCentimes, v.currency)),
              t("stageEntered", { count: stage.enteredInPeriod, days: period }),
            ].join(" · ");
            return {
              key: stage.stageId,
              label: stage.stageName,
              value: stage.openCount,
              valueLabel: stage.openCount,
              href: stageSlug.has(stage.stageId) ? `${board}&stage=${encodeURIComponent(stageSlug.get(stage.stageId)!)}` : undefined,
              meta,
              tip: `${stage.openCount} open\n${stage.stageName}`,
            };
          })}
        />
      )}
      <p className="mt-4 text-xs text-muted-foreground">{t("pipelineLiveNote")}</p>
    </Panel>
  );
}
