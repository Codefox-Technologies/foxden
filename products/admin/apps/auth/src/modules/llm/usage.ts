import { and, eq, sql } from "drizzle-orm";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { EmbedTier, SpeakTier, TranscribeTier } from "@codefox/shared/ai/core.ts";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { appIdentities, identities, llmUsage } from "@/db/schema";
import type { GatewayTier } from "./policy";
import { priceAudio, priceCharacters, priceEmbedding, priceUsage, type TokenUsage } from "./pricing";

/**
 * The gateway's two-phase usage recorder.
 *
 * `beginUsage()` writes a `started` row BEFORE the provider call so a crash
 * mid-flight still leaves evidence a call was attempted — the row a
 * never-finished request leaves behind is itself the signal something went
 * wrong, not a gap an operator has to explain from logs. `finishUsage()`
 * updates that row afterward and is best-effort by design: a database hiccup
 * on the finishing write must never turn into a failed completion for a call
 * that actually succeeded against the provider. The caller already has the
 * text; losing the meter row for it is the acceptable failure, losing the
 * response is not.
 */

export class DuplicateUsageRequestError extends Error {
  constructor(readonly requestId: string) {
    super(`request_id ${requestId} has already been recorded`);
    this.name = "DuplicateUsageRequestError";
  }
}

export interface BeginUsageInput {
  app: AppId;
  /** Any routed tier — the audio ones (`transcribe`, 0029; `speak`, 0030) included. */
  tier: GatewayTier | TranscribeTier | SpeakTier | EmbedTier;
  /** The model `policy.ts` actually resolved to for this call. */
  model: string;
  /**
   * The calling product's own user id, when it has one to offer — Fennec's
   * transport-only proof call (F2) has none, and that is a legitimate,
   * expected case, not an error.
   */
  externalUserId: string | null;
  /** Client-supplied idempotency key. Must be unique; see `DuplicateUsageRequestError`. */
  requestId: string;
}

export interface UsageHandle {
  id: string;
}

/**
 * Resolve `(app, externalUserId)` to the person and their org, or nulls when it cannot be.
 *
 * Unresolved is a first-class, expected outcome: a caller with no mapped
 * identity yet (or none to offer at all) still gets a usage row, with
 * `attribution = 'unresolved'`. The alternative, refusing the call until
 * attribution resolves, would make a plumbing gap in `app_identities` an
 * outage for a product's AI feature, which is a worse failure than an
 * imperfectly-attributed bill.
 *
 * Admin's own calls (`management`: the palette, Ask Codefox) name the identity itself, since an identity id is this
 * service's own user id; every other app's id goes through `app_identities`.
 */
export async function resolveAttribution(
  db: DbOrTx,
  app: AppId,
  externalUserId: string | null,
): Promise<{ identityId: string | null; orgId: string | null }> {
  if (!externalUserId) return { identityId: null, orgId: null };
  const rows =
    app === "management"
      ? await db
          .select({ identityId: identities.id, orgId: identities.orgId })
          .from(identities)
          .where(eq(identities.id, externalUserId))
          .limit(1)
      : await db
          .select({ identityId: identities.id, orgId: identities.orgId })
          .from(appIdentities)
          .innerJoin(identities, eq(appIdentities.identityId, identities.id))
          .where(and(eq(appIdentities.app, app), eq(appIdentities.externalUserId, externalUserId)))
          .limit(1);
  return { identityId: rows[0]?.identityId ?? null, orgId: rows[0]?.orgId ?? null };
}

/**
 * Insert the `started` row for one provider call, resolving org attribution
 * first. Must be awaited before the provider call begins — that ordering is
 * the entire reason this function exists rather than a single post-call
 * insert.
 *
 * Throws {@link DuplicateUsageRequestError} when `requestId` has already been
 * recorded for this `app` (`llm_usage_app_request_id_uq` — scoped per app,
 * see `0005_llm_usage_request_id_scope.sql`) — the caller's signal to refuse
 * the request as a replay rather than double-billing a legitimate
 * client-side retry.
 */
export async function beginUsage(db: DbOrTx, input: BeginUsageInput): Promise<UsageHandle> {
  const { identityId, orgId } = await resolveAttribution(db, input.app, input.externalUserId);
  const id = newId("llu");

  try {
    await db.insert(llmUsage).values({
      id,
      app: input.app,
      orgId,
      identityId,
      attribution: orgId ? "resolved" : "unresolved",
      tier: input.tier,
      model: input.model,
      requestId: input.requestId,
      status: "started",
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new DuplicateUsageRequestError(input.requestId);
    throw error;
  }

  return { id };
}

export type FinishUsageResult =
  | {
      status: "succeeded";
      usage: TokenUsage;
      /**
       * What the vendor said the call cost, in micro-USD. Used only when
       * `pricing.ts` has no rate for the model — see {@link finishUsage}.
       */
      providerCostMicroUsd?: number;
    }
  | {
      /** A transcription: billed by audio length, not tokens (`priceAudio`). */
      status: "succeeded";
      audioMs: number;
    }
  | {
      /** A speech request: billed by characters of input (`priceCharacters`). */
      status: "succeeded";
      speechChars: number;
    }
  | {
      /** An embed request: billed by input tokens alone, at `EMBEDDING_MODELS`' rate (`priceEmbedding`). */
      status: "succeeded";
      embedTokens: number;
    }
  | {
      status: "failed";
      errorCode: string;
      /**
       * What the vendor billed for an answer the gateway still refused (a
       * refusal, an empty reply): the call failed, but its spend is real and
       * counts toward the rolling ceiling. Absent when nothing was billed.
       */
      usage?: TokenUsage;
      providerCostMicroUsd?: number;
    };

/**
 * Finish the row `beginUsage` started. **Best-effort**: any failure here is
 * caught, logged, and swallowed — never rethrown — because this runs after
 * the provider has already answered, and the caller's completion must reach
 * its own caller regardless of whether the meter write landed.
 *
 * Pricing is computed here, from `model`'s current `pricing.ts` rate at
 * finish time, and the rate snapshot is stored on the row so a later price
 * change cannot rewrite what this call is reported to have cost.
 *
 * **Our own rate wins whenever we have one.** A vendor-reported cost is only
 * consulted for a model with no local rate — the aggregator case, where the
 * price belongs to somebody else and moves without notice. Preferring the
 * local rate keeps the auditable path auditable: a row with rate columns was
 * priced by a table under our control, and a row with a cost but no rates was
 * priced by the vendor. That pair of states is readable off the row itself,
 * which is why neither needs a column saying which happened.
 *
 * A model with neither prices as `null`, never `0` — see `priceUsage`. That
 * state does not count toward the monthly spend ceiling, which is exactly why
 * `providers.test.ts` refuses an unpriced model whose vendor reports nothing.
 */
export async function finishUsage(
  db: DbOrTx,
  handle: UsageHandle,
  model: string,
  result: FinishUsageResult,
): Promise<void> {
  try {
    if (result.status === "succeeded" && "audioMs" in result) {
      const priced = priceAudio(model, result.audioMs);
      await db
        .update(llmUsage)
        .set({
          status: "succeeded",
          // The billed length (the vendor's floor applied) where we price the
          // model; the heard length where we do not, with cost left null.
          audioMs: priced?.billedMs ?? result.audioMs,
          audioRateMicroUsdPerHour: priced?.rateMicroUsdPerHour ?? null,
          costMicroUsd: priced?.costMicroUsd ?? null,
          finishedAt: sql`now()`,
        })
        .where(eq(llmUsage.id, handle.id));
    } else if (result.status === "succeeded" && "embedTokens" in result) {
      const priced = priceEmbedding(model, result.embedTokens);
      await db
        .update(llmUsage)
        .set({
          status: "succeeded",
          inputTokens: result.embedTokens,
          inputRateMicroUsdPerMtok: priced?.inputRateMicroUsdPerMtok ?? null,
          costMicroUsd: priced?.costMicroUsd ?? null,
          finishedAt: sql`now()`,
        })
        .where(eq(llmUsage.id, handle.id));
    } else if (result.status === "succeeded" && "speechChars" in result) {
      const priced = priceCharacters(model, result.speechChars);
      await db
        .update(llmUsage)
        .set({
          status: "succeeded",
          speechChars: result.speechChars,
          speechRateMicroUsdPerMillionChars: priced?.rateMicroUsdPerMillionChars ?? null,
          costMicroUsd: priced?.costMicroUsd ?? null,
          finishedAt: sql`now()`,
        })
        .where(eq(llmUsage.id, handle.id));
    } else if (result.status === "succeeded") {
      const priced = priceUsage(model, result.usage);
      // Only when the table has nothing to say. `?? null` rather than `?? 0`:
      // an unpriced call must stay visibly unpriced on the dashboard, not
      // masquerade as a free one.
      const costMicroUsd = priced?.costMicroUsd ?? result.providerCostMicroUsd ?? null;
      await db
        .update(llmUsage)
        .set({
          status: "succeeded",
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
          cacheWriteTokens: result.usage.cacheWriteTokens,
          cacheReadTokens: result.usage.cacheReadTokens,
          costMicroUsd,
          inputRateMicroUsdPerMtok: priced?.inputRateMicroUsdPerMtok ?? null,
          outputRateMicroUsdPerMtok: priced?.outputRateMicroUsdPerMtok ?? null,
          cacheWriteRateMicroUsdPerMtok: priced?.cacheWriteRateMicroUsdPerMtok ?? null,
          cacheReadRateMicroUsdPerMtok: priced?.cacheReadRateMicroUsdPerMtok ?? null,
          finishedAt: sql`now()`,
        })
        .where(eq(llmUsage.id, handle.id));
    } else {
      const billed = result.usage;
      const priced = billed ? priceUsage(model, billed) : null;
      await db
        .update(llmUsage)
        .set({
          status: "failed",
          errorCode: result.errorCode,
          ...(billed
            ? {
                inputTokens: billed.inputTokens,
                outputTokens: billed.outputTokens,
                cacheWriteTokens: billed.cacheWriteTokens,
                cacheReadTokens: billed.cacheReadTokens,
                costMicroUsd: priced?.costMicroUsd ?? result.providerCostMicroUsd ?? null,
                inputRateMicroUsdPerMtok: priced?.inputRateMicroUsdPerMtok ?? null,
                outputRateMicroUsdPerMtok: priced?.outputRateMicroUsdPerMtok ?? null,
                cacheWriteRateMicroUsdPerMtok: priced?.cacheWriteRateMicroUsdPerMtok ?? null,
                cacheReadRateMicroUsdPerMtok: priced?.cacheReadRateMicroUsdPerMtok ?? null,
              }
            : {}),
          finishedAt: sql`now()`,
        })
        .where(eq(llmUsage.id, handle.id));
    }
  } catch (error) {
    // Best-effort: a failed finish must never fail the completion it is
    // recording. Logged so a systemic finishUsage failure (e.g. a bad
    // migration) is still discoverable, just never on the request's own path.
    console.error("llm usage finishUsage failed", {
      usageId: handle.id,
      status: result.status,
      error,
    });
  }
}
