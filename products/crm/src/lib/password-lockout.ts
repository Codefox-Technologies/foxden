import { PasswordLockout } from "@codefox/shared/auth/password-lockout.ts";

/**
 * The staff password door's lockout table (`@codefox/shared/auth/password-lockout`). In memory, per
 * process: Fennec already rate-limits sign-in in memory (`lib/rate-limit.ts`) and runs one app
 * container, so a restart that forgets the counts costs an attacker a restart they cannot trigger.
 *
 * The partner portal's door deliberately has none: `app/portal/actions.ts` explains why a per-account
 * limit there hands an attacker who knows a partner's address a way to lock that partner out, and
 * alerts an admin on a burst instead.
 */
export const passwordLockout = new PasswordLockout();
