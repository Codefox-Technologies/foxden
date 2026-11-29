import { auth } from "@/lib/auth/kit";

/**
 * The password door, drawn on every instance, paired or not (the break-glass way in when Admin is
 * down): `@codefox/shared/auth/product-auth`'s `login`. A switched-off account and an agent read as a
 * wrong password; failures count against the suite's lockout.
 */
export const POST = auth.login;
