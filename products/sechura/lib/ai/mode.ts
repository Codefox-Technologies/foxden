import { adminGatewayBackend, type LlmBackend } from "@codefox/shared/ai/backend.ts";
import { AI_OFF_WORDS, ignoredAiKeysWarning, resolveAiMode, type AiModeResolution } from "@codefox/shared/ai/mode.ts";
import { signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import { aiGatewayConnected, env, type Env } from "@/lib/config/env";
import { AiTransportFault, type AiDestination, type AiMode } from "./contract";

/** Only the signed Admin gateway may receive workspace data, after workspace consent. */
export const AI_APP_ID = "sechura";

export type AiEnv = Partial<Pick<Env, "CODEFOX_AUTH_ORIGIN" | "CODEFOX_AUTH_FEED_SECRET">> & Record<string, unknown>;

/** `ignored` own keys are names only. */
export function aiModeOf(e: AiEnv): AiModeResolution {
  return resolveAiMode(e, { connected: aiGatewayConnected(e) });
}

export interface AiTransport {
  mode: AiDestination;
  backend: LlmBackend;
}

/** Null when AI is off. `fetchImpl` is for tests that stand in for Admin. */
export function transportFor(e: AiEnv, opts: { fetchImpl?: typeof fetch } = {}): AiTransport | null {
  const { mode } = aiModeOf(e);
  if (mode === "gateway") {
    const secret = e.CODEFOX_AUTH_FEED_SECRET!;
    return {
      mode,
      backend: adminGatewayBackend({
        baseUrl: e.CODEFOX_AUTH_ORIGIN!,
        app: AI_APP_ID,
        // The gateway binds app and path into the signed string: a signature made here verifies for this route only.
        signRequest: (timestamp, app, path, rawBody) => signBody(signedGatewayPayload(timestamp, app, path, rawBody), secret),
        fetchImpl: opts.fetchImpl,
      }),
    };
  }
  return null;
}

let cached: AiTransport | null = null;

export function aiMode(): AiMode {
  return aiModeOf(env()).mode;
}

/** The transport callModel uses, or null when AI is off. Never the network under vitest. */
export function currentTransport(): AiTransport | null {
  const e = env();
  if (aiModeOf(e).mode === "off") return null;
  if (process.env.VITEST)
    throw new AiTransportFault("ai_network_in_test: tests never reach a provider");
  return (cached ??= transportFor(e));
}

export function aiDestinationWords(mode: AiMode, e: AiEnv = env()): string {
  if (mode === "gateway") {
    let host = "";
    try { host = e.CODEFOX_AUTH_ORIGIN ? ` at ${new URL(e.CODEFOX_AUTH_ORIGIN).host}` : ""; } catch { /* the env schema refuses a bad URL */ }
    // The Admin an install connects for people and access is its AI destination too.
    return `Foxden Admin's AI gateway${host} (the same Admin this install is connected to for people and access), which chooses the model for each tier and keeps the provider keys`;
  }
  if (mode === "direct") return "the previous standalone provider";
  return AI_OFF_WORDS;
}

/** Names own AI keys that Admin's connection leaves unread (never values), or null. */
export function aiBootWarning(e: AiEnv = process.env): string | null {
  const { ignoredKeys } = aiModeOf(e);
  return ignoredKeys.length ? ignoredAiKeysWarning(ignoredKeys) : null;
}

export function warnIgnoredAiKeys(): void {
  const w = aiBootWarning();
  if (w) console.warn(`[ai] ${w}`);
}
