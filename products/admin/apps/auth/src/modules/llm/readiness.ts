import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { DbOrTx } from "@/db/client";
import { audioModelProvider, isAudioTier, resolveAudioRouting } from "./audio-routing";
import { evaluationRequirement, listEvaluatedModels } from "./evaluated";
import { evaluateLimits, resolveAppLimits, type AppLimits, type UsageSnapshot } from "./limits";
import { resolveClassifyRouting, resolveRouting, type GatewayTier } from "./policy";
import { providerForModel } from "./pricing";
import { providerSpec, type ProviderId } from "./providers";
import { usageEnforcementSnapshot } from "./queries";
import { CONSOLE_APPS } from "@/lib/console-apps";

/**
 * "Will this product's AI features work right now?", answered per product.
 *
 * The usage page says what was spent and which vendors have keys; neither says
 * whether a product that needs a Groq key for transcription is about to call
 * Groq without one. That is a join of three things only this service holds: the
 * tiers a product actually calls ({@link APP_AI_TIERS}), where each tier routes
 * today, and whether the deployment can reach that vendor, on top of the app's
 * own switch and ceilings.
 *
 * **{@link assessReadiness} is pure** (nothing read, nothing written), so every
 * way a product can be stuck is a test without a database;
 * {@link loadSuiteReadiness} is the thin half that gathers its inputs.
 */

export interface AppTierUse {
  tier: GatewayTier;
  /** What the product uses the tier for, in an operator's words. */
  feature: string;
  /** The product degrades rather than fails without this tier (behind a flag,
   *  with a fallback), so a missing vendor key is attention, not blocked. */
  optional?: boolean;
}

/**
 * Which gateway tiers each product calls, and for what. Declared, not
 * discovered: the gateway only learns a product uses a tier when the first call
 * lands, which is too late to say "this would fail". Built from the products'
 * own call sites (the comment above each row names the evidence), so **adding a
 * gateway call in a product means adding its row here**, in the same change.
 * An empty list means the product makes no gateway call and reads "not used".
 *
 * No product runs AI on a key of its own: the gateway is the
 * only way, so every tier a product calls is listed here.
 */
export const APP_AI_TIERS: Record<AppId, readonly AppTierUse[]> = {
  // Arctic: features/sidecar/server/ai.ts (observer), lib/anthropic.ts (notes,
  // speaker naming, title and recap, Ask, chat commands), features/sidecar/
  // agent-assist/server/ai.ts (realtime) and agent-assist/server/decide.ts
  // (Jev, through lib/admin-llm.ts). Its transcription is its own STT
  // (bot-service/src/worker/stt), not the gateway.
  recall: [
    { tier: "best", feature: "meeting notes" },
    { tier: "fast", feature: "speaker naming, titles and recaps, Ask, chat commands and the sidecar observer" },
    { tier: "realtime", feature: "live in-call assist cards" },
    // Behind isAgentAssistJevEnabled(), with the "I need help" lane as its
    // fallback (agent-assist/server/help.ts), so it is optional. The words are
    // an operator's, so they name what it does, never the classifier's vendor.
    { tier: "decide", feature: "live call classification", optional: true },
  ],
  // Fennec: modules/calls/signals.ts, insights/service.ts and
  // predictions/service.ts (fast); paper/subject.ts and copilot/agent.ts
  // (best); calls/transcription.ts (POST /api/llm/transcribe as app fennec).
  fennec: [
    { tier: "fast", feature: "call signals, team narrative and deal predictions" },
    { tier: "best", feature: "deal paper subjects and the copilot" },
    // Optional: a call without a transcript is still logged, with its recording,
    // and the rest of Fennec's AI runs on the chat key (one
    // Anthropic key read as "Fennec blocked" because transcription routes to Groq).
    { tier: "transcribe", feature: "call transcripts", optional: true },
  ],
  // Pulse: apps/api/src/ai/ai.service.ts (completions and the audit agent's
  // tool turns, through adminGatewayBackend as app pulse).
  pulse: [{ tier: "best", feature: "summaries and the audit agent" }],
  // Admin's own: the command palette's Ask Codefox (suite-mcp/palette.ts),
  // through completeForApp("management").
  management: [{ tier: "best", feature: "Ask Codefox in the command palette" }],
  // Corsac: lib/autofields/party-llm.ts and lib/documents/invite-suggestion.ts.
  corsac: [{ tier: "fast", feature: "party detection on documents and invite suggestions" }],
  // Pampas: lib/ai/grammar.ts (fast); lib/ai/generate.ts, brief.ts and
  // summarise.ts (best).
  pampas: [
    { tier: "fast", feature: "grammar suggestions" },
    { tier: "best", feature: "form generation, response briefs and summaries" },
  ],
  // Culpeo: lib/ai/prompts.ts (reply on fast, summary on best) and
  // lib/ai/query-rewrite.ts (fast).
  communications: [
    { tier: "fast", feature: "visitor replies and search query rewriting" },
    { tier: "best", feature: "conversation summaries" },
  ],
  // Cape: lib/ai/gateway.ts (SUMMARY_TIER is best), lib/ai/stt/groq.ts
  // (/api/llm/transcribe) and lib/ai/tts/index.ts (/api/llm/speak).
  cape: [
    { tier: "best", feature: "call summaries" },
    // Both optional: a call without a transcript keeps its recording, and a prompt
    // with no AI voice is read by the carrier (lib/prompts/library.ts).
    { tier: "transcribe", feature: "call transcripts", optional: true },
    { tier: "speak", feature: "AI voice prompts", optional: true },
  ],
  // Library: lib/ask/answer.ts (fast and best), lib/ask/draft.ts, room-front.ts
  // and lib/brain/* (best), through lib/ai/client.ts as app library; and
  // lib/ai/embedder.ts (POST /api/llm/embed, its hybrid search).
  library: [
    { tier: "fast", feature: "Ask's search for a follow-up question" },
    { tier: "best", feature: "Ask's answers and drafts, and the brain's briefs and pages" },
    // Optional: without it search ranks keywords alone, as it always did, so a missing key is attention, never blocked.
    { tier: "embed", feature: "hybrid search", optional: true },
  ],
};

export type ReadinessStatus = "ready" | "attention" | "blocked" | "unused";

export interface ReadinessCheck {
  severity: "blocked" | "attention";
  /** The tier the problem is on, when it is about one. */
  tier?: GatewayTier;
  /** What is wrong, in operator words. */
  problem: string;
  /** The exact change that clears it. */
  fix: string;
  /** The console page that change is made on, when it is not the product's own AI page: the card links the fix there. */
  fixHref?: string;
  /**
   * An Owner switched this product's AI off on purpose (`app_disabled`). A fact for code to read: the bell leaves
   * this one out (`notifications/watch.ts`), and must never find it by matching the sentence above.
   */
  switchedOff?: true;
}

/** Where a provider's key is added: the AI providers card on the AI page. */
export const AI_PROVIDERS_HREF = "/usage#providers";

export interface ReadinessAssessment {
  status: ReadinessStatus;
  /** Blocking checks first, then warnings, each group in tier order. */
  checks: ReadinessCheck[];
}

export interface ReadinessInput {
  app: AppId;
  tiers: readonly AppTierUse[];
  /** The model `tier` routes to for this app now (an override or the fallback). */
  resolved: (tier: GatewayTier) => string;
  /** Provider ids this deployment holds a key for. */
  configured: readonly string[];
  limits: AppLimits;
  usage: UsageSnapshot;
  /** Whether `model` is marked evaluated for `(app, tier)`. */
  evaluated: (tier: GatewayTier, model: string) => boolean;
}

/** A ceiling this close to reached is worth saying before it is. */
export const NEAR_CEILING = 0.8;

const usd = (micro: number) => `$${(micro / 1_000_000).toFixed(2)}`;

/** The vendor that serves `model` on `tier`: the audio tables for audio, the chat and classifier ones otherwise. */
function vendorFor(tier: GatewayTier, model: string): ProviderId | null {
  return isAudioTier(tier) ? audioModelProvider(tier, model) : providerForModel(model);
}

export function assessReadiness(input: ReadinessInput): ReadinessAssessment {
  if (input.tiers.length === 0) return { status: "unused", checks: [] };

  const { limits, usage } = input;
  const blocked: ReadinessCheck[] = [];
  const attention: ReadinessCheck[] = [];

  if (!limits.enabled) {
    blocked.push({
      severity: "blocked",
      problem: "AI is switched off for this product, so every AI request it makes is refused.",
      switchedOff: true,
      fix: "Turn it back on under Ceilings on its page.",
    });
  } else {
    const decision = evaluateLimits(limits, usage);
    if (!decision.allowed && decision.code === "daily_call_limit_exceeded") {
      blocked.push({
        severity: "blocked",
        problem: `Reached its daily limit (${usage.dailyCalls.toLocaleString("en-GB")} of ${limits.dailyCallLimit.toLocaleString("en-GB")} calls in the last 24 hours), so calls are refused until the window rolls.`,
        fix: "Raise the daily call limit under Ceilings on its page, or wait for the 24 hours to roll.",
      });
    } else if (!decision.allowed && decision.code === "monthly_spend_limit_exceeded") {
      blocked.push({
        severity: "blocked",
        problem: `Reached its monthly spend limit (${usd(usage.monthlySpendMicroUsd)} of ${usd(limits.monthlySpendLimitMicroUsd)} over 30 days), so calls are refused.`,
        fix: "Raise the monthly spend limit under Ceilings on its page.",
      });
    } else {
      if (usage.dailyCalls >= limits.dailyCallLimit * NEAR_CEILING) {
        attention.push({
          severity: "attention",
          problem: `Close to its daily limit (${usage.dailyCalls.toLocaleString("en-GB")} of ${limits.dailyCallLimit.toLocaleString("en-GB")} calls in the last 24 hours).`,
          fix: "Raise the daily call limit under Ceilings on its page if this is normal traffic.",
        });
      }
      const cap = limits.monthlySpendLimitMicroUsd;
      if (usage.monthlySpendMicroUsd >= cap * NEAR_CEILING) {
        attention.push({
          severity: "attention",
          problem: `Close to its monthly spend limit (${usd(usage.monthlySpendMicroUsd)} of ${usd(cap)} over 30 days).`,
          fix: "Raise the monthly spend limit under Ceilings on its page if this is expected.",
        });
      }
    }
  }

  for (const { tier, feature, optional } of input.tiers) {
    const model = input.resolved(tier);
    const vendor = vendorFor(tier, model);
    const spec = vendor ? providerSpec(vendor) : null;
    if (!vendor || !spec) {
      blocked.push({
        severity: "blocked",
        tier,
        problem: `Its ${feature} are set to run on ${model}, a model Admin does not know.`,
        fix: `Choose a listed model for ${tier} under Routing on its page.`,
      });
      continue;
    }
    if (!input.configured.includes(vendor)) {
      (optional ? attention : blocked).push({
        severity: optional ? "attention" : "blocked",
        tier,
        // No variable name and no redeploy: a key is pasted on the AI page, and that is where the fix leads.
        problem: `Its ${feature} run on ${model}, and no ${spec.label} key is saved${optional ? ", so the product carries on without it" : ""}.`,
        fix: `Add your ${spec.label} key under AI providers, or choose a model from a provider that has a key under Routing on its page.`,
        fixHref: AI_PROVIDERS_HREF,
      });
      continue;
    }
    const requirement = evaluationRequirement(input.app, tier);
    if (requirement && !input.evaluated(tier, model)) {
      attention.push({
        severity: "attention",
        tier,
        problem: `The ${tier} tier writes ${requirement.answers} on ${model}, which is not marked evaluated, so the product ${requirement.withholds}.`,
        fix: `Mark ${model} evaluated for the ${tier} tier under Evaluated models on its page, or route the tier to a model that is.`,
      });
    }
  }

  const checks = [...blocked, ...attention];
  return { status: blocked.length > 0 ? "blocked" : attention.length > 0 ? "attention" : "ready", checks };
}

export interface SuiteReadinessRow extends ReadinessAssessment {
  app: AppId;
  /** Each tier the product uses with the model it resolves to now. */
  uses: Array<AppTierUse & { model: string }>;
}

/** Where `tier` routes for `app` now, from the routing table or the built-in fallback. */
async function resolveModel(db: DbOrTx, app: AppId, tier: GatewayTier): Promise<string> {
  if (tier === "decide") return (await resolveClassifyRouting(db, app, tier)).model;
  if (isAudioTier(tier)) return (await resolveAudioRouting(db, app, tier)).model;
  return (await resolveRouting(db, app, tier)).model;
}

/**
 * {@link assessReadiness} for every product in the suite. `configured` is the
 * vendors this deployment holds keys for (`configuredProviders()`), passed in
 * so this module never reads the environment. `apps` narrows it to the
 * products this server has (the AI page passes `configuredApps()`), for the
 * same reason; without it every app the console can name is assessed.
 */
export async function loadSuiteReadiness(
  db: DbOrTx,
  configured: readonly string[],
  apps?: readonly AppId[],
): Promise<SuiteReadinessRow[]> {
  const marks = await listEvaluatedModels(db);
  const marked = new Set(marks.map((m) => `${m.app}:${m.tier}:${m.model}`));

  return Promise.all(
    CONSOLE_APPS.filter(({ id }) => !apps || apps.includes(id)).map(async ({ id: app }): Promise<SuiteReadinessRow> => {
      const tiers = APP_AI_TIERS[app];
      if (tiers.length === 0) return { app, uses: [], status: "unused", checks: [] };
      const [limits, usage, uses] = await Promise.all([
        resolveAppLimits(db, app),
        usageEnforcementSnapshot(db, app),
        Promise.all(tiers.map(async (t) => ({ ...t, model: await resolveModel(db, app, t.tier) }))),
      ]);
      const byTier = new Map(uses.map((u) => [u.tier, u.model]));
      const assessment = assessReadiness({
        app,
        tiers,
        resolved: (tier) => byTier.get(tier) ?? "",
        configured,
        limits,
        usage,
        evaluated: (tier, model) => marked.has(`${app}:${tier}:${model}`),
      });
      return { app, uses, ...assessment };
    }),
  );
}
