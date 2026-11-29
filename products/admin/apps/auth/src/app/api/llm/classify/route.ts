import { boundedArray } from "@codefox/shared/validation/bounded-array";
import { NextResponse } from "next/server";
import { z } from "zod/v3";
import { AI_CLASSIFY_CONTRACT_VERSION } from "@codefox/shared/ai/core.ts";
import type { AdminClassifyRequest, AdminClassifyResponse, ClassifyQuestion } from "@codefox/shared/ai/core.ts";
import { providerCredentials } from "@/config/env";
import { db } from "@/db/client";
import { evaluateLimits, resolveAppLimits } from "@/modules/llm/limits";
import { resolveClassifyRouting } from "@/modules/llm/policy";
import { usageEnforcementSnapshot } from "@/modules/llm/queries";
import { providerForModel } from "@/modules/llm/pricing";
import { isClassifierProvider, providerSpec } from "@/modules/llm/providers";
import { classifyViaSystemOne, ClassifierUpstreamError } from "@/modules/llm/systemone";
import { beginUsage, DuplicateUsageRequestError, finishUsage } from "@/modules/llm/usage";
import { authenticateGatewayRequest, safeSinkErrorCode } from "../gateway-auth";

/**
 * `POST /api/llm/classify` — the gateway's classifier route: a state (a
 * transcript window, a record) plus typed questions in, one probability-
 * bearing answer per question out. Served by TypeSafe's Jev
 * (`jev-1.13.0`), resolved from tier `decide` by `policy.ts`.
 *
 * Everything that makes `/complete` safe applies here unchanged, from the
 * same code: the signature gate (`../gateway-auth.ts`), per-app limits
 * (`evaluateLimits`, #1262's `{error}` refusals), `tier`-not-model routing,
 * and the two-phase meter (`beginUsage` before the call, `finishUsage` after)
 * into the same `llm_usage` ledger — so a classify call counts toward the
 * app's daily and 30-day ceilings and shows on /usage like any completion.
 *
 * **Never logs the state or the questions.** Refusals log app, code and
 * status only; upstream failures are fixed codes (`systemone.ts`).
 */
export const dynamic = "force-dynamic";

/** Matches `adminGatewayClassifier`'s default `path` — the signed path. */
const CLASSIFY_PATH = "/api/llm/classify";

/** `/complete`'s two, plus `authorization`: TypeSafe authenticates by bearer
 *  token, so a caller-supplied one is exactly the smuggled second credential
 *  the list exists to refuse. */
const PROVIDER_HEADERS = ["x-api-key", "anthropic-version", "authorization"] as const;

/**
 * Jev's context is 32k tokens for state plus the longest question. ~120k
 * characters of JSON is roughly that at ~4 chars/token — a coarse, cheap
 * pre-check that refuses an obviously oversized window here, with a code the
 * caller can act on (trim the window), rather than as a billed upstream 4xx.
 */
const MAX_STATE_JSON_CHARS = 120_000;

const MAX_QUESTIONS = 32;

const instructions = z.union([z.string().min(1).max(20_000), z.record(z.string(), z.unknown())]);
const criterion = z.union([z.string().max(20_000), z.record(z.string(), z.unknown())]);

const questionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("noul"),
    instructions,
    criteria: z.object({ true: z.string().max(20_000).optional(), false: z.string().max(20_000).optional() }).optional(),
  }),
  z.object({
    type: z.literal("choice"),
    instructions,
    criteria: z
      .record(z.string(), z.union([criterion, z.null()]))
      .refine((options) => {
        const count = Object.keys(options).length;
        return count >= 1 && count <= 255;
      }),
  }),
  z.object({
    type: z.literal("score"),
    instructions,
    criteria: boundedArray(criterion, 10, 2),
  }),
]);

const classifyRequestSchema = z.object({
  v: z.literal(AI_CLASSIFY_CONTRACT_VERSION),
  // TypeSafe takes a string, an object or an array — never a bare scalar.
  state: z.union([z.string(), z.array(z.unknown()), z.record(z.string(), z.unknown())]),
  questions: z
    .record(z.string().min(1).max(128), questionSchema)
    .refine((questions) => {
      const count = Object.keys(questions).length;
      return count >= 1 && count <= MAX_QUESTIONS;
    }),
  tier: z.literal("decide"),
  requestId: z.string().min(1).max(200),
  externalUserId: z.string().min(1).max(200).optional(),
});

/** Upstream codes that are not a plain 502 to the caller. */
function statusForUpstream(code: string): number {
  if (code === "upstream_rate_limited") return 429;
  if (code === "upstream_timeout") return 504;
  return 502;
}

export async function POST(request: Request) {
  const auth = await authenticateGatewayRequest(request, { path: CLASSIFY_PATH, forbiddenHeaders: PROVIDER_HEADERS });
  if (!auth.ok) return auth.response;
  const { app, json, refuse } = auth;

  const wireVersion = typeof json === "object" && json !== null ? (json as { v?: unknown }).v : undefined;
  if (typeof json !== "object" || json === null || wireVersion !== AI_CLASSIFY_CONTRACT_VERSION) {
    return refuse("contract_version_mismatch", 400);
  }

  const parsedBody = classifyRequestSchema.safeParse(json);
  if (!parsedBody.success) {
    return refuse("bad_body", 400);
  }
  // Annotated against the shared contract so a drift between this schema and
  // `AdminClassifyRequest` fails `tsc`, not just review.
  const body: AdminClassifyRequest = {
    ...parsedBody.data,
    questions: parsedBody.data.questions as Record<string, ClassifyQuestion>,
  };

  if (JSON.stringify(body.state).length > MAX_STATE_JSON_CHARS) {
    return refuse("request_too_large", 413);
  }

  // Limits BEFORE routing and the meter row — same order and reasoning as /complete.
  const [limits, usageSnapshot] = await Promise.all([resolveAppLimits(db, app), usageEnforcementSnapshot(db, app)]);
  const decision = evaluateLimits(limits, usageSnapshot);
  if (!decision.allowed) {
    return refuse(decision.code, decision.status);
  }

  const routing = await resolveClassifyRouting(db, app, body.tier);

  const provider = providerSpec(providerForModel(routing.model) ?? "");
  if (!provider) {
    return refuse("model_has_no_provider", 503);
  }
  // Never a chat vendor — `resolveClassifyRouting` already falls back from
  // such a row; this is the route's own last word.
  if (!isClassifierProvider(provider)) {
    return refuse("provider_kind_mismatch", 503);
  }
  const config = providerCredentials(provider.id);
  if (!config) {
    // Plain code, no `:typesafe` suffix: the shared client's `safeErrorCode`
    // keeps `[\w.-]` only, and callers match on `admin_503:provider_not_configured`.
    // The env var to set is TYPESAFE_API_KEY.
    return refuse("provider_not_configured", 503);
  }

  let usageHandle;
  try {
    usageHandle = await beginUsage(db, {
      app,
      tier: body.tier,
      model: routing.model,
      externalUserId: body.externalUserId ?? null,
      requestId: body.requestId,
    });
  } catch (error) {
    if (error instanceof DuplicateUsageRequestError) {
      return refuse("duplicate_request", 409);
    }
    throw error;
  }

  const startedAt = Date.now();
  let result;
  try {
    result = await classifyViaSystemOne(config, routing.model, { state: body.state, questions: body.questions });
  } catch (error) {
    const errorCode = safeSinkErrorCode(error);
    await finishUsage(db, usageHandle, routing.model, { status: "failed", errorCode }).catch((finishError) => {
      console.error("llm gateway: finishUsage threw while recording a classify failure", finishError);
    });
    // Fail fast on a 429 and hand the vendor's wait to the caller; the gateway
    // never retries (callers are realtime).
    const retryAfter = error instanceof ClassifierUpstreamError ? error.retryAfter : undefined;
    return refuse(errorCode, statusForUpstream(errorCode), retryAfter ? { "retry-after": retryAfter } : undefined);
  }

  await finishUsage(db, usageHandle, routing.model, { status: "succeeded", usage: result.usage }).catch((finishError) => {
    console.error("llm gateway: finishUsage threw while recording a classify success", finishError);
  });

  const response: AdminClassifyResponse = {
    answers: result.answers,
    model: routing.model,
    provider: provider.id,
    latencyMs: Date.now() - startedAt,
    usage: { inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens },
  };
  return NextResponse.json(response);
}
