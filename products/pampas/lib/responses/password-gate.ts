import { createCapabilityTokens } from "@codefox/shared/crypto/capability-token.ts";
import { env } from "@/lib/config/env";

export const PASSWORD_PROOF_TTL_MS = 24 * 60 * 60 * 1000;

/** Signs `pwgate:<formId>:<expiresMs>:<passwordHash>` — the expiry sits mid-message, so it is a part here rather than the builder's trailing `expiresMs`. */
const gateTokens = createCapabilityTokens({ secret: () => env().APP_SECRET, namespace: "pwgate" });

function sign(formId: string, expiresMs: number, passwordHash: string): string {
  return gateTokens.mint([formId, expiresMs, passwordHash]);
}

/** Stateless proof "<expiresMs>.<base64url hmac>": bound to the CURRENT hash, so a password change revokes every proof. */
export function mintPasswordProof(formId: string, passwordHash: string, now = Date.now()): string {
  const expiresMs = now + PASSWORD_PROOF_TTL_MS;
  return `${expiresMs}.${sign(formId, expiresMs, passwordHash)}`;
}

export function verifyPasswordProof(
  proof: string | undefined,
  formId: string,
  passwordHash: string | null,
  now = Date.now(),
): boolean {
  if (!proof || passwordHash === null) return false;
  const dot = proof.indexOf(".");
  if (dot <= 0) return false;
  const expiresMs = Number(proof.slice(0, dot));
  if (!Number.isSafeInteger(expiresMs) || expiresMs <= now) return false;
  return gateTokens.verify([formId, expiresMs, passwordHash], proof.slice(dot + 1));
}
