/**
 * `GET /api/auth/session`: 200 while the session holds, else 401 with the page to go to. No body names a person,
 * and nothing is cached.
 */
const NO_STORE = { "cache-control": "no-store" };

/** `signInPath` is the product's own sign-in page (`/login`; Admin and Arctic use `/signin`). */
export function sessionStateResponse(signedIn: boolean, signInPath = "/login"): Response {
  if (signedIn) return Response.json({ signedIn: true }, { headers: NO_STORE });
  return Response.json({ signedIn: false, signIn: `${signInPath}?signed_out=1` }, { status: 401, headers: NO_STORE });
}
