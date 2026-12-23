// Route-handler cookie helpers, from the kit (`lib/auth/kit.ts`). This imports
// next/headers, so callers that do not run inside Next import the session module.
import { auth } from "@/lib/auth/kit";

export const SESSION_COOKIE = auth.cookieNames.session;
export const currentUser = auth.currentUser;
export const setSessionCookie = auth.setSessionCookie;
