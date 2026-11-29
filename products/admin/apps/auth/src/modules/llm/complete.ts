import { AI_GATEWAY_CONTRACT_VERSION } from "@codefox/shared/ai/core.ts";
import type { AdminGatewayRequest, AdminGatewayResponse } from "@codefox/shared/ai/core.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { providerCredentials } from "@/config/env";
import { db } from "@/db/client";
import { safeSinkErrorCode } from "@/app/api/llm/gateway-auth";
import { BilledUpstreamError } from "./billed-error";
import { isModelEvaluated } from "./evaluated";
import { loadStoredProviderKeys } from "./keys";
import { evaluateLimits, resolveAppLimits } from "./limits";
import { clampMaxTokens, resolveRouting } from "./policy";
import { providerForModel } from "./pricing";
import { isChatProvider, providerSpec } from "./providers";
import { usageEnforcementSnapshot } from "./queries";
import { completeWithProvider } from "./service";
import { beginUsage, DuplicateUsageRequestError, finishUsage } from "./usage";

/** A completion, or the refusal the gateway route turns into its JSON error. */
export type CompleteOutcome =
  | { ok: true; response: AdminGatewayResponse }
  | { ok: false; code: string; status: number };

const refusal = (code: string, status: number): CompleteOutcome => ({ ok: false, code, status });

/**
 * One completion for `app` at `body.tier`, exactly as `POST /api/llm/complete` serves it once the
 * caller is authenticated: the app's limits, routing, the vendor key, the usage meter row (begun
 * before the call, finished after) and the evaluated mark. The route calls it for a signed product
 * request; Admin's own features (the command palette's agent, `modules/palette`) call it in-process
 * as app `management`, so their AI is limited and metered like every product's.
 */
export async function completeForApp(app: AppId, body: AdminGatewayRequest): Promise<CompleteOutcome> {
  // Per-app usage control BEFORE routing and before the meter row: a disabled
  // app or an app at its ceiling should cost this service one query, not a
  // routing lookup and a `started` row it will never finish. The two reads are
  // concurrent because neither depends on the other.
  const [limits, usageSnapshot] = await Promise.all([
    resolveAppLimits(db, app),
    usageEnforcementSnapshot(db, app),
  ]);
  const decision = evaluateLimits(limits, usageSnapshot);
  if (!decision.allowed) {
    return refusal(decision.code, decision.status);
  }

  const routing = await resolveRouting(db, app, body.tier);
  const maxTokens = clampMaxTokens(body.maxTokens, routing.maxOutputTokens);

  // Which vendor serves this model, and can we reach it? Resolved AFTER
  // routing because the model is what chooses the vendor — policy names a
  // model and nothing else, so there is exactly one answer and no way for a
  // stored provider column to disagree with the model beside it.
  //
  // Both refusals are 503 and both name what is missing, because both are
  // operator state rather than caller error: an unpriced-but-routed model
  // whose vendor this deployment has no key for is a configuration gap the
  // caller cannot fix by retrying differently.
  const provider = providerSpec(providerForModel(routing.model) ?? "");
  if (!provider) {
    return refusal("model_has_no_provider", 503);
  }
  // A classifier (TypeSafe's Jev) never takes a chat request. `resolveRouting`
  // already falls back from such a row; this is the route's own last word.
  if (!isChatProvider(provider)) {
    return refusal("provider_kind_mismatch", 503);
  }
  // A key pasted on the AI gateway page answers before the vendor's env key.
  const gatewayConfig = providerCredentials(provider.id, await loadStoredProviderKeys(db));
  if (!gatewayConfig) {
    // Keeps the historical code when the vendor is Anthropic, so a consumer or
    // runbook that matches on `gateway_not_configured` still recognizes the
    // estate's most common misconfiguration.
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
      // The product's user the call was made for, when it names one — the
      // usage row lands on that person's org. Absent, or naming nobody
      // `app_identities` knows, the row is `unresolved`: `usage.ts`'s own doc
      // names that a legitimate, expected case, never a refusal.
      externalUserId: body.externalUserId ?? null,
      requestId: body.requestId,
    });
  } catch (error) {
    if (error instanceof DuplicateUsageRequestError) {
      // A legitimate client-side retry of the same idempotency key, refused
      // rather than double-billed.
      return refusal("duplicate_request", 409);
    }
    throw error;
  }

  // Whether an owner marked the routed model evaluated for this (app, tier)
  // (`modules/llm/evaluated.ts`). Read alongside the provider call rather than
  // before it, so it adds no latency; keyed on `routing.model`, never on
  // anything the caller sent. A failed read answers false, never true: the
  // product that withholds on it (Culpeo's visitor replies) then fails closed,
  // and every other caller still gets its completion.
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
      // A tool-use turn (v3), forwarded in the suite's blocks; the shared
      // backend speaks the vendor's dialect.
      ...(body.messages ? { messages: body.messages } : {}),
      ...(body.tools ? { tools: body.tools, ...(body.toolChoice ? { toolChoice: body.toolChoice } : {}) } : {}),
      ...(body.cache ? { cache: true } : {}),
    });
  } catch (error) {
    // `completeWithProvider` only ever throws a code-shaped message (via
    // `safeErrorCode` or a fixed string) — never the provider's raw body. But
    // this is the sink, not just that call site: an AbortSignal timeout
    // throws "The operation was aborted", undici can throw "fetch failed" /
    // "terminated", and any future throw upstream is one more thing that has
    // to remember not to leak. `safeSinkErrorCode` re-validates the message
    // against a code shape independent of what threw it, and falls back to a
    // generic code rather than trusting the message at all.
    const errorCode = safeSinkErrorCode(error);
    // `finishUsage` is documented best-effort and never rethrows on its own —
    // this `catch` is defense-in-depth so a violation of that contract still
    // cannot mask the real provider error behind a generic 500.
    // A refused 2xx was still billed: its tokens and cost stay on the row, so
    // the rolling spend ceiling counts them.
    const billed =
      error instanceof BilledUpstreamError
        ? { usage: error.usage, providerCostMicroUsd: error.providerCostMicroUsd }
        : {};
    await finishUsage(db, usageHandle, routing.model, { status: "failed", errorCode, ...billed }).catch((finishError) => {
      console.error("llm gateway: finishUsage threw while recording a failure", finishError);
    });
    // A model refusing is a verdict on this request, not an outage: 422, so a
    // caller does not retry what will be refused the same way every time.
    // Any vendor's refusal (`<vendor>_refusal`), since every backend now
    // reports one the same way.
    return refusal(errorCode, /_refusal$/.test(errorCode) ? 422 : 502);
  }

  // Same defense-in-depth as above: a successful completion must reach the
  // caller regardless of whether the meter write behind it landed.
  await finishUsage(db, usageHandle, routing.model, {
    status: "succeeded",
    usage: result.usage,
    // Present only for a vendor that bills us directly and says so; ignored
    // when `pricing.ts` has a rate for this model.
    providerCostMicroUsd: result.providerCostMicroUsd,
  }).catch((finishError) => {
    console.error("llm gateway: finishUsage threw while recording success", finishError);
  });

  const response: AdminGatewayResponse = {
    v: AI_GATEWAY_CONTRACT_VERSION,
    text: result.text,
    provider: "admin",
    model: routing.model,
    usage: result.usage,
    latencyMs: Date.now() - startedAt,
    // Additive and optional: a client built against the older shape ignores
    // it, so this is not a contract version bump (see AdminGatewayResponse).
    truncated: result.truncated,
    // Additive and optional for the same reason.
    evaluated: await evaluated,
    // Only to a turn that offered tools: the blocks and why the turn ended.
    ...(result.content ? { content: result.content, stopReason: result.stopReason } : {}),
  };
  return { ok: true, response };
}
