import { createCapabilityTokens } from "@codefox/shared/crypto/capability-token.ts";

// Links in a reply email carry their own authority: an HMAC over the purpose, the conversation, the contact and an
// expiry, keyed by APP_SECRET. No table holds them, so rotating the secret retires every outstanding link.
// A resume link is a bearer credential for one conversation: it lasts as long as a visitor session and grants
// nothing beyond it.
// A door link is the same for somebody who came by the client door: two minutes, and `conversationId` is empty for a
// question not asked yet.
type LinkPurpose = "resume" | "unsubscribe" | "door";
type LinkClaims = { purpose: LinkPurpose; conversationId: string; contactId: string; expiresAt: number };

export const RESUME_LINK_MS = 30 * 24 * 60 * 60 * 1000;
export const DOOR_LINK_MS = 2 * 60 * 1000;
export const UNSUBSCRIBE_LINK_MS = 365 * 24 * 60 * 60 * 1000;

// The namespace and the digest's shape must not change, or links already in an inbox stop verifying.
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
