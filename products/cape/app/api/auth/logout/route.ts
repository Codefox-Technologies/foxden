import { auth } from "@/lib/auth/kit";

/** Destroys the session row and clears the cookie, then `/login` on the console origin (or BASE_URL). */
export const POST = auth.logout;
