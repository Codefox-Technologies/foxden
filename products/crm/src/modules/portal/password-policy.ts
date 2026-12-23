/**
 * The suite's minimum, the same as staff's `MIN_PASSWORD_LENGTH` (@codefox/shared/auth/password.ts). In
 * its own file, which must have no imports, because the browser forms read it too and `auth.ts` would pull
 * the postgres driver into the client bundle.
 */
export const MIN_PORTAL_PASSWORD_LENGTH = 12;
