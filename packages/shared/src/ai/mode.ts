/**
 * A product's AI goes through Admin's gateway, by tier with no model sent, or it is off. No product holds a vendor
 * key or calls a vendor. "Connected" is Admin's origin plus the product's feed secret.
 * Keep this dependency-free: Next, plain Node workers and the env fragment import it.
 */

import { originFor } from "../apps/registry.ts";
import type { AiService } from "./providers.ts";

export type AiMode = "gateway" | "off";

/** One AI service a product uses: chat, speech-to-text, the voice, embeddings, or pictures. */
export interface AiUse {
  service: AiService;
}

/** Read by nothing in any product. Admin's own vendor keys are the gateway's and are not this list's business. */
export const RETIRED_AI_KEYS = [
  "AI_API_KEY",
  "ANTHROPIC_API_KEY",
  "AI_PROVIDER",
  "AI_BASE_URL",
  "AI_MODEL_FAST",
  "AI_MODEL_BEST",
  "AI_MODEL_REALTIME",
  "AI_TRANSCRIBE_API_KEY",
  "AI_TRANSCRIBE_API_URL",
  "AI_TRANSCRIBE_MODEL",
  "AI_SPEAK_API_KEY",
  "AI_SPEAK_API_URL",
  "AI_SPEAK_MODEL",
  "AI_EMBED_PROVIDER",
  "AI_EMBED_API_KEY",
  "AI_EMBED_BASE_URL",
  "AI_EMBED_MODEL",
] as const;

/** What a product shows where AI is off. */
export const AI_OFF_WORDS = "AI runs through Codefox Admin: connect this product to Admin to turn it on";

/** A product's environment, raw or parsed: only string values are read. */
type Env = { readonly [key: string]: unknown };

const isSet = (env: Env, key: string): boolean => typeof env[key] === "string" && (env[key] as string).trim() !== "";

/**
 * The gate keys (`gateKeys`) and Admin's origin that are missing. Key names only, never values; empty means
 * connected.
 */
export function adminConnectionGaps(env: Env, gateKeys: readonly string[]): string[] {
  const strings: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (typeof v === "string") strings[k] = v.trim();
  const missing = gateKeys.filter((k) => !isSet(env, k));
  if (originFor("management", strings) === null) missing.push("CODEFOX_AUTH_ORIGIN");
  return missing;
}

/** {@link adminConnectionGaps} has nothing to name. */
export function isAdminConnected(env: Env, gateKeys: readonly string[]): boolean {
  return adminConnectionGaps(env, gateKeys).length === 0;
}

/** The retired AI keys still set in this environment. Names only, never values. */
export function leftoverAiKeys(env: Env): string[] {
  return RETIRED_AI_KEYS.filter((k) => isSet(env, k));
}

export interface AiModeResolution {
  mode: AiMode;
  /** Retired AI keys still set: read by nothing, named so the operator can remove them. */
  ignoredKeys: string[];
}

/** Which way this product's AI goes: through the gateway when Admin is connected, otherwise off. Never throws. */
export function resolveAiMode(env: Env, opts: { connected: boolean }): AiModeResolution {
  return { mode: opts.connected ? "gateway" : "off", ignoredKeys: leftoverAiKeys(env) };
}

/** The boot warning for retired AI keys left in a `.env`. */
export function ignoredAiKeysWarning(ignoredKeys: readonly string[]): string {
  const one = ignoredKeys.length === 1;
  return `AI goes only through Codefox Admin's gateway: ${ignoredKeys.join(", ")} ${one ? "is" : "are"} no longer read. Remove ${one ? "it" : "them"} from .env`;
}

/** One service's state, as boot and `foxden doctor` say it in every product. Never a key's value. */
export interface AiServiceState {
  service: AiService;
  mode: AiMode;
  /** One line: "Chat: through Codefox Admin's gateway, which chooses the model". */
  words: string;
  ignoredKeys: string[];
}

const SERVICE_NAMES: Record<AiService, string> = { chat: "Chat", transcribe: "Transcription", speak: "Voice", embed: "Embeddings", image: "Pictures" };

/** One state per service; leftover keys are named once, on the first. */
export function describeAiState(env: Env, opts: { connected: boolean; services: readonly AiUse[] }): AiServiceState[] {
  const leftovers = leftoverAiKeys(env);
  return opts.services.map((use, i): AiServiceState => {
    const name = SERVICE_NAMES[use.service];
    const words = opts.connected ? `${name}: through Codefox Admin's gateway, which chooses the model` : `${name}: off. ${AI_OFF_WORDS}`;
    const named = i === 0 && leftovers.length ? `${words}. ${ignoredAiKeysWarning(leftovers)}` : words;
    return { service: use.service, mode: opts.connected ? "gateway" : "off", words: named, ignoredKeys: leftovers };
  });
}
