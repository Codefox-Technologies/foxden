import { applyRetiredKeys } from "@codefox/shared/env/retired.ts";
import { describeAiState } from "@codefox/shared/ai/mode.ts";

// Nothing falls back to a vendor when the gateway refuses or fails. A retired AI line left in .env is named at start,
// and is never used.

const CULPEO_CHAT = { service: "chat" } as const;

type AiSetup =
  | { source: "admin"; origin: string; secret: string }
  | { source: "off" };

export function aiSetup(raw: Record<string, string | undefined> = process.env): AiSetup {
  const origin = raw.CODEFOX_AUTH_ORIGIN?.trim();
  const secret = raw.CODEFOX_AUTH_FEED_SECRET?.trim();
  return origin && secret ? { source: "admin", origin, secret } : { source: "off" };
}

/** Names only, never a key's value. */
export function aiWarnings(raw: Record<string, string | undefined> = process.env): string[] {
  return applyRetiredKeys(raw, "communications").warnings;
}

/** Names only, never a key's value. */
export function aiStateLines(raw: Record<string, string | undefined> = process.env): string[] {
  return describeAiState(raw, { connected: aiSetup(raw).source === "admin", services: [CULPEO_CHAT] }).map((state) => state.words);
}

export type AiEffort = "low" | "medium" | "high";

// The default matches ORG_NAME in lib/config.ts, whose config() is not used because it validates the
// whole app schema.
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
