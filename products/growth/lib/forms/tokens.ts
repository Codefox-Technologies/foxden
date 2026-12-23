import { createHash, randomInt } from "node:crypto";
import { linkTokens } from "@/lib/links/secrets";
import { issue, issuedAt } from "@/lib/public/issued";

/**
 * The messages signed are wire formats: changing a namespace or the order of the parts stops every link already sent.
 * A confirmation token's digest is kept on the sign-up while it may be used, and cleared once it was. A submit faster
 * than a person could type is a signal, never a refusal. The honeypot's name is stable per form and not guessable
 * from another form's.
 */

const confirm = linkTokens("growth-form-confirm");
const honeypot = linkTokens("growth-form-honeypot");

const ID = /^[a-z]{3}_[A-Za-z0-9]{8,40}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{43}$/;

export const confirmToken = (signupId: string, expiresMs: number): string => `${signupId}.${expiresMs}.${confirm.mint([signupId], { expiresMs })}`;

export const digestOf = (token: string): string => createHash("sha256").update(token).digest("hex");

/** A confirmation token's parts when this server signed it (expired or not), or null. */
export function readConfirmToken(token: string): { signupId: string; expiresMs: number } | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [signupId, exp, signature] = parts as [string, string, string];
  const expiresMs = Number(exp);
  if (!ID.test(signupId) || !/^\d{10,16}$/.test(exp) || !Number.isSafeInteger(expiresMs) || !SIGNATURE.test(signature)) return null;
  return confirm.verify([signupId], signature, { expiresMs }) ? { signupId, expiresMs } : null;
}

export const startStamp = (formId: string, at: number = Date.now()): string => issue(formId, "signup", "", at);

/** When the form's page was drawn, from its stamp, or null for a stamp this server did not sign (or none). */
export function readStartStamp(formId: string, stamp: unknown): number | null {
  return issuedAt(stamp, formId, "signup");
}

export const honeypotName = (formId: string): string => `hp_${honeypot.mint([formId], { digest: "hex" }).slice(0, 12)}`;

const KEY_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
/** A form's public key: ten letters and digits nobody misreads. */
export function newPublicKey(): string {
  let key = "";
  for (let i = 0; i < 10; i++) key += KEY_ALPHABET[randomInt(KEY_ALPHABET.length)];
  return key;
}
