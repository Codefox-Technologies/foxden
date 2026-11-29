import { AI_STATUS_CONTRACT_VERSION, type AdminGatewayStatus, type ModelTier } from "./core.ts";

/**
 * Whether Codefox Admin's gateway would serve a product's call right now (product owner: "no product
 * shows an AI control that 503s on a fresh install").
 *
 * "Admin connected" (`resolveAiMode(...).mode === "gateway"`) only says where AI would go. A fresh install is
 * connected with no vendor key in Admin, and then every call answers 503, so a button drawn on that alone fails when
 * clicked. Admin's `POST /api/llm/status` (signed `{ v }`, no usage row) says what `/complete` would do for the calling
 * app: its kill switch and limits, and for each tier the model it routes to and whether Admin holds that vendor's key.
 *
 * One probe for the suite, cached per app and origin for 30 seconds, never throwing. The signer is injected (as
 * `adminGatewayBackend`'s is), so this module stays free of `node:crypto` and safe to import from the shared AI index.
 */

export const GATEWAY_STATUS_PATH = "/api/llm/status";
const TIMEOUT_MS = 5_000;
const TTL_MS = 30_000;

/** Why there is no status: nothing answered, Admin refused the signature, or an Admin from before `/status`. */
export type GatewayProblem = "gateway_unreachable" | "gateway_refused" | "gateway_outdated";

export type GatewayState =
  | { reached: true; origin: string; status: AdminGatewayStatus }
  | { reached: false; origin: string; problem: GatewayProblem };

export interface GatewayStatusOptions {
  /** Admin's origin, as the product's own gateway client uses it. */
  origin: string;
  /** App id as admin's `feedSecretFor()` recognizes it. */
  app: string;
  /** Returns `X-Codefox-Signature`; build the payload with `signedGatewayPayload`, as for `adminGatewayBackend`. */
  signRequest: (timestamp: string, app: string, path: string, rawBody: string) => string;
  fetchImpl?: typeof fetch;
  /** Skip the cache (a save that wants the newest answer). */
  fresh?: boolean;
  timeoutMs?: number;
}

const cache = new Map<string, { at: number; value: GatewayState }>();
/** Questions still on the wire, so checks made at once (a layout and its page) share one request. */
const inFlight = new Map<string, Promise<GatewayState>>();

/** Forget every cached answer (tests; a call the gateway just refused). */
export function forgetGatewayStatus(): void {
  cache.clear();
  inFlight.clear();
}

/** Admin's answer for this app, from a 30-second cache unless `fresh`. Never throws: a failure is a `GatewayProblem`. */
export async function gatewayStatus(opts: GatewayStatusOptions): Promise<GatewayState> {
  const origin = opts.origin.replace(/\/+$/, "");
  const key = `${opts.app} ${origin}`;
  const hit = cache.get(key);
  if (!opts.fresh && hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const pending = inFlight.get(key);
  if (!opts.fresh && pending) return pending;
  const asked = ask(origin, opts).then((value) => {
    cache.set(key, { at: Date.now(), value });
    return value;
  });
  inFlight.set(key, asked);
  try {
    return await asked;
  } finally {
    if (inFlight.get(key) === asked) inFlight.delete(key);
  }
}

async function ask(origin: string, opts: GatewayStatusOptions): Promise<GatewayState> {
  const raw = JSON.stringify({ v: AI_STATUS_CONTRACT_VERSION });
  const timestamp = Math.floor(Date.now() / 1000).toString();
  let response: Response;
  try {
    response = await (opts.fetchImpl ?? fetch)(`${origin}${GATEWAY_STATUS_PATH}`, {
      method: "POST",
      body: raw,
      signal: AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS),
      headers: {
        "content-type": "application/json",
        "x-codefox-app": opts.app,
        "x-codefox-timestamp": timestamp,
        "x-codefox-signature": opts.signRequest(timestamp, opts.app, GATEWAY_STATUS_PATH, raw),
      },
    });
  } catch {
    return { reached: false, origin, problem: "gateway_unreachable" };
  }
  if (!response.ok) {
    const code = await response.json().then(
      (b: { error?: unknown }) => (typeof b?.error === "string" ? b.error : ""),
      () => "",
    );
    // 404: an Admin from before /status; a version it does not speak is the same in effect.
    if (response.status === 404 || code === "contract_version_mismatch") return { reached: false, origin, problem: "gateway_outdated" };
    if (response.status === 401 || response.status === 403 || code === "unknown_app") return { reached: false, origin, problem: "gateway_refused" };
    return { reached: false, origin, problem: "gateway_unreachable" };
  }
  const status = (await response.json().catch(() => null)) as AdminGatewayStatus | null;
  if (!status || !Array.isArray(status.tiers) || !Array.isArray(status.transcription) || !status.limit || !status.limits)
    return { reached: false, origin, problem: "gateway_unreachable" };
  return { reached: true, origin, status };
}

/** Why a call on a tier would not be served, said once for the suite. */
export type GatewayNotReady =
  | "gateway_off"
  | "gateway_app_disabled"
  | "gateway_limit_reached"
  | "gateway_has_no_key"
  | "gateway_refused"
  | "gateway_unreachable";

/**
 * Why a chat call on `tier` would not be served given this state, or null when it would. `null` state is Admin not
 * connected (`gateway_off`). An Admin from before `/status` cannot say, so it counts as ready and the call decides.
 */
export function gatewayNotReady(state: GatewayState | null, tier: ModelTier): GatewayNotReady | null {
  if (!state) return "gateway_off";
  if (!state.reached) return state.problem === "gateway_outdated" ? null : state.problem;
  const { limit, tiers } = state.status;
  if (!limit.allowed) return limit.code === "app_disabled" ? "gateway_app_disabled" : "gateway_limit_reached";
  return tiers.some((t) => t.tier === tier && t.configured) ? null : "gateway_has_no_key";
}

/**
 * The one readiness check every product's AI control is drawn on: Admin connected (pass the origin and the signer
 * only then, null otherwise) and its status saying it would serve `tier` now. Cached, never throws.
 */
export async function gatewayReadiness(
  opts: Omit<GatewayStatusOptions, "origin"> & { origin: string | null | undefined; tier: ModelTier },
): Promise<GatewayNotReady | null> {
  if (!opts.origin) return "gateway_off";
  return gatewayNotReady(await gatewayStatus({ ...opts, origin: opts.origin }), opts.tier);
}

/** `gatewayReadiness` as a yes or no. */
export async function gatewayReady(
  opts: Omit<GatewayStatusOptions, "origin"> & { origin: string | null | undefined; tier: ModelTier },
): Promise<boolean> {
  return (await gatewayReadiness(opts)) === null;
}
