import { applyRetiredKeys } from "@codefox/shared/env/retired.ts";
import { describeAiState } from "@codefox/shared/ai/mode.ts";

// Where Culpeo's AI runs (product owner: "one LLM gateway only"). Exactly one of:
//
//  - Codefox Admin's gateway, when CODEFOX_AUTH_ORIGIN and CODEFOX_AUTH_FEED_SECRET
//    are both set. Every request asks for a tier and names no model; Admin
//    routes it, holds the vendor key and owns the limits, spend and prices.
//    Nothing falls back to a vendor when the gateway refuses or fails.
//  - Off: Admin is not connected. Every manual flow keeps working and the UI says so.
//
// Culpeo holds no vendor key and reads none: a retired AI line left in .env
// (ANTHROPIC_API_KEY, AI_API_KEY, AI_MODEL_*, COMMUNICATIONS_AI_*...) is named
// at start so the operator can remove it, and is never used.

const CULPEO_CHAT = { service: "chat" } as const;

export type AiSetup =
  | { source: "admin"; origin: string; secret: string }
  | { source: "off" };

export function aiSetup(raw: Record<string, string | undefined> = process.env): AiSetup {
  const origin = raw.CODEFOX_AUTH_ORIGIN?.trim();
  const secret = raw.CODEFOX_AUTH_FEED_SECRET?.trim();
  return origin && secret ? { source: "admin", origin, secret } : { source: "off" };
}

/**
 * What an operator should be told about the AI environment, never a value: a
 * retired line still present (every old AI key is in the suite's retired
 * ledger, packages/shared/src/env/retired.ts). The worker logs these at start
 * and the preflight prints them.
 */
export function aiWarnings(raw: Record<string, string | undefined> = process.env): string[] {
  return applyRetiredKeys(raw, "communications").warnings;
}

/**
 * Where Culpeo's AI runs, in the suite's one wording (`describeAiState`), for the worker's start log: the gateway or
 * off, with any retired AI key still set named. Names only, never a key's value.
 */
export function aiStateLines(raw: Record<string, string | undefined> = process.env): string[] {
  return describeAiState(raw, { connected: aiSetup(raw).source === "admin", services: [CULPEO_CHAT] }).map((state) => state.words);
}

export type AiEffort = "low" | "medium" | "high";

// The name conversational-mode replies identify themselves with. Same default
// as the app-wide config's ORG_NAME, read directly rather than through
// lib/config.ts's config() — that one eagerly validates the whole app schema
// (APP_SECRET, DATABASE_URL, BASE_URL), which a prompt has no business needing.
export function orgName(env: Record<string, string | undefined> = process.env): string {
  return env.ORG_NAME?.trim() || "Your team";
}

// Thinking depth sent with reply requests (the gateway passes it on only to a
// model that accepts it). Unset or unrecognised sends none, so the model's
// default applies.
export function replyEffort(env: Record<string, string | undefined> = process.env): AiEffort | undefined {
  const raw = env.COMMUNICATIONS_AI_EFFORT?.trim();
  return raw === "low" || raw === "medium" || raw === "high" ? raw : undefined;
}

export type KnowledgeLanguage = { code: string; name: string };

// The language the instance's knowledge is written in, as a BCP 47 tag (en,
// es, pt-BR). Retrieval matches the knowledge's own words, so the worker
// rewrites a visitor message that is plausibly in another language into this
// one before retrieving (query-rewrite.ts). `code` is the primary language,
// `name` what the rewrite prompt calls it. Unset or unrecognised is English.
export function knowledgeLanguage(env: Record<string, string | undefined> = process.env): KnowledgeLanguage {
  const raw = env.COMMUNICATIONS_KNOWLEDGE_LANGUAGE?.trim();
  if (raw) {
    try {
      const tag = Intl.getCanonicalLocales(raw)[0]!;
      const name = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" }).of(tag);
      if (name) return { code: new Intl.Locale(tag).language, name };
    } catch { /* not a language tag */ }
  }
  return { code: "en", name: "English" };
}

// Instance settings: an integer inside the range, otherwise the default.
export function bounded(raw: string | undefined, min: number, max: number, fallback: number): number {
  const value = Number(raw?.trim());
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

// The auto-mode gate accepts a passing live evaluation no older than this many days.
export function evaluationWindowDays(env: Record<string, string | undefined> = process.env): number {
  return bounded(env.COMMUNICATIONS_AI_EVALUATION_WINDOW_DAYS, 1, 365, 30);
}

// New assistance requests one operator may make per minute.
export function operatorRequestsPerMinute(env: Record<string, string | undefined> = process.env): number {
  return bounded(env.COMMUNICATIONS_AI_OPERATOR_REQUESTS_PER_MINUTE, 1, 600, 5);
}
