import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { DbOrTx } from "@/db/client";
import { audioModelProvider, isAudioTier, resolveAudioRouting } from "./audio-routing";
import { evaluationRequirement, listEvaluatedModels } from "./evaluated";
import { evaluateLimits, resolveAppLimits, type CallLimits, type UsageSnapshot } from "./limits";
import { resolveRouting, type GatewayTier } from "./policy";
import { providerForModel } from "./pricing";
import { providerSpec, type ProviderId } from "./providers";
import { usageEnforcementSnapshot } from "./queries";
import { consoleApps } from "@/lib/console-apps";

/**
 * Whether a product's AI would work right now: the tiers it calls ({@link APP_AI_TIERS}), where each routes,
 * whether that vendor has a key, and the app's own switch and ceilings. **{@link assessReadiness} is pure**;
 * {@link loadSuiteReadiness} gathers its inputs.
 */

export interface AppTierUse {
  tier: GatewayTier;
  feature: string;
  /** The product degrades and does not fail without this tier, so a missing vendor key is attention, not blocked. */
  optional?: boolean;
}

/**
 * Declared, not discovered: the gateway learns of a tier only from its first call, too late to say it would
 * fail. **Adding a gateway call in a product means adding its row here**, in the same change. An empty list
 * reads "not used".
 */
export const APP_AI_TIERS: Record<AppId, readonly AppTierUse[]> = {
  // lib/anthropic.ts and lib/glossary-scan.ts. Arctic's transcription is its own, not the gateway.
  recall: [
    { tier: "best", feature: "meeting notes" },
    { tier: "fast", feature: "speaker naming, titles and recaps, Ask, chat commands and glossary suggestions" },
  ],
  fennec: [
    { tier: "fast", feature: "call signals, team narrative and deal predictions" },
    { tier: "best", feature: "deal paper subjects" },
    // Optional: a call without a transcript is still logged, with its recording.
    { tier: "transcribe", feature: "call transcripts", optional: true },
  ],
  pulse: [{ tier: "best", feature: "summaries and the audit agent" }],
  // The assistant in every app's palette (suite-mcp/palette-ask.ts).
  management: [{ tier: "best", feature: "the assistant in every app" }],
  corsac: [{ tier: "fast", feature: "party detection on documents" }],
  pampas: [
    { tier: "fast", feature: "grammar suggestions" },
    { tier: "best", feature: "form generation, response briefs and summaries" },
  ],
  communications: [
    { tier: "fast", feature: "visitor replies and search query rewriting" },
    { tier: "best", feature: "conversation summaries" },
  ],
  cape: [
    { tier: "best", feature: "call summaries" },
    // Both optional: a call without a transcript keeps its recording, and a prompt with no AI voice is read by the
    // carrier.
    { tier: "transcribe", feature: "call transcripts", optional: true },
    { tier: "speak", feature: "AI voice prompts", optional: true },
  ],
  library: [
    { tier: "fast", feature: "Ask's search for a follow-up question" },
    { tier: "best", feature: "Ask's answers and drafts, and the brain's briefs and pages" },
    // Optional: without it search ranks keywords alone.
    { tier: "embed", feature: "hybrid search", optional: true },
  ],
  // Sechura's lib/ai/columns/job.ts and lib/ai/step/adapter.ts default to fast
  // and can use best. lib/templates/draft.ts always uses best.
  sechura: [
    { tier: "fast", feature: "AI columns and automation steps" },
    { tier: "best", feature: "template drafts, AI columns and automation steps" },
  ],
  // Growth: lib/studio/drafter.ts (best), the studio's drafts of emails, posts and pages and Draft with AI in the email
  // editor; its helpers (fast): subject lines, page titles and fitting a post to a network (lib/studio/subjects.ts,
  // helpers.ts), through lib/ai/client.ts as app growth; and its pictures for emails, posts and pages (POST
  // /api/llm/image, adminGatewayImageBackend as app growth).
  growth: [
    { tier: "best", feature: "Studio drafts of emails, posts and pages, and Draft with AI in the email editor" },
    // Optional: without it no Suggest and no Shorten it are drawn.
    { tier: "fast", feature: "Subject lines, page titles and fitting posts to a network", optional: true },
    // Optional: without it a place carries the pictures a person adds.
    { tier: "image", feature: "Pictures for emails, posts and pages", optional: true },
  ],
};

/**
 * The apps that may ask to keep a final answer for a repeat (`keepForRepeat`). For any other app the field is
 * ignored and nothing is kept. Adding an app here means its answers may be stored for half an hour.
 */
export const REPLAY_APPS: ReadonlySet<AppId> = new Set<AppId>([
  "growth",
]);

export const offersReplay = (app: AppId): boolean => REPLAY_APPS.has(app);

/**
 * `/api/llm/image` refuses every other app, so an OpenAI key saved for one product's search never turns
 * pictures on for another.
 */
export function offersImages(app: AppId): boolean {
  return APP_AI_TIERS[app].some((use) => use.tier === "image");
}

type ReadinessStatus = "ready" | "attention" | "blocked" | "unused";

export interface ReadinessCheck {
  severity: "blocked" | "attention";
  tier?: GatewayTier;
  problem: string;
  fix: string;
  /** Only when it is not the product's own AI page. */
  fixHref?: string;
  /**
   * An Owner switched this product's AI off on purpose (`app_disabled`). The bell leaves this one out
   * (`notifications/watch.ts`), and must never find it by matching the sentence above.
   */
  switchedOff?: true;
}

const AI_PROVIDERS_HREF = "/usage#providers";

interface ReadinessAssessment {
  status: ReadinessStatus;
  /** Blocking checks first, then warnings, each group in tier order. */
  checks: ReadinessCheck[];
}

interface ReadinessInput {
  app: AppId;
  tiers: readonly AppTierUse[];
  resolved: (tier: GatewayTier) => string;
  configured: readonly string[];
  limits: CallLimits;
  usage: UsageSnapshot;
  evaluated: (tier: GatewayTier, model: string) => boolean;
}

const NEAR_CEILING = 0.8;

const usd = (micro: number) => `$${(micro / 1_000_000).toFixed(2)}`;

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
    } else if (!decision.allowed && decision.code === "total_monthly_spend_limit_exceeded") {
      blocked.push({
        severity: "blocked",
        problem: `This server reached its total AI spend limit (${usd(usage.totalMonthlySpendMicroUsd ?? 0)} over 30 days), so every product's calls are refused.`,
        fix: "Raise the whole server's spend under Limits on AI (up to the plan's limit), or wait for the 30 days to roll.",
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
        // No variable name and no redeploy: a key is pasted on the AI page.
        problem: `Its ${feature} run on ${model}, and no ${spec.label} key is saved${optional ? ", so the product carries on without it" : ""}.`,
        fix: `Add your ${spec.label} key on the AI page, or choose a model from a provider that has a key on this product's page.`,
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
  uses: Array<AppTierUse & { model: string }>;
}

async function resolveModel(db: DbOrTx, app: AppId, tier: GatewayTier): Promise<string> {
  if (isAudioTier(tier)) return (await resolveAudioRouting(db, app, tier)).model;
  return (await resolveRouting(db, app, tier)).model;
}

/**
 * `configured` is passed in so this module never reads the environment. `apps` narrows it to the products this
 * server has.
 */
export async function loadSuiteReadiness(
  db: DbOrTx,
  configured: readonly string[],
  apps?: readonly AppId[],
): Promise<SuiteReadinessRow[]> {
  const marks = await listEvaluatedModels(db);
  const marked = new Set(marks.map((m) => `${m.app}:${m.tier}:${m.model}`));

  return Promise.all(
    consoleApps().filter(({ id }) => !apps || apps.includes(id)).map(async ({ id: app }): Promise<SuiteReadinessRow> => {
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
