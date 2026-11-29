import { createCapabilityTokens } from "@codefox/shared/crypto/capability-token.ts";
import { env } from "@/lib/config/env";

/**
 * Recipient-facing derived tokens (spec §7/§9): each is an HMAC over the
 * owning row's id — deterministic, so nothing but `sha256Hex(token)` ever
 * needs to be stored (mirrors `deriveRightsToken`). Distinct message
 * prefixes keep the token families domain-separated.
 */

const secret = () => env().APP_SECRET;
const inviteTokens = createCapabilityTokens({ secret, namespace: "recipient" });
const resumeTokens = createCapabilityTokens({ secret, namespace: "resume" });
const stopTokens = createCapabilityTokens({ secret, namespace: "stop" });

/** The `/r/{token}` invite token for a recipient. Signs `recipient:<id>`. */
export function deriveRecipientToken(recipientId: string): string {
  return inviteTokens.mint([recipientId]);
}

/** The respondent resume token for a response. Signs `resume:<id>`. */
export function deriveRecipientResumeToken(responseId: string): string {
  return resumeTokens.mint([responseId]);
}

/**
 * Reminder opt-out token: carries the recipient id in the clear so the
 * stop endpoint needs no lookup before verifying — `<recipientId>.<sig>`.
 */
export function stopToken(recipientId: string): string {
  return `${recipientId}.${stopTokens.mint([recipientId])}`;
}

/** Verify a stop token; returns the recipient id, or null on any mismatch. */
export function verifyStopToken(token: string): string | null {
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const recipientId = token.slice(0, dot);
  return stopTokens.verify([recipientId], token.slice(dot + 1)) ? recipientId : null;
}

/** §9 masking for respondent-facing surfaces: `anna@client.com` → `a***@client.com`. */
export function maskEmail(email: string): string {
  const at = email.indexOf("@");
  const local = at === -1 ? email : email.slice(0, at);
  const domain = at === -1 ? "" : email.slice(at + 1);
  return `${local[0] ?? ""}***@${domain}`;
}
