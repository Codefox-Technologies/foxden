import { ADMIN_AI_REFUSALS, adminAiRefusal, type AdminAiRefusal } from "@codefox/shared/ai/admin-refusal.ts";

/** Admin not connected: AI is off, which is a normal state, not an error. The suite's one wording. */
export { AI_OFF_WORDS } from "@codefox/shared/ai/mode.ts";

/** Admin's refusals, as Pampas names them. */
export type GatewayRefusal = AdminAiRefusal;

export const GATEWAY_REFUSAL_WORDS: Record<GatewayRefusal, string> = {
  admin_ai_off: "Foxden Admin has switched AI off for Pampas.",
  admin_limit_reached: "Pampas has reached its AI limit in Foxden Admin.",
  admin_no_model: "Foxden Admin has no model it can use for Pampas right now.",
  admin_refused: "Foxden Admin did not accept Pampas' request. Check that Pampas is connected to Admin.",
};

export function isGatewayRefusal(reason: string | undefined): reason is GatewayRefusal {
  return (ADMIN_AI_REFUSALS as readonly string[]).includes(reason ?? "");
}

/** The issue a generation stopped on when AI did not run at all (off, or refused by Admin), if that is why. */
export function aiUnavailableIssue<T extends { code: string }>(issues: readonly T[] | undefined): T | undefined {
  return issues?.find((item) => item.code === "not_configured" || isGatewayRefusal(item.code));
}

/**
 * Null for anything else (a timeout, a vendor outage, a malformed answer): those are worth one retry,
 * a refusal is not.
 */
export function gatewayRefusal(error: unknown): GatewayRefusal | null {
  return adminAiRefusal(error, { vendorKey: true });
}
