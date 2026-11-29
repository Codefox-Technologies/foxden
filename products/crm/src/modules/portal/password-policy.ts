/**
 * The suite floor, the same 12 as staff's `MIN_PASSWORD_LENGTH`
 * (@codefox/shared/auth/password.ts). These are external accounts on a public
 * URL, and length is the only property that reliably survives a password being
 * chosen by a human.
 *
 * **In its own file so the browser can read it.** It used to live in `auth.ts`,
 * which is where it is enforced — but the two password forms need the same
 * number for `minLength`, and importing it from there would pull drizzle, the
 * schema and the postgres driver into a client bundle to fetch one integer.
 * Nothing else belongs here: this file has no imports and must keep none.
 */
export const MIN_PORTAL_PASSWORD_LENGTH = 12;
