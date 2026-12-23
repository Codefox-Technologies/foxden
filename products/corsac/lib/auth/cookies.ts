// Kept out of the lib/auth barrel: this imports next/headers, which must not leak into non-Next test imports.
import { auth } from "@/lib/auth/kit";

export const currentUser = auth.currentUser;
export const setSessionCookie = auth.setSessionCookie;
