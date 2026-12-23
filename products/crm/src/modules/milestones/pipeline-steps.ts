import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { deals, optionListItems, pipelineStages, pipelines } from "@/db/schema";
import { leadStages, milestoneStepList, optionList, type OptionItem } from "@/modules/settings/option-lists";
import { MILESTONE_STEP_ROLES } from "@/modules/settings/option-roles";
import { defaultPipeline } from "@/modules/pipelines/service";
import { leadStageOfStep, MAIN_STEPS, type ListedStep, type StepRole } from "./steps";

/**
 * Rows of a pipeline's list `milestone_step:<pipelineId>` in `option_list_items`, marked by hand on its
 * opportunities. A new pipeline has none until an admin adds them.
 */

const roleOf = (role: string | null): StepRole | null =>
  (MILESTONE_STEP_ROLES as readonly string[]).includes(role ?? "") ? (role as StepRole) : null;

/** Active in order, then archived. */
export function pipelineSteps(db: DbOrTx, pipelineId: string): Promise<OptionItem[]> {
  return optionList(db, milestoneStepList(pipelineId));
}

/** Active only: what it can be marked with, and what fills in on it. */
export async function dealSteps(db: DbOrTx, dealId: string): Promise<ListedStep[]> {
  const [deal] = await db.select({ pipelineId: deals.pipelineId }).from(deals).where(eq(deals.id, dealId)).limit(1);
  if (!deal) return [];
  return (await pipelineSteps(db, deal.pipelineId)).filter((s) => s.active).map((s) => ({ key: s.key, label: s.label, role: roleOf(s.role ?? null) }));
}

/**
 * The pipelines in their order, each list in its own. `archived` keeps the archived ones too, because a
 * step taken off a list still names its old rows.
 */
export async function allSteps(db: DbOrTx, opts: { archived?: boolean } = {}): Promise<ListedStep[]> {
  const rows = await db
    .select({ key: optionListItems.key, label: optionListItems.label, role: optionListItems.role, active: optionListItems.active })
    .from(optionListItems)
    .innerJoin(pipelines, sql`${optionListItems.list} = 'milestone_step:' || ${pipelines.id}`)
    .orderBy(asc(pipelines.position), asc(pipelines.name), asc(optionListItems.position), asc(optionListItems.label));
  return rows.filter((r) => opts.archived || r.active).map((r) => ({ key: r.key, label: r.label, role: roleOf(r.role) }));
}

/**
 * The first pipeline's words where two name a step. The lead's side takes the workspace's lead stage
 * words.
 */
export async function stepLabels(db: DbOrTx): Promise<Map<string, string>> {
  const labels = new Map<string, string>();
  for (const s of await allSteps(db, { archived: true })) if (!labels.has(s.key)) labels.set(s.key, s.label);
  const stages = new Map((await leadStages(db)).map((st) => [st.key, st.label]));
  for (const step of MAIN_STEPS) {
    const word = stages.get(leadStageOfStep(step) ?? "");
    if (word && !labels.has(step)) labels.set(step, word);
  }
  // The opportunity's side takes the default pipeline's stage names by role.
  const pipeline = await defaultPipeline(db);
  if (pipeline) {
    const open = await db
      .select({ name: pipelineStages.name, role: pipelineStages.role, isWon: pipelineStages.isWon })
      .from(pipelineStages)
      .where(and(eq(pipelineStages.pipelineId, pipeline.id), isNull(pipelineStages.archivedAt)))
      .orderBy(asc(pipelineStages.position));
    const negotiation = open.find((st) => st.role === "negotiation")?.name;
    const won = open.find((st) => st.isWon)?.name;
    if (negotiation && !labels.has("negotiation")) labels.set("negotiation", negotiation);
    if (won && !labels.has("won")) labels.set("won", won);
  }
  return labels;
}
