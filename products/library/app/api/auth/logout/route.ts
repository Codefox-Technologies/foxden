import { auth } from "@/lib/auth/kit";

/** Destroys the session row and clears the cookie, then `/login` on BASE_URL (never req.url). */
export const POST = auth.logout;
