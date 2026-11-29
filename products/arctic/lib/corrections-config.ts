/**
 * Configuration for the local transcript-correction pass (ARC-162): a small
 * instruct model served on this same box behind an OpenAI-compatible
 * `/v1/chat/completions` endpoint (Ollama and llama.cpp's llama-server both
 * speak it). Batch-only: it runs after a meeting ends, never on the live path.
 *
 * The feature is OFF unless BOTH `TRANSCRIBE_LLM_URL` and `TRANSCRIBE_LLM_MODEL`
 * are set; either alone is a boot warning (featureConfigWarnings pattern, names
 * only), because one key without the other is a typo the operator should hear
 * about. Read directly from the environment here, like the rest of Arctic's
 * config (there is no config/env.ts in this product).
 *
 * Privacy: transcript text goes only to this locally configured endpoint on
 * the same box. No other destination exists in the code path.
 */

export const TRANSCRIBE_LLM_URL = "TRANSCRIBE_LLM_URL";
export const TRANSCRIBE_LLM_MODEL = "TRANSCRIBE_LLM_MODEL";

/** Default per-request timeout for one window. A 7B-8B model on shared CPU is slow; a stuck server must not wedge the batch. */
export const TRANSCRIBE_LLM_DEFAULT_TIMEOUT_MS = 120_000;

export interface CorrectionLlmConfig {
  /** Base URL, no /v1 (e.g. http://127.0.0.1:11434 for Ollama). */
  url: string;
  model: string;
  timeoutMs: number;
}

/**
 * The config, or null while the feature is off (either key missing). Invalid
 * values (blank, timeout under a second) read as off or default, never throw.
 */
export function correctionLlmConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): CorrectionLlmConfig | null {
  const url = env[TRANSCRIBE_LLM_URL]?.trim();
  const model = env[TRANSCRIBE_LLM_MODEL]?.trim();
  if (!url || !model) return null;
  const parsed = Number(env.TRANSCRIBE_LLM_TIMEOUT_MS);
  const timeoutMs =
    Number.isFinite(parsed) && parsed >= 1000 ? Math.floor(parsed) : TRANSCRIBE_LLM_DEFAULT_TIMEOUT_MS;
  return { url: url.replace(/\/+$/, ""), model, timeoutMs };
}

/** Boot warnings, names only: exactly one key set is a half-configured feature. */
export function transcribeLlmWarnings(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string[] {
  const url = env[TRANSCRIBE_LLM_URL]?.trim();
  const model = env[TRANSCRIBE_LLM_MODEL]?.trim();
  if ((url && model) || (!url && !model)) return [];
  const missing = url ? TRANSCRIBE_LLM_MODEL : TRANSCRIBE_LLM_URL;
  const present = url ? TRANSCRIBE_LLM_URL : TRANSCRIBE_LLM_MODEL;
  return [
    `${present} is set without ${missing}: the transcript corrections pass stays off until both are set`,
  ];
}
