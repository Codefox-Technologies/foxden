import { createPurposeKeys } from "@codefox/shared/crypto/purpose-keys";
import { config } from "@/lib/config";

// WhatsApp credentials at rest (the access token, the app secret that verifies webhooks, and the verify token) as
// AES-256-GCM boxes under their own purpose key derived from APP_SECRET.
//
// A separate purpose from Slack's, not a shared one. A purpose key is a wire format — change it and every stored box
// stops opening — and sealing a Meta token under `slack-credentials` would mean one connector's key rotation
// silently invalidated the other's credentials. The duplication here is two lines; the coupling would not be.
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
