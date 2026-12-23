import { and, asc, eq, gte, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { newId } from "@/common/ids";
import { features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import {
  analyticsEvents,
  automationRules,
  brands,
  deals,
  optionListItems,
  pipelineStages,
  pipelines,
  stageProposals,
  tasks,
} from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { workspaceProfile } from "@/modules/access/workspace-profile";
import { getSettings } from "@/modules/settings/registry";
import { paperKindList } from "@/modules/settings/option-lists";
import { isHue } from "@/common/tones";
import { moveAfter } from "@/lib/reorder";
import { isStageRole, STAGE_ROLES, type StageRole } from "./roles";

export type Stage = typeof pipelineStages.$inferSelect;
export type Pipeline = typeof pipelines.$inferSelect;

export interface PipelineWithStages extends Pipeline {
  brandName: string;
  brandSlug: string;
  stages: Stage[];
}

/**
 * In board order. Archived ones are left out unless `archived` asks for them, for a page that names what a
 * record was in.
 */
export async function listPipelinesWithStages(
  db: DbOrTx,
  opts: { archived?: boolean } = {},
): Promise<PipelineWithStages[]> {
  const [pipelineRows, stageRows] = await Promise.all([
    db
      .select({ pipeline: pipelines, brandName: brands.name, brandSlug: brands.slug })
      .from(pipelines)
      .innerJoin(brands, eq(brands.id, pipelines.brandId))
      .where(opts.archived ? undefined : isNull(pipelines.archivedAt))
      .orderBy(asc(pipelines.position), asc(pipelines.createdAt)),
    db
      .select()
      .from(pipelineStages)
      .where(opts.archived ? undefined : isNull(pipelineStages.archivedAt))
      .orderBy(asc(pipelineStages.position)),
  ]);
  const [oldest] = await db.select({ id: brands.id }).from(brands).orderBy(asc(brands.createdAt)).limit(1);
  const company = (await workspaceProfile())?.name ?? null;
  return pipelineRows.map(({ pipeline, brandName, brandSlug }) => ({
    ...pipeline,
    brandName: company && oldest?.id === pipeline.brandId ? company : brandName,
    brandSlug,
    stages: stageRows.filter((s) => s.pipelineId === pipeline.id),
  }));
}

export async function getPipelineBySlug(db: DbOrTx, slug: string) {
  const rows = await db.select().from(pipelines).where(eq(pipelines.slug, slug)).limit(1);
  return rows[0] ?? null;
}

/**
 * The brand every new lead, partnership lead and partner is filed under. Not where a converted lead lands:
 * the convert form and `qualify_lead` name their own. `default_pipeline` (a slug, since a person types it)
 * when it is set, else the first pipeline by position; never a slug in code. Null only when the instance
 * has no pipeline.
 */
export async function defaultPipeline(db: DbOrTx): Promise<Pipeline | null> {
  const { defaultPipeline: configured } = await getSettings(db);
  // An archived pipeline is never the default.
  if (configured) {
    const named = await getPipelineBySlug(db, configured);
    if (named && !named.archivedAt) return named;
  }
  const [first] = await db
    .select()
    .from(pipelines)
    .where(isNull(pipelines.archivedAt))
    .orderBy(asc(pipelines.position), asc(pipelines.createdAt))
    .limit(1);
  return first ?? null;
}

/**
 * Null with no pipeline, no such stage, or more than one: a funnel step that counts every won stage must
 * not wear one of their names. The caller keeps its own word then.
 */
export async function closingStageName(db: DbOrTx, which: "won" | "lost"): Promise<string | null> {
  const pipeline = await defaultPipeline(db);
  if (!pipeline) return null;
  const [stage, again] = await db
    .select({ name: pipelineStages.name })
    .from(pipelineStages)
    .where(
      and(
        eq(pipelineStages.pipelineId, pipeline.id),
        eq(which === "won" ? pipelineStages.isWon : pipelineStages.isLost, true),
      ),
    )
    .orderBy(asc(pipelineStages.position))
    .limit(2);
  return stage && !again ? stage.name : null;
}

export async function getStage(db: DbOrTx, stageId: string): Promise<Stage | null> {
  const rows = await db
    .select()
    .from(pipelineStages)
    .where(eq(pipelineStages.id, stageId))
    .limit(1);
  return rows[0] ?? null;
}

export async function getStageBySlug(
  db: DbOrTx,
  pipelineId: string,
  slug: string,
): Promise<Stage | null> {
  const rows = await db
    .select()
    .from(pipelineStages)
    .where(eq(pipelineStages.pipelineId, pipelineId))
    .orderBy(asc(pipelineStages.position));
  return rows.find((s) => s.slug === slug) ?? null;
}

/**
 * Both stages must belong to the same pipeline. A closed deal may only be reopened into an open stage,
 * never moved between won and lost. An open deal may go to any stage of its pipeline.
 */
export function canTransition(from: Stage, to: Stage): { ok: true } | { ok: false; reason: string } {
  if (from.pipelineId !== to.pipelineId) {
    return { ok: false, reason: "Stages belong to different pipelines" };
  }
  if (from.id === to.id) {
    return { ok: false, reason: "Deal is already in this stage" };
  }
  if (to.archivedAt) {
    return { ok: false, reason: `${to.name} is archived` };
  }
  const fromTerminal = from.isWon || from.isLost;
  const toTerminal = to.isWon || to.isLost;
  if (fromTerminal && toTerminal) {
    return { ok: false, reason: "Reopen the deal into an active stage first" };
  }
  return { ok: true };
}

interface StageInput {
  id?: string;
  name: string;
  slug: string;
  isWon: boolean;
  isLost: boolean;
}

/**
 * An open stage goes at the end of the open run, a won one after the other won stages, a lost one last. A
 * closing stage takes its weight by definition, and a won one asks for a company when the pipeline's
 * others do.
 */
export async function addStage(
  db: DbOrTx,
  pipelineId: string,
  input: Omit<StageInput, "id">,
): Promise<string> {
  const [pipeline] = await db.select({ id: pipelines.id }).from(pipelines).where(eq(pipelines.id, pipelineId)).limit(1);
  if (!pipeline) throw new StageError("That pipeline no longer exists; reload the page.");
  const existing = await db
    .select()
    .from(pipelineStages)
    .where(eq(pipelineStages.pipelineId, pipelineId))
    .orderBy(asc(pipelineStages.position));
  const maxPosition = existing.length > 0 ? Math.max(...existing.map((s) => s.position)) : -1;

  // At the end of the open run, not after won and lost: the board, the funnel report and the stage picker
  // all read in position order.
  const terminal = existing.filter((s) => s.isWon || s.isLost);
  const won = existing.filter((s) => s.isWon);
  const lost = existing.filter((s) => s.isLost);
  const position = input.isLost
    ? maxPosition + 1
    : input.isWon
      ? won.length > 0
        ? Math.max(...won.map((s) => s.position)) + 1
        : lost.length > 0
          ? Math.min(...lost.map((s) => s.position))
          : maxPosition + 1
      : terminal.length > 0
        ? Math.min(...terminal.map((s) => s.position))
        : maxPosition + 1;
  if (position <= maxPosition) {
    await db
      .update(pipelineStages)
      .set({ position: sql`${pipelineStages.position} + 1` })
      .where(
        and(eq(pipelineStages.pipelineId, pipelineId), gte(pipelineStages.position, position)),
      );
  }

  // (pipeline_id, slug) is unique, so a second stage named "Negotiation" would raise a constraint violation
  // the settings form cannot show.
  const taken = new Set(existing.map((s) => s.slug));
  let slug = input.slug;
  for (let n = 2; taken.has(slug); n += 1) slug = `${input.slug}-${n}`;

  const id = newId("stg");
  await db.insert(pipelineStages).values({
    id,
    pipelineId,
    name: input.name,
    slug,
    position,
    isWon: input.isWon,
    isLost: input.isLost,
    ...(input.isWon || input.isLost ? { probability: input.isWon ? 100 : 0 } : {}),
    needsCompany: input.isWon && won.some((s) => s.needsCompany),
  });
  return id;
}

export async function renameStage(db: DbOrTx, stageId: string, name: string): Promise<void> {
  // A renamed stage's name is the instance's own, which partners then read too.
  await db.update(pipelineStages).set({ name, showsOwnName: true }).where(eq(pipelineStages.id, stageId));
}

/**
 * The stage rows are locked for the rest of the transaction, so two admins reshaping one pipeline cannot
 * both renumber from the same positions.
 */
async function stageInPipeline(db: DbOrTx, pipeline: string, stageSlug: string) {
  const [found] = await db
    .select({ id: pipelines.id })
    .from(pipelines)
    .where(or(eq(pipelines.id, pipeline), eq(pipelines.slug, pipeline)))
    .limit(1);
  if (!found) throw new StageGoneError("pipeline");
  // Archived stages are out of the order: nothing moves past, onto or before them.
  const stages = (
    await db
      .select()
      .from(pipelineStages)
      .where(and(eq(pipelineStages.pipelineId, found.id), isNull(pipelineStages.archivedAt)))
      .for("update")
  ).sort((a, b) => a.position - b.position);
  const stage = stages.find((s) => s.slug === stageSlug);
  if (!stage) throw new StageGoneError("stage");
  return { stages, stage };
}

/** There is no unique index on position, so the rows can be rewritten one at a time. */
async function renumber(db: DbOrTx, ordered: Stage[]): Promise<void> {
  for (const [position, stage] of ordered.entries()) {
    if (stage.position === position) continue;
    await db.update(pipelineStages).set({ position }).where(eq(pipelineStages.id, stage.id));
  }
}

/**
 * `after` is null for the top. A drop is sent as "after that one" rather than as a whole order, so it
 * stays right when somebody else moved another stage meanwhile. Won and Lost never move and no open stage
 * crosses them. The first open stage is where `createDeal` puts a deal that names none, so a move to or
 * from the top returns the new first stage (null otherwise) and the ⋯ menu asks before it.
 */
export async function moveStage(
  db: DbOrTx,
  input: { pipeline: string; stageSlug: string; direction?: "up" | "down"; after?: string | null },
  actorUserId: string,
): Promise<Stage | null> {
  const { stages, stage } = await stageInPipeline(db, input.pipeline, input.stageSlug);
  if (stage.isWon || stage.isLost) {
    throw new StageError("Won and lost stages stay at the end of the pipeline.");
  }
  const from = stages.indexOf(stage);
  let ordered: Stage[];
  if (input.after !== undefined) {
    const anchor = input.after === null ? null : stages.find((s) => s.slug === input.after);
    if (anchor === undefined) throw new StageError(`There is no stage "${input.after}" in this pipeline to put it after.`);
    if (anchor && (anchor.isWon || anchor.isLost)) {
      throw new StageError("Won and lost stages stay at the end of the pipeline.");
    }
    ordered = moveAfter(stages, stage, anchor);
    if (ordered.indexOf(stage) === from) return null;
  } else {
    if (!input.direction) throw new StageError("Say where the stage goes: up, down, or after which stage.");
    const to = input.direction === "up" ? from - 1 : from + 1;
    const other = stages[to];
    if (!other || other.isWon || other.isLost) {
      throw new StageError(
        input.direction === "up"
          ? `${stage.name} is already the first stage.`
          : `${stage.name} is already the last open stage; won and lost always come after it.`,
      );
    }
    ordered = [...stages];
    ordered[from] = other;
    ordered[to] = stage;
  }
  const to = ordered.indexOf(stage);
  await renumber(db, ordered);
  await writeAudit(db, {
    actorUserId,
    action: "stage.moved",
    entityType: "pipeline_stage",
    entityId: stage.id,
    before: { slug: stage.slug, position: stage.position },
    after: { slug: stage.slug, position: to },
  });
  return ordered[0]!.id !== stages[0]!.id ? ordered[0]! : null;
}

/**
 * Only a stage that was never used, not merely empty: deleting one cascades its stage proposals and nulls
 * its funnel events, so opportunities that passed through would drop out of the reports. Also refused: the
 * only open stage, the Pulse handoff stage (only where Pulse is configured), and a stage a rule names.
 */
export async function removeStage(
  db: DbOrTx,
  input: { pipeline: string; stageSlug: string },
  actorUserId: string,
): Promise<void> {
  const { stages, stage } = await stageInPipeline(db, input.pipeline, input.stageSlug);
  if (stage.isWon || stage.isLost) {
    throw new StageError("Won and lost stages are fixed: every closed opportunity is counted in them.");
  }
  // The foreign key refuses this anyway, in words nobody should have to read.
  const [held] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(deals)
    .where(eq(deals.stageId, stage.id));
  if (held && held.n > 0) {
    throw new StageError(
      `${stage.name} has ${held.n === 1 ? "an opportunity" : `${held.n} opportunities`} in it, so it stays: only a stage that has never been used can be removed. Archive it instead.`,
    );
  }
  const [event] = await db
    .select({ id: analyticsEvents.id })
    .from(analyticsEvents)
    .where(eq(analyticsEvents.stageId, stage.id))
    .limit(1);
  const [proposal] = await db
    .select({ id: stageProposals.id })
    .from(stageProposals)
    .where(or(eq(stageProposals.toStageId, stage.id), eq(stageProposals.minStageId, stage.id)))
    .limit(1);
  if (event || proposal) {
    throw new StageError(
      `${stage.name} has been used; opportunities have been in it, or a proposed move names it, and removing it would erase that history: only a stage that has never been used can be removed. Archive it instead.`,
    );
  }
  if (stages.filter((s) => !s.isWon && !s.isLost).length === 1) {
    throw new StageError(
      `${stage.name} is the only open stage, and every new opportunity needs one to start in. Add another stage before removing it.`,
    );
  }
  if (stage.pulseHandoffTrigger && features.pulseHandoff()) {
    throw new StageError(`${stage.name} is the Pulse handoff stage. Choose another stage for the handoff first.`);
  }
  await refuseIfRuleNames(db, stage);
  await db.delete(pipelineStages).where(eq(pipelineStages.id, stage.id));
  await renumber(db, stages.filter((s) => s.id !== stage.id));
  await writeAudit(db, {
    actorUserId,
    action: "stage.removed",
    entityType: "pipeline_stage",
    entityId: stage.id,
    before: {
      pipelineId: stage.pipelineId,
      name: stage.name,
      slug: stage.slug,
      position: stage.position,
      probability: stage.probability,
    },
  });
}

/**
 * A rule naming the slug would silently match nothing once the stage is gone, and the shipped signature
 * rule's floor (`minStageSlug`) would stop guarding. Every rule counts, whatever pipeline it is scoped to,
 * so a rule for another pipeline can refuse this one's stage of the same slug.
 */
async function refuseIfRuleNames(db: DbOrTx, stage: Stage): Promise<void> {
  const rules = await db
    .select({ name: automationRules.name, conditions: automationRules.conditions, actions: automationRules.actions })
    .from(automationRules)
    .orderBy(asc(automationRules.createdAt));
  const naming = rules.find(
    (r) =>
      r.conditions.stageSlug === stage.slug ||
      r.conditions.toStageSlug === stage.slug ||
      r.actions.some(
        (a) => a.type === "propose_stage" && (a.toStageSlug === stage.slug || a.minStageSlug === stage.slug),
      ),
  );
  if (naming) {
    throw new StageError(
      `The automation rule “${naming.name}” names ${stage.name}. Point the rule at another stage or delete it first.`,
    );
  }
}

/**
 * Its open opportunities move to `moveTo` first, in this transaction, and the row stays, so everything
 * that names it still resolves. The moves are `quiet`: in the timeline and audit trail, but no automation
 * rule, Pulse handoff or milestone reacts, because an admin tidying the pipeline is not the opportunity
 * progressing. A proposed move into the stage is settled as overtaken, with its task. Refused for the only
 * open stage, won and lost, the Pulse handoff stage and a stage a rule names.
 */
export async function archiveStage(
  db: DbOrTx,
  input: { pipeline: string; stageSlug: string; moveTo?: string | null },
  actorUserId: string,
): Promise<{ moved: number }> {
  const { stages, stage } = await stageInPipeline(db, input.pipeline, input.stageSlug);
  if (stage.isWon || stage.isLost) {
    throw new StageError("Won and lost stages are fixed: every closed opportunity is counted in them.");
  }
  if (stages.filter((s) => !s.isWon && !s.isLost).length === 1) {
    throw new StageError(
      `${stage.name} is the only open stage, and every new opportunity needs one to start in. Add another stage first.`,
    );
  }
  if (stage.pulseHandoffTrigger && features.pulseHandoff()) {
    throw new StageError(`${stage.name} is the Pulse handoff stage. Choose another stage for the handoff first.`);
  }
  await refuseIfRuleNames(db, stage);
  const held = await db.select({ id: deals.id }).from(deals).where(eq(deals.stageId, stage.id));
  let target: Stage | undefined;
  if (held.length > 0) {
    if (!input.moveTo) {
      throw new StageError(
        `${stage.name} has ${held.length === 1 ? "an opportunity" : `${held.length} opportunities`} in it: say which stage ${held.length === 1 ? "it moves" : "they move"} to.`,
      );
    }
    target = stages.find((s) => s.slug === input.moveTo);
    if (!target || target.id === stage.id || target.isWon || target.isLost) {
      throw new StageError("Move them to another open stage of this pipeline.");
    }
    // Imported here, not at the top: deals/service imports this module.
    const { moveDealStage } = await import("@/modules/deals/service");
    for (const { id } of held) {
      const moved = await moveDealStage(db, {
        dealId: id,
        toStageId: target.id,
        actorUserId,
        reason: `${stage.name} was archived`,
        quiet: true,
      });
      if (!moved.ok) {
        throw new StageError(`An opportunity in ${stage.name} cannot move to ${target.name}: ${moved.error}.`);
      }
    }
  }
  const now = new Date();
  const settled = await db
    .update(stageProposals)
    .set({ resolvedAt: now, resolution: "overtaken", resolvedBy: actorUserId })
    .where(and(eq(stageProposals.toStageId, stage.id), isNull(stageProposals.resolvedAt)))
    .returning({ taskId: stageProposals.taskId });
  const taskIds = settled.map((r) => r.taskId).filter((id): id is string => Boolean(id));
  if (taskIds.length > 0) {
    await db
      .update(tasks)
      .set({ completedAt: now })
      .where(and(inArray(tasks.id, taskIds), isNull(tasks.completedAt), isNull(tasks.dismissedAt)));
  }
  await db.update(pipelineStages).set({ archivedAt: now }).where(eq(pipelineStages.id, stage.id));
  await renumber(db, stages.filter((s) => s.id !== stage.id));
  await writeAudit(db, {
    actorUserId,
    action: "stage.archived",
    entityType: "pipeline_stage",
    entityId: stage.id,
    before: { pipelineId: stage.pipelineId, slug: stage.slug, position: stage.position },
    after: { movedTo: target?.slug ?? null, moved: held.length },
  });
  return { moved: held.length };
}

/** The weights must match a fresh install's (scripts/bootstrap.mjs). */
const NEW_PIPELINE_STAGES = [
  { name: "Qualification", slug: "qualification", probability: 30, isWon: false, isLost: false, role: "qualified" },
  { name: "Proposal", slug: "proposal", probability: 60, isWon: false, isLost: false, role: "proposal" },
  { name: "Negotiation", slug: "negotiation", probability: 80, isWon: false, isLost: false, role: "negotiation" },
  { name: "Won", slug: "won", probability: 100, isWon: true, isLost: false },
  { name: "Lost", slug: "lost", probability: 0, isWon: false, isLost: true },
] as const;

function pipelineName(name: string): string {
  const next = name.trim();
  if (!next) throw new StageError("Give the pipeline a name.");
  if (next.length > 80) throw new StageError("Keep a pipeline's name under 80 characters.");
  return next;
}

/** Last on the list. The slug is unique across archived pipelines too. */
async function insertPipeline(db: DbOrTx, name: string, brandId: string): Promise<Pipeline> {
  const rows = await db.select({ slug: pipelines.slug, position: pipelines.position }).from(pipelines);
  const taken = new Set(rows.map((r) => r.slug));
  const base = stageSlug(name) || "pipeline";
  let slug = base;
  for (let n = 2; taken.has(slug); n += 1) slug = `${base}-${n}`;
  const position = Math.max(-1, ...rows.map((r) => r.position)) + 1;
  const [pipeline] = await db.insert(pipelines).values({ id: newId("pip"), brandId, name, slug, position }).returning();
  return pipeline!;
}

/**
 * A pipeline's agreement kinds are data, so a new pipeline copies them or it drafts none. Archived kinds
 * stay behind.
 */
async function copyPaperKinds(db: DbOrTx, fromPipelineId: string, toPipelineId: string): Promise<void> {
  const kinds = await db
    .select()
    .from(optionListItems)
    .where(and(eq(optionListItems.list, paperKindList(fromPipelineId)), eq(optionListItems.active, true)));
  if (kinds.length === 0) return;
  await db.insert(optionListItems).values(
    kinds.map((k) => ({ list: paperKindList(toPipelineId), key: k.key, label: k.label, position: k.position, role: k.role, templateId: k.templateId })),
  );
}

/**
 * Three open stages, Won and Lost. A pipeline belongs to one brand, the one named or the default
 * pipeline's, and every lead and deal on it is filed under it.
 */
export async function createPipeline(
  db: DbOrTx,
  input: { name: string; brandId?: string | null },
  actorUserId: string,
): Promise<Pipeline> {
  const name = pipelineName(input.name);
  const model = await defaultPipeline(db);
  const brandId = input.brandId || model?.brandId;
  if (!brandId) throw new StageError("Name the brand the pipeline is for.");
  const [brand] = await db.select({ id: brands.id }).from(brands).where(eq(brands.id, brandId)).limit(1);
  if (!brand) throw new StageError("That brand no longer exists; reload the page.");
  const pipeline = await insertPipeline(db, name, brandId);
  await db
    .insert(pipelineStages)
    .values(NEW_PIPELINE_STAGES.map((s, position) => ({ ...s, id: newId("stg"), pipelineId: pipeline.id, position })));
  if (model) await copyPaperKinds(db, model.id, pipeline.id);
  await writeAudit(db, {
    actorUserId,
    action: "pipeline.created",
    entityType: "pipeline",
    entityId: pipeline.id,
    after: { name, slug: pipeline.slug, brandId },
  });
  return pipeline;
}

/** The active stages only. No opportunities, and no Pulse handoff stage: that is chosen per pipeline. */
export async function duplicatePipeline(
  db: DbOrTx,
  input: { pipelineId: string; name: string },
  actorUserId: string,
): Promise<Pipeline> {
  const name = pipelineName(input.name);
  const [source] = await db.select().from(pipelines).where(eq(pipelines.id, input.pipelineId)).limit(1);
  if (!source) throw new StageError("That pipeline no longer exists; reload the page.");
  const stages = await db
    .select()
    .from(pipelineStages)
    .where(and(eq(pipelineStages.pipelineId, source.id), isNull(pipelineStages.archivedAt)))
    .orderBy(asc(pipelineStages.position));
  const pipeline = await insertPipeline(db, name, source.brandId);
  if (stages.length > 0) {
    await db.insert(pipelineStages).values(
      stages.map((s, position) => ({
        id: newId("stg"),
        pipelineId: pipeline.id,
        name: s.name,
        slug: s.slug,
        position,
        isWon: s.isWon,
        isLost: s.isLost,
        probability: s.probability,
        color: s.color,
        rottingDays: s.rottingDays,
        role: s.role,
        showsOwnName: s.showsOwnName,
        needsCompany: s.needsCompany,
      })),
    );
  }
  await copyPaperKinds(db, source.id, pipeline.id);
  await writeAudit(db, {
    actorUserId,
    action: "pipeline.created",
    entityType: "pipeline",
    entityId: pipeline.id,
    after: { name, slug: pipeline.slug, brandId: source.brandId, copiedFrom: source.slug },
  });
  return pipeline;
}

/**
 * Its closed opportunities stay on it, so their history and the reports still resolve. Refused for the
 * last pipeline, for the default one (new leads are filed under its brand), and while it holds an open
 * opportunity (an opportunity never changes pipeline).
 */
export async function archivePipeline(db: DbOrTx, pipelineId: string, actorUserId: string): Promise<void> {
  const [pipeline] = await db.select().from(pipelines).where(eq(pipelines.id, pipelineId)).for("update").limit(1);
  if (!pipeline || pipeline.archivedAt) throw new StageError("That pipeline no longer exists; reload the page.");
  const [others] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(pipelines)
    .where(and(isNull(pipelines.archivedAt), ne(pipelines.id, pipelineId)));
  if (!others?.n) {
    throw new StageError(`${pipeline.name} is the only pipeline, and every opportunity needs one. Add another first.`);
  }
  if ((await defaultPipeline(db))?.id === pipelineId) {
    throw new StageError(`${pipeline.name} is the default pipeline. Choose another default in Settings → Pipelines first.`);
  }
  const [open] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(deals)
    .where(and(eq(deals.pipelineId, pipelineId), eq(deals.status, "open")));
  if (open && open.n > 0) {
    throw new StageError(
      `${pipeline.name} has ${open.n === 1 ? "an open opportunity" : `${open.n} open opportunities`}. Close or delete ${open.n === 1 ? "it" : "them"} first.`,
    );
  }
  await db.update(pipelines).set({ archivedAt: new Date() }).where(eq(pipelines.id, pipelineId));
  await writeAudit(db, {
    actorUserId,
    action: "pipeline.archived",
    entityType: "pipeline",
    entityId: pipelineId,
    before: { name: pipeline.name, slug: pipeline.slug },
  });
}

/** Empty for a punctuation-only name ("?!"), which the caller refuses. */
export function stageSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

export class StageError extends Error {}

/**
 * For a person the stage has gone since the page loaded; an agent types the slug, which may never have
 * existed, so the MCP binding names what was typed instead (`mcp/runtime.ts`).
 */
export class StageGoneError extends StageError {
  constructor(readonly missing: "pipeline" | "stage") {
    super(`That ${missing} no longer exists; reload the page.`);
  }
}

/**
 * Only its name: the slug is the board's URL, the `default_pipeline` setting and what automation rules
 * match on, so it never changes.
 */
export async function renamePipeline(
  db: DbOrTx,
  pipelineId: string,
  name: string,
  actorUserId: string,
): Promise<void> {
  const next = name.trim();
  if (!next) throw new StageError("Give the pipeline a name.");
  if (next.length > 80) throw new StageError("Keep a pipeline's name under 80 characters.");
  const [pipeline] = await db.select().from(pipelines).where(eq(pipelines.id, pipelineId)).limit(1);
  if (!pipeline) throw new StageError("That pipeline no longer exists; reload the page.");
  if (pipeline.name === next) return;
  await db.update(pipelines).set({ name: next }).where(eq(pipelines.id, pipelineId));
  await writeAudit(db, {
    actorUserId,
    action: "pipeline.renamed",
    entityType: "pipeline",
    entityId: pipelineId,
    before: { name: pipeline.name },
    after: { name: next },
  });
}

/**
 * The weight a stage carries in the standard weighted pipeline.
 *
 * `pipeline_stages.probability` was set once, by migration `0029`, against the
 * five stage slugs Codefox happened to have — and then had no write path at
 * all: no form, no server action, no MCP tool. So every stage a client adds
 * through Settings → Pipelines lands NULL, and `pipelineByStage` reads NULL as
 * a weight of zero. Their new stage counts toward Total Open Pipeline and
 * contributes nothing to the weighted figure beside it, for ever, with nothing
 * on any screen saying so. On an instance that renamed its funnel rather than
 * keeping ours, that is the whole forecast.
 *
 * NULL stays meaningful and stays the default: it is "no weight set", not
 * "zero per cent". The two differ in what they license — a stage that is
 * genuinely 0% belongs to `isLost` — and the screens say "unweighted" rather
 * than "0%" so the distinction survives contact with a reader.
 *
 * Backfilling the NULLs is the tempting other half and is deliberately not
 * done: it would move the weighted forecast on the live instance overnight,
 * with no audit row and nobody having decided anything.
 */
export async function setStageProbability(
  db: DbOrTx,
  stageId: string,
  probability: number | null,
  actorUserId: string,
): Promise<void> {
  const stage = await getStage(db, stageId);
  if (!stage) throw new StageError("That stage no longer exists; reload the page.");
  if (probability !== null) {
    if (!Number.isInteger(probability) || probability < 0 || probability > 100) {
      throw new StageError("A stage weight is a whole number from 0 to 100, or blank for unweighted.");
    }
    // A won stage is 100 and a lost stage 0 by definition; the reports read the flags, not this column.
    if (stage.isWon && probability !== 100) {
      throw new StageError("A won stage is 100% by definition.");
    }
    if (stage.isLost && probability !== 0) {
      throw new StageError("A lost stage is 0% by definition.");
    }
  }
  await db
    .update(pipelineStages)
    .set({ probability })
    .where(eq(pipelineStages.id, stageId));
  await writeAudit(db, {
    actorUserId,
    action: "pipeline.stage_probability_set",
    entityType: "pipeline",
    entityId: stage.pipelineId,
    before: { stageId, slug: stage.slug, probability: stage.probability },
    after: { stageId, slug: stage.slug, probability },
  });
}

/**
 * Only what is given changes; null puts colour or days back to the default. A closing stage takes no days,
 * since a closed deal never sits waiting. The role "won" or "lost" makes the stage count as won or lost,
 * and an open role (or none) makes it open again, when `changeOutcome` allows it. A pipeline may have
 * several of each, so read the flags, never one stage id.
 */
export async function updateStage(
  db: DbOrTx,
  stageId: string,
  patch: { color?: string | null; rottingDays?: number | null; role?: string | null; needsCompany?: boolean },
  actorUserId: string,
): Promise<void> {
  const found = await getStage(db, stageId);
  if (!found) throw new StageError("That stage no longer exists; reload the page.");
  type Patch = Partial<Pick<Stage, "isWon" | "isLost" | "probability" | "needsCompany" | "pulseHandoffTrigger" | "rottingDays" | "role" | "color" | "position">>;
  const next: Patch = {};
  if (patch.role !== undefined && patch.role !== null && patch.role !== "won" && patch.role !== "lost" && !isStageRole(patch.role)) {
    throw new StageError(`A stage's role is one of ${STAGE_ROLES.join(", ")}, won or lost, or none.`);
  }
  const outcome = patch.role === "won" || patch.role === "lost" ? patch.role : patch.role !== undefined ? "open" : null;
  if (outcome) Object.assign(next, await changeOutcome(db, found, outcome));
  const stage = { ...found, ...next };
  // Asked of a won stage only, where a win lands.
  if (patch.needsCompany !== undefined) {
    if (!stage.isWon) throw new StageError("Only a won stage asks for a company before a win.");
    next.needsCompany = patch.needsCompany;
  }
  if (patch.role !== undefined && outcome === "open") next.role = (patch.role as StageRole | null);
  if (patch.color !== undefined) {
    if (patch.color !== null && !isHue(patch.color)) throw new StageError("Pick one of the stage colours.");
    next.color = patch.color;
  }
  if (patch.rottingDays !== undefined) {
    const days = patch.rottingDays;
    if (days !== null && (!Number.isInteger(days) || days < 1 || days > 365)) {
      throw new StageError("Days before stuck is a whole number from 1 to 365, or blank for the default.");
    }
    if (days !== null && (stage.isWon || stage.isLost)) {
      throw new StageError("A won or lost stage is never stuck, so it takes no days.");
    }
    next.rottingDays = days;
  }
  const changed = (Object.keys(next) as (keyof Patch)[]).filter((k) => next[k] !== found[k]);
  if (changed.length === 0) return;
  // The position is written by the renumber in changeOutcome, so it is only in the audit row.
  const { position: _position, ...write } = next;
  await db.update(pipelineStages).set(write).where(eq(pipelineStages.id, stageId));
  await writeAudit(db, {
    actorUserId,
    action: "stage.updated",
    entityType: "pipeline_stage",
    entityId: stageId,
    before: Object.fromEntries(changed.map((k) => [k, found[k]])),
    after: Object.fromEntries(changed.map((k) => [k, next[k]])),
  });
}

/**
 * Only a stage that has never been used may change what it counts as, or the history every report is built
 * from would be read again. A pipeline keeps at least one open, one won and one lost stage, and the Pulse
 * handoff stage stays open. Returns the fields to write, its weight by definition among them.
 */
async function changeOutcome(db: DbOrTx, stage: Stage, outcome: "won" | "lost" | "open") {
  const now = stage.isWon ? "won" : stage.isLost ? "lost" : "open";
  if (now === outcome) return {};
  const { stages } = await stageInPipeline(db, stage.pipelineId, stage.slug);
  const kind = (s: Stage) => (s.isWon ? "won" : s.isLost ? "lost" : "open");
  const others = stages.filter((s) => s.id !== stage.id);
  if (!others.some((s) => kind(s) === now)) {
    throw new StageError(
      now === "open"
        ? `${stage.name} is the only open stage, and every new opportunity needs one to start in. Add another stage first.`
        : `${stage.name} is the only ${now} stage, and a pipeline needs one. Make another stage count as ${now} first.`,
    );
  }
  if (stage.pulseHandoffTrigger && features.pulseHandoff()) {
    throw new StageError(`${stage.name} is the Pulse handoff stage. Choose another stage for the handoff first.`);
  }
  const [held] = await db.select({ n: sql<number>`count(*)::int` }).from(deals).where(eq(deals.stageId, stage.id));
  const [event] = await db.select({ id: analyticsEvents.id }).from(analyticsEvents).where(eq(analyticsEvents.stageId, stage.id)).limit(1);
  const [proposal] = await db
    .select({ id: stageProposals.id })
    .from(stageProposals)
    .where(or(eq(stageProposals.toStageId, stage.id), eq(stageProposals.minStageId, stage.id)))
    .limit(1);
  if ((held?.n ?? 0) > 0 || event || proposal) {
    throw new StageError(
      `${stage.name} has been used, so it keeps counting as ${now === "open" ? "an open stage" : now}: the reports read its history that way. Add a new stage instead.`,
    );
  }
  const moved = { ...stage, isWon: outcome === "won", isLost: outcome === "lost" };
  // Open, then won, then lost: the board and the funnel read stages by position.
  const rank = { open: 0, won: 1, lost: 2 } as const;
  const ordered = [...others, moved].sort((a, b) => rank[kind(a)] - rank[kind(b)] || (a === moved ? 1 : b === moved ? -1 : a.position - b.position));
  await renumber(db, ordered.map((s) => (s === moved ? stage : s)));
  return {
    isWon: moved.isWon,
    isLost: moved.isLost,
    probability: outcome === "won" ? 100 : outcome === "lost" ? 0 : null,
    needsCompany: outcome === "won" && others.some((s) => s.isWon && s.needsCompany),
    pulseHandoffTrigger: outcome === "open" ? stage.pulseHandoffTrigger : false,
    role: null,
    rottingDays: outcome === "open" ? stage.rottingDays : null,
    position: ordered.indexOf(moved),
  } satisfies Partial<Stage>;
}

/** The caller owns the transaction, so clearing the old marker and setting the new one commit together. */
export async function setPulseHandoffStage(
  db: DbOrTx,
  pipelineId: string,
  stageId: string | null,
): Promise<void> {
  if (stageId) {
    const stage = await getStage(db, stageId);
    if (!stage || stage.pipelineId !== pipelineId) throw new Error("Stage does not belong to the pipeline");
    if (stage.isWon || stage.isLost) throw new Error("The Pulse handoff stage must be active");
  }
  await db
    .update(pipelineStages)
    .set({ pulseHandoffTrigger: false })
    .where(eq(pipelineStages.pipelineId, pipelineId));
  if (stageId) {
    await db
      .update(pipelineStages)
      .set({ pulseHandoffTrigger: true })
      .where(eq(pipelineStages.id, stageId));
  }
}
