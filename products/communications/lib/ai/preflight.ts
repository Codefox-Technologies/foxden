import type { LlmClient, ModelTier } from "@codefox/shared/ai";
import { aiClient } from "./client";
import { aiSetup, aiWarnings, replyEffort, type AiEffort } from "./config";
import { reasons } from "./reasons";
import { gatewayRefusal } from "./words";

// Verifies where Culpeo's AI runs before any inbox is switched on: Codefox
// Admin's gateway, or off (config.ts), and whether each tier answers a
// one-token structured request. For the reply tier it also says whether the
// model that answered is evaluated for visitor replies, as Admin reports it,
// since auto mode withholds every visitor reply otherwise. The credential never enters
// the report; a failure is reduced to its code, and Admin's refusals to words.

const PROBE_SCHEMA = { name: "preflight", schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false } };

export type TierProbe = { tier: ModelTier; ok: boolean; model: string | null; evaluated: boolean | null; latencyMs: number | null; inputTokens: number | null; outputTokens: number | null; error: string | null };
export type PreflightReport = {
  configured: boolean;
  source: "admin" | "off";
  warnings: string[];
  effort: AiEffort | null;
  probes: TierProbe[];
};

type Options = { env?: Record<string, string | undefined>; client?: LlmClient };

function safeCode(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return /^[a-z0-9_.:-]+/i.exec(message)?.[0] ?? "error";
}

async function probeTier(client: LlmClient, tier: ModelTier, effort?: AiEffort): Promise<TierProbe> {
  try {
    const completion = await client.completeDetailed({ system: "Answer with JSON only.", user: 'Return {"ok": true}.', tier, maxTokens: 20, schema: PROBE_SCHEMA, timeoutMs: 20_000, ...(effort ? { effort } : {}) });
    let ok = false;
    try { ok = (JSON.parse(completion.text) as { ok?: unknown }).ok === true; } catch { ok = false; }
    return { tier, ok, model: completion.model || null, evaluated: completion.evaluated ?? null, latencyMs: completion.latencyMs, inputTokens: completion.usage.inputTokens, outputTokens: completion.usage.outputTokens, error: ok ? null : "unexpected_answer" };
  } catch (error) {
    const refusal = gatewayRefusal(error);
    return { tier, ok: false, model: null, evaluated: null, latencyMs: null, inputTokens: null, outputTokens: null, error: refusal ? `${safeCode(error)} · ${reasons[refusal]}` : safeCode(error) };
  }
}

export async function checkProvider(options: Options = {}): Promise<PreflightReport> {
  const env = options.env ?? process.env;
  const setup = aiSetup(env);
  const warnings = aiWarnings(env);
  const effort = replyEffort(env) ?? null;
  if (setup.source === "off") return { configured: false, source: "off", warnings, effort, probes: [] };
  const client = options.client ?? aiClient(env);
  // Each probe sends what its tier will send: replies run on the fast tier with
  // the configured effort, summaries on best without one (prompts.ts). A model
  // that rejects the parameter therefore fails here, by its error code.
  const probes = [await probeTier(client, "fast", effort ?? undefined), await probeTier(client, "best")];
  return { configured: true, source: setup.source, warnings, effort, probes };
}

export function formatPreflight(report: PreflightReport): string {
  const lines = ["Assistance preflight"];
  for (const warning of report.warnings) lines.push(`warning: ${warning}`);
  if (!report.configured) {
    lines.push("AI is off. It runs through Codefox Admin: set CODEFOX_AUTH_ORIGIN and CODEFOX_AUTH_FEED_SECRET to connect it.");
    return lines.join("\n");
  }
  lines.push("source: Codefox Admin's gateway (Admin chooses each tier's model and says whether it is evaluated for visitor replies)");
  lines.push(`reply effort: ${report.effort ?? "not set"}`);
  for (const probe of report.probes) {
    lines.push(probe.ok
      ? `probe ${probe.tier}: ok · ${probe.model ?? "model unreported"} · ${probe.latencyMs} ms · ${probe.inputTokens} in / ${probe.outputTokens} out`
      : `probe ${probe.tier}: failed · ${probe.error}`);
  }
  // Only the reply tier writes to visitors; summaries are read by staff.
  const fast = report.probes.find((probe) => probe.tier === "fast");
  if (fast?.ok) {
    lines.push(fast.evaluated === true
      ? "visitor replies: the reply model is evaluated, so auto mode may send"
      : `visitor replies: withheld: Codefox Admin does not list ${fast.model ?? "the reply model"} as evaluated for Culpeo's fast tier. Mark it in Admin → AI once it has passed the live evaluation.`);
  }
  return lines.join("\n");
}
