/** The direct Google and Microsoft doors of a product running alone. */
import { urlOn } from "../http/base-path.ts";
import type { ProvisionRefusal } from "./codefox-callback.ts";
import { entraAuthorizeRequest, evaluateEntraIdentity, exchangeEntraCode, packEntraState, unpackEntraState, type EntraConfig } from "./entra.ts";
import { verifyGoogleCallback } from "./google-callback.ts";
import { oauthCookieOptions, packOauthState, unpackOauthState } from "./oauth-state-cookie.ts";
import { newAuthorizationRequest, statesMatch, type GoogleOidcConfig } from "./oidc.ts";
import type { CookieJar } from "./product-auth.ts";
import { clearedReturnCookieOptions, returnCookieOptions, safeReturnPath } from "./return-path.ts";
import { evaluateSsoIdentity } from "./sso.ts";

export interface DirectDoorsOptions<User extends { id: string }> {
  /** Where the product is served (`BASE_URL`), a path included. */
  baseUrl: () => string;
  cookies: () => Promise<CookieJar>;
  /** The one-time state cookies. With `returnTo`, `?next=` (a same-origin path) is kept across the round trip in it. */
  cookieNames: { google: string; entra: string; returnTo?: string };
  /** Which doors are open now (`signInMethods`): both are dark while Admin signs people in. Read again at the callback. */
  doors: () => { google: boolean; entra: boolean };
  google: () => GoogleOidcConfig | null;
  entra: () => EntraConfig | null;
  allowedDomains: () => string[];
  /**
   * A Microsoft address from an unlisted directory must be on `allowedDomains`, as a Google one must. False where
   * `provision` itself refuses an address no organisation holds the domain of.
   */
  entraByDomain?: boolean;
  /** The local account behind a proven address, or the `/login?error=` word it is refused with. */
  provision: (identity: { email: string; name: string | null }) => Promise<User | ProvisionRefusal<string>>;
  /** The refusal word for an account that may not sign in (switched off), or null. Single sign-on is no way round the switch. */
  closed?: (user: User) => string | null;
  startSession: (user: User, req: Request) => Promise<void>;
  /** Tells Admin which local user the provider's account is, so a grant made before the account existed reaches it. Best-effort. */
  report?: (identity: { provider: "google" | "entra"; subject: string }, userId: string) => Promise<void>;
  /** Where a signed-in person goes when nothing asked for anywhere else. */
  landing: string;
  /** The address Google is asked at, when it is not Google's own (`relayAuthorizeUrl`). */
  googleUrl?: (url: string) => string;
}

export function createDirectDoors<User extends { id: string }>(o: DirectDoorsOptions<User>) {
  const secure = () => o.baseUrl().startsWith("https");
  // The configured origin, never req.url: behind nginx, Next rebuilds req.url from its own listen address.
  const see = (path: string) => Response.redirect(urlOn(o.baseUrl(), path).href, 303);
  const dark = () => see("/login?error=not_configured");

  async function leave(req: Request, cookie: string, state: string, url: string): Promise<Response> {
    const store = await o.cookies();
    store.set(cookie, state, oauthCookieOptions(secure()));
    if (o.cookieNames.returnTo) {
      const next = safeReturnPath(new URL(req.url).searchParams.get("next"));
      store.set(o.cookieNames.returnTo, next ?? "", next ? returnCookieOptions(secure()) : clearedReturnCookieOptions(secure()));
    }
    return Response.redirect(url, 303);
  }

  async function arrive(req: Request, provider: "google" | "entra", subject: string, identity: { email: string; name: string | null }): Promise<Response> {
    const user = await o.provision(identity);
    // Refuse what provisioning refused, rather than handing a refusal a session.
    if ("refuse" in user) return see(`/login?error=${user.refuse}`);
    const closed = o.closed?.(user) ?? null;
    if (closed) {
      console.warn(`[sso] refused a switched-off account (${provider})`);
      return see(`/login?error=${closed}`);
    }
    await o.startSession(user, req);
    await o.report?.({ provider, subject }, user.id);
    if (!o.cookieNames.returnTo) return see(o.landing);
    const store = await o.cookies();
    // Re-validated: it came back from a cookie the browser held.
    const requested = safeReturnPath(store.get(o.cookieNames.returnTo)?.value);
    store.set(o.cookieNames.returnTo, "", clearedReturnCookieOptions(secure()));
    return see(requested ?? o.landing);
  }

  /** The one-time cookie, read and then deleted before any branch can return early. */
  async function take(name: string): Promise<string | undefined> {
    const store = await o.cookies();
    const value = store.get(name)?.value;
    store.delete(name);
    return value;
  }

  // The starts are GETs and change nothing; what stops a forged sign-in is the state in the cookie. A dark door is
  // refused at both ends: a hidden button with a live route is still a way in, and the state cookie is JSON anyone
  // can write.
  return {
    async googleStart(req: Request): Promise<Response> {
      const config = o.google();
      if (!config || !o.doors().google) return dark();
      // Always the account chooser: somebody signed in to several accounts picks which one.
      const auth = newAuthorizationRequest(config, { prompt: "select_account" });
      return leave(req, o.cookieNames.google, packOauthState({ state: auth.state, nonce: auth.nonce }), o.googleUrl?.(auth.url) ?? auth.url);
    },

    async googleCallback(req: Request): Promise<Response> {
      const stored = unpackOauthState(await take(o.cookieNames.google));
      if (!o.doors().google) return dark();
      const verified = await verifyGoogleCallback({ params: new URL(req.url).searchParams, stored, config: o.google(), allowedDomains: o.allowedDomains });
      if (!verified.ok) return see(verified.redirect);
      return arrive(req, "google", verified.identity.subject, { email: verified.email, name: verified.name });
    },

    async microsoftStart(req: Request): Promise<Response> {
      const config = o.entra();
      if (!config || !o.doors().entra) return dark();
      const auth = entraAuthorizeRequest(config, { prompt: "select_account" });
      return leave(req, o.cookieNames.entra, packEntraState({ state: auth.state, verifier: auth.verifier, nonce: auth.nonce }), auth.url);
    },

    /**
     * State before code, the exchange, the account, then admission: a tenant on ENTRA_ALLOWED_TENANTS admits its
     * members, any other proven address goes by its domain. Microsoft's own words go to the log, never the page.
     */
    async microsoftCallback(req: Request): Promise<Response> {
      const params = new URL(req.url).searchParams;
      const stored = unpackEntraState(await take(o.cookieNames.entra));
      const config = o.entra();
      if (!config || !o.doors().entra) return dark();
      if (params.get("error")) return see(params.get("error") === "access_denied" ? "/login?error=cancelled" : "/login?error=failed");
      if (!stored || !statesMatch(stored.state, params.get("state"))) return see("/login?error=failed");
      const code = params.get("code");
      if (!code) return see("/login?error=failed");

      const exchanged = await exchangeEntraCode(config, code, { verifier: stored.verifier, nonce: stored.nonce });
      if (!exchanged.ok) {
        console.warn(`[entra-sso] exchange failed (${exchanged.failure}): ${exchanged.detail}`);
        return see("/login?error=failed");
      }
      const account = evaluateEntraIdentity(exchanged.claims, config.allowedTenants);
      if (!account.ok) {
        console.warn(`[entra-sso] refused (${account.reason}): ${account.detail}`);
        return see("/login?error=refused");
      }
      if (!account.tenantListed && o.entraByDomain !== false) {
        const byDomain = evaluateSsoIdentity({ email: account.email, emailVerified: true, name: account.name, hostedDomain: null }, o.allowedDomains());
        if (!byDomain.ok) {
          // Log the domain, not the address.
          console.warn(`[entra-sso] refused ${byDomain.reason} for @${account.email.split("@")[1] ?? "?"}`);
          return see("/login?error=refused");
        }
      }
      // Admin keys a Microsoft identity by its `oid`, as it keys a Google one by its `sub`.
      return arrive(req, "entra", account.subject, { email: account.email, name: account.name });
    },
  };
}

export type DirectDoors = ReturnType<typeof createDirectDoors>;

/** For `app/api/auth/[provider]/[step]/route.ts`. */
export async function directDoorRoute(doors: DirectDoors, req: Request, ctx: { params: Promise<{ provider: string; step: string }> }): Promise<Response> {
  const { provider, step } = await ctx.params;
  switch (`${provider}/${step}`) {
    case "google/start": return doors.googleStart(req);
    case "google/callback": return doors.googleCallback(req);
    case "microsoft/start": return doors.microsoftStart(req);
    case "microsoft/callback": return doors.microsoftCallback(req);
    default: return new Response("Not found", { status: 404 });
  }
}
