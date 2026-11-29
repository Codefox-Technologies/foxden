import { auth } from "@/lib/auth/kit";

/**
 * The password door: `@codefox/shared/auth/product-auth`'s `login`. A refusal
 * lands back on the sign-in card as `?error=invalid|too_many` with the address
 * kept (den gate G7); a deactivated account (0010) and an agent (0033) read
 * exactly like a wrong password; the address is matched case-insensitively,
 * as invitations store it; failures count against the suite's lockout.
 */
export const POST = auth.login;
