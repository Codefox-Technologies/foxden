// This imports next/headers, so code that does not run inside Next imports the session module instead.
import { auth } from "./kit";

export const SESSION_COOKIE = auth.cookieNames.session;
/** Null when nobody is signed in. */
export const currentUser = auth.currentUser;
export const setSessionCookie = auth.setSessionCookie;
