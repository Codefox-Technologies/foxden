import "server-only";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { entraAuthorizeRequest } from "@codefox/shared/auth/entra.ts";
import { newAuthorizationRequest } from "@codefox/shared/auth/oidc.ts";
import { graphMyPhoto } from "@codefox/shared/integrations/graph-api.ts";
import { ProviderApiError } from "@codefox/shared/integrations/errors.ts";
import { MICROSOFT_FEATURES } from "@codefox/shared/integrations/scopes.ts";
import { entraConfig, googleOidcConfig } from "@/config/env";
import { db } from "@/db/client";
import { appUrl } from "@/lib/app-url";
import { OAUTH_COOKIE, oauthCookieOptions, packOauthState, type OauthState } from "@/lib/oauth-cookie";
import { getCurrentIdentity } from "@/lib/session";
import { fetchGooglePicture, ProfileRefused, savePhoto } from "@/modules/profile/service";

/**
 * The profile page's "Import from Google" and "Import from Microsoft": a consent of its own, sent back to the same
 * redirect address sign-in uses (so nothing new is registered with either provider), and told apart there by the
 * state cookie's `purpose`. It imports a picture for the person who started it and signs nobody in: the account
 * chosen at the provider is only where the picture comes from, never who is signed in here.
 *
 * Microsoft asks for `User.Read` on top of sign-in's scopes (feature `profilePhoto`); the token is used once, at
 * once, and never stored. Google needs nothing more than sign-in: the picture's address is in the ID token.
 */

/** The extra scopes Microsoft's photo import asks for. */
export const PHOTO_SCOPES = MICROSOFT_FEATURES.profilePhoto.scopes;

const back = (path: string) => NextResponse.redirect(appUrl(path));

export async function startPhotoImport(provider: "google" | "microsoft"): Promise<NextResponse> {
  const identity = await getCurrentIdentity();
  if (!identity) return back(`/signin?next=${encodeURIComponent("/profile")}`);

  const base: Pick<OauthState, "next" | "purpose" | "identityId"> = { next: "/profile", purpose: "photo", identityId: identity.identityId };
  let url: string;
  let state: OauthState;
  if (provider === "google") {
    const config = googleOidcConfig();
    if (!config) return back("/profile?photo=not_configured");
    // Always the account picker: the picture may well be on another of the person's accounts.
    const auth = newAuthorizationRequest(config, { prompt: "select_account", loginHint: identity.email });
    url = auth.url;
    state = { state: auth.state, nonce: auth.nonce, ...base };
  } else {
    const config = entraConfig();
    if (!config) return back("/profile?photo=not_configured");
    const auth = entraAuthorizeRequest(config, { extraScopes: PHOTO_SCOPES });
    url = auth.url;
    state = { state: auth.state, nonce: auth.nonce, verifier: auth.verifier, ...base };
  }
  (await cookies()).set(OAUTH_COOKIE, packOauthState(state), oauthCookieOptions());
  return NextResponse.redirect(url);
}

/**
 * The callback's photo branch, after state and the code exchange have been checked as for a sign-in. The person
 * who started it must still be the one signed in: a cookie carried to another session imports nothing.
 */
export async function finishPhotoImport(stored: OauthState, picture: { google: string | null } | { microsoftToken: string | undefined }): Promise<NextResponse> {
  const identity = await getCurrentIdentity();
  if (!identity || identity.identityId !== stored.identityId) return back("/profile?photo=signed_out");
  try {
    if ("google" in picture) {
      if (!picture.google) return back("/profile?photo=none");
      const bytes = await fetchGooglePicture(picture.google);
      await savePhoto(db, identity.identityId, bytes, { source: "google", sourceUrl: picture.google, actorIdentityId: identity.identityId });
    } else {
      if (!picture.microsoftToken) return back("/profile?photo=no_consent");
      const bytes = new Uint8Array(await graphMyPhoto(picture.microsoftToken, 360, { timeoutMs: 8_000 }));
      await savePhoto(db, identity.identityId, bytes, { source: "microsoft", actorIdentityId: identity.identityId });
    }
  } catch (error) {
    if (error instanceof ProviderApiError && error.kind === "not_found") return back("/profile?photo=none");
    if (error instanceof ProfileRefused) return back(`/profile?photo=${error.code}`);
    console.warn(`[profile] photo import failed: ${error instanceof Error ? error.message : String(error)}`);
    return back("/profile?photo=failed");
  }
  return back("/profile?photo=imported");
}
