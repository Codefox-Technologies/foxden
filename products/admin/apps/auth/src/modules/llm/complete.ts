import { AI_GATEWAY_CONTRACT_VERSION } from "@codefox/shared/ai/core.ts";
import type { AdminGatewayRequest, AdminGatewayResponse } from "@codefox/shared/ai/core.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { providerCredentials } from "@/config/env";
import { db } from "@/db/client";
import { safeSinkErrorCode } from "@/app/api/llm/gateway-auth";
import { BilledUpstreamError } from "./billed-error";
import { isModelEvaluated } from "./evaluated";
import { findRepeat, IN_PROGRESS_HEADERS, keepAnswer, keepsAnswer, replayedErrorCode, type Repeat } from "./kept-answers";
import { loadStoredProviderKeys } from "./keys";
import { evaluateLimits, resolveAppLimits } from "./limits";
import { clampMaxTokens, resolveRouting } from "./policy";
import { providerForModel, type TokenUsage } from "./pricing";
import { isChatProvider, providerSpec } from "./providers";
import { usageEnforcementSnapshot } from "./queries";
import { completeWithProvider, timeoutForOutputBudget, vendorTimeoutMs } from "./service";
import { beginUsage, DuplicateUsageRequestError, finishUsage, meteredCompletionCost } from "./usage";

/**
 * `replayed` is a repeat's answer exactly as the first call sent it (`kept-answers.ts`); `headers` go on a
 * refusal (`Retry-After` on `in_progress`).
 */
type CompleteOutcome =
  | { ok: true; response: AdminGatewayResponse; replayed?: string }
  | { ok: false; code: string; status: number; headers?: Record<string, string> };

const refusal = (code: string, status: number, headers?: Record<string, string>): CompleteOutcome => ({
  ok: false,
  code,
  status,
  ...(headers ? { headers } : {}),
});

/** Never a second vendor call or meter row. */
function answerRepeat(repeat: Repeat): CompleteOutcome {
  if (repeat.kind === "in_progress") return refusal("in_progress", 409, { ...IN_PROGRESS_HEADERS });
  if (repeat.kind === "duplicate") return refusal("duplicate_request", 409);
  if (repeat.status !== 200) return refusal(replayedErrorCode(repeat.answer), repeat.status);
  return { ok: true, response: JSON.parse(repeat.answer) as AdminGatewayResponse, replayed: repeat.answer };
}

/**
 * The same function and usage `finishUsage` meters the row with, so the answer and the meter agree. A price
 * that cannot be worked out is left out, and never turns a call already billed into a failure.
 */
function answeredCost(model: string, usage: TokenUsage, providerCostMicroUsd: number | undefined): number | null {
  try {
    return meteredCompletionCost(model, usage, providerCostMicroUsd);
  } catch {
    console.error(`[llm-gateway] could not price a finished call model=${model}`);
    return null;
  }
}

/**
 * Also called in-process by Admin's own features as app `management`, so their AI is limited and metered like
 * every product's.
 */
export async function completeForApp(app: AppId, body: AdminGatewayRequest): Promise<CompleteOutcome> {
  // Before the limits: the first call may have been the one that reached a ceiling, and its repeat spends
  // nothing.
  const asker = body.externalUserId ?? null;
  const repeat = await findRepeat(db, app, body.requestId, asker);
  if (repeat) return answerRepeat(repeat);

  // BEFORE routing and the meter row, so a disabled app or one at its ceiling leaves no `started` row it will
  // never finish.
  const [limits, usageSnapshot] = await Promise.all([
    resolveAppLimits(db, app),
    usageEnforcementSnapshot(db, app, asker),
  ]);
  const decision = evaluateLimits(limits, usageSnapshot);
  if (!decision.allowed) {
    return refusal(decision.code, decision.status);
  }

  const routing = await resolveRouting(db, app, body.tier);
  const maxTokens = clampMaxTokens(body.maxTokens, routing.maxOutputTokens);

  // Resolved after routing, because the model chooses the vendor. Both refusals are 503 and name what is
  // missing: the operator's to fix, not the caller's.
  const provider = providerSpec(providerForModel(routing.model) ?? "");
  if (!provider) {
    return refusal("model_has_no_provider", 503);
  }
  if (!isChatProvider(provider)) {
    return refusal("provider_kind_mismatch", 503);
  }
  // A key pasted in Admin answers before the vendor's env key.
  const gatewayConfig = providerCredentials(provider.id, await loadStoredProviderKeys(db));
  if (!gatewayConfig) {
    // Anthropic keeps the code `gateway_not_configured`, which consumers match on.
    return refusal(
      provider.id === "anthropic" ? "gateway_not_configured" : `provider_not_configured:${provider.id}`,
      503,
    );
  }

  let usageHandle;
  try {
    usageHandle = await beginUsage(db, {
      app,
      tier: body.tier,
      model: routing.model,
      // The usage row lands on that person's org. Naming nobody known makes the row `unresolved`, never a refusal.
      externalUserId: body.externalUserId ?? null,
      requestId: body.requestId,
    });
  } catch (error) {
    if (error instanceof DuplicateUsageRequestError) {
      // A repeat that reached the meter row alongside the first call: never billed twice.
      return answerRepeat((await findRepeat(db, app, body.requestId, asker)) ?? { kind: "duplicate" });
    }
    throw error;
  }

  // Keyed on `routing.model`, never on anything the caller sent. A failed read answers false, so a product that
  // withholds on it fails closed. Read alongside the vendor call, so it adds no latency.
  const evaluated = isModelEvaluated(db, app, body.tier, routing.model).catch(() => {
    console.error(`[llm-gateway] evaluated lookup failed app=${app} tier=${body.tier}`);
    return false;
  });

  const startedAt = Date.now();
  let result;
  try {
    result = await completeWithProvider(provider, gatewayConfig, routing.model, {
      system: body.system,
      user: body.user,
      maxTokens,
      tier: body.tier,
      schema: body.schema,
      temperature: body.temperature,
      effort: body.effort,
      ...(body.messages ? { messages: body.messages } : {}),
      ...(body.tools ? { tools: body.tools, ...(body.toolChoice ? { toolChoice: body.toolChoice } : {}) } : {}),
      ...(body.cache ? { cache: true } : {}),
      timeoutMs: vendorTimeoutMs(timeoutForOutputBudget(maxTokens), body.deadlineMs),
    });
  } catch (error) {
    // The sink checks the message against a code shape whatever threw it (an AbortSignal timeout, undici's "fetch
    // failed"), so no provider text gets out.
    const errorCode = safeSinkErrorCode(error);
    // `finishUsage` never rethrows; this `catch` keeps a broken promise there from hiding the provider error. A
    // refused 2xx was still billed, so its tokens and cost stay on the row for the spend ceiling.
    const billed =
      error instanceof BilledUpstreamError
        ? { usage: error.usage, providerCostMicroUsd: error.providerCostMicroUsd }
        : {};
    // A model refusing is a verdict on this request, not an outage: 422, so a caller does not retry it.
    const status = /_refusal$/.test(errorCode) ? 422 : 502;
    // A refusal is final, so it is kept, when asked, before the row is finished. A timeout or an outage is never
    // kept: a repeat is `duplicate_request`.
    if (keepsAnswer({ app, asked: body.keepForRepeat, externalUserId: asker }, status)) {
      await keepAnswer(db, { app, requestId: body.requestId, externalUserId: asker, status, answer: JSON.stringify({ error: errorCode }) });
    }
    await finishUsage(db, usageHandle, routing.model, { status: "failed", errorCode, ...billed }).catch((finishError) => {
      console.error("llm gateway: finishUsage threw while recording a failure", finishError);
    });
    return refusal(errorCode, status);
  }

  // Null, and so not answered, for a usage that cannot be priced.
  const cost = answeredCost(routing.model, result.usage, result.providerCostMicroUsd);
  const response: AdminGatewayResponse = {
    v: AI_GATEWAY_CONTRACT_VERSION,
    text: result.text,
    provider: "admin",
    model: routing.model,
    usage: result.usage,
    latencyMs: Date.now() - startedAt,
    // Additive and optional: a client built against the older shape ignores it, so this is not a contract version
    // bump.
    truncated: result.truncated,
    evaluated: await evaluated,
    // Only to a turn that offered tools.
    ...(result.content ? { content: result.content, stopReason: result.stopReason } : {}),
    ...(cost !== null ? { cost_micro_usd: cost } : {}),
  };

  // Only when the caller asked, and before the row is finished, so a repeat never finds a finished row without
  // its answer. Every other answer is never stored.
  if (keepsAnswer({ app, asked: body.keepForRepeat, externalUserId: asker }, 200)) {
    await keepAnswer(db, { app, requestId: body.requestId, externalUserId: asker, status: 200, answer: JSON.stringify(response) });
  }
  // A successful completion must reach the caller whether or not the meter write landed.
  await finishUsage(db, usageHandle, routing.model, {
    status: "succeeded",
    usage: result.usage,
    // Only from a vendor that bills us directly; ignored when `pricing.ts` has a rate for this model.
    providerCostMicroUsd: result.providerCostMicroUsd,
  }).catch((finishError) => {
    console.error("llm gateway: finishUsage threw while recording success", finishError);
  });
  return { ok: true, response };
}
