import { createCapabilityTokens } from "@codefox/shared/crypto/capability-token.ts";

// Links in a reply email carry their own authority: an HMAC over the purpose, the conversation, the contact and an
// expiry, keyed by APP_SECRET. No table holds them, so rotating the secret retires every outstanding link at once.
// A resume link is a bearer credential for one conversation, the way a password-reset link is for an account: it
// lasts as long as a visitor session does and grants nothing beyond that conversation.
export type LinkPurpose = "resume" | "unsubscribe";
export type LinkClaims = { purpose: LinkPurpose; conversationId: string; contactId: string; expiresAt: number };

export const RESUME_LINK_MS = 30 * 24 * 60 * 60 * 1000;
export const UNSUBSCRIBE_LINK_MS = 365 * 24 * 60 * 60 * 1000;

// The signed message is `communications-email-link:<payload>` and the digest is base64url: the capability-token
// shape byte for byte, so a link already in an inbox still verifies (tests/unit/email-links.test.ts pins one).
const tokens = (secret: string) => createCapabilityTokens({ secret, namespace: "communications-email-link" });

export function signLink(secret: string, claims: LinkClaims): string {
  const payload = Buffer.from(JSON.stringify([claims.purpose, claims.conversationId, claims.contactId, claims.expiresAt])).toString("base64url");
  return `${payload}.${tokens(secret).mint([payload])}`;
}

export function verifyLink(secret: string, token: string, purpose: LinkPurpose, now = Date.now()): LinkClaims | null {
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined || token.length > 1_000) return null;
  if (!tokens(secret).verify([payload], signature)) return null;
  try {
    const [p, conversationId, contactId, expiresAt] = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as [string, string, string, number];
    if (p !== purpose || typeof conversationId !== "string" || typeof contactId !== "string" || typeof expiresAt !== "number" || expiresAt <= now) return null;
    return { purpose, conversationId, contactId, expiresAt };
  } catch {
    return null;
  }
}
