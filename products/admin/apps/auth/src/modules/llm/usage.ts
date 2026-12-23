import { and, eq, sql } from "drizzle-orm";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { EmbedTier, ImageSize, SpeakTier, TranscribeTier } from "@codefox/shared/ai/core.ts";
import type { ImageUsage } from "@codefox/shared/ai/image.ts";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { appIdentities, identities, llmUsage } from "@/db/schema";
import type { GatewayTier } from "./policy";
import { completionCostMicroUsd, priceAudio, priceCharacters, priceEmbedding, priceImages, priceUsage, type TokenUsage } from "./pricing";

/**
 * Two-phase: `beginUsage()` writes a `started` row BEFORE the provider call, so a crash leaves evidence;
 * `finishUsage()` is best-effort, because losing the meter row is acceptable and losing the response is not.
 */

export class DuplicateUsageRequestError extends Error {
  readonly requestId: string;
  constructor(requestId: string) {
    super(`request_id ${requestId} has already been recorded`);
    this.requestId = requestId;
    this.name = "DuplicateUsageRequestError";
  }
}

interface BeginUsageInput {
  app: AppId;
  tier: GatewayTier | TranscribeTier | SpeakTier | EmbedTier;
  model: string;
  /** Null is expected, not an error. */
  externalUserId: string | null;
  /** Must be unique; see `DuplicateUsageRequestError`. */
  requestId: string;
}

interface UsageHandle {
  id: string;
}

/**
 * Unresolved is expected: refusing the call would make a gap in `app_identities` an outage for a product's AI.
 * `management` names the identity itself; every other app's id goes through `app_identities`.
 */
async function resolveAttribution(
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
 * Must be awaited before the provider call begins. Throws {@link DuplicateUsageRequestError} when `requestId`
 * is already recorded for this `app`: the caller refuses the replay and never bills twice.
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

type FinishUsageResult =
  | {
      status: "succeeded";
      usage: TokenUsage;
      /** Micro-USD. Used only when `pricing.ts` has no rate for the model. */
      providerCostMicroUsd?: number;
    }
  | {
      status: "succeeded";
      audioMs: number;
    }
  | {
      status: "succeeded";
      speechChars: number;
    }
  | {
      status: "succeeded";
      embedTokens: number;
    }
  | {
      /** Per picture by its size, or by the tokens the vendor counted for a model sold by the token. */
      status: "succeeded";
      images: number;
      size: ImageSize;
      imageUsage?: ImageUsage;
    }
  | {
      status: "failed";
      errorCode: string;
      /**
       * What the vendor billed for an answer the gateway still refused: the spend is real and counts toward the
       * ceiling. Absent when nothing was billed.
       */
      usage?: TokenUsage;
      providerCostMicroUsd?: number;
    };

/**
 * A vendor's malformed count is rounded (or zero) so it never fails the pricing or the write and leaves a
 * billed call `started`.
 */
const wholeTokens = (n: number): number => (Number.isFinite(n) && n > 0 ? Math.round(n) : 0);

function wholeUsage(usage: TokenUsage): TokenUsage {
  return {
    inputTokens: wholeTokens(usage.inputTokens),
    outputTokens: wholeTokens(usage.outputTokens),
    cacheWriteTokens: wholeTokens(usage.cacheWriteTokens),
    cacheReadTokens: wholeTokens(usage.cacheReadTokens),
  };
}

/** The gateway answers this same number (`complete.ts`), so the answer and the meter always agree. */
export function meteredCompletionCost(model: string, usage: TokenUsage, providerCostMicroUsd: number | undefined): number | null {
  return completionCostMicroUsd(model, wholeUsage(usage), providerCostMicroUsd);
}

/**
 * **Best-effort**: a failure is logged and never rethrown, because the provider has already answered. The rate
 * snapshot is stored, so a later price change never rewrites this row.
 * **Our own rate wins whenever we have one**; a vendor-reported cost is for a model with no local rate. A row
 * with a cost but no rates was priced by the vendor. With neither, `null`, never `0`, and it does not count
 * toward the spend ceiling.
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
          // The billed length where we price the model; else the heard length, with cost left null.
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
    } else if (result.status === "succeeded" && "images" in result) {
      const priced = priceImages(model, result.size, result.images, result.imageUsage);
      await db
        .update(llmUsage)
        .set({
          status: "succeeded",
          images: result.images,
          ...(result.imageUsage ? { inputTokens: result.imageUsage.inputTextTokens + result.imageUsage.inputImageTokens, outputTokens: result.imageUsage.outputTokens } : {}),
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
      // A vendor's malformed count must fail neither the pricing nor the write: the call was billed either way.
      const usage = wholeUsage(result.usage);
      const priced = priceUsage(model, usage);
      // `null`, not `0`: an unpriced call must stay visibly unpriced.
      const costMicroUsd = meteredCompletionCost(model, result.usage, result.providerCostMicroUsd);
      await db
        .update(llmUsage)
        .set({
          status: "succeeded",
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cacheWriteTokens: usage.cacheWriteTokens,
          cacheReadTokens: usage.cacheReadTokens,
          costMicroUsd,
          inputRateMicroUsdPerMtok: priced?.inputRateMicroUsdPerMtok ?? null,
          outputRateMicroUsdPerMtok: priced?.outputRateMicroUsdPerMtok ?? null,
          cacheWriteRateMicroUsdPerMtok: priced?.cacheWriteRateMicroUsdPerMtok ?? null,
          cacheReadRateMicroUsdPerMtok: priced?.cacheReadRateMicroUsdPerMtok ?? null,
          finishedAt: sql`now()`,
        })
        .where(eq(llmUsage.id, handle.id));
    } else {
      const billed = result.usage ? wholeUsage(result.usage) : undefined;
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
    // A failed finish must never fail the completion it records. Logged so a systemic failure is still found.
    console.error("llm usage finishUsage failed", {
      usageId: handle.id,
      status: result.status,
      error,
    });
  }
}
