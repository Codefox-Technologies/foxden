// Cookie helpers for pages, actions and route handlers, from the kit (`lib/auth/kit.ts`). Kept apart
// from session.ts because this imports next/headers, which must not reach plain Node imports.
import { auth } from "./kit";
import type { User } from "./session";

export const SESSION_COOKIE = auth.cookieNames.session;

/** The signed-in person for this request, or null. */
export const currentUser = auth.currentUser;

/**
 * Every door ends here: the person's personal space (made on their first sign-in, §8.1), a session,
 * and its cookie. The caller has already refused a deactivated account.
 */
export function signIn(user: User, req: Request): Promise<void> {
  return auth.startSession(user, req);
}
