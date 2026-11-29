import { auth } from "@/lib/auth/kit";

/**
 * Start central sign-in: a fresh PKCE pair, the verifier in an httpOnly
 * cookie, `?next=` kept (same-origin paths only) in a cookie of its own. The
 * flow is `@codefox/shared/auth/product-auth`'s `codefoxStart`; unconfigured,
 * it fails closed on `/login?error=not_configured`.
 */
export const dynamic = "force-dynamic";

export const GET = auth.codefoxStart;
