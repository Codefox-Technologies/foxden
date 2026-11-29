import { createHash } from "node:crypto";

/**
 * Microsoft Entra's own sign-in pages, for every flow that can land on them:
 * Teams' Connect, and a Zoom account that signs in with Microsoft (Zoom's
 * "Sign in with Microsoft", or an SSO that Entra answers, both hop through
 * these hosts and come back to zoom.us).
 *
 * A leaf module on purpose: the Connect classifier (`signInSteps.ts`) and the
 * join worker's Zoom sign-in (`worker/join/zoomSignIn.ts`) both read it, and
 * `signInSteps.ts` already imports the worker module, so neither may import
 * the other for these.
 */

export const MICROSOFT_LOGIN_HOSTS: ReadonlySet<string> = new Set([
  "login.microsoftonline.com",
  "login.live.com",
  "login.microsoft.com",
]);

/** The origins Entra keeps its sign-in cookies on, for reading and seeding them. */
export const MICROSOFT_LOGIN_ORIGINS: readonly string[] = [...MICROSOFT_LOGIN_HOSTS].map((h) => `https://${h}`);

/**
 * Entra's sign-in cookie that survives a browser restart, set when "Stay signed
 * in?" is answered Yes. While a browser holds a live one, Entra signs the
 * account in again without asking for its password.
 */
export const MICROSOFT_PERSISTENT_COOKIE = "ESTSAUTHPERSISTENT";

/** Whether a URL is one of Microsoft's own sign-in pages, over HTTPS. */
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
  /** "Pick an account": one row per account the browser remembers. */
  picker: "#tilesHolder",
} as const;

/**
 * The "Pick an account" row for one address. Each row carries its account's
 * address in `data-test-id` (read off the live page), the same kind
 * of stable hook as Google's chooser `data-identifier`: the row is picked by
 * whose it is, never by its wording. Matched case-insensitively, since Entra
 * shows the address as the directory spells it.
 */
export function microsoftAccountTile(email: string): string {
  return `${MICROSOFT.picker} [data-test-id="${email.trim().toLowerCase().replace(/["\\]/g, "\\$&")}" i]`;
}

/**
 * The Microsoft password Microsoft last refused, as a digest of the address
 * and password. A stored password the bot typed and Microsoft rejected is not
 * typed again, by a Teams re-auth or by a Zoom sign-in's Microsoft hop, until
 * it changes (a new one saved in Settings) or the service restarts: retyping a
 * refused password is how Entra's Smart Lockout comes to lock the account
 * Teams depends on.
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

/** For tests: forget a recorded refusal. */
export function resetMicrosoftPasswordRefusal(): void {
  refusedMicrosoft = null;
}
