import { originFor } from "@codefox/shared/apps/registry.ts";

// What Culpeo says when AI does not run, and where to fix it. Server-side
// (the worker classifies a failure into a run reason; the policy view carries
// the link); the words themselves live in reasons.ts, which the UI reads too.

/** Admin's refusals as run and handoff reasons. Each is said in words, linked to Admin → AI, and never retried. */
export const GATEWAY_REFUSALS = ["admin_ai_off", "admin_limit_reached", "admin_no_model", "admin_refused"] as const;
export type GatewayRefusal = (typeof GATEWAY_REFUSALS)[number];

/**
 * A gateway failure as one of Admin's refusals, or null for anything else (a
 * timeout, a vendor outage behind the gateway, a malformed answer). Reads the
 * shared backend's error shape, `admin_<status>[:<code>]`, which is built from
 * a status and a code-shaped enum and never from a response body. The codes
 * are Admin's (modules/llm/limits.ts, app/api/llm/gateway-auth.ts,
 * app/api/llm/complete/route.ts); the same reading as Pampas' lib/ai/words.ts.
 */
export function gatewayRefusal(error: unknown): GatewayRefusal | null {
  if (!(error instanceof Error)) return null;
  const match = /^admin_(\d{3})(?::([\w.-]+))?$/.exec(error.message);
  if (!match) return null;
  const status = Number(match[1]);
  const code = match[2] ?? "";
  if (code === "app_disabled") return "admin_ai_off";
  if (code === "daily_call_limit_exceeded" || code === "monthly_spend_limit_exceeded") return "admin_limit_reached";
  if (["gateway_not_configured", "model_has_no_provider", "provider_kind_mismatch"].includes(code)) return "admin_no_model";
  if (status === 401 || code === "no_feed_secret" || code === "unknown_app") return "admin_refused";
  return null;
}

/** Codefox Admin's Usage page (its routing, limits and evaluated models), or null when no Admin origin is known. */
export function adminUsageUrl(env: Record<string, string | undefined> = process.env): string | null {
  const origin = originFor("management", env);
  return origin ? `${origin}/usage` : null;
}
