import { and, eq, sql } from "drizzle-orm";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { ClassifyTier, EmbedTier, ModelTier, SpeakTier, TranscribeTier } from "@codefox/shared/ai/core.ts";
import { newId } from "@/common/ids";
import { env } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { llmRoutingPolicy } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";
import { audioRoutingCheck } from "./audio-routing";
import { isKnownModel, providerForModel } from "./pricing";
import { isChatProvider, isClassifierProvider, PROVIDERS, providerSpec } from "./providers";

/**
 * Resolve which model serves an (app, tier) pair, and the output-token cap for
 * that call.
 *
 * Two layers, deliberately: a pure, hardcoded `defaultRouting` that can never
 * be missing or wrong, and a DB-backed `resolveRouting` that reads
 * `llm_routing_policy` and falls back to the first the moment anything about
 * the row looks off. `llm_routing_policy` being empty — the state it is in on
 * a fresh deployment, before anyone has ever visited the routing editor
 * (A10) — must not brick every product's AI feature on day one.
 */

export interface RoutingDecision {
  model: string;
  maxOutputTokens: number;
}

/**
 * Every tier `llm_routing_policy` and `llm_usage` can hold: the three chat
 * tiers, the classifier's `decide`, and the two audio tiers (`transcribe`,
 * `speak` — routed by `audio-routing.ts`). Chat code takes
 * `ModelTier` and never sees the others; only rows, meters and the editor span
 * them all.
 */
export type GatewayTier = ModelTier | ClassifyTier | TranscribeTier | SpeakTier | EmbedTier;

/** Which side of the gateway a model serves — decided by its vendor's kind, never stored. */
function modelIsClassifier(model: string): boolean {
  const spec = providerSpec(providerForModel(model) ?? "");
  return spec !== null && isClassifierProvider(spec);
}

function modelIsChat(model: string): boolean {
  const spec = providerSpec(providerForModel(model) ?? "");
  return spec !== null && isChatProvider(spec);
}

/**
 * The compile-time fallback. Conservative in the dimension that actually
 * bills — the MODEL — because this path only runs when the operator-facing
 * knob (`llm_routing_policy`) has nothing to say, and a fallback that is
 * itself expensive would turn "policy row missing" into "surprise bill".
 *
 * The output ceiling is deliberately NOT where that thrift lives; see the
 * per-tier note below. Production runs on this fallback today (the policy
 * table is empty), so these numbers are the real ones, not a theoretical
 * default.
 *
 * Never reads the database, never throws, and returns the same answer for
 * every call with the same arguments — that purity is what makes it a safe
 * last resort to fall back to mid-request.
 */
export function defaultRouting(_app: AppId, tier: ModelTier): RoutingDecision {
  switch (tier) {
    // The cheap MODEL is what makes this tier cheap. The ceiling is a runaway
    // guard, not a budget — a caller sends its own `maxTokens` (which
    // `clampMaxTokens` only ever lowers) and is billed for tokens actually
    // produced, so a tight ceiling saves nothing and instead truncates honest
    // requests. At 1024 it silently cut Sidecar's observer, which asks for
    // 2800, off mid-JSON; the caller then reported unparseable output for what
    // was really a budget it was never told it had exceeded.
    case "fast":
      return { model: "claude-haiku-4-5", maxOutputTokens: 4096 };
    // Same reasoning, and the same real case: Arctic's note enhancement asks
    // for 8192 and says in as many words that it has "the full 8192-token
    // output budget" — 4096 quietly halved that and took the tail off a long
    // meeting's notes.
    case "best":
      return { model: "claude-sonnet-5", maxOutputTokens: 8192 };
    // Live in-call assist (Sidecar Agent Assist). Same cheap model as `fast`
    // today; a SEPARATE tier so `llm_routing_policy` can re-point it — to a
    // different model, or one day a different provider — without touching any
    // other caller. The ceiling is a runaway guard sized to a card (headline +
    // fact id + short quote), not a budget; see the fast/best notes above.
    case "realtime":
      return { model: "claude-haiku-4-5", maxOutputTokens: 1024 };
    default: {
      // Exhaustiveness guard: ModelTier is a closed union today ("fast" |
      // "best" | "realtime"). A fourth tier added to shared's core.ts without
      // a case added here would otherwise silently fall through with `model`
      // as `never` stringified — this makes that a loud, readable failure
      // instead.
      const exhaustive: never = tier;
      throw new Error(`policy.ts: no default routing for tier ${String(exhaustive)}`);
    }
  }
}

/**
 * Clamp a requested output-token budget into `[1, max]` rather than refusing
 * an out-of-range request. A caller asking for too many tokens is asking for
 * more than policy allows, not asking for something invalid — the honest
 * response is "here is what you actually get", not a 4xx that forces a retry
 * loop the caller has to build for a case that costs this service nothing to
 * just satisfy differently.
 */
export function clampMaxTokens(requested: number, max: number): number {
  if (!Number.isFinite(requested)) return max;
  const truncated = Math.trunc(requested);
  if (truncated < 1) return 1;
  return Math.min(truncated, max);
}

/** A `llm_routing_policy` row is usable only if both fields are well-formed. */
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
 * Resolve routing for `(app, tier)`: the operator-configured row when one
 * exists and is well-formed, `defaultRouting` otherwise.
 *
 * "Malformed" is checked here, not trusted from the database, on purpose —
 * `max_output_tokens` is `NOT NULL` and `integer` at the schema layer, so this
 * is mainly a second line of defense against a row a future migration or a
 * hand-run `UPDATE` leaves in a state the schema alone did not forbid (e.g. a
 * blank string model, or zero as a cap). Falling back rather than throwing
 * keeps a bad row a routing decision away from a broken feature.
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
  // A classifier model on a chat tier is a row that crossed sides — possible
  // only by hand, since `upsertRoutingPolicy` refuses it — and is treated as
  // malformed: the chat route must never hand a prompt to Jev. A model this
  // table does not know still resolves (and is refused downstream with a
  // code), exactly as before.
  if (isWellFormed(row) && !modelIsClassifier(row.model)) {
    return { model: row.model, maxOutputTokens: row.maxOutputTokens };
  }
  return defaultRouting(app, tier);
}

export interface ClassifyRoutingDecision {
  model: string;
}

/**
 * `decide` → TypeSafe's Jev, pinned to a version (`pricing.ts` prices that
 * exact id). Same purity as {@link defaultRouting}: no DB, no throw. There is
 * no output cap to choose — a classifier returns probabilities, not tokens —
 * so the decision is the model alone.
 */
export function defaultClassifyRouting(_app: AppId, tier: ClassifyTier): ClassifyRoutingDecision {
  switch (tier) {
    case "decide":
      return { model: "jev-1.13.0" };
    default: {
      const exhaustive: never = tier;
      throw new Error(`policy.ts: no default classify routing for tier ${String(exhaustive)}`);
    }
  }
}

/**
 * The operator's `(app, decide)` row when it names a model a classifier vendor
 * serves, {@link defaultClassifyRouting} otherwise. Same table as chat
 * routing, so re-pointing `decide` (a newer Jev, one day another classifier)
 * is the same console edit; `max_output_tokens` is NOT NULL there and simply
 * unused for this tier. A row naming a chat or unknown model falls back rather
 * than sending a transcript to a vendor that cannot classify it.
 */
export async function resolveClassifyRouting(
  db: DbOrTx,
  app: AppId,
  tier: ClassifyTier,
): Promise<ClassifyRoutingDecision> {
  const rows = await db
    .select({ model: llmRoutingPolicy.model, maxOutputTokens: llmRoutingPolicy.maxOutputTokens })
    .from(llmRoutingPolicy)
    .where(and(eq(llmRoutingPolicy.app, app), eq(llmRoutingPolicy.tier, tier)))
    .limit(1);

  const model = rows[0]?.model;
  if (typeof model === "string" && modelIsClassifier(model)) return { model };
  return defaultClassifyRouting(app, tier);
}

export class RoutingPolicyRefused extends Error {
  constructor(
    readonly code: "invalid_model" | "provider_not_configured" | "invalid_max_output_tokens",
    message: string,
  ) {
    super(message);
    this.name = "RoutingPolicyRefused";
  }
}

export interface RoutingPolicyRow extends RoutingDecision {
  app: AppId;
  tier: GatewayTier;
  updatedAt: Date;
}

/** Every operator-configured row, for the usage console's editor table. */
export async function listRoutingPolicy(db: DbOrTx): Promise<RoutingPolicyRow[]> {
  return db
    .select({
      app: llmRoutingPolicy.app,
      tier: llmRoutingPolicy.tier,
      model: llmRoutingPolicy.model,
      maxOutputTokens: llmRoutingPolicy.maxOutputTokens,
      updatedAt: llmRoutingPolicy.updatedAt,
    })
    .from(llmRoutingPolicy)
    .orderBy(llmRoutingPolicy.app, llmRoutingPolicy.tier);
}

export interface UpsertRoutingPolicyInput {
  app: AppId;
  tier: GatewayTier;
  model: string;
  maxOutputTokens: number;
  actorIdentityId: string | null;
}

/**
 * Set the model + output cap for an `(app, tier)` pair, and write the audit
 * row that records it — **in the same transaction**. `writeAudit`'s own rule
 * 1 (audit/service.ts) is the whole reason this is one function and not two
 * call sites: a policy change that commits with no audit row is a routing
 * decision nobody can later explain, and an audit row for a policy change
 * that did not commit is a history of something that never happened.
 *
 * `(app, tier)` uniqueness is the schema's (`llm_routing_policy_app_tier_uq`)
 * — this is an upsert (`SELECT` then `UPDATE`/`INSERT` inside the same
 * transaction) rather than relying on `ON CONFLICT`, so the *previous* row's
 * values are available to put in the audit row's `before`.
 */
export async function upsertRoutingPolicy(db: Db, input: UpsertRoutingPolicyInput): Promise<void> {
  const model = input.model.trim();
  if (!model) {
    throw new RoutingPolicyRefused("invalid_model", "model must not be blank.");
  }
  // `pricing.ts` is the estate's one source of truth for what a model costs.
  // A typo'd or unpriced model id committed here either fails every call for
  // this (app, tier) at the provider, or silently records unpriced spend
  // (queries.ts's "unpriced calls" stat exists for exactly that gap) — refused
  // here instead, before it is ever written.
  // The audio tiers choose among `pricing.ts`'s audio tables, never `MODELS`
  // (`audio-routing.ts`): a chat model cannot transcribe, nor a voice chat.
  const audio = audioRoutingCheck(input.tier, model);
  if (audio && "refusal" in audio) {
    throw new RoutingPolicyRefused("invalid_model", audio.refusal);
  }
  if (!audio && !isKnownModel(model)) {
    throw new RoutingPolicyRefused("invalid_model", `model "${model}" is not in pricing.ts's known model table.`);
  }
  // A priced model whose vendor has no key on THIS deployment saves clean and
  // then fails every gateway call for this (app, tier) with
  // `gateway_not_configured` (503) until a human notices — production holds
  // one vendor key while pricing.ts knows seven vendors' models, so that is
  // the likely save, not the exotic one. The console's "— key not set"
  // optgroup label is a hint an operator can ignore; this is the gate, and it
  // lives here rather than in the server action because every writer routes
  // through this function. Names the env var (never its value) because
  // setting it is the operator's next action.
  // Chat and classification never cross (`providers.ts`). Checked before the
  // key, because a mismatched pair is wrong on every deployment, keyed or not.
  if (input.tier === "decide" && !modelIsClassifier(model)) {
    throw new RoutingPolicyRefused("invalid_model", `${model} is a chat model; the decide tier needs a classifier.`);
  }
  if (!audio && input.tier !== "decide" && !modelIsChat(model)) {
    throw new RoutingPolicyRefused("invalid_model", `${model} is a classifier; it can only serve the decide tier.`);
  }
  const provider = audio ? audio.provider : providerForModel(model);
  if (provider) {
    const { apiKeyEnvVar } = PROVIDERS[provider];
    // Key PRESENCE, deliberately not `configuredProviders()`: that helper
    // answers "reachable right now", which is also false for EVERY vendor
    // while `LLM_GATEWAY_DISABLED` is set — so it would refuse every routing
    // write during a kill-switch window with a message naming a key that is
    // already set, sending an operator to rotate a credential mid-incident.
    // The kill switch is an estate-wide runtime lever, not a statement about
    // which keys this box holds, and blocking edits under it buys nothing
    // (the gateway refuses every call regardless of routing).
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

    // Same transaction as the write above — see the module doc. A test that
    // forces this insert to fail (`tests/integration/llm-policy.test.ts`)
    // asserts the policy write above rolls back with it.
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

export interface ClearRoutingPolicyInput {
  app: AppId;
  tier: GatewayTier;
  actorIdentityId: string | null;
}

/**
 * Remove the `(app, tier)` override, reverting that pair to the compile-time
 * `defaultRouting` — the counterpart to {@link upsertRoutingPolicy}. Deleting
 * the row is not the same as pointing it somewhere cheap: it means "this pair
 * has no operator opinion", which is the state a fresh deployment is in and
 * which `resolveRouting` already treats as normal, so a reset can never brick a
 * product's AI feature.
 *
 * Returns whether a row was actually removed, so the caller can tell a real
 * reset from a no-op — a pair with no override, or a double-submit racing
 * another admin — rather than reporting a reset that changed nothing.
 *
 * The delete and its audit row share one transaction for the same reason the
 * upsert does (writeAudit rule 1): a routing pair that quietly reverts to
 * fallback with no audit trail is a change nobody can later explain. A no-op
 * writes no audit row — there was no change to record.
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
