import { clientIp } from "@codefox/shared/http/client-ip.ts";
import { after, NextResponse } from "next/server";
import { db } from "@/db/client";
import { appUrl } from "@/lib/app-url";
import { consoleTurnsAway } from "@/lib/asked-for";
import { setSessionCookie } from "@/lib/session";
import { isIdentitySignInNext } from "@/lib/signin-next";
import { invitationMismatchPath, wrongAccountForInvitation } from "@/modules/signin/invitation-address";
import { importSignInPicture } from "@/modules/profile/service";
import { createSession } from "@/modules/sessions/service";
import {
  bootstrapIfFirstRun,
  resolveSsoIdentity,
  signInWithSso,
  type SsoIdentity,
} from "@/modules/signin/service";

/**
 * Step 4 of both provider callbacks — Google's and Microsoft's: the provider
 * has vouched for `identity` (state, exchange and claims already checked by the
 * route), so ask who this is and mint a session. One function so the two
 * callbacks cannot admit people by different rules.
 */
export async function finishSsoSignIn(
  request: Request,
  identity: SsoIdentity,
  next: string | null,
  invite?: string,
): Promise<NextResponse> {
  const back = (path: string) => NextResponse.redirect(appUrl(path));

  // First, a sign-in started from an invitation's page: an account that is not the invited address is told so there, before
  // anything is resolved or created for it (`invitation-address.ts`).
  if (invite && (await wrongAccountForInvitation(db, invite, identity.email))) {
    console.warn(`[signin] refused invitation_email_mismatch for ${identity.provider} @${domainOf(identity.email)}`);
    return back(invitationMismatchPath(invite));
  }

  // 4a — the identity-provider path. When this sign-in was started by
  // `/api/authorize` (an app logging a person in through the suite IdP), the
  // person need not be a console admin: authenticate the identity generally,
  // set the session, and resume the authorize request, which applies the
  // *target app's* grant check and mints the code. `signInWithSso`'s
  // `management` requirement is deliberately not on this path — most people
  // signing into a product hold no `management` grant at all. Connecting the
  // `codefox` suite MCP gateway (`/oauth/authorize` for scope `suite`) takes
  // the same path for the same reason; its consent screen applies its own gate.
  if (next && isIdentitySignInNext(next)) {
    const resolved = await resolveSsoIdentity(db, identity);
    if (!resolved.ok) {
      console.warn(
        `[authorize] refused ${resolved.refusal} for ${identity.provider} @${domainOf(identity.email)}: ${resolved.detail}`,
      );
      return back(`/signin?refused=${resolved.refusal}`);
    }
    // On a box `foxden init` paired, the installer's first sign-in is usually a
    // product's "Continue with Codefox", not the console — and without this the
    // floor would refuse it for want of a grant only the bootstrap mints. Same
    // three conditions as the console path, so it is still once-only.
    await bootstrapIfFirstRun(db, resolved.identity);
    await startSession(request, resolved.identity.id, identity.provider);
    keepPicture(resolved.identity.id, identity.picture);
    return back(next);
  }

  // 4b — the console's own sign-in (management-gated).
  const result = await signInWithSso(db, identity);
  if (!result.ok) {
    // Log the domain and the code, not the address: a refused sign-in's PII in
    // the container logs buys nothing the domain does not already diagnose.
    console.warn(
      `[signin] refused ${result.refusal} for ${identity.provider} @${domainOf(identity.email)}: ${result.detail}`,
    );
    // Signed in fine, with no level in Admin: the person is who they said, so they keep the session any product's
    // sign-in through here would give them (4a), and the refusal page names them, opens their own products and
    // offers a sign-out. The console itself still refuses them on every request (`validateSession`).
    if (result.refusal === "no_console_access" && result.identity) {
      await startSession(request, result.identity.id, identity.provider);
      keepPicture(result.identity.id, identity.picture);
      return back(consoleTurnsAway(next, true));
    }
    return back(`/signin?refused=${result.refusal}`);
  }

  await startSession(request, result.identity.id, identity.provider);
  keepPicture(result.identity.id, identity.picture);
  return back(result.bootstrapped ? "/" : (next ?? "/"));
}

/**
 * A Google sign-in's picture becomes the person's profile photo when they never chose one (`importSignInPicture`
 * decides). After the response, so a slow Google costs the sign-in nothing; a failure is a log line.
 */
function keepPicture(identityId: string, picture: string | null): void {
  if (!picture) return;
  after(() => importSignInPicture(db, identityId, picture));
}

// The session's recorded address is the first hop, as it always was here and in the email routes. This
// vhost APPENDS (`$proxy_add_x_forwarded_for`), so that is the address the client claimed: metadata
// only, never a rate-limit key (the device flow's limiter reads the last hop). Moving it is its own change.
// The Foxden portal never asks for the credential, so its session is never a fresh sign-in (`validateAuthSession`).
async function startSession(request: Request, identityId: string, provider: SsoIdentity["provider"]): Promise<void> {
  const token = await createSession(db, identityId, {
    ip: clientIp(request, { hop: "first" }) ?? null,
    userAgent: request.headers.get("user-agent"),
    freshCredential: provider !== "foxden",
  });
  await setSessionCookie(token);
}

/** Local, because importing the shared one for a log line would pull the
 *  tenancy module into this graph for a substring. */
function domainOf(email: string): string {
  return email.slice(email.lastIndexOf("@") + 1);
}
