/**
 * The words /login prints after a refusal, kept apart from the page so a test can read them. One message per
 * outcome; none of them repeats anything a provider said (that goes to the log). A wrong password says what to do
 * next in words true for this instance: it names only the doors the page draws, and a forgotten password goes to an
 * admin of this library, who makes a set-your-password link (Settings, Organisation).
 */

import { signInErrorCopy } from "@/packages/brand/react/messages/signIn";

/** Where a refused address waits for the page that prints the refusal: path /login, a few minutes, never the URL. */
export const LOGIN_EMAIL_COOKIE = "library_login_email";
export const LOGIN_EMAIL_MAX_AGE_S = 5 * 60;

// Every refusal but a wrong password is the suite's sentence (`messages/signIn`), so Library says them as its
// siblings do.
const ERRORS: Record<string, string> = signInErrorCopy("Vulpes Library");

/** ` Or use "Continue with Codefox" above.` for the doors drawn, or nothing when the password is the only way in. */
function orDoors(doors: readonly string[]): string {
  if (doors.length === 0) return "";
  const names = doors.map((d) => `"${d}"`);
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
  return ` Or use ${list} above.`;
}

/** The refusal for `?error=<code>`, given the labels of the other doors drawn; an unknown code reads as `failed`. */
export function loginRefusal(code: string, doors: readonly string[] = []): string {
  if (code === "invalid") {
    return (
      "That email and password do not match an account here. Check the password and try again. " +
      "Forgotten it? A manager of this library can make you a link to set a new one." +
      orDoors(doors)
    );
  }
  // The real waits: the address's limit gives a try back every minute, and five wrong passwords lock that account
  // from that address for up to fifteen minutes (`@codefox/shared/auth/password-lockout`).
  if (code === "too_many") return "Too many sign-in attempts. Wait a minute, then try again. After five wrong passwords, that account waits up to fifteen minutes.";
  return ERRORS[code] ?? ERRORS.failed;
}
