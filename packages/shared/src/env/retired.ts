/**
 * Environment keys the suite no longer needs, read by each product's boot warning and by `foxden doctor`/`config`.
 * Add the row when the code stops needing the key, so an old `.env` keeps booting while its leftover lines are
 * named. Dependency-free.
 */

import type { AppId } from "../contracts/events.ts";
import { RETIRED_AI_KEYS } from "../ai/mode.ts";

export type RetiredFate =
  /** Read by nothing. */
  | "dead"
  /** A constant at the value production ran. */
  | "hardcoded"
  /** Worked out from other keys (a backend from which credential is set). */
  | "inferred"
  /** Computed from `CODEFOX_APEX` or another secret. */
  | "derived"
  /** Now a setting in the product's database; the env value seeds it once. */
  | "moved-db"
  /**
   * The old line is still honoured. `alsoTo` names further keys the same value fills, for one key that split in
   * several.
   */
  | { renamedTo: string; alsoTo?: readonly string[] };

export interface RetiredKey {
  key: string;
  products: readonly AppId[];
  fate: RetiredFate;
  /** ISO date the product stopped needing it. */
  since: string;
}

export const RETIRED_ENV_KEYS: readonly RetiredKey[] = [
  // AI goes through Admin's gateway or is off, so no product reads these. Admin's own vendor keys stay: `management`
  // is not listed.
  ...RETIRED_AI_KEYS.map((key): RetiredKey => ({
    key,
    products: ["recall", "fennec", "corsac", "pampas", "communications", "cape", "library", "pulse"],
    fate: "dead",
    since: "2026-11-10",
  })),
  { key: "SEED_OWNER_PASSWORD", products: ["fennec"], fate: "dead", since: "2026-09-16" },
  // The adapters are fixed at the two that run; the module's off switch is `DISABLED_MODULES=acquisition`.
  ...[
    "ACQUISITION_V2",
    "ACQUISITION_ADAPTER_LINKEDIN_JOBS",
    "ACQUISITION_ADAPTER_COMPANY_WEBSITE",
    "ACQUISITION_ADAPTER_LAUNCH_FEED",
    "ACQUISITION_ADAPTER_TECHNICAL_STACK",
    "ACQUISITION_ADAPTER_CRM_ENGAGEMENT",
  ].map((key): RetiredKey => ({ key, products: ["fennec"], fate: "hardcoded", since: "2026-09-16" })),
  // Transcription goes through Admin's gateway. The CALL_TRANSCRIPTION switch is unchanged.
  ...["CALL_STT_API_KEY", "CALL_STT_API_URL", "CALL_STT_MODEL"].map((key): RetiredKey => ({ key, products: ["fennec"], fate: "dead", since: "2026-10-21" })),
  // Fennec's tools are a route only the gateway calls, so there is no server for an allowlist to guard.
  { key: "MCP_ALLOWED_HOSTS", products: ["fennec"], fate: "dead", since: "2026-12-09" },
  // The product keeps its own copy of this row. A box that never moved the line still runs on it, so doctor must not
  // call APP_SECRET missing there.
  { key: "BETTER_AUTH_SECRET", products: ["pulse"], fate: { renamedTo: "APP_SECRET" }, since: "2026-09-16" },
  { key: "DISCOVERY_ENABLED", products: ["pulse"], fate: "dead", since: "2026-09-16" },
  { key: "DISCOVERY_PILOT_IDS", products: ["pulse"], fate: "dead", since: "2026-09-16" },
  { key: "DISCOVERY_CLIENT_AUTOINVITE", products: ["pulse"], fate: "dead", since: "2026-09-16" },
  { key: "LINEAR_API_KEY", products: ["pulse"], fate: "dead", since: "2026-09-16" },
  { key: "LINEAR_WEBHOOK_SECRET", products: ["pulse"], fate: "dead", since: "2026-09-16" },
  // `ARCTIC_ORIGIN` once won over `RECALL_ORIGIN`; a box that set both to different hosts now reads `RECALL_ORIGIN`.
  { key: "AUTH_GOOGLE_CLIENT_ID", products: ["management"], fate: { renamedTo: "GOOGLE_CLIENT_ID" }, since: "2026-09-16" },
  { key: "AUTH_GOOGLE_CLIENT_SECRET", products: ["management"], fate: { renamedTo: "GOOGLE_CLIENT_SECRET" }, since: "2026-09-16" },
  { key: "ARCTIC_ORIGIN", products: ["management"], fate: "dead", since: "2026-09-16" },
  ...["GROQ", "XAI", "GEMINI", "DEEPSEEK", "MOONSHOT", "OPENROUTER"].map(
    (vendor): RetiredKey => ({ key: `${vendor}_BASE_URL`, products: ["management"], fate: "hardcoded", since: "2026-09-16" }),
  ),
  // Must match Arctic's bot-service/src/retired.ts. Concurrency is the number of bot containers, and transcription
  // always goes to the in-stack `stt` service.
  { key: "BOT_MAX_CONCURRENT", products: ["recall"], fate: "hardcoded", since: "2026-09-16" },
  { key: "STT_PROVIDER", products: ["recall"], fate: "hardcoded", since: "2026-09-16" },
  { key: "DEEPGRAM_API_KEY", products: ["recall"], fate: "dead", since: "2026-09-16" },
  // It only asked Google for a scope nothing used.
  { key: "MEET_TRANSCRIPTS", products: ["recall"], fate: "dead", since: "2026-11-17" },
  // Cape has no Google sign-in, and admin changes no longer ask for a re-auth.
  { key: "GOOGLE_CLIENT_ID", products: ["cape"], fate: "dead", since: "2026-10-21" },
  { key: "GOOGLE_CLIENT_SECRET", products: ["cape"], fate: "dead", since: "2026-10-21" },
  // Both run through Codefox Admin's gateway.
  { key: "GROQ_API_KEY", products: ["cape"], fate: "dead", since: "2026-10-21" },
  { key: "ELEVENLABS_API_KEY", products: ["cape"], fate: "dead", since: "2026-10-21" },
  // The gateway is there whenever Codefox Admin is connected, and Cape's AI stays off until an admin switches it on
  // in Admin.
  { key: "CAPE_LLM_GATEWAY", products: ["cape"], fate: "dead", since: "2026-10-21" },
  // All AI goes through Codefox Admin's gateway by tier.
  { key: "PAMPAS_AI_MODEL", products: ["pampas"], fate: "dead", since: "2026-10-21" },
  ...[
    "OPENROUTER_API_KEY",
    "OPENROUTER_MODEL",
    "OPENROUTER_ZDR",
    "OPENROUTER_PROVIDER_ORDER",
    "OPENROUTER_ALLOW_FALLBACKS",
  ].map((key): RetiredKey => ({ key, products: ["pampas"], fate: "dead", since: "2026-10-21" })),
  // RECALL_AI_PROVIDER could force a direct vendor past a connected Admin.
  { key: "ANTHROPIC_MODEL", products: ["recall"], fate: "dead", since: "2026-10-21" },
  ...[
    "RECALL_AI_PROVIDER",
    "OPENROUTER_API_KEY",
    "OPENROUTER_MODEL",
    "OPENROUTER_ZDR",
    "OPENROUTER_PROVIDER_ORDER",
    "OPENROUTER_ALLOW_FALLBACKS",
    "OPENROUTER_BASE_URL",
  ].map((key): RetiredKey => ({ key, products: ["recall"], fate: "dead", since: "2026-10-21" })),
  // The daily AI cap is Admin's per-app limit.
  { key: "COMMUNICATIONS_AI_API_KEY", products: ["communications"], fate: "dead", since: "2026-10-21" },
  { key: "COMMUNICATIONS_AI_MODEL_FAST", products: ["communications"], fate: "dead", since: "2026-10-21" },
  { key: "COMMUNICATIONS_AI_MODEL_BEST", products: ["communications"], fate: "dead", since: "2026-10-21" },
  { key: "COMMUNICATIONS_AI_PROVIDER", products: ["communications"], fate: "dead", since: "2026-10-21" },
  { key: "COMMUNICATIONS_AI_BASE_URL", products: ["communications"], fate: "dead", since: "2026-10-21" },
  { key: "COMMUNICATIONS_AI_INSTANCE_DAILY_LIMIT", products: ["communications"], fate: "dead", since: "2026-10-21" },
];

/** Both names of a renamed secret are set and disagree. Names the keys, never the values. */
export class RetiredKeyConflict extends Error {
  readonly oldKey: string;
  readonly newKey: string;
  constructor(
    oldKey: string,
    newKey: string,
  ) {
    super(
      `${oldKey} and ${newKey} are both set and differ. ${oldKey} was renamed to ${newKey}; ` +
        `keep one line holding the value this deployment has been running with.`,
    );
    this.oldKey = oldKey;
    this.newKey = newKey;
    this.name = "RetiredKeyConflict";
  }
}

/** Every key a renamed key's value moves to (`renamedTo`, then `alsoTo`); empty for any other fate. */
export function renamedTargets(fate: RetiredFate): string[] {
  return typeof fate === "string" ? [] : [fate.renamedTo, ...(fate.alsoTo ?? [])];
}

function describeFate(fate: RetiredFate): string {
  return typeof fate === "string" ? fate : `renamed to ${renamedTargets(fate).join(" and ")}`;
}

/**
 * A renamed key's value moves to its new name when that is unset. Both set and different is refused: for a secret
 * that encrypts stored data, guessing between two values would lose it. Every retired key still present is a
 * warning naming the key and its fate, never its value.
 */
export function applyRetiredKeys(
  raw: Record<string, string | undefined>,
  app: AppId,
  ledger: readonly RetiredKey[] = RETIRED_ENV_KEYS,
): { env: Record<string, string | undefined>; warnings: string[] } {
  const env = { ...raw };
  const warnings: string[] = [];
  for (const row of ledger) {
    if (!row.products.includes(app)) continue;
    const value = env[row.key];
    if (value === undefined || value === "") continue;
    for (const next of renamedTargets(row.fate)) {
      const current = env[next];
      if (current === undefined || current === "") env[next] = value;
      else if (current !== value) throw new RetiredKeyConflict(row.key, next);
    }
    warnings.push(`${row.key} is retired (${describeFate(row.fate)}) — remove the line from .env`);
  }
  return { env, warnings };
}
