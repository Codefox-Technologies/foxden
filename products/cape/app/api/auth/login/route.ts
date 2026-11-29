import { auth } from "@/lib/auth/kit";

/**
 * The password door: `@codefox/shared/auth/product-auth`'s `login`. Review F5
 * (screens I3): every refusal lands on the sign-in screen with its words
 * (`?error=invalid|too_many`, `app/login/errors.ts`). Review M11: the address
 * is matched case-insensitively, the exact spelling winning should two
 * accounts differ only by case.
 */
export const POST = auth.login;
