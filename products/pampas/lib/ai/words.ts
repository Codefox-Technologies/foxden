/**
 * What Pampas says when an AI feature does not run. Pure and browser-safe: the
 * server pages, the client cards and the MCP tools all read these, so the
 * dashboard and an agent are told the same thing.
 *
 * AI goes through Codefox Admin's gateway when Pampas is connected to it, and
 * is off when it is not (`lib/ai/client.ts`, the suite's one AI rule). So the
 * reasons an operator can act on are: Admin is not connected, or Admin refused.
 * Admin's refusals are fixed in Admin (the model, the vendor key, the kill
 * switch and the limits are all Admin's there), so those words point there.
 */

/** Admin not connected: AI is off, which is a normal state, not an error. The suite's one wording. */
export { AI_OFF_WORDS } from "@codefox/shared/ai/mode.ts";

/** Admin's refusals, as Pampas names them. */
export const GATEWAY_REFUSALS = ["admin_ai_off", "admin_limit_reached", "admin_no_model", "admin_refused"] as const;
export type GatewayRefusal = (typeof GATEWAY_REFUSALS)[number];

export const GATEWAY_REFUSAL_WORDS: Record<GatewayRefusal, string> = {
  admin_ai_off: "Foxden Admin has switched AI off for Pampas.",
  admin_limit_reached: "Pampas has reached its AI limit in Foxden Admin.",
  admin_no_model: "Foxden Admin has no model it can use for Pampas right now.",
  admin_refused: "Foxden Admin did not accept Pampas' request. Check that Pampas is connected to Admin.",
};

export function isGatewayRefusal(reason: string | undefined): reason is GatewayRefusal {
  return (GATEWAY_REFUSALS as readonly string[]).includes(reason ?? "");
}

/** The issue a generation stopped on when AI did not run at all (off, or refused by Admin), if that is why. */
export function aiUnavailableIssue<T extends { code: string }>(issues: readonly T[] | undefined): T | undefined {
  return issues?.find((item) => item.code === "not_configured" || isGatewayRefusal(item.code));
}

/**
 * A gateway failure as one of Admin's refusals, or null for anything else (a
 * timeout, a vendor outage, a malformed answer) — those are worth one retry,
 * a refusal is not.
 *
 * Reads the shared backend's error shape, `admin_<status>[:<code>]`, which is
 * built from a status and a code-shaped enum and never from a response body.
 * The codes are Admin's (`modules/llm/limits.ts`, `app/api/llm/gateway-auth.ts`,
 * `app/api/llm/complete/route.ts`). A code may carry its own `:` parts: since
 * the shared backend keeps Admin's `provider_not_configured:<vendor>`
 * whole — Admin holds no key for the vendor Pampas' tier routes to — where it
 * used to arrive as a bare, retried `admin_503`.
 */
export function gatewayRefusal(error: unknown): GatewayRefusal | null {
  if (!(error instanceof Error)) return null;
  const match = /^admin_(\d{3})(?::([\w.:-]+))?$/.exec(error.message);
  if (!match) return null;
  const status = Number(match[1]);
  const code = match[2] ?? "";
  if (code === "app_disabled") return "admin_ai_off";
  if (code === "daily_call_limit_exceeded" || code === "monthly_spend_limit_exceeded") return "admin_limit_reached";
  if (["gateway_not_configured", "model_has_no_provider", "provider_kind_mismatch", "provider_not_configured"].includes(code)
    || code.startsWith("provider_not_configured:")) return "admin_no_model";
  if (status === 401 || code === "no_feed_secret" || code === "unknown_app") return "admin_refused";
  return null;
}
