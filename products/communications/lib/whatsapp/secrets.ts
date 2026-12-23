import { createPurposeKeys } from "@codefox/shared/crypto/purpose-keys";
import { config } from "@/lib/config";

// AES-256-GCM boxes under a purpose key derived from APP_SECRET. The purpose is separate from Slack's and must not
// change: change a purpose key and every stored box stops opening.
type Purpose = "whatsapp-credentials";
const keys = createPurposeKeys<Purpose>({ secret: () => config().APP_SECRET, servicePrefix: "codefox-communications", keyVersion: 1 });

export function sealWhatsAppSecret(plaintext: string): string {
  return keys.encryptSecret(plaintext, "whatsapp-credentials");
}

/** The plaintext, or null when this server cannot open the box (APP_SECRET changed, as on a restore to a new box). */
export function openWhatsAppSecret(box: string): string | null {
  try {
    return keys.decryptSecret(box, "whatsapp-credentials");
  } catch {
    return null;
  }
}

/** What the browser is shown once a credential is stored: never any part of it. */
export const WHATSAPP_TOKEN_HINT = "EAA••••";
