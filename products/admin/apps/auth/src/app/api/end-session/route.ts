import { NextResponse } from "next/server";
import { safeEqual } from "@/common/crypto";
import { db } from "@/db/client";
import { appUrl } from "@/lib/app-url";
import { currentBrowserSid, endSuiteInBrowser, getCurrentIdentity } from "@/lib/session";
import { ensureEstateClients, findClient } from "@/modules/oidc/clients";
import { identityForSid, isAllowedPostLogoutUri, signOutSid, withSignedOut } from "@/modules/oidc/logout";

/**
 * `/api/end-session`: a product's sign-out signs the whole suite out in this browser (OpenID Connect
 * RP-Initiated Logout 1.0, published as `end_session_endpoint`).
 *
 * A product deletes its own session, then sends the browser here with `client_id`, `post_logout_redirect_uri`
 * (its own sign-in page) and `logout_hint`, the `sid` its session carried. Here:
 *
 *  1. **The client and the return address first**, answered here and never by redirecting, so this is not an
 *     open redirect: the return must be on the origin of one of the client's registered redirect URIs.
 *  2. **The hint is this browser's suite id, or a suite id of the person signed in here:** everything this
 *     browser holds is signed out (Admin's session, every product, the hint's own products), at once. Admin's
 *     session may long have expired: the browser cookie outlives it, so yesterday's sign-ins are reached too.
 *     A stranger cannot write that link: the `sid` is a keyed digest only a signed-in product holds.
 *  3. **The hint is some other suite id Admin issued** (the browser's cookie was cleared, or the link is
 *     another person's): that `sid`'s products are signed out, which touches only whoever holds that `sid`.
 *     Nothing else in this browser is ended without asking.
 *  4. **A live Admin session the hint does not prove:** ask first, on `/signout`, whose button POSTs back here.
 *     A forged GET never ends someone's suite on its own.
 *
 * The return address comes back with `signed_out=all` when every product was reached, and `signed_out=1` when
 * Admin could end nothing, so the product never claims a sign-out that did not happen.
 */
export const dynamic = "force-dynamic";

type Checked = { ok: true; returnTo: string; hint: string } | { ok: false; response: NextResponse };

async function check(params: URLSearchParams | FormData): Promise<Checked> {
  const clientId = String(params.get("client_id") ?? "");
  const returnTo = String(params.get("post_logout_redirect_uri") ?? "");
  const hint = String(params.get("logout_hint") ?? "");
  await ensureEstateClients(db);
  const client = await findClient(db, clientId);
  if (!client) return { ok: false, response: NextResponse.json({ error: "unknown_client" }, { status: 400 }) };
  if (!isAllowedPostLogoutUri(returnTo, client.redirectUris)) {
    return { ok: false, response: NextResponse.json({ error: "redirect_uri_mismatch" }, { status: 400 }) };
  }
  return { ok: true, returnTo, hint };
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const checked = await check(params);
  if (!checked.ok) return checked.response;
  const { returnTo, hint } = checked;

  const browser = await currentBrowserSid();
  const identity = await getCurrentIdentity();
  const hintIdentity = hint ? await identityForSid(db, hint) : null;
  const thisBrowser = Boolean(browser && hint && safeEqual(hint, browser));
  const samePerson = Boolean(identity && hintIdentity && identity.identityId === hintIdentity);

  if (thisBrowser || samePerson) {
    await endSuiteInBrowser(hintIdentity ? hint : null);
    return NextResponse.redirect(withSignedOut(returnTo, "all"), 303);
  }
  // A suite id Admin issued, but not provably this browser's: end its products only.
  if (hintIdentity) await signOutSid(db, hint);
  if (identity) {
    const confirm = new URL(appUrl("/signout"));
    confirm.searchParams.set("client_id", String(params.get("client_id")));
    confirm.searchParams.set("post_logout_redirect_uri", returnTo);
    return NextResponse.redirect(confirm, 303);
  }
  return NextResponse.redirect(withSignedOut(returnTo, hintIdentity ? "all" : "1"), 303);
}

/** The confirm page's button. Same-origin only: a cross-site form must not end the suite either. */
export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (origin !== new URL(appUrl("/")).origin) return new NextResponse("Bad origin", { status: 403 });
  const form = await request.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  const checked = await check(form);
  if (!checked.ok) return checked.response;
  await endSuiteInBrowser();
  return NextResponse.redirect(withSignedOut(checked.returnTo, "all"), 303);
}
