import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { appUrl } from "@/lib/app-url";
import { ensureBrowserSid, getCurrentIdentity } from "@/lib/session";
import { canAskFor } from "@/modules/access-asks/service";
import { ensureEstateClients, findClient } from "@/modules/oidc/clients";
import { assertIssuanceFloor, mintAuthCode } from "@/modules/oidc/issuance";
import { isRegisteredRedirectUri, needsFreshSignIn, resumeAfterSignIn } from "@/modules/oidc/validation";
import { signInDoors } from "@/modules/signin/doors";

/**
 * `GET /api/authorize`: the suite sign-in's front door. The order below is the security of the flow:
 * 1. **Validate the client and its redirect URI first, and never redirect to an unvalidated URI**:
 * `unknown_client` and `redirect_uri_mismatch` are answered here, or this is an open redirect.
 * 2. **Then PKCE.** Errors can now go back to the redirect URI.
 * 3. **Then authentication**, again when the product asked for a fresh one (`prompt=login`, `max_age`); the
 * code carries that sign-in's time as `auth_time`.
 * 4. **Then a live grant for *this* app**, from the database, and only then a 60-second code.
 * The CSRF protection is the app's `state`, echoed back unmodified.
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

  // Idempotent, so a fresh deploy needs no seeding step.
  await ensureEstateClients(db);

  // Step 1. Errors here are terminal at Admin.
  const client = await findClient(db, clientId);
  if (!client) return NextResponse.json({ error: "unknown_client" }, { status: 400 });
  if (!isRegisteredRedirectUri(redirectUri, client.redirectUris)) {
    return NextResponse.json({ error: "redirect_uri_mismatch" }, { status: 400 });
  }

  // From here the redirect URI is a registered string, so errors go back to it.
  const back = (params: Record<string, string>) => {
    const u = new URL(redirectUri);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    return NextResponse.redirect(u.toString(), 303);
  };

  // Step 2. An absent method does not default: that is how PKCE downgrades.
  if (!state) return back({ error: "invalid_request" });
  if (method === null || method === "") return back({ error: "pkce_required", state });
  if (method !== "S256") return back({ error: "pkce_method_unsupported", state });
  if (!CODE_CHALLENGE.test(codeChallenge)) return back({ error: "pkce_required", state });

  // Step 3. `next` is a same-origin path (the start route validates that), and the redirect URI it carries is
  // validated again here against the registration.
  const identity = await getCurrentIdentity();
  const fresh = needsFreshSignIn(p, identity?.authTime ?? null);
  if (!fresh.ok) return back({ error: "invalid_request", state });
  if (!identity || fresh.fresh) {
    // The sign-in answers `prompt` and `max_age`, so the request it resumes no longer carries them, or it loops.
    const next = resumeAfterSignIn(url.search);
    // `reauth=1`: the page does not wave a live session through, and the provider is asked to check them again
    // too.
    const reauth = identity ? "reauth=1&" : "";
    // With one provider shown and no email link, straight to it. The Foxden portal never asks for the credential
    // again, so a fresh sign-in (`reauth`) goes to the page instead.
    const doors = await signInDoors(db);
    const start = doors.google && !doors.entra && !doors.email && !doors.foxden
      ? "/api/auth/google/start"
      : doors.entra && !doors.google && !doors.email && !doors.foxden
        ? "/api/auth/entra/start"
        : doors.foxden && !doors.google && !doors.entra && !doors.email && !reauth
          ? "/api/auth/foxden/start"
          : "/signin";
    return NextResponse.redirect(appUrl(`${start}?${reauth}next=${encodeURIComponent(next)}`), 303);
  }

  // Step 4: the floor, from the database, for THIS app.
  const floor = await assertIssuanceFloor(db, identity.identityId, client.app);
  // Somebody who could have this app goes to their own profile, which takes the ask. Every other refusal is the
  // app's to show.
  if (!floor.ok && floor.code === "no_grant" && (await canAskFor(db, identity.identityId, client.app))) {
    return NextResponse.redirect(appUrl(`/profile?ask=${client.app}`), 303);
  }
  if (!floor.ok) return back({ error: floor.code, state });

  const code = await mintAuthCode(db, {
    clientId: client.id,
    app: client.app,
    identityId: identity.identityId,
    redirectUri,
    codeChallenge,
    sid: await ensureBrowserSid(),
    authTime: identity.authTime,
  });

  return back({ code, state });
}
