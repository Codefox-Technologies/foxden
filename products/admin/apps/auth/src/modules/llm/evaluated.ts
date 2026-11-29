import { and, asc, eq } from "drizzle-orm";
import type { ModelTier } from "@codefox/shared/ai/core.ts";
import { SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { newId } from "@/common/ids";
import type { Db, DbOrTx } from "@/db/client";
import { identities, llmEvaluatedModels } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";
import { isKnownModel, providerForModel } from "./pricing";
import { isChatProvider, providerSpec } from "./providers";

/**
 * Which models have been evaluated for an (app, tier), and the one question
 * the gateway asks of it: was the model it just routed to one of them.
 *
 * Product owner: Admin chooses the model, so Admin also holds the
 * guard that an unevaluated model never answers a product's customers
 * unreviewed. The split is deliberate:
 *
 *  - **Admin records and reports.** An owner marks a model evaluated for an
 *    (app, tier) on the Usage page (who and when, audited);
 *    `/api/llm/complete` answers `evaluated: true|false` for the model it
 *    routed to. Admin never refuses a completion over it — the same tier also
 *    serves things a person reviews (Culpeo's staff drafts), and those must
 *    keep working on whatever model is routed.
 *  - **The product withholds.** Culpeo sends a visitor reply only when the
 *    completion says `evaluated: true`, so a lookup that fails, an Admin that
 *    predates the field, or a routing change nobody evaluated all fail closed.
 *  - **The routing editor warns before** re-routing an
 *    {@link EVALUATION_REQUIRED} pair to a model not marked here, and saves
 *    only with an explicit "Route anyway" — re-routing then costs the
 *    product's unreviewed answers (people take over), never their safety.
 */

/** The chat tiers a model can be marked for: the ones `/api/llm/complete` serves and reports on. */
export const EVALUABLE_TIERS: readonly ModelTier[] = ["fast", "best", "realtime"];

export interface EvaluationRequirement {
  app: AppId;
  tier: ModelTier;
  /** What the tier answers, in the editor's words. */
  answers: string;
  /** What the product does with an answer from a model not marked here. */
  withholds: string;
}

/**
 * The (app, tier) pairs whose answers reach a product's customers with nobody
 * reviewing them, so the product withholds any answer this table does not
 * vouch for. A flag in code rather than a column: whether a tier is
 * customer-facing is a fact about the product's code (the product has to
 * withhold on it for the flag to mean anything), so a pair joins this list in
 * the same change that makes its product withhold, and no switch in the
 * console can quietly remove the warning while the product still withholds.
 */
export const EVALUATION_REQUIRED: readonly EvaluationRequirement[] = [
  {
    app: "communications",
    tier: "fast",
    answers: "the agent's replies to website visitors",
    withholds: "withholds every visitor reply and hands the conversation to people",
  },
];

export function evaluationRequirement(app: AppId, tier: string): EvaluationRequirement | null {
  return EVALUATION_REQUIRED.find((r) => r.app === app && r.tier === tier) ?? null;
}

const appName = (app: AppId) => SUITE_APPS.find((a) => a.id === app)?.name ?? app;

/**
 * Whether `model` is marked evaluated for `(app, tier)`. The gateway's read,
 * once per completion, keyed on the model it actually routed to — never on
 * anything the caller sent.
 */
export async function isModelEvaluated(
  db: DbOrTx,
  app: AppId,
  tier: string,
  model: string,
): Promise<boolean> {
  if (!(EVALUABLE_TIERS as readonly string[]).includes(tier)) return false;
  const rows = await db
    .select({ id: llmEvaluatedModels.id })
    .from(llmEvaluatedModels)
    .where(
      and(
        eq(llmEvaluatedModels.app, app),
        eq(llmEvaluatedModels.tier, tier as ModelTier),
        eq(llmEvaluatedModels.model, model),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export interface EvaluatedModelRow {
  app: AppId;
  tier: ModelTier;
  model: string;
  markedAt: Date;
  markedByEmail: string | null;
  markedByName: string | null;
}

/** Every mark, with who made it, for the Usage page. */
export async function listEvaluatedModels(db: DbOrTx): Promise<EvaluatedModelRow[]> {
  const rows = await db
    .select({
      app: llmEvaluatedModels.app,
      tier: llmEvaluatedModels.tier,
      model: llmEvaluatedModels.model,
      markedAt: llmEvaluatedModels.markedAt,
      markedByEmail: identities.email,
      markedByName: identities.name,
    })
    .from(llmEvaluatedModels)
    // LEFT: a mark outlives the person who made it (ON DELETE SET NULL).
    .leftJoin(identities, eq(llmEvaluatedModels.markedBy, identities.id))
    .orderBy(asc(llmEvaluatedModels.app), asc(llmEvaluatedModels.tier), asc(llmEvaluatedModels.model));
  return rows.filter((row): row is EvaluatedModelRow => (EVALUABLE_TIERS as readonly string[]).includes(row.tier));
}

export class EvaluatedModelRefused extends Error {
  constructor(
    readonly code: "invalid_model" | "invalid_tier",
    message: string,
  ) {
    super(message);
    this.name = "EvaluatedModelRefused";
  }
}

export interface EvaluatedModelInput {
  app: AppId;
  tier: string;
  model: string;
  actorIdentityId: string | null;
}

/**
 * Mark a model evaluated for an (app, tier), with its audit row in the same
 * transaction (`writeAudit` rule 1). Only a chat model `pricing.ts` knows can
 * be marked — the same set the routing editor can route to, so a typo cannot
 * vouch for a model nothing will ever answer with. Returns false when it was
 * already marked (nothing written).
 */
export async function markModelEvaluated(db: Db, input: EvaluatedModelInput): Promise<boolean> {
  const { tier, model } = validated(input);
  return db.transaction(async (tx) => {
    const inserted = await tx
      .insert(llmEvaluatedModels)
      .values({ id: newId("lem"), app: input.app, tier, model, markedBy: input.actorIdentityId })
      .onConflictDoNothing()
      .returning({ id: llmEvaluatedModels.id });
    if (inserted.length === 0) return false;
    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId,
      action: "llm_evaluated_model.marked",
      entityType: "llm_evaluated_model",
      entityId: `${input.app}:${tier}:${model}`,
      before: null,
      after: { app: input.app, tier, model },
    });
    return true;
  });
}

/** Take a mark back, audited the same way. Returns false when there was none. */
export async function unmarkModelEvaluated(db: Db, input: EvaluatedModelInput): Promise<boolean> {
  const { tier, model } = validated(input, { knownModelOnly: false });
  return db.transaction(async (tx) => {
    const removed = await tx
      .delete(llmEvaluatedModels)
      .where(
        and(
          eq(llmEvaluatedModels.app, input.app),
          eq(llmEvaluatedModels.tier, tier),
          eq(llmEvaluatedModels.model, model),
        ),
      )
      .returning({ id: llmEvaluatedModels.id });
    if (removed.length === 0) return false;
    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId,
      action: "llm_evaluated_model.unmarked",
      entityType: "llm_evaluated_model",
      entityId: `${input.app}:${tier}:${model}`,
      before: { app: input.app, tier, model },
      after: null,
    });
    return true;
  });
}

function validated(
  input: EvaluatedModelInput,
  { knownModelOnly = true }: { knownModelOnly?: boolean } = {},
): { tier: ModelTier; model: string } {
  if (!(EVALUABLE_TIERS as readonly string[]).includes(input.tier)) {
    throw new EvaluatedModelRefused("invalid_tier", "a model can be marked evaluated for the fast, best or realtime tier.");
  }
  const model = input.model.trim();
  // Unmarking takes back whatever is there, even a model pricing.ts has since dropped.
  if (!model || (knownModelOnly && !isChatModel(model))) {
    throw new EvaluatedModelRefused("invalid_model", `model "${model}" is not a chat model in pricing.ts's known model table.`);
  }
  return { tier: input.tier as ModelTier, model };
}

function isChatModel(model: string): boolean {
  const spec = providerSpec(providerForModel(model) ?? "");
  return isKnownModel(model) && spec !== null && isChatProvider(spec);
}

/**
 * The routing editor's warning before it re-routes an
 * {@link EVALUATION_REQUIRED} pair to a model not marked evaluated for it, or
 * null when there is nothing to warn about. The editor saves past it only with
 * an explicit "Route anyway".
 */
export async function routingEvaluationWarning(
  db: DbOrTx,
  input: { app: AppId; tier: string; model: string },
): Promise<string | null> {
  const requirement = evaluationRequirement(input.app, input.tier);
  if (!requirement) return null;
  if (await isModelEvaluated(db, input.app, input.tier, input.model)) return null;
  return (
    `${input.model} is not marked evaluated for ${appName(input.app)}'s ${input.tier} tier, which writes ${requirement.answers}. ` +
    `On it, ${appName(input.app)} ${requirement.withholds}. ` +
    `Mark the model evaluated first, or tick "Route anyway" to save regardless.`
  );
}
