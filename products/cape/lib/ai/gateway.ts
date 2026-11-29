import type { AdminGatewayStatus, ModelTier } from "@codefox/shared/ai/core.ts";
import { forgetGatewayStatus, gatewayStatus, GATEWAY_STATUS_PATH, type GatewayProblem, type GatewayState } from "@codefox/shared/ai/gateway-status.ts";
import { signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import type { Env } from "@/lib/config/env";

/**
 * All of Cape's AI goes through the Codefox Admin AI gateway (product owner: "everything is done in
 * Admin"). Admin chooses the model for each of Cape's tiers (Admin → Usage's routing editor, no deploy), holds the
 * vendor keys, prices every request and sets Cape's limits; Cape asks by tier and keeps the name of what answered.
 *
 * This is what the gateway would do for Cape right now (Admin's `POST /api/llm/status`, signed like every gateway
 * call, no usage row): whether Cape is switched on there, its limits and today's count, the model each of Cape's tiers
 * routes to, and whether Admin holds the vendor keys. Settings → AI shows it, a policy save checks it, and each AI job
 * reads it before sending (cached for 30 s), so a gateway that would refuse says why before any audio or transcript
 * leaves this server.
 *
 * Only when Codefox Admin is connected (`gatewayOn`): the access feed's `CODEFOX_AUTH_ORIGIN` and
 * `CODEFOX_AUTH_FEED_SECRET` both set, as Fennec's `features.llmGateway`; without them Cape's AI is off (`./mode.ts`:
 * there is no own-key path). Connected sends nothing by itself: a call goes only once an admin switches AI on in Settings → AI (`./policy.ts`, no row = off). An
 * Admin that predates `/status` answers 404 — `gateway_outdated`: Cape then sends as it always did, and the answer decides.
 */
type GatewayEnv = Partial<Pick<Env, "CODEFOX_AUTH_ORIGIN" | "CODEFOX_AUTH_FEED_SECRET">>;

export { GATEWAY_STATUS_PATH };

/**
 * The tier a summary is asked on: `best` (analysis). Never `realtime` — Admin caps it at 1,024 output tokens by default,
 * a card, not a summary with its thinking. Whatever model Admin routes it to answers.
 */
export const SUMMARY_TIER = "best" as const satisfies ModelTier;

/** What `ai_usage.route`, `transcripts.stt_route` and `call_analyses.llm_route` say of a request: the gateway, on its tier. */
export const TRANSCRIBE_ROUTE = "gateway:transcribe";
export const SUMMARY_ROUTE = `gateway:${SUMMARY_TIER}`;

/** Admin's Usage page, where its routing, limits and spend for Cape are set — linked from every place Cape shows them. */
export const adminUsageUrl = (origin: string) => `${origin.replace(/\/+$/, "")}/usage`;

/** What to set to connect Codefox Admin, said wherever AI is unavailable without it. */
export const CONNECT_ADMIN = "AI runs through Codefox Admin. Connect Admin to turn it on: set CODEFOX_AUTH_ORIGIN and CODEFOX_AUTH_FEED_SECRET (Cape's feed secret there) with foxden config edit --product cape and restart Cape (foxden restart --product cape), then switch it on in Settings → AI.";

/** Codefox Admin is connected: the access feed's origin and secret are both set. That is the whole switch. */
export function gatewayOn(e: GatewayEnv): boolean {
  return !!e.CODEFOX_AUTH_ORIGIN && !!e.CODEFOX_AUTH_FEED_SECRET;
}

export type { GatewayProblem, GatewayState };

/** Forget the cached answer (tests; a save that wants the newest). */
export function forgetGatewayState(): void { forgetGatewayStatus(); }

/**
 * The gateway's answer, or null when Cape is not connected to it. Never throws: a failure is a `GatewayProblem`.
 * The probe and its 30 s cache are the suite's one (`gatewayStatus`, `@codefox/shared/ai/gateway-status.ts`).
 */
export async function gatewayState(e: GatewayEnv, opts: { fetchImpl?: typeof fetch; fresh?: boolean } = {}): Promise<GatewayState | null> {
  if (!gatewayOn(e)) return null;
  const secret = e.CODEFOX_AUTH_FEED_SECRET!;
  return gatewayStatus({
    origin: e.CODEFOX_AUTH_ORIGIN!,
    app: "cape",
    signRequest: (timestamp, app, path, raw) => signBody(signedGatewayPayload(timestamp, app, path, raw), secret),
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
    ...(opts.fresh ? { fresh: true } : {}),
  });
}

/** The model Admin routes Cape's summaries to now, and whether it holds that vendor's key; null when no route is shown. */
export function summaryRoute(status: AdminGatewayStatus): { model: string; configured: boolean } | null {
  return status.tiers.find(t => t.tier === SUMMARY_TIER) ?? null;
}

/**
 * The model Admin routes Cape's `transcribe` tier to now, and whether it holds that vendor's key; null from an Admin that
 * predates audio routing, which does not say — and which refuses Cape's request until it is deployed.
 */
export function transcriptionRoute(status: AdminGatewayStatus): { model: string; configured: boolean } | null {
  return status.transcribe ?? null;
}

/** A limit refusal's code as Cape words it: the app switched off at Admin, or one of its ceilings reached. */
export function limitProblem(code: string): "gateway_app_disabled" | "gateway_limit_reached" {
  return code === "app_disabled" ? "gateway_app_disabled" : "gateway_limit_reached";
}

export type GatewayRefusal = "gateway_app_disabled" | "gateway_limit_reached" | "gateway_has_no_key" | "gateway_refused" | "gateway_not_routed";

/**
 * Before a job sends through the gateway: a refusal the gateway has already said it would give, as the job's terminal
 * code — so no audio or transcript is sent to be refused. The only refusals are Admin's own: Cape switched off there, a
 * ceiling reached, the signature refused, no key for the model it would use, or (summaries) no route for Cape's tier.
 * Which model Admin routes to is never a reason: whatever answers is kept and named. When the gateway did not answer,
 * or predates `/status`, nothing is known: the job sends and the answer decides.
 */
export function gatewayPreflight(gw: GatewayState, need: "transcription" | "summary"):
  { ok: true } | { ok: false; code: GatewayRefusal; detail: string } {
  if (!gw.reached) return gw.problem === "gateway_refused" ? { ok: false, code: "gateway_refused", detail: "Admin refused Cape's signature on its status check" }
    : { ok: true };
  const { status } = gw, { limit } = status;
  if (!limit.allowed) return { ok: false, code: limitProblem(limit.code), detail: limit.code };
  if (need === "transcription") {
    const route = transcriptionRoute(status);
    return !route || route.configured ? { ok: true }
      : { ok: false, code: "gateway_has_no_key", detail: `Admin holds no key for ${route.model}, the model it routes Cape's transcripts to` };
  }
  const route = summaryRoute(status);
  if (!route) return { ok: false, code: "gateway_not_routed", detail: `Admin routes no model to Cape's ${SUMMARY_TIER} tier` };
  if (!route.configured) return { ok: false, code: "gateway_has_no_key", detail: `Admin holds no key for ${route.model}` };
  return { ok: true };
}

/** What an error code in a gateway refusal means for a job, or null when it is not one of the gateway's own. */
export function gatewayRefusal(status: number, code: string): Exclude<GatewayRefusal, "gateway_not_routed"> | null {
  if (code === "app_disabled") return "gateway_app_disabled";
  if (code === "daily_call_limit_exceeded" || code === "monthly_spend_limit_exceeded") return "gateway_limit_reached";
  if (code === "provider_not_configured" || code === "gateway_not_configured" || code.startsWith("provider_not_configured")
    || code === "model_has_no_provider" || code === "model_not_allowed") return "gateway_has_no_key";
  if (status === 401 || code === "no_feed_secret" || code === "unknown_app" || code === "bad_signature") return "gateway_refused";
  return null;
}
