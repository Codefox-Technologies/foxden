import { auth } from "@/lib/auth/kit";

/**
 * The password door: `@codefox/shared/auth/product-auth`'s `login`. A refusal
 * lands back on the sign-in screen as `?error=invalid|too_many` (it used to be
 * a bare text 401/429), the address is matched case-insensitively, and
 * failures count against the suite's lockout.
 */
export const POST = auth.login;
