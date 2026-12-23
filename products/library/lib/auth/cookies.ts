// Imports next/headers, which must not reach plain Node imports: keep it apart from session.ts.
import { auth } from "./kit";
import type { User } from "./session";

export const SESSION_COOKIE = auth.cookieNames.session;

/** The signed-in person for this request, or null. */
export const currentUser = auth.currentUser;

/** Every door ends here. The caller has already refused a deactivated account. */
export function signIn(user: User, req: Request): Promise<void> {
  return auth.startSession(user, req);
}
