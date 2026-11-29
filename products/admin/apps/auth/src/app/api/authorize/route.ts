import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { appUrl } from "@/lib/app-url";
import { ensureBrowserSid, getCurrentIdentity } from "@/lib/session";
import { ensureEstateClients, findClient } from "@/modules/oidc/clients";
import { assertIssuanceFloor, mintAuthCode } from "@/modules/oidc/issuance";
import { isRegisteredRedirectUri, needsFreshSignIn, resumeAfterSignIn } from "@/modules/oidc/validation";
import { signInDoors } from "@/modules/signin/doors";

/**
 * `GET /api/authorize` — the suite identity provider's front door.
 *
 * An app sends the browser here to log a person in. The order below is the
 * security of the whole flow:
 *
 *  1. **Validate the client and its redirect URI before anything else, and
 *     never redirect to an unvalidated URI.** `unknown_client` and
 *     `redirect_uri_mismatch` are answered *here*, at admin — redirecting a
 *     downstream error to an attacker-supplied `redirect_uri` is the open
 *     redirect this endpoint exists to not be.
 *  2. **Then PKCE.** Once the redirect URI is a registered string, a parameter
 *     error can be reported back to it with `?error=&state=`.
 *  3. **Then authentication.** No session → bounce through admin's own Google
 *     sign-in and come back here. The consuming app never sees Google. A
 *     session is also sent through a sign-in again when the product asked
 *     for a fresh one (`prompt=login`, or `max_age` older than the last real
 *     sign-in; amendment S4), and the code carries that sign-in's time as
 *     `auth_time`, which is what the product checks.
 *  4. **Then the fail-closed floor** — a live grant for *this* app, from the
 *     database — and only then a 60-second code.
 *
 * A GET because it is reached from a link and mutates nothing until a code is
 * minted; the CSRF protection is the app's PKCE `state`, echoed back unmodified.
 */
export const dynamic = "force-dynamic";

const CODE_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

export async function GET(request: Request) {
  const url = new URL(request.url);
  const p = url.searchParams;
  const clientId = p.get("client_id") ?? "";
  const redirectUri = p.get("redirect_uri") ?? "";
  const state = p.get("state") ?? "";
  const codeChallenge = p.get("code_challenge") ?? "";
  const method = p.get("code_challenge_method");

  // Registration is applied idempotently on the request path so a fresh deploy
  // needs no separate seeding step — the steady state is one no-op INSERT.
  await ensureEstateClients(db);

  // Step 1 — client + redirect URI. Errors here are terminal at admin.
  const client = await findClient(db, clientId);
  if (!client) return NextResponse.json({ error: "unknown_client" }, { status: 400 });
  if (!isRegisteredRedirectUri(redirectUri, client.redirectUris)) {
    return NextResponse.json({ error: "redirect_uri_mismatch" }, { status: 400 });
  }

  // From here the redirect URI is a registered string, so downstream errors go
  // back to it — the app can render them, the way an OAuth client expects.
  const back = (params: Record<string, string>) => {
    const u = new URL(redirectUri);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    return NextResponse.redirect(u.toString(), 303);
  };

  // Step 2 — PKCE. Absent method does not default (that is how PKCE downgrades);
  // present-but-wrong is a distinct code from absent.
  if (!state) return back({ error: "invalid_request" });
  if (method === null || method === "") return back({ error: "pkce_required", state });
  if (method !== "S256") return back({ error: "pkce_method_unsupported", state });
  if (!CODE_CHALLENGE.test(codeChallenge)) return back({ error: "pkce_required", state });

  // Step 3 — authentication. The `next` reflected here is a same-origin path
  // (admin's own start route validates that), and the redirect URI it carries
  // is only ever data this route re-validates against the registration above.
  const identity = await getCurrentIdentity();
  const fresh = needsFreshSignIn(p, identity?.authTime ?? null);
  if (!fresh.ok) return back({ error: "invalid_request", state });
  if (!identity || fresh.fresh) {
    // The sign-in answers `prompt` and `max_age`, so the request it resumes no longer carries them (or it loops).
    const next = resumeAfterSignIn(url.search);
    // `reauth=1`: a person Admin already knows signs in again (the page does not wave a live session through, and
    // the provider is asked to check them again too).
    const reauth = identity ? "reauth=1&" : "";
    // One identity provider shown (set up and switched on by the Owner), and no
    // email link: straight to it. Otherwise the sign-in page, where the person
    // picks the one their organization uses.
    const doors = await signInDoors(db);
    const start = doors.google && !doors.entra && !doors.email
      ? "/api/auth/google/start"
      : doors.entra && !doors.google && !doors.email
        ? "/api/auth/entra/start"
        : "/signin";
    return NextResponse.redirect(appUrl(`${start}?${reauth}next=${encodeURIComponent(next)}`), 303);
  }

  // Step 4 — the floor, from the database, for THIS app.
  const floor = await assertIssuanceFloor(db, identity.identityId, client.app);
  if (!floor.ok) return back({ error: floor.code, state });

  const code = await mintAuthCode(db, {
    clientId: client.id,
    app: client.app,
    identityId: identity.identityId,
    redirectUri,
    codeChallenge,
    // The browser's suite id: the product keeps it, and a sign-out in this browser names it.
    sid: await ensureBrowserSid(),
    // When this person last actually signed in here: the product's step-up reads it as `auth_time`.
    authTime: identity.authTime,
  });

  return back({ code, state });
}
