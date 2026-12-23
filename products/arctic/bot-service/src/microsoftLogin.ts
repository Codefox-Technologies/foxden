import { createHash } from "node:crypto";

/**
 * Imports nothing on purpose: `signInSteps.ts` and `worker/join/zoomSignIn.ts` both read it, and the first
 * already imports the worker module.
 */

export const MICROSOFT_LOGIN_HOSTS: ReadonlySet<string> = new Set([
  "login.microsoftonline.com",
  "login.live.com",
  "login.microsoft.com",
]);

export const MICROSOFT_LOGIN_ORIGINS: readonly string[] = [...MICROSOFT_LOGIN_HOSTS].map((h) => `https://${h}`);

/**
 * Set when "Stay signed in?" is answered Yes. While a live one is held, Entra signs the account in without its
 * password.
 */
export const MICROSOFT_PERSISTENT_COOKIE = "ESTSAUTHPERSISTENT";

export function isMicrosoftLoginUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && MICROSOFT_LOGIN_HOSTS.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export const MICROSOFT = {
  email: 'input[name="loginfmt"]',
  emailError: "#usernameError",
  password: 'input[name="passwd"]',
  passwordError: "#passwordError",
  code: 'input[name="otc"]',
  codeError: "#idSpan_SAOTCC_Error_OTC",
  number: "#idRichContext_DisplaySign",
  approve: "#idDiv_SAOTCAS_Title",
  kmsi: "#KmsiCheckboxField",
  yes: "#idSIButton9",
  picker: "#tilesHolder",
} as const;

/**
 * Each row carries its address in `data-test-id`, so it is picked by whose it is, never by its wording.
 * Case-insensitive, because Entra shows the address as the directory spells it.
 */
export function microsoftAccountTile(email: string): string {
  return `${MICROSOFT.picker} [data-test-id="${email.trim().toLowerCase().replace(/["\\]/g, "\\$&")}" i]`;
}

/**
 * A digest of the address and the refused password. It is not typed again until it changes or the service
 * restarts: retyping it is how Entra's Smart Lockout locks the account.
 */
let refusedMicrosoft: string | null = null;
const microsoftDigest = (email: string, password: string): string =>
  createHash("sha256").update(`${email.trim().toLowerCase()}\0${password}`).digest("hex");

export function noteMicrosoftPasswordRefused(email: string, password: string): void {
  refusedMicrosoft = microsoftDigest(email, password);
}

export function microsoftPasswordRefused(email: string, password: string): boolean {
  return refusedMicrosoft === microsoftDigest(email, password);
}
