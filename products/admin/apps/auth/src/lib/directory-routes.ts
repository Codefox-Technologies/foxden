import "server-only";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { entraAdminConsentUrl, isEntraTenantId } from "@codefox/shared/directory/graph.ts";
import type { DirectoryProvider } from "@codefox/shared/directory/types.ts";
import { generateToken } from "@/common/crypto";
import { entraDirectoryConfig, googleDirectoryConfig } from "@/config/env";
import { db } from "@/db/client";
import { appUrl } from "@/lib/app-url";
import { oauthCookieOptions } from "@/lib/oauth-cookie";
import { getCurrentAdmin } from "@/lib/session";
import {
  completeEntraConnect,
  completeGoogleConnect,
  DIRECTORY_COOKIE,
  directoryPage,
  packDirectoryState,
  unpackDirectoryState,
} from "@/modules/directory/connect";
import { googleDirectoryConsentUrl } from "@/modules/directory/google-oauth";
import { connectEntra, connectGoogle } from "@/modules/directory/service";
import { getOrg } from "@/modules/orgs/service";

/**
 * The Next half of `/api/directory/<provider>/{start,callback}`: the owner check, the state cookie, the redirect. The decisions live
 * in `modules/directory/connect.ts`, where they are tested without Next.
 *
 * GETs, like the sign-in start: reached from a link, and safe — the start
 * mutates nothing, and the callback's CSRF protection is `state`.
 */

async function currentOwner(): Promise<{ identityId: string } | null> {
  const admin = await getCurrentAdmin();
  return admin?.role === "owner" ? { identityId: admin.identityId } : null;
}

const back = (path: string) => NextResponse.redirect(appUrl(path));

export async function startConnect(request: Request, provider: DirectoryProvider): Promise<NextResponse> {
  if (!(await currentOwner())) return back("/?denied=owner_required");

  const orgId = new URL(request.url).searchParams.get("org") ?? "";
  const org = /^org_[a-z0-9_]+$/.test(orgId) ? await getOrg(db, orgId) : null;
  if (!org) return back(directoryPage("org_not_found"));

  const state = generateToken();
  let url: string;
  if (provider === "entra") {
    const config = entraDirectoryConfig();
    if (!config) return back(directoryPage("not_configured"));
    // One allowed tenant: consent goes straight to it. Several: Microsoft's
    // `organizations` endpoint, and the callback checks which one answered.
    const only = config.allowedTenants.length === 1 ? config.allowedTenants[0]! : null;
    url = entraAdminConsentUrl({
      clientId: config.clientId,
      redirectUri: config.redirectUri,
      state,
      tenantId: only && isEntraTenantId(only) ? only : undefined,
    });
  } else {
    const config = googleDirectoryConfig();
    if (!config) return back(directoryPage("not_configured"));
    url = googleDirectoryConsentUrl(config, state);
  }

  const store = await cookies();
  store.set(DIRECTORY_COOKIE, packDirectoryState({ state, provider, orgId }), oauthCookieOptions());
  return NextResponse.redirect(url);
}

/**
 * The provider's redirect back: read and burn the state cookie, resolve the owner, then keep the grant (Google's
 * refresh token sealed, Microsoft's tenant recorded) and read what a sync would change.
 */
export async function finishConnect(request: Request, provider: DirectoryProvider): Promise<NextResponse> {
  const store = await cookies();
  // Burned before any branch can return: a state that survives its callback
  // can be replayed into a second one.
  const stored = unpackDirectoryState(store.get(DIRECTORY_COOKIE)?.value);
  store.delete(DIRECTORY_COOKIE);
  const params = new URL(request.url).searchParams;
  const input = { params, stored, owner: await currentOwner() };
  return back(
    provider === "google"
      ? await completeGoogleConnect({ ...input, configured: googleDirectoryConfig() !== null }, (orgId, code, actorIdentityId) =>
          connectGoogle(db, { orgId, code, actorIdentityId }),
        )
      : await completeEntraConnect({ ...input, config: entraDirectoryConfig() }, (orgId, tenantId, actorIdentityId) =>
          connectEntra(db, { orgId, tenantId, actorIdentityId }),
        ),
  );
}
