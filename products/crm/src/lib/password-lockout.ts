import { PasswordLockout } from "@codefox/shared/auth/password-lockout.ts";

/**
 * The staff password door's lockout table, in memory: Fennec runs one app container. The partner portal's
 * door deliberately has none: `app/portal/actions.ts` says why.
 */
export const passwordLockout = new PasswordLockout();
