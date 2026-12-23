import { auth } from "@/lib/auth/kit";

/**
 * The password door is drawn on every instance, as the way in when Admin is down. A switched-off account
 * and an agent read as a wrong password.
 */
export const POST = auth.login;
