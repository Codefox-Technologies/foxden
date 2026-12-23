/**
 * Admin's refusals of an AI call, as products store and show them. Never retried: only Admin can fix them. Keep
 * this browser-safe.
 */

export const ADMIN_AI_REFUSALS = ["admin_ai_off", "admin_limit_reached", "admin_no_model", "admin_refused"] as const;
export type AdminAiRefusal = (typeof ADMIN_AI_REFUSALS)[number];

export interface AdminAiRefusalOptions {
  /**
   * Read `provider_not_configured[:<vendor>]` (Admin holds no key for the vendor) as `admin_no_model`. Off, that
   * failure is no refusal.
   */
  vendorKey?: boolean;
}

/**
 * Null for anything else (a timeout, a vendor outage, a malformed answer): those are worth one retry, a refusal is
 * not. The codes must match Admin's `modules/llm/limits.ts`, `app/api/llm/gateway-auth.ts` and
 * `app/api/llm/complete/route.ts`.
 */
export function adminAiRefusal(error: unknown, options: AdminAiRefusalOptions = {}): AdminAiRefusal | null {
  if (!(error instanceof Error)) return null;
  // A code with `:` parts of its own is `provider_not_configured:<vendor>`, read only with `vendorKey`.
  const shape = options.vendorKey ? /^admin_(\d{3})(?::([\w.:-]+))?$/ : /^admin_(\d{3})(?::([\w.-]+))?$/;
  const match = shape.exec(error.message);
  if (!match) return null;
  const status = Number(match[1]);
  const code = match[2] ?? "";
  if (code === "app_disabled") return "admin_ai_off";
  if (code === "daily_call_limit_exceeded" || code === "monthly_spend_limit_exceeded") return "admin_limit_reached";
  if (["gateway_not_configured", "model_has_no_provider", "provider_kind_mismatch"].includes(code)) return "admin_no_model";
  if (options.vendorKey && (code === "provider_not_configured" || code.startsWith("provider_not_configured:"))) return "admin_no_model";
  if (status === 401 || code === "no_feed_secret" || code === "unknown_app") return "admin_refused";
  return null;
}
