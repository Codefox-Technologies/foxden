import { createCapabilityTokens } from "@codefox/shared/crypto/capability-token.ts";
import { env } from "@/lib/config/env";

/**
 * Per-form honeypot field name (spec §9 a): "hp_" + first 12 hex chars of
 * HMAC-SHA256(APP_SECRET, "honeypot:" + formId). Stable per form so the
 * renderer and the submit check always agree, not globally guessable, and
 * safe to expose — it is visible in the DOM anyway.
 */
const honeypotTokens = createCapabilityTokens({ secret: () => env().APP_SECRET, namespace: "honeypot" });

export function honeypotName(formId: string): string {
  return "hp_" + honeypotTokens.mint([formId], { digest: "hex" }).slice(0, 12);
}
