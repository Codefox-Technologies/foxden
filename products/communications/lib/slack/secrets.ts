import { createPurposeKeys } from "@codefox/shared/crypto/purpose-keys";
import { config } from "@/lib/config";

// Slack secrets at rest (the bot token, signing secret and app-level token) are
// AES-256-GCM boxes under one purpose key derived from APP_SECRET. The prefix, purpose and version are a wire format:
// change one and every stored box stops opening (spec §5.2).
type Purpose = "slack-credentials";
const keys = createPurposeKeys<Purpose>({ secret: () => config().APP_SECRET, servicePrefix: "codefox-communications", keyVersion: 1 });

export function sealSlackSecret(plaintext: string): string {
  return keys.encryptSecret(plaintext, "slack-credentials");
}

/** The plaintext, or null when this server cannot open the box (APP_SECRET changed, as on a restore to a new box). */
export function openSlackSecret(box: string): string | null {
  try {
    return keys.decryptSecret(box, "slack-credentials");
  } catch {
    return null;
  }
}

/**
 * Keyed from APP_SECRET, so a restore to a new box imports the credentials again, which it must: the old sealed ones
 * cannot be opened there.
 */
export function slackEnvFingerprint(parts: readonly string[]): string {
  return keys.hashToken(parts.join("\u0000"), "slack-credentials");
}
