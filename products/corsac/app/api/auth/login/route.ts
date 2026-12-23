import { auth } from "@/lib/auth/kit";

/**
 * A deactivated account and an agent read exactly like a wrong password. The address is matched
 * case-insensitively, and failures count against the suite's lockout.
 */
export const POST = auth.login;
