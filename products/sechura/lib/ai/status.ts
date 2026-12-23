import { sql } from "drizzle-orm";
import { gatewayNotReady, gatewayStatus, type GatewayNotReady, type GatewayProblem, type GatewayState } from "@codefox/shared/ai/gateway-status.ts";
import { signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import type { Actor } from "@/lib/access/actor";
import { DomainError } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { one, rows, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { env } from "@/lib/config/env";
import { AI_FEATURES, AI_REFUSALS, type AiDestination, type AiFeature, type AiMode, type AiSettings, type AiTier } from "./contract";
import { AI_APP_ID, aiDestinationWords, aiMode, type AiEnv } from "./mode";
import { refusalCounts } from "./ledger";
import { quotaUsed } from "./quota";
import { loadAiSettings } from "./settings";

/**
 * Never a key, a header or a prompt; metadata only.
 * While AI is off, or on for a destination this server no longer sends to, Sechura asks Admin nothing on
 * its own, not even this status check: only an admin's "Check connection" does, once.
 */

/** Null when Admin isn't connected. Never throws. */
export async function gatewayState(e: AiEnv = env(), opts: { fresh?: boolean } = {}): Promise<GatewayState | null> {
  const { CODEFOX_AUTH_ORIGIN: origin, CODEFOX_AUTH_FEED_SECRET: secret } = e;
  if (!origin || !secret) return null;
  if (process.env.VITEST)
    return { reached: false, origin, problem: "gateway_unreachable" };
  return gatewayStatus({
    app: AI_APP_ID, origin, fresh: opts.fresh,
    signRequest: (timestamp, app, path, body) => signBody(signedGatewayPayload(timestamp, app, path, body), secret),
  });
}

const BLOCKED: Record<GatewayNotReady, string> = {
  gateway_off: "Connect Sechura to Admin to use AI.",
  gateway_app_disabled: "Admin has switched AI off for Sechura.",
  gateway_limit_reached: "Sechura has reached an AI limit in Admin.",
  gateway_has_no_key: "This tier needs a provider key in Admin.",
  gateway_refused: "Admin refused Sechura's connection.",
  gateway_unreachable: "Admin did not answer. Try again in a minute.",
};

/** Check only after local consent and outside the database transaction. Scripted transports stay offline. */
export async function gatewayBlocked(tier: AiTier): Promise<string | null> {
  if (aiMode() === "direct") return null;
  const reason = gatewayNotReady(await gatewayState(), tier);
  return reason ? BLOCKED[reason] : null;
}

export interface AiStatus {
  mode: AiMode;
  destination: string;
  /** The workspace switch: off, on for a destination, or on for one the server no longer sends to. */
  workspace: {
    enabled: boolean;
    enabledMode: AiDestination | null;
    enabledFor: string | null;
    destinationChanged: boolean;
    features: Record<AiFeature, boolean>;
    caps: AiSettings["caps"];
    updatedAt: string | null;
    updatedBy: string | null;
  };
  today: {
    columnComputations: { used: number; cap: number };
    calls: { ok: number; failed: number; refused: Record<string, number> };
    tokens: { input: number; output: number };
  };
  /** Null when Admin isn't connected. */
  admin: null | {
    /** Whether Admin was asked at all (never automatically while AI is off). */
    checked: boolean;
    reached: boolean;
    problem: GatewayProblem | null;
    allowed: boolean | null;
    refusal: string | null;
    dailyCalls: number | null; dailyCallLimit: number | null;
    monthlySpendUsd: number | null; monthlySpendLimitUsd: number | null;
    tiers: Array<{ tier: string; model: string; configured: boolean }>;
  };
}

const DAY = sql`(date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`;

async function statusIn(tx: Tx, workspaceId: Id): Promise<Omit<AiStatus, "admin">> {
  const mode = aiMode();
  const s = await loadAiSettings(tx, workspaceId);
  const who = s.updatedBy ? await one<{ name: string }>(tx, sql`SELECT name FROM principal WHERE id = ${s.updatedBy}`) : null;
  const ledger = await rows<{ outcome: string; n: number; input: number; output: number }>(tx, sql`
    SELECT outcome, count(*)::int AS n, coalesce(sum(input_tokens), 0)::int AS input, coalesce(sum(output_tokens), 0)::int AS output
    FROM ai_call WHERE workspace_id = ${workspaceId} AND created_at >= ${DAY} GROUP BY outcome`);
  let ok = 0, failed = 0, input = 0, output = 0;
  for (const r of ledger) {
    input += r.input; output += r.output;
    if (r.outcome === "ok") ok += r.n;
    else if ((AI_REFUSALS as readonly string[]).includes(r.outcome)) failed += r.n; // provider errors, invalid output…
  }
  // Refused before sending: never an ai_call row; summed by reason.
  const refused: Record<string, number> = {};
  for (const r of await refusalCounts(tx, workspaceId)) refused[r.reason] = (refused[r.reason] ?? 0) + r.refused;
  return {
    mode, destination: aiDestinationWords(mode),
    workspace: {
      enabled: s.enabled, enabledMode: s.enabledMode, enabledFor: s.enabledMode ? aiDestinationWords(s.enabledMode) : null,
      destinationChanged: s.enabled && s.enabledMode !== mode,
      features: Object.fromEntries(AI_FEATURES.map((f) => [f, s.features[f]])) as Record<AiFeature, boolean>,
      caps: s.caps, updatedAt: s.updatedAt?.toISOString() ?? null, updatedBy: who?.name ?? null,
    },
    today: {
      columnComputations: { used: await quotaUsed(tx, workspaceId, "column_day", workspaceId), cap: s.caps.columnDaily },
      calls: { ok, failed, refused },
      tokens: { input, output },
    },
  };
}

const NOT_ASKED = { problem: null, allowed: null, refusal: null, dailyCalls: null, dailyCallLimit: null, monthlySpendUsd: null, monthlySpendLimitUsd: null, tiers: [] };

/** For an admin. Admin is asked only while AI is on, or when an admin checks the connection. */
export async function getAiStatus(actor: Actor, opts: { checkConnection?: boolean } = {}): Promise<AiStatus> {
  if (actor.principal.role !== "admin" || actor.principal.kind !== "member")
    throw new DomainError("forbidden", "Only a manager can see the workspace's AI settings.");
  const base = await withReadSnapshot((tx) => statusIn(tx, actor.principal.workspaceId));
  const e = env();
  const on = base.workspace.enabled && !base.workspace.destinationChanged;
  if (e.CODEFOX_AUTH_ORIGIN && e.CODEFOX_AUTH_FEED_SECRET && !on && !opts.checkConnection)
    return { ...base, admin: { checked: false, reached: false, ...NOT_ASKED } };
  const gw = await gatewayState(e, { fresh: !!opts.checkConnection });
  const admin: AiStatus["admin"] = gw === null ? null : gw.reached
    ? {
        checked: true, reached: true, problem: null, allowed: gw.status.limit.allowed, refusal: gw.status.limit.allowed ? null : gw.status.limit.code,
        dailyCalls: gw.status.limits.dailyCalls, dailyCallLimit: gw.status.limits.dailyCallLimit,
        monthlySpendUsd: gw.status.limits.monthlySpendUsd, monthlySpendLimitUsd: gw.status.limits.monthlySpendLimitUsd,
        tiers: gw.status.tiers.filter((t) => t.tier === "fast" || t.tier === "best").map((t) => ({ tier: t.tier, model: t.model, configured: t.configured })),
      }
    : { checked: true, reached: false, ...NOT_ASKED, problem: gw.problem };
  return { ...base, admin };
}

/** An admin only, in the app. */
export async function checkAiConnection(actor: Actor): Promise<AiStatus> {
  if (actor.channel !== "ui") throw new DomainError("forbidden", "Checking the connection to Foxden Admin is done in the app.");
  return getAiStatus(actor, { checkConnection: true });
}
