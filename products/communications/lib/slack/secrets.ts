import { createPurposeKeys } from "@codefox/shared/crypto/purpose-keys";
import { config } from "@/lib/config";

// Slack secrets at rest (webhook URLs now; the bot token, signing secret and app-level token from slice 2) are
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
 * A purpose-keyed digest of the credentials an environment seeded (slice 7), stored in
 * `slack_connections.env_fingerprint`. Equality is the whole of what it is for: the same environment is applied
 * once and never overrides a later Settings change, and a changed one is applied at the next start.
 *
 * It is keyed from APP_SECRET, which has a useful consequence: a restore to a new box changes the key, so the
 * environment's credentials are imported again — which is what has to happen, because the boxes from the old box
 * cannot be opened (§12 item 7).
 */
export function slackEnvFingerprint(parts: readonly string[]): string {
  return keys.hashToken(parts.join("\u0000"), "slack-credentials");
}

// An app's incoming webhook: https://hooks.slack.com/services/T…/B…/<secret>. Nothing else is accepted, so the
// worker can only ever post to Slack, and a pasted URL from another service is refused at the door.
const WEBHOOK_URL = /^https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]{8,64}$/;

export function isSlackWebhookUrl(value: string): boolean {
  return WEBHOOK_URL.test(value);
}

/** What the browser is shown once a URL is stored: never any part of it. */
export const WEBHOOK_URL_HINT = "https://hooks.slack.com/services/T…/B…/••••";
