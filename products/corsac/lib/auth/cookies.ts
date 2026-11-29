// Route-handler cookie helpers, from the kit (`lib/auth/kit.ts`). Kept out of the
// lib/auth barrel: this imports next/headers, which must not leak into non-Next test imports.
import { auth } from "@/lib/auth/kit";

export const SESSION_COOKIE = auth.cookieNames.session;
/** The signed-in user for the current request (dashboard pages, actions, routes). */
export const currentUser = auth.currentUser;
export const setSessionCookie = auth.setSessionCookie;
export const clearSessionCookie = auth.clearSessionCookie;
