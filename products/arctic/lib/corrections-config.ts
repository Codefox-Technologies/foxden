/**
 * Off unless both `TRANSCRIBE_LLM_URL` and `TRANSCRIBE_LLM_MODEL` are set; one alone is a boot warning. Runs
 * after a meeting ends, never live. Transcript text goes only to this endpoint, on the same box, and nowhere
 * else.
 */

export const TRANSCRIBE_LLM_URL = "TRANSCRIBE_LLM_URL";
const TRANSCRIBE_LLM_MODEL = "TRANSCRIBE_LLM_MODEL";

/** For one window: a model on a shared CPU is slow, and a stuck server must not hold the batch. */
const TRANSCRIBE_LLM_DEFAULT_TIMEOUT_MS = 120_000;

export interface CorrectionLlmConfig {
  /** Without /v1 (http://127.0.0.1:11434 for Ollama). */
  url: string;
  model: string;
  timeoutMs: number;
}

/** Null while off. An invalid value reads as off or default, never throws. */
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

/** Names only. */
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
