import { and, eq, sql } from "drizzle-orm";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { EmbedTier, ImageTier, ModelTier, SpeakTier, TranscribeTier } from "@codefox/shared/ai/core.ts";
import { newId } from "@/common/ids";
import { env } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { llmRoutingPolicy } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";
import { audioRoutingCheck } from "./audio-routing";
import { isKnownModel, providerForModel } from "./pricing";
import { isChatProvider, PROVIDERS, providerSpec } from "./providers";

/**
 * An empty or malformed `llm_routing_policy` must never brick a product's AI, so `resolveRouting` falls back
 * to the pure `defaultRouting`.
 */

interface RoutingDecision {
  model: string;
  maxOutputTokens: number;
}

/** Chat code takes `ModelTier` and never sees the others; only rows, meters and the editor span them all. */
export type GatewayTier = ModelTier | TranscribeTier | SpeakTier | EmbedTier | ImageTier;

/** Decided by its vendor's kind, never stored. */
function modelIsChat(model: string): boolean {
  const spec = providerSpec(providerForModel(model) ?? "");
  return spec !== null && isChatProvider(spec);
}

/**
 * The built-in fallback, cheap in the MODEL so that a missing row never means a surprise bill; the output
 * ceiling is not where it saves. Pure: it never reads the database and never throws.
 */
export function defaultRouting(_app: AppId, tier: ModelTier): RoutingDecision {
  switch (tier) {
    // The ceiling is a runaway guard, not a budget: a caller is billed for tokens produced, so a tight one saves
    // nothing and cuts honest requests off mid-JSON.
    case "fast":
      return { model: "claude-haiku-4-5", maxOutputTokens: 4096 };
    // Arctic's note enhancement asks for 8192: a lower ceiling takes the tail off a long meeting's notes.
    case "best":
      return { model: "claude-sonnet-5", maxOutputTokens: 8192 };
    // Live in-call assist. The same model as `fast` but a SEPARATE tier, so it can be re-pointed alone. The
    // ceiling is sized to a card (headline, fact id, short quote).
    case "realtime":
      return { model: "claude-haiku-4-5", maxOutputTokens: 1024 };
    default: {
      // A tier added to the shared `ModelTier` without a case here fails loudly instead of falling through.
      const exhaustive: never = tier;
      throw new Error(`policy.ts: no default routing for tier ${String(exhaustive)}`);
    }
  }
}

/**
 * Clamped into `[1, max]`, not refused: asking for too much is not invalid, and a 4xx would only make every
 * caller build a retry.
 */
export function clampMaxTokens(requested: number, max: number): number {
  if (!Number.isFinite(requested)) return max;
  const truncated = Math.trunc(requested);
  if (truncated < 1) return 1;
  return Math.min(truncated, max);
}

function isWellFormed(row: { model: string; maxOutputTokens: number } | undefined): row is {
  model: string;
  maxOutputTokens: number;
} {
  return (
    row !== undefined &&
    typeof row.model === "string" &&
    row.model.trim().length > 0 &&
    Number.isInteger(row.maxOutputTokens) &&
    row.maxOutputTokens > 0
  );
}

/**
 * Checked here and not trusted from the database: a hand-run `UPDATE` may leave a blank model or a zero cap,
 * which must fall back and never break a feature.
 */
export async function resolveRouting(
  db: DbOrTx,
  app: AppId,
  tier: ModelTier,
): Promise<RoutingDecision> {
  const rows = await db
    .select({ model: llmRoutingPolicy.model, maxOutputTokens: llmRoutingPolicy.maxOutputTokens })
    .from(llmRoutingPolicy)
    .where(and(eq(llmRoutingPolicy.app, app), eq(llmRoutingPolicy.tier, tier)))
    .limit(1);

  const row = rows[0];
  // A model this table does not know still resolves, and is refused downstream with a code.
  if (isWellFormed(row)) {
    return { model: row.model, maxOutputTokens: row.maxOutputTokens };
  }
  return defaultRouting(app, tier);
}

export class RoutingPolicyRefused extends Error {
  readonly code: "invalid_model" | "provider_not_configured" | "invalid_max_output_tokens";
  constructor(
    code: "invalid_model" | "provider_not_configured" | "invalid_max_output_tokens",
    message: string,
  ) {
    super(message);
    this.code = code;
    this.name = "RoutingPolicyRefused";
  }
}

export interface RoutingPolicyRow extends RoutingDecision {
  app: AppId;
  tier: GatewayTier;
  updatedAt: Date;
}

export async function listRoutingPolicy(db: DbOrTx): Promise<RoutingPolicyRow[]> {
  const rows = await db
    .select({
      app: llmRoutingPolicy.app,
      tier: llmRoutingPolicy.tier,
      model: llmRoutingPolicy.model,
      maxOutputTokens: llmRoutingPolicy.maxOutputTokens,
      updatedAt: llmRoutingPolicy.updatedAt,
    })
    .from(llmRoutingPolicy)
    .orderBy(llmRoutingPolicy.app, llmRoutingPolicy.tier);
  // `decide` is a retired tier: an old row routes nothing.
  return rows.flatMap(({ tier, ...row }) => (tier === "decide" ? [] : [{ ...row, tier }]));
}

interface UpsertRoutingPolicyInput {
  app: AppId;
  tier: GatewayTier;
  model: string;
  maxOutputTokens: number;
  actorIdentityId: string | null;
}

/**
 * Audited **in the same transaction**. `SELECT` then `UPDATE`/`INSERT`, not `ON CONFLICT`, so the audit row
 * has the previous values.
 */
export async function upsertRoutingPolicy(db: Db, input: UpsertRoutingPolicyInput): Promise<void> {
  const model = input.model.trim();
  if (!model) {
    throw new RoutingPolicyRefused("invalid_model", "model must not be blank.");
  }
  // A model `pricing.ts` does not price would fail every call or record unpriced spend, so it is refused before
  // it is written. The other tiers choose among their own tables (`audio-routing.ts`).
  const audio = audioRoutingCheck(input.tier, model);
  if (audio && "refusal" in audio) {
    throw new RoutingPolicyRefused("invalid_model", audio.refusal);
  }
  if (!audio && !isKnownModel(model)) {
    throw new RoutingPolicyRefused("invalid_model", `model "${model}" is not in pricing.ts's known model table.`);
  }
  // A chat tier takes a chat vendor's model; checked first, because a mismatch is wrong on every deployment.
  // Then the vendor's key: without it the row would save and fail every call with 503. The gate is here because
  // every writer routes through this function. It names the env var, never its value.
  if (!audio && !modelIsChat(model)) {
    throw new RoutingPolicyRefused("invalid_model", `${model} is not a chat model.`);
  }
  const provider = audio ? audio.provider : providerForModel(model);
  if (provider) {
    const { apiKeyEnvVar } = PROVIDERS[provider];
    // Key PRESENCE, not `configuredProviders()`, which is false for EVERY vendor while `LLM_GATEWAY_DISABLED` is
    // set and would refuse every write naming a key that is already set.
    const key = (env() as unknown as Record<string, string | undefined>)[apiKeyEnvVar];
    if (!key) {
      throw new RoutingPolicyRefused(
        "provider_not_configured",
        `${model} needs ${apiKeyEnvVar} on this deployment.`,
      );
    }
  }
  if (!Number.isInteger(input.maxOutputTokens) || input.maxOutputTokens <= 0) {
    throw new RoutingPolicyRefused(
      "invalid_max_output_tokens",
      "max output tokens must be a positive integer.",
    );
  }

  await db.transaction(async (tx) => {
    const existing = await tx
      .select({
        id: llmRoutingPolicy.id,
        model: llmRoutingPolicy.model,
        maxOutputTokens: llmRoutingPolicy.maxOutputTokens,
      })
      .from(llmRoutingPolicy)
      .where(and(eq(llmRoutingPolicy.app, input.app), eq(llmRoutingPolicy.tier, input.tier)))
      .limit(1);

    const current = existing[0];
    const before = current ? { model: current.model, maxOutputTokens: current.maxOutputTokens } : null;

    if (current) {
      await tx
        .update(llmRoutingPolicy)
        .set({ model, maxOutputTokens: input.maxOutputTokens, updatedAt: sql`now()` })
        .where(eq(llmRoutingPolicy.id, current.id));
    } else {
      await tx.insert(llmRoutingPolicy).values({
        id: newId("lrp"),
        app: input.app,
        tier: input.tier,
        model,
        maxOutputTokens: input.maxOutputTokens,
      });
    }

    // In the same transaction as the write above, so a failed audit row rolls it back.
    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId,
      action: "llm_routing_policy.updated",
      entityType: "llm_routing_policy",
      entityId: `${input.app}:${input.tier}`,
      before,
      after: { model, maxOutputTokens: input.maxOutputTokens },
    });
  });
}

interface ClearRoutingPolicyInput {
  app: AppId;
  tier: GatewayTier;
  actorIdentityId: string | null;
}

/**
 * Back to `defaultRouting`. Returns whether a row was removed; a no-op writes no audit row. Audited in the
 * same transaction.
 */
export async function clearRoutingPolicy(db: Db, input: ClearRoutingPolicyInput): Promise<boolean> {
  return db.transaction(async (tx) => {
    const existing = await tx
      .select({
        id: llmRoutingPolicy.id,
        model: llmRoutingPolicy.model,
        maxOutputTokens: llmRoutingPolicy.maxOutputTokens,
      })
      .from(llmRoutingPolicy)
      .where(and(eq(llmRoutingPolicy.app, input.app), eq(llmRoutingPolicy.tier, input.tier)))
      .limit(1);

    const current = existing[0];
    if (!current) return false;

    await tx.delete(llmRoutingPolicy).where(eq(llmRoutingPolicy.id, current.id));

    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId,
      action: "llm_routing_policy.cleared",
      entityType: "llm_routing_policy",
      entityId: `${input.app}:${input.tier}`,
      before: { model: current.model, maxOutputTokens: current.maxOutputTokens },
      after: null,
    });

    return true;
  });
}
