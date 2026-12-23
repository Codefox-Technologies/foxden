/**
 * The per-product auth kit: one product's session cookie, its password door,
 * its Codefox leg and its guards, built from ports.
 *
 * **Why this is here.** Cape, Corsac, Pampas and Library each carried the same
 * eleven files under `lib/auth/` and `app/api/auth/` (session, cookies,
 * the MCP consent return (retired with the products' own MCP OAuth), the Codefox cookie names, the page and API guards, and the
 * login, logout, Codefox start and Codefox callback routes), differing in the
 * product's name, its landing page and a handful of refusals nobody had chosen
 * on purpose. They drifted the way copies do: one looked an address up by the
 * exact string typed, so `Foo@x.com` could not sign in to an account an
 * invitation had stored as `foo@x.com`; one answered a wrong password with a
 * bare text 401 instead of the sign-in screen; one spelled the rate-limit
 * refusal differently; and only Arctic stopped a guesser who spread over IPs.
 *
 * **What stays in the product**, and arrives as an option: its tables (the
 * session store, the user table), its cookie prefix (renaming a cookie signs
 * everyone out, so the names are exactly what each product already set), its
 * landing page and origin, its own same-origin and client-IP rules (each is
 * coupled to that product's nginx), its rate limiter, who may use a password,
 * how the Codefox claims become a user (`provision`), and the Next functions
 * (`cookies`, `headers`, `redirect`), passed in so this package never imports
 * Next.
 *
 * **The decisions made once, here**:
 *
 * - The password door answers with the sign-in screen, never a text page:
 *   `/login?error=invalid` or `/login?error=too_many`, keeping the address
 *   typed and the return path (never the password).
 * - An address is compared case-insensitively, trimmed; should two accounts
 *   differ only by case, the exact spelling wins.
 * - A wrong password, an unknown address, an account `mayUsePassword` refuses
 *   (switched off, an agent) read the same: `invalid`. Every failure counts
 *   against {@link PasswordLockout}, and a locked door reads `too_many`.
 * - A signed-in person the access feed denies lands on `/login?error=refused`.
 * - The API guard answers `{ code: "unauthorized" }` / `{ code: "forbidden" }`.
 *
 * **One browser, one sign-in, one sign-out** (product owner, amendment S3 of Admin's assertion
 * contract). A Codefox session keeps the assertion's `sid`. Signing out deletes this session and sends the
 * browser to Admin's end-session address, which signs that browser out of every product; Admin tells this
 * product the same way when the sign-out starts elsewhere (`backchannelLogout`, which deletes the sessions
 * carrying the `sid`). A sign-in page asks `codefoxLoginState` whether to go straight to Admin, and draws the
 * password door with a notice while Admin is not answering.
 *
 * **A step-up through Codefox** (amendment S4). A product that guards a sensitive action with a fresh
 * confirmation lets a person with no password here (everyone who signs in through Admin) give it by signing in at
 * Admin again: `codefoxStepUp` sends them with `prompt=login&max_age=0`, the callback accepts the answer only
 * through `verifyCodefoxStepUp` (a fresh `auth_time`, the same person), and the product's `onStepUp` marks this
 * session. The person lands back on the page they were on, to try the action again.
 */

import { sql } from "drizzle-orm";
import type { AssertionClaims, AssertionClient } from "../assertions/types.ts";
import { completeCodefoxSignIn, verifyCodefoxStepUp, type ProvisionRefusal } from "./codefox-callback.ts";
import {
  buildAuthorizeUrl,
  clearedCodefoxCookieOptions,
  codefoxCookieOptions,
  codefoxEndSessionUrl,
  createCodefoxLogoutVerifier,
  shouldAutoStartCodefox,
  type PageSearchParams,
  newPkce,
  packCodefoxState,
  packCodefoxStepUpState,
  unpackCodefoxState,
  unpackCodefoxStepUpState,
  type CodefoxStepUpState,
} from "./codefox-client.ts";
import { sessionDigest } from "./db-session.ts";
import type { DbSessionStore } from "./db-session-store.ts";
import type { AccessDecision } from "./grants.ts";
import { logAccessDecision } from "./grants.ts";
import { oauthCookieOptions } from "./oauth-state-cookie.ts";
import { statesMatch } from "./oidc.ts";
import { verifyUserPassword } from "./password.ts";
import { PasswordLockout } from "./password-lockout.ts";
import {
  clearedReturnCookieOptions,
  loginPathWithReturn,
  REQUEST_PATH_HEADER,
  returnCookieOptions,
  safeReturnPath,
} from "./return-path.ts";
import { SESSION_COOKIE_HORIZON_MS, sessionCookieOptions } from "./session-cookie.ts";
import { sessionStateResponse } from "./session-state.ts";
import { urlOn } from "../http/base-path.ts";

/** The slice of Next's `cookies()` store this kit uses. */
export interface CookieJar {
  get(name: string): { value: string } | undefined;
  set(name: string, value: string, options?: Record<string, unknown>): unknown;
  delete(name: string): unknown;
}

export interface HeaderBag {
  get(name: string): string | null;
}

/** The refusals the password door sends back to `/login?error=`. */
export type PasswordRefusal = "invalid" | "too_many";

export interface PasswordUser {
  id: string;
  email: string;
  passwordHash: string | null;
}

export interface ProductAuthOptions<User extends PasswordUser> {
  /** `cape` → `cape_session`, `cape_codefox_oauth`, `cape_codefox_return`, `cape_oauth_pending`, `cape_oauth`. */
  cookiePrefix: string;
  /** The product's `BASE_URL`: whether cookies are `secure`, and where redirects land by default. */
  baseUrl: () => string;
  /** Where sign-in and sign-out redirects land when that is not `baseUrl` (Cape's console origin). */
  landingOrigin?: () => string;
  /** Where a signed-in person goes when nothing asked for anywhere else (`/documents`, `/forms`, `/console`, `/`). */
  defaultLanding: string;

  db: () => unknown;
  sessions: DbSessionStore<User>;
  /** The user table, for the password lookup: the Drizzle table and its `email` column. */
  users: { table: unknown; email: unknown };

  cookies: () => Promise<CookieJar>;
  headers: () => Promise<HeaderBag>;
  /** `next/navigation`'s `redirect`. */
  redirect: (url: string) => never;

  /** The product's login-CSRF rule (`same-origin.ts` with its own missing-Origin policy). */
  isSameOrigin: (req: Request) => boolean;
  /** The product's reading of the caller's address (`http/client-ip.ts` with the hop its nginx sets). */
  clientIp: (req: Request) => string | undefined;
  /** Per-IP sign-in limit, the product's own limiter. `true` lets the attempt through. */
  rateLimit: (ip: string) => boolean;
  /**
   * Gives a correct sign-in's attempt back to `rateLimit`, so the limit counts guesses and a small office behind one
   * address can all sign in on a Monday morning. Absent, every attempt counts, right or wrong.
   */
  rateLimitRefund?: (ip: string) => void;
  /** Whether this account may sign in with a password at all (not switched off, not an agent). */
  mayUsePassword: (user: User) => boolean;
  /** The process's lockout table; one is made per kit when absent. */
  lockout?: PasswordLockout;

  /** Who the current request acts as before any cookie is read (Cape's MCP key owner). */
  actingUser?: () => User | null;
  /** Runs before a session is minted at every door (Library's personal space). */
  beforeSession?: (user: User) => Promise<void>;
  /**
   * Where a refused address waits for the sign-in form when it must not ride
   * in the URL (Library: a few minutes in a `/login`-scoped cookie). Called
   * with the address typed on a password refusal and with `null` on success.
   * When set, the refusal URL carries no address; absent, the address rides
   * in `?email=` as it always has.
   */
  rememberTypedEmail?: (email: string | null) => Promise<void>;

  codefoxConfig: () => { issuer: string; clientId: string; redirectUri: string } | null;
  codefoxClient: () => AssertionClient | null;
  decideAccess: (userId: string) => Promise<AccessDecision>;
  /** How the kit asks whether Admin answers (tests); the global `fetch` when absent. */
  probeFetch?: typeof fetch;
  /** The product's Admin feed fold (`refreshNow`), run after an accepted Codefox link. */
  refreshAccess?: () => Promise<void>;
  /** The product's fold of Admin's people, run when a switched-off account is at the door (`completeCodefoxSignIn`). */
  syncPeople?: () => Promise<unknown>;
  needsSetup: () => Promise<boolean>;
  /**
   * Marks this browser's session as freshly re-authenticated, after a step-up through Codefox Admin was proven
   * (`verifyCodefoxStepUp`). `sessionId` is the row's id as the session store keys it (`sessionDigest` of the
   * cookie). Absent, the kit offers no step-up.
   */
  onStepUp?: (sessionId: string, user: User) => Promise<void>;
}

export function createProductAuth<User extends PasswordUser>(o: ProductAuthOptions<User>) {
  const names = {
    session: `${o.cookiePrefix}_session`,
    codefoxOauth: `${o.cookiePrefix}_codefox_oauth`,
    codefoxReturn: `${o.cookiePrefix}_codefox_return`,
    codefoxStepUp: `${o.cookiePrefix}_codefox_stepup`,
    googleOauth: `${o.cookiePrefix}_oauth`,
  } as const;
  const secure = () => o.baseUrl().startsWith("https");
  const landing = () => (o.landingOrigin ?? o.baseUrl)();
  // `urlOn`, not `new URL(path, …)`: a product served under a path (the playground's /sign) keeps it.
  const see = (path: string) => Response.redirect(urlOn(landing(), path).href, 303);
  const lockout = o.lockout ?? new PasswordLockout();
  // The dead cookies already said, by digest: a switched-off person's open tab asks a dozen times in a few seconds,
  // and one line says it. Bounded, so a stream of made-up cookies cannot grow it.
  const saidDead = new Set<string>();

  async function currentUser(): Promise<User | null> {
    const actor = o.actingUser?.();
    if (actor) return actor;
    const token = (await o.cookies()).get(names.session)?.value;
    if (!token) return null;
    const user = await o.sessions.getSessionUser(o.db(), token);
    // The one line that tells the two sign-out stories apart in the logs: a
    // browser that stopped sending the cookie is silent here, while a cookie
    // whose row is gone or expired says so. No token, no PII, just the fact.
    if (!user) {
      const digest = sessionDigest(token);
      if (!saidDead.has(digest)) {
        if (saidDead.size >= 1000) saidDead.clear();
        saidDead.add(digest);
        console.warn("[auth] session cookie present but not live");
      }
    }
    return user;
  }

  async function setSessionCookie(token: string): Promise<void> {
    const expires = new Date(Date.now() + SESSION_COOKIE_HORIZON_MS);
    (await o.cookies()).set(names.session, token, { ...sessionCookieOptions(secure()), expires });
  }

  async function clearSessionCookie(): Promise<void> {
    (await o.cookies()).set(names.session, "", { ...sessionCookieOptions(secure()), maxAge: 0 });
  }

  /**
   * Every door ends here: the product's pre-session hook, a session row, and its cookie. `codefoxSid` is the
   * suite session a Codefox sign-in belongs to; the password door has none.
   */
  async function startSession(user: User, req: Request, codefoxSid?: string | null, authTime?: number): Promise<void> {
    await o.beforeSession?.(user);
    const { token } = await o.sessions.createSession(o.db(), user.id, {
      ip: o.clientIp(req),
      userAgent: req.headers.get("user-agent") ?? undefined,
      codefoxSid: codefoxSid ?? null,
      authTime,
    });
    await setSessionCookie(token);
  }

  /** The requested page (re-validated), then the product's home. */
  async function afterSignIn(requested: unknown): Promise<Response> {
    return see(safeReturnPath(requested) ?? o.defaultLanding);
  }

  /** The password user for a typed address: trimmed, case-insensitive, the exact spelling first. */
  async function findPasswordUser(typed: string): Promise<User | undefined> {
    const email = typed.trim();
    if (!email) return undefined;
    const col = o.users.email as never;
    /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
    const db = o.db() as any;
    const [user] = await db
      .select()
      .from(o.users.table)
      .where(sql`lower(${col}) = ${email.toLowerCase()}`)
      .orderBy(sql`${col} = ${email} DESC`)
      .limit(1);
    return user as User | undefined;
  }

  /**
   * Back to the sign-in card with the refusal named and the address kept, so a
   * mistyped password costs the password and nothing else. The address rides
   * in the query because this is a plain form POST; the password never does.
   */
  async function refuse(error: PasswordRefusal, form: FormData | null): Promise<Response> {
    const url = urlOn(landing(), "/login");
    url.searchParams.set("error", error);
    const email = String(form?.get("email") ?? "").trim();
    if (o.rememberTypedEmail) {
      if (email) await o.rememberTypedEmail(email);
    } else if (email) url.searchParams.set("email", email);
    const next = safeReturnPath(form?.get("next"));
    if (next) url.searchParams.set("next", next);
    return Response.redirect(url.href, 303);
  }

  /** `POST /api/auth/login`: the password door, drawn on every instance (the break-glass way in). */
  async function login(req: Request): Promise<Response> {
    // A cross-origin form post is login-CSRF (a session the visitor did not ask for).
    if (!o.isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
    const ip = o.clientIp(req) ?? "unknown";
    const form = await req.formData().catch(() => null);
    // Caps online guessing per IP; each attempt also allocates argon2's memory, so it is a DoS guard too.
    if (!o.rateLimit(ip)) return refuse("too_many", form);
    const typed = String(form?.get("email") ?? "");
    const password = String(form?.get("password") ?? "");
    const now = Date.now();
    // The guess takes its place before argon2 runs, so guesses fired together count against the caps together.
    const attempt = await lockout.begin(typed, ip, now);
    if (attempt.locked) return refuse("too_many", form);
    try {
      const user = await findPasswordUser(typed);
      const ok = await verifyUserPassword(user?.passwordHash ?? null, password);
      if (!ok || !user) {
        if (typed.trim()) await attempt.fail();
        return refuse("invalid", form);
      }
      await attempt.succeed();
      // Refused in the SAME words as a wrong password: the page must not confirm
      // to a stranger that an address is real, or that it is switched off.
      if (!o.mayUsePassword(user)) return refuse("invalid", form);
      o.rateLimitRefund?.(ip);
      await o.rememberTypedEmail?.(null);
      await startSession(user, req);
      return afterSignIn(form?.get("next"));
    } finally {
      attempt.release();
    }
  }

  /**
   * `POST /api/auth/logout`. This session goes first, whatever happens next. A Codefox session then sends the
   * browser on to Admin, which signs it out of every product and returns it to `/login?signed_out=all`. Any
   * other session (a password one, one from before suite sign-out, one from an issuer that sends no `sid`), or
   * any while Admin is not answering, lands on `/login?signed_out=1`. Never on a bare `/login`: that page
   * starts a sign-in through Admin by itself, which would sign the person straight back in.
   */
  async function logout(req: Request): Promise<Response> {
    // A forced cross-origin logout is low-harm, but the same-origin rule is uniform across the cookie-setting routes.
    if (!o.isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
    const token = (await o.cookies()).get(names.session)?.value;
    const sid = token ? await o.sessions.sessionSid(o.db(), token).catch(() => null) : null;
    if (token) await o.sessions.destroySession(o.db(), token);
    await clearSessionCookie();
    const config = o.codefoxConfig();
    // Asked fresh: a sign-out is rare, and one sent to an Admin that went down a moment ago strands the person.
    if (sid && config && (await adminAnswering(config.issuer, { fresh: true }))) {
      const returnTo = urlOn(landing(), "/login");
      returnTo.searchParams.set("signed_out", "all");
      return Response.redirect(codefoxEndSessionUrl(config, { returnTo: returnTo.href, hint: sid }), 303);
    }
    // The configured origin, never req.url: behind nginx, Next rebuilds req.url from its own listen address.
    return see("/login?signed_out=1");
  }

  let probe: { ok: boolean; at: number } | null = null;

  /**
   * Whether Admin answers at all, asked only by the sign-in page and the sign-out (never by a signed-in request:
   * invariant 1). A short look at its health address, remembered for five seconds, so an outage is seen at once
   * and a busy sign-in page does not knock on Admin for every visitor; a sign-out asks `fresh`. Any answer below 500 is an Admin that is there; a timeout, a refused connection or a
   * gateway error is not.
   */
  async function adminAnswering(issuer: string, opts: { fresh?: boolean } = {}): Promise<boolean> {
    const now = Date.now();
    if (!opts.fresh && probe && now - probe.at < 5_000) return probe.ok;
    let ok = false;
    try {
      const res = await (o.probeFetch ?? fetch)(`${issuer}/api/health`, {
        cache: "no-store",
        redirect: "manual",
        signal: AbortSignal.timeout(1_500),
      });
      ok = res.status < 500;
    } catch {
      ok = false;
    }
    if (!ok) console.warn("[auth] Codefox Admin is not answering; the sign-in page draws the password door");
    probe = { ok, at: now };
    return ok;
  }

  let logoutVerifier: { issuer: string; verify: ReturnType<typeof createCodefoxLogoutVerifier> } | null = null;

  /**
   * `POST /api/auth/codefox/backchannel-logout`: Admin saying a browser signed out of the suite (OpenID
   * Connect Back-Channel Logout). Server to server, so no Origin rule and no cookie: the signed token is the
   * whole authority. It ends every session carrying the token's `sid` and answers 200; a token that does not
   * verify gets 400 and changes nothing. A replay is harmless: the Admin session it names is gone, so no new
   * session can carry that `sid` again.
   */
  async function backchannelLogout(req: Request): Promise<Response> {
    const noStore = { "cache-control": "no-store" };
    const config = o.codefoxConfig();
    if (!config) return Response.json({ error: "not_configured" }, { status: 404, headers: noStore });
    if (logoutVerifier?.issuer !== config.issuer) {
      logoutVerifier = { issuer: config.issuer, verify: createCodefoxLogoutVerifier(config) };
    }
    const form = await req.formData().catch(() => null);
    const token = form?.get("logout_token");
    if (typeof token !== "string" || !logoutVerifier.verify) {
      return Response.json({ error: "invalid_request" }, { status: 400, headers: noStore });
    }
    const checked = await logoutVerifier.verify(token);
    if (!checked.ok) {
      console.warn(`[auth] logout token refused: ${checked.code}`);
      return Response.json({ error: "invalid_request" }, { status: 400, headers: noStore });
    }
    const ended = await o.sessions.destroySessionsBySid(o.db(), checked.sid);
    console.info(`[auth] suite sign-out ended ${ended} session(s)`);
    return new Response(null, { status: 200, headers: noStore });
  }

  /**
   * `GET /api/auth/session`: is this browser still signed in here? The rail's `SessionWatch` asks when a tab
   * comes back into view (`sessionStateResponse`: 200, or 401 with `/login?signed_out=1`).
   */
  async function sessionState(): Promise<Response> {
    return sessionStateResponse(Boolean(await currentUser()));
  }

  /**
   * What the sign-in page does (suite sign-in). `start`: where to send a person instead of
   * drawing the page, Codefox's start with the page's `next` kept, while Codefox is on, Admin answers, and the
   * page was not reached for a refusal, a sign-out just done, or the password door (`/login?local=1`).
   * `adminDown`: Codefox is on but Admin is not answering, so the page draws itself, password door included,
   * and says so. The page calls it after its own "already signed in" and "first boot" checks.
   */
  async function codefoxLoginState(params: PageSearchParams): Promise<{ start: string | null; adminDown: boolean }> {
    const config = o.codefoxConfig();
    if (!shouldAutoStartCodefox(config !== null, params)) return { start: null, adminDown: false };
    if (!(await adminAnswering(config!.issuer))) return { start: null, adminDown: true };
    const raw = params.next;
    const next = safeReturnPath(Array.isArray(raw) ? raw[0] : raw);
    return { start: next ? `/api/auth/codefox/start?next=${encodeURIComponent(next)}` : "/api/auth/codefox/start", adminDown: false };
  }

  /**
   * `GET /api/auth/codefox/start`: a fresh PKCE pair, the verifier in an
   * httpOnly cookie this origin reads back at the callback, and `?next=` kept
   * (same-origin paths only) in a cookie of its own; any other value, and no
   * value, clears that cookie, so an abandoned attempt's destination cannot
   * surface in a later sign-in. A GET because it is reached from a link; the
   * CSRF protection is the `state`, compared on return.
   */
  async function codefoxStart(req: Request): Promise<Response> {
    const config = o.codefoxConfig();
    // Fail closed and legibly rather than building an authorize URL with an undefined issuer.
    if (!config) return see("/login?error=not_configured");
    const { state, verifier, challenge } = newPkce();
    const store = await o.cookies();
    store.set(names.codefoxOauth, packCodefoxState({ state, verifier }), codefoxCookieOptions(secure()));
    const next = safeReturnPath(new URL(req.url).searchParams.get("next"));
    if (next) store.set(names.codefoxReturn, next, returnCookieOptions(secure()));
    else store.set(names.codefoxReturn, "", clearedReturnCookieOptions(secure()));
    return Response.redirect(buildAuthorizeUrl(config, { state, challenge }), 303);
  }

  /**
   * `POST /api/auth/codefox/step-up`: confirm who you are through Codefox Admin (amendment S4). A form POST from
   * this product's own page (the same-origin rule, so another site cannot start one in a signed-in browser), by
   * a signed-in person, while Codefox is on and the product marks step-ups. A fresh PKCE pair and the moment it
   * began go in a cookie of their own, `next` (the page, re-validated) in the return cookie, and the browser
   * goes to Admin asking for a fresh sign-in. The callback tells the two legs apart by which cookie's `state`
   * the answer carries.
   */
  async function codefoxStepUp(req: Request): Promise<Response> {
    if (!o.isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
    const form = await req.formData().catch(() => null);
    const next = safeReturnPath(form?.get("next")) ?? o.defaultLanding;
    const config = o.codefoxConfig();
    if (!config || !o.onStepUp) return see(next);
    if (!(await currentUser())) return see(loginPathWithReturn(next));
    const { state, verifier, challenge } = newPkce();
    const store = await o.cookies();
    const startedAt = Math.floor(Date.now() / 1000);
    store.set(names.codefoxStepUp, packCodefoxStepUpState({ state, verifier, startedAt }), codefoxCookieOptions(secure()));
    store.set(names.codefoxReturn, next, returnCookieOptions(secure()));
    return Response.redirect(buildAuthorizeUrl(config, { state, challenge, stepUp: true }), 303);
  }

  /**
   * The step-up's return. Only `verifyCodefoxStepUp` accepting the answer marks the session, and only the
   * session this browser holds now; a refusal changes nothing and lands on the page with `?reauth=failed`, so
   * the action asks again. A browser whose session ended meanwhile goes to sign in.
   */
  async function codefoxStepUpCallback(req: Request, stored: CodefoxStepUpState): Promise<Response> {
    const store = await o.cookies();
    const back = safeReturnPath(store.get(names.codefoxReturn)?.value ?? null) ?? o.defaultLanding;
    store.set(names.codefoxReturn, "", clearedReturnCookieOptions(secure()));
    const token = store.get(names.session)?.value;
    const user = token ? await currentUser() : null;
    if (!token || !user || !o.onStepUp) return see(loginPathWithReturn(back));
    const result = await verifyCodefoxStepUp({ params: new URL(req.url).searchParams, stored, client: o.codefoxClient(), user });
    if (!result.ok) {
      console.warn(`[auth] step-up through Codefox refused: ${result.reason}`);
      const url = urlOn(landing(), back);
      url.searchParams.set("reauth", "failed");
      return Response.redirect(url.href, 303);
    }
    await o.onStepUp(sessionDigest(token), user);
    return see(back);
  }

  /**
   * `GET /api/auth/codefox/callback`. The leg (state, redeem, replay, refusing
   * a switched-off account, the link report) is `completeCodefoxSignIn`; what
   * the product adds is `provision`, which claims become which of its users.
   * An answer to a step-up (its `state` is the step-up cookie's) goes to
   * {@link codefoxStepUpCallback} instead, and never signs anybody in.
   */
  async function codefoxCallback<R extends string = never>(
    req: Request,
    provision: (claims: AssertionClaims) => Promise<User | null | ProvisionRefusal<R>>,
  ): Promise<Response> {
    const store = await o.cookies();
    // Read the one-time cookies, then clear them, before any branch can return.
    const stored = unpackCodefoxState(store.get(names.codefoxOauth)?.value);
    store.set(names.codefoxOauth, "", clearedCodefoxCookieOptions(secure()));
    const stepUp = unpackCodefoxStepUpState(store.get(names.codefoxStepUp)?.value);
    if (stepUp) store.set(names.codefoxStepUp, "", clearedCodefoxCookieOptions(secure()));
    if (stepUp && statesMatch(stepUp.state, new URL(req.url).searchParams.get("state"))) {
      return codefoxStepUpCallback(req, stepUp);
    }
    const signedIn = await completeCodefoxSignIn<User, R>({
      params: new URL(req.url).searchParams,
      stored,
      client: o.codefoxClient(),
      provision,
      // Fold the grant Admin re-emits at link time, or `enforce` refuses a first sign-in until the next poll.
      refreshAccess: o.refreshAccess,
      syncPeople: o.syncPeople,
    });
    if (!signedIn.ok) return see(signedIn.redirect);
    await startSession(signedIn.user, req, signedIn.claims.sid, signedIn.claims.auth_time);
    // Re-validated by `afterSignIn`: it came back from a cookie the browser held.
    const requested = store.get(names.codefoxReturn)?.value ?? null;
    store.set(names.codefoxReturn, "", clearedReturnCookieOptions(secure()));
    return afterSignIn(requested);
  }

  /**
   * The signed-in user for a page, or a redirect: `/setup` before first boot,
   * else `/login?next=` (the path passed, or the one `proxy.ts` recorded).
   * Codefox Admin's answer is layered on top of the local session, never in
   * place of it (`grants.ts`: `enforce` denies, `shadow` logs); a denied user
   * lands on the sign-in screen saying why, because bare it reads as a sign-in
   * that silently did nothing.
   */
  async function pageUser(nextPath?: string): Promise<User> {
    const user = await currentUser();
    if (!user) {
      if (await o.needsSetup()) o.redirect("/setup");
      o.redirect(loginPathWithReturn(nextPath ?? (await o.headers()).get(REQUEST_PATH_HEADER)));
    }
    if (!logAccessDecision(user.id, await o.decideAccess(user.id))) o.redirect("/login?error=refused");
    return user;
  }

  /**
   * The signed-in user for an API route, or a Response the route returns as
   * is. The same access decision as the page guard: a guard that stops at the
   * pages leaves every route the pages call wide open.
   */
  async function apiUser(): Promise<User | Response> {
    const user = await currentUser();
    if (!user) return Response.json({ code: "unauthorized" }, { status: 401 });
    if (!(await o.decideAccess(user.id)).allow) return Response.json({ code: "forbidden" }, { status: 403 });
    return user;
  }

  return {
    cookieNames: names,
    codefoxCookieOptions: () => codefoxCookieOptions(secure()),
    clearedCodefoxCookieOptions: () => clearedCodefoxCookieOptions(secure()),
    /** The direct-Google state cookie's options, where a product has that door. */
    oauthCookieOptions: () => oauthCookieOptions(secure()),
    currentUser,
    setSessionCookie,
    clearSessionCookie,
    startSession,
    afterSignIn,
    findPasswordUser,
    login,
    logout,
    backchannelLogout,
    sessionState,
    codefoxLoginState,
    codefoxStart,
    codefoxStepUp,
    codefoxCallback,
    pageUser,
    apiUser,
  };
}
