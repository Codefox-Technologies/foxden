import "server-only";
import { and, eq, isNotNull } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { pipelineStages } from "@/db/schema";
import { defaultPipeline } from "@/modules/pipelines/service";
import { rungWords, type RungWords } from "@/modules/portal/ladder";
import { getSettings } from "@/modules/settings/registry";

/**
 * What this instance calls the rungs of the Partner Portal's ladder.
 *
 * The portal's catalogue words were written for one pipeline. A reseller whose
 * middle step is a site survey sets `lead_stage_labels`, renames its proposal
 * stage to "Quotation", and its own screens say both. Its partners are
 * third parties, and they read the catalogue's "Discovery booked" and
 * "Proposal & commercials" on the same referrals. Now an early rung takes its
 * lead stage's label where one is set, and a deal rung the default pipeline's
 * name for the stage with its role where that is no longer the seed's (see `rungWords`). An
 * instance that changed neither reads exactly as before. A step's own word
 * (`portal_step_words`, set on Settings → Options) wins over both.
 *
 * Both are instance configuration rather than partner data: `app_settings`,
 * and the names of the stages the deal rungs stand for. Like the brand name in
 * `portal-brand.ts`, they are read here, outside `modules/portal`, and named in
 * the portal's import boundary. Only those stages are read. A stage the
 * instance added reaches a partner only as the stage their own deal sits in
 * (`PortalReferral.stageName`).
 *
 * ponytail: the default pipeline's words label every rung. A deal in a second
 * pipeline still shows its own stage's name on its badge and its current step;
 * read words per pipeline if partners' deals ever span two pipelines named
 * differently.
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
