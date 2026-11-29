/**
 * Codefox Admin's gateway turning a call down for a reason only a manager can
 * change: AI switched off for Fennec (`ai_off`), no model or vendor key behind
 * Fennec's tier (`no_model`), or the day's or month's allowance used up
 * (`limit`). A background job skips on one (nothing to retry, nothing to show
 * red) and the copilot says which, instead of "try again". Anything else (an
 * outage, a timeout, a bad answer) is null and stays a failure worth retrying.
 *
 * Worker-safe and dependency-free: the worker, the MCP process and routes all
 * read it.
 */
export type GatewayRefusal = "ai_off" | "no_model" | "limit";

/** Admin's codes for "nothing to route Fennec's tier to" (`app/api/llm/*` in Admin). */
const NO_MODEL_CODES = new Set([
  "gateway_not_configured",
  "model_has_no_provider",
  "model_not_allowed",
  "provider_kind_mismatch",
  "provider_not_configured",
]);

/** Whether an Admin refusal code means Admin has no model for Fennec (`provider_not_configured:<vendor>` too). */
export function isNoModelCode(code: string): boolean {
  return NO_MODEL_CODES.has(code) || code.startsWith("provider_not_configured:");
}

/**
 * Reads the shared gateway backend's error message, `admin_<status>:<code>`,
 * built from a status and a code-shaped enum, never a response body.
 */
export function gatewayRefusal(err: unknown): GatewayRefusal | null {
  if (!(err instanceof Error)) return null;
  const code = /^admin_\d{3}:([\w.:-]+)$/.exec(err.message)?.[1];
  if (!code) return null;
  if (code === "app_disabled" || code === "unknown_app") return "ai_off";
  if (isNoModelCode(code)) return "no_model";
  if (code === "daily_call_limit_exceeded" || code === "monthly_spend_limit_exceeded") return "limit";
  return null;
}
