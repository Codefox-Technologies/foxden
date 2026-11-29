/**
 * `GET /api/auth/session`: one cheap answer every product gives, "is this browser still signed in here?", for
 * `SessionWatch` (`packages/brand/react/SessionWatch.tsx`), which asks when a tab comes back into view so a tab
 * left open through a suite sign-out notices and goes to the signed-out page. 200 while the session holds, 401
 * with the page to go to (`/login?signed_out=1`) when it does not. No body names a person, and nothing is cached.
 */
const NO_STORE = { "cache-control": "no-store" };

/** `signInPath` is the product's own sign-in page (`/login`; Admin and Arctic use `/signin`). */
export function sessionStateResponse(signedIn: boolean, signInPath = "/login"): Response {
  if (signedIn) return Response.json({ signedIn: true }, { headers: NO_STORE });
  return Response.json({ signedIn: false, signIn: `${signInPath}?signed_out=1` }, { status: 401, headers: NO_STORE });
}
