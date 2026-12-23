import { createCapabilityTokens } from "@codefox/shared/crypto/capability-token.ts";
import { env } from "@/lib/config/env";

/** Stable per form, so the renderer and the submit check always agree. */
const honeypotTokens = createCapabilityTokens({ secret: () => env().APP_SECRET, namespace: "honeypot" });

export function honeypotName(formId: string): string {
  return "hp_" + honeypotTokens.mint([formId], { digest: "hex" }).slice(0, 12);
}
