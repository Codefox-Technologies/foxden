/**
 * Library's AI as a screen or a tool says it (phase 4: Settings, and WS10's `describe_settings`): which way it goes,
 * where, which retired AI keys this box still holds (read by nothing), and what to say when it is off. Names and
 * origins only, never a key's value.
 */
import { gatewayReadiness, type GatewayNotReady, type ModelTier } from "@codefox/shared/ai";
import { signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import { adminPeer, env, type Env } from "@/lib/config/env";
import { LIBRARY_APP_ID } from "@/lib/suite/app";
import { AI_OFF, aiResolution, type AiMode } from "./mode";

/** Drops the remembered gateway status, so a test can change what Admin answers (the one door: lib/ai/door.test.ts). */
export { forgetGatewayStatus } from "@codefox/shared/ai";

export interface AiStatus {
  mode: AiMode;
  /** Admin's origin while AI goes through its gateway; null otherwise. */
  gateway: string | null;
  /** Retired AI keys still set on this box: nothing reads them, connected or not. */
  ignoredKeys: string[];
  /** What to say while AI is off; null while it is on. */
  offWords: string | null;
}

export function aiStatus(e: Env = env(), raw: Record<string, string | undefined> = process.env): AiStatus {
  const { mode, ignoredKeys } = aiResolution(e, raw);
  return {
    mode,
    gateway: mode === "gateway" ? (adminPeer(e)?.origin ?? null) : null,
    ignoredKeys,
    offWords: mode === "off" ? AI_OFF : null,
  };
}

/** Whether anything can reach a model on this box. */
export const aiOn = (e: Env = env()): boolean => aiResolution(e, {}).mode !== "off";

/** What a screen says where AI is connected but Admin's gateway would not serve the call yet (no vendor key, a limit). */
export const AI_NOT_READY = "AI is not ready on this server yet. Whoever looks after the server finishes setting it up in Foxden Admin.";

/** The one line a Settings row says in place of its own state while no AI can run (not connected, or Admin holds no key). */
export const AI_OFF_UNTIL_KEY = "AI is off until an AI key is added in Foxden Admin.";

type ReadyOptions = { env?: Env; fetchImpl?: typeof fetch };

/** Why Admin's gateway would not serve a Library call on `tier` right now, or null when it would; never throws. */
async function notReadyWhy(tier: ModelTier, opts: ReadyOptions): Promise<GatewayNotReady | null> {
  const e = opts.env ?? env();
  const secret = e.CODEFOX_AUTH_FEED_SECRET;
  return gatewayReadiness({
    origin: aiOn(e) ? e.CODEFOX_AUTH_ORIGIN : null,
    app: LIBRARY_APP_ID,
    signRequest: (timestamp, app, path, rawBody) => signBody(signedGatewayPayload(timestamp, app, path, rawBody), secret!),
    tier,
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
  });
}

/**
 * Whether Admin's gateway would serve a Library call on `tier` right now: the gate an AI control is drawn on.
 * Connected (`aiOn`) is not enough, since a fresh Admin holds no vendor key and answers 503. Asked with the same
 * origin, app and signer as lib/ai/client.ts's backend; cached 30 s by the shared check, never throws.
 */
export async function aiReady(tier: ModelTier, opts: ReadyOptions = {}): Promise<boolean> {
  return (await notReadyWhy(tier, opts)) === null;
}

/**
 * Whether the brain's background work waits for AI instead of starting a run that would fail: AI is off, or Admin
 * is connected and says it holds no key for the tier. Only that definite answer waits. An Admin that does not
 * answer, refuses, or has a limit used up is not a wait: the run goes ahead and records what the gateway said, as
 * it always did. The probe is `aiReady`'s (cached 30 s, so a loop over many spaces asks Admin once).
 */
export async function aiWaits(opts: ReadyOptions = {}): Promise<boolean> {
  const e = opts.env ?? env();
  if (!aiOn(e)) return true;
  return (await notReadyWhy("best", { ...opts, env: e })) === "gateway_has_no_key";
}
