import { auth } from "@/lib/auth/kit";

/**
 * Starts sign-in through Foxden Admin: a fresh PKCE pair, the verifier in an httpOnly cookie this
 * origin reads back at the callback, and `?next=` kept (same-origin paths only) in a cookie of its own.
 * The flow is `@codefox/shared/auth/product-auth`'s `codefoxStart`.
 */
export const dynamic = "force-dynamic";

export const GET = auth.codefoxStart;
