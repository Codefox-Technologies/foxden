import { createCapabilityTokens, type CapabilityTokens } from "@codefox/shared/crypto/capability-token.ts";
import { createSecretbox, type Aad, type Secretbox } from "@codefox/shared/crypto/secretbox.ts";
import { env } from "@/lib/config/env";

/**
 * The secrets Growth signs its links with. A link in a reader's inbox lives for months, so it is minted with the
 * current secret and read with that or any previous one. To rotate, move the old value to `APP_SECRET_PREVIOUS` (a
 * comma list) and set a new `APP_SECRET`: sessions end, links keep working.
 */

export const currentSecret = (): string => env().APP_SECRET;

export const allSecrets = (): string[] => [env().APP_SECRET, ...env().APP_SECRET_PREVIOUS];

const signers = new Map<string, CapabilityTokens>();
const signer = (secret: string, namespace: string): CapabilityTokens => {
  const key = `${namespace}\u0000${secret}`;
  let made = signers.get(key);
  if (!made) signers.set(key, (made = createCapabilityTokens({ secret, namespace })));
  return made;
};

export function linkTokens(namespace: string): CapabilityTokens {
  const current = createCapabilityTokens({ secret: currentSecret, namespace });
  return {
    message: current.message,
    mint: current.mint,
    verify: (parts, signature, opts) => allSecrets().some((secret) => signer(secret, namespace).verify(parts, signature, opts)),
    verifyExpiring: (parts, exp, signature, now) => allSecrets().some((secret) => signer(secret, namespace).verifyExpiring(parts, exp, signature, now)),
  };
}

const boxes = new Map<string, Secretbox>();
const box = (secret: string, salt: string): Secretbox => {
  const key = `${salt}\u0000${secret}`;
  let made = boxes.get(key);
  if (!made) boxes.set(key, (made = createSecretbox({ secret: () => secret, salt })));
  return made;
};

export function sealBox(plaintext: string, opts: { salt: string; aad?: Aad }): string {
  return box(currentSecret(), opts.salt).encryptSecret(plaintext, opts.aad);
}

/** Null when neither the current secret nor a previous one opens it. */
export function openBox(sealed: string, opts: { salt: string; aad?: Aad }): string | null {
  for (const secret of allSecrets()) {
    try {
      return box(secret, opts.salt).decryptSecret(sealed, opts.aad);
    } catch {
      // Sealed under another secret, or not a box at all: try the next.
    }
  }
  return null;
}
