import "server-only";
import { and, eq, isNotNull } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { pipelineStages } from "@/db/schema";
import { defaultPipeline } from "@/modules/pipelines/service";
import { rungWords, type RungWords } from "@/modules/portal/ladder";
import { getSettings } from "@/modules/settings/registry";

/**
 * What this instance calls the rungs of the partner portal's ladder: an early rung takes its lead stage's
 * label where one is set, a deal rung the default pipeline's name for the stage with its role where that
 * is no longer the seed's (`rungWords`), and `portal_step_words` wins over both. Instance configuration,
 * not partner data, so read here, outside `modules/portal`, and named in the portal's import boundary. A
 * stage the instance added reaches a partner only as the stage their own deal sits in. The default
 * pipeline's words label every rung, whichever pipeline a deal is in.
 */
export async function portalRungWords(db: DbOrTx): Promise<RungWords> {
  const [settings, pipeline] = await Promise.all([getSettings(db), defaultPipeline(db)]);
  const stages = pipeline
    ? await db
        .select({ role: pipelineStages.role, name: pipelineStages.name, showsOwnName: pipelineStages.showsOwnName })
        .from(pipelineStages)
        .where(and(eq(pipelineStages.pipelineId, pipeline.id), isNotNull(pipelineStages.role)))
    : [];
  return rungWords(settings.leadStageLabels, stages, settings.portalStepWords);
}
