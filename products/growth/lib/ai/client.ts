/**
 * The one door from Growth to a model: through Foxden Admin's gateway, or off. A call names a tier (`fast`, `best`),
 * never a model, and carries the person it is made for (`externalUserId`), whom Admin meters. A control that calls a
 * model is drawn only when the gateway would serve its tier now (`aiReady`): connected is not ready, since a fresh
 * Admin holds no vendor key and answers 503.
 */
import {
  adminGatewayBackend,
  adminGatewayImageBackend,
  AiError,
  createLlmClient,
  forgetGatewayStatus,
  gatewayReadiness,
  gatewayStatus,
  IMAGE_SIZES,
  resolveAiMode,
  type CompletionRequest,
  type DetailedCompletion,
  type GatewayNotReady,
  type GeneratedImage,
  type ImageSize,
  type LlmBackend,
} from "@codefox/shared/ai";
import { signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import { adminConnected, env, type Env } from "@/lib/config/env";
import { HEAD } from "@/lib/brand/head";
import { practiceAiDir, practiceBackend, practiceImageBackend } from "./practice";

export { AiError, forgetGatewayStatus };

export const GROWTH_APP_ID = "growth";
export type GrowthTier = "fast" | "best";
export type GrowthAiTier = GrowthTier | "image";

/** Never the person, which the client stamps. */
export type GrowthCompletion = Omit<CompletionRequest, "tier" | "externalUserId"> & { tier: GrowthTier };

/**
 * Through Admin's gateway, or off; or, in a practice install alone (`AI_FAKE_DIR`), the practice AI, which reaches
 * nothing. A connected gateway always wins.
 */
export function aiMode(e: Env = env()): "gateway" | "practice" | "off" {
  const mode = resolveAiMode({}, { connected: adminConnected(e) }).mode;
  return practiceAiDir(e) ? "practice" : mode;
}

const signer = (secret: string) => (timestamp: string, app: string, path: string, rawBody: string) =>
  // The gateway binds app and path into the signed string, so this signature verifies for that route alone.
  signBody(signedGatewayPayload(timestamp, app, path, rawBody), secret);

function backendFor(e: Env, opts: { fetchImpl?: typeof fetch; timeoutMs?: number }): LlmBackend | null {
  const practice = practiceAiDir(e);
  if (practice) return practiceBackend(practice);
  if (aiMode(e) !== "gateway") return null;
  return adminGatewayBackend({
    baseUrl: e.CODEFOX_AUTH_ORIGIN!,
    app: GROWTH_APP_ID,
    signRequest: signer(e.CODEFOX_AUTH_FEED_SECRET!),
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs,
  });
}

export function llmClient(asker: { id: string }, opts: { env?: Env; fetchImpl?: typeof fetch; timeoutMs?: number } = {}) {
  const e = opts.env ?? env();
  const backend = backendFor(e, opts);
  const client = createLlmClient({ backends: backend ? [backend] : [] });
  return {
    configured: client.configured,
    completeDetailed: (request: GrowthCompletion): Promise<DetailedCompletion> => client.completeDetailed({ ...request, externalUserId: asker.id }),
  };
}

/** Null while AI is off. */
export function imageClient(asker: { id: string }, opts: { env?: Env; fetchImpl?: typeof fetch; timeoutMs?: number } = {}) {
  const e = opts.env ?? env();
  const practice = practiceAiDir(e);
  if (practice) {
    const made = practiceImageBackend(practice);
    return { generate: (request: { prompt: string; size: ImageSize; requestId?: string; keepForRepeat?: boolean }) => made.generate({ ...request, externalUserId: asker.id, ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}) }) };
  }
  if (aiMode(e) !== "gateway") return null;
  const backend = adminGatewayImageBackend({
    baseUrl: e.CODEFOX_AUTH_ORIGIN!,
    app: GROWTH_APP_ID,
    signRequest: signer(e.CODEFOX_AUTH_FEED_SECRET!),
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs,
  });
  return {
    generate: (request: { prompt: string; size: ImageSize; requestId?: string; keepForRepeat?: boolean }): Promise<GeneratedImage> => backend.generate({ ...request, externalUserId: asker.id }),
  };
}

/** Null when it would. Cached 30 s, never throws. */
export async function aiNotReady(tier: GrowthAiTier, opts: { env?: Env; fetchImpl?: typeof fetch } = {}): Promise<GatewayNotReady | null> {
  const e = opts.env ?? env();
  if (practiceAiDir(e)) return null;
  return gatewayReadiness({
    origin: aiMode(e) === "gateway" ? e.CODEFOX_AUTH_ORIGIN : null,
    app: GROWTH_APP_ID,
    signRequest: signer(e.CODEFOX_AUTH_FEED_SECRET ?? ""),
    tier,
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
  });
}

/**
 * The picture sizes Admin's routed model draws, or the three every model draws when an older Admin does not say.
 * Never throws.
 */
export async function offeredImageSizes(opts: { env?: Env; fetchImpl?: typeof fetch } = {}): Promise<readonly ImageSize[]> {
  const e = opts.env ?? env();
  const base: readonly ImageSize[] = ["1536x1024", "1024x1024", "1024x1536"];
  if (practiceAiDir(e)) return IMAGE_SIZES;
  if (aiMode(e) !== "gateway" || !e.CODEFOX_AUTH_ORIGIN) return base;
  try {
    const state = await gatewayStatus({ origin: e.CODEFOX_AUTH_ORIGIN, app: GROWTH_APP_ID, signRequest: signer(e.CODEFOX_AUTH_FEED_SECRET ?? ""), ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}) });
    return state.reached && state.status.imageSizes?.length ? state.status.imageSizes : base;
  } catch {
    return base;
  }
}

/** Connected is not ready: the gateway must serve `tier` now. */
export async function aiReady(tier: GrowthAiTier, opts: { env?: Env; fetchImpl?: typeof fetch } = {}): Promise<boolean> {
  return (await aiNotReady(tier, opts)) === null;
}

export const AI_WORDS: Record<GatewayNotReady | "limit" | "failed", string> = {
  gateway_off: `AI is off on this server. Whoever looks after the server turns it on by connecting ${HEAD.name} to Foxden Admin.`,
  gateway_app_disabled: `Foxden Admin has switched AI off for ${HEAD.name}.`,
  gateway_limit_reached: `${HEAD.name} has reached its AI limit for now. The Owner sets it in Foxden Admin.`,
  gateway_has_no_key: "AI is not ready on this server yet. Whoever looks after the server finishes setting it up in Foxden Admin.",
  gateway_refused: `Foxden Admin did not accept ${HEAD.name}'s request. Check that ${HEAD.name} is connected to Admin.`,
  gateway_unreachable: "Foxden Admin's AI did not answer. Try again in a minute.",
  limit: `${HEAD.name} has reached its AI limit for now. The Owner sets it in Foxden Admin.`,
  failed: "The draft could not be made just now. Try again in a minute.",
};

/** Home needs a positive answer. Older gateways without a status page cannot confirm readiness. */
export async function draftGatewayStatus(fresh = false) {
  const e = env();
  if (aiMode(e) !== "gateway" || !e.CODEFOX_AUTH_ORIGIN) return null;
  return gatewayStatus({ origin: e.CODEFOX_AUTH_ORIGIN, app: GROWTH_APP_ID, signRequest: signer(e.CODEFOX_AUTH_FEED_SECRET ?? ""), fresh });
}
