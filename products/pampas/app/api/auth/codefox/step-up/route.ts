import { auth } from "@/lib/auth/kit";

/**
 * Confirm who you are through Codefox Admin, for a person with no password
 * here: the step-up dialog's form posts here, and the browser goes to Admin for
 * a fresh sign-in, then back to the page. The flow and its checks are
 * `@codefox/shared/auth/product-auth`'s `codefoxStepUp`.
 */
export const dynamic = "force-dynamic";

export const POST = auth.codefoxStepUp;
