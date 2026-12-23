import { createHash, randomBytes } from "node:crypto";
import { createAssertionClient, createLogoutTokenVerifier } from "../assertions/client.ts";
import type { AssertionClient, LogoutTokenResult } from "../assertions/types.ts";
import type { AppId } from "../contracts/events.ts";
import { oauthCookieOptions, unpackState } from "./oauth-state-cookie.ts";

/**
 * PKCE is the redirect's security: the verifier stays in the httpOnly cookie, and only its SHA-256 crosses the
 * browser.
 */

export interface CodefoxOauthState {
  state: string;
  verifier: string;
}

export function newPkce(): { state: string; verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
  return { state: randomBytes(32).toString("base64url"), verifier, challenge };
}

export function packCodefoxState(value: CodefoxOauthState): string {
  return JSON.stringify(value);
}

/** Refuses anything but two non-empty strings, so `{state:null}` can't match. */
export function unpackCodefoxState(raw: string | undefined): CodefoxOauthState | null {
  return unpackState(raw, ["state", "verifier"]);
}

/** Same `lax` cookie as direct Google: admin's return is a cross-site top-level GET. */
export function codefoxCookieOptions(secure: boolean) {
  return oauthCookieOptions(secure);
}

/** Cleared on every callback path — a readable state can be replayed. */
export function clearedCodefoxCookieOptions(secure: boolean) {
  return { ...codefoxCookieOptions(secure), maxAge: 0 };
}

/**
 * `code_challenge_method` is explicit: Admin refuses an absent method as a PKCE downgrade. `stepUp` asks for a
 * fresh sign-in; `auth_time` proves it happened, checked by `verifyCodefoxStepUp`.
 */
export function buildAuthorizeUrl(
  config: { issuer: string; clientId: string; redirectUri: string },
  params: { state: string; challenge: string; stepUp?: boolean },
): string {
  const u = new URL(`${config.issuer}/api/authorize`);
  u.searchParams.set("client_id", config.clientId);
  u.searchParams.set("redirect_uri", config.redirectUri);
  u.searchParams.set("state", params.state);
  u.searchParams.set("code_challenge", params.challenge);
  u.searchParams.set("code_challenge_method", "S256");
  if (params.stepUp) {
    u.searchParams.set("prompt", "login");
    u.searchParams.set("max_age", "0");
  }
  return u.toString();
}

/** The step-up's state cookie: the PKCE pair, plus when the step-up began (seconds), which `auth_time` must follow. */
export interface CodefoxStepUpState extends CodefoxOauthState {
  startedAt: number;
}

export function packCodefoxStepUpState(value: CodefoxStepUpState): string {
  return JSON.stringify({ state: value.state, verifier: value.verifier, startedAt: String(value.startedAt) });
}

export function unpackCodefoxStepUpState(raw: string | undefined): CodefoxStepUpState | null {
  const parsed = unpackState(raw, ["state", "verifier", "startedAt"]);
  if (!parsed || !/^\d{1,12}$/.test(parsed.startedAt)) return null;
  return { state: parsed.state, verifier: parsed.verifier, startedAt: Number(parsed.startedAt) };
}

/** Null while central sign-in is off. */
export interface CodefoxAuthConfig {
  issuer: string;
  clientId: string;
  redirectUri: string;
}

/**
 * The client id is the app id. `redirectUri` is built on the product's configured origin, never on a request
 * `Host`: whoever sets that header must not choose the URI Admin matches.
 * `operatorOrigin` is the origin the operator actually signs in from, where the state cookie was set and the
 * session must land.
 */
export function codefoxConfigFromEnv(
  appId: AppId,
  env: { CODEFOX_AUTH_ISSUER?: string; BASE_URL: string },
  options?: { operatorOrigin?: string },
): CodefoxAuthConfig | null {
  if (!env.CODEFOX_AUTH_ISSUER) return null;
  const origin = (options?.operatorOrigin ?? env.BASE_URL).replace(/\/+$/, "");
  return {
    issuer: env.CODEFOX_AUTH_ISSUER.replace(/\/+$/, ""),
    clientId: appId,
    redirectUri: `${origin}/api/auth/codefox/callback`,
  };
}

/**
 * Null while central sign-in is off, so callers fail closed. `linkSecret` is the app's feed secret; absent,
 * `redeem` still works and `reportLink` refuses as `link_not_configured`.
 */
export function createCodefoxAuthClient(
  appId: AppId,
  config: Pick<CodefoxAuthConfig, "issuer" | "clientId"> | null,
  linkSecret: string | undefined,
): AssertionClient | null {
  if (config === null) return null;
  return createAssertionClient({ issuer: config.issuer, appId, clientId: config.clientId, linkSecret });
}

/**
 * Where to send the browser after deleting the product's own session. `hint` is the session's `sid`: Admin ends
 * its session at once only when it matches, and asks first otherwise. `returnTo` must be on the origin of the
 * registered callback.
 */
export function codefoxEndSessionUrl(
  config: Pick<CodefoxAuthConfig, "issuer" | "clientId">,
  { returnTo, hint }: { returnTo: string; hint: string },
): string {
  const url = new URL(`${config.issuer}/api/end-session`);
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("post_logout_redirect_uri", returnTo);
  url.searchParams.set("logout_hint", hint);
  return url.toString();
}

/** Null while central sign-in is off. */
export function createCodefoxLogoutVerifier(
  config: Pick<CodefoxAuthConfig, "issuer" | "clientId"> | null,
): ((jws: string) => Promise<LogoutTokenResult>) | null {
  if (config === null) return null;
  return createLogoutTokenVerifier({ issuer: config.issuer, appId: config.clientId as AppId });
}

/**
 * Whether a sign-in page sends the person straight to Admin. Not after a refusal (`error`), nor after a sign-out
 * (`signed_out`: they would be signed straight back in), nor for the password door (`local`, the way in while
 * Admin is down).
 */
export function shouldAutoStartCodefox(configured: boolean, params: PageSearchParams): boolean {
  if (!configured) return false;
  return !params.error && !params.signed_out && !params.local;
}

/**
 * Any answer below 500 is an Admin that is there. Asked only by a sign-in page or a sign-out, never by a signed-in
 * request.
 */
export async function probeCodefoxAdmin(
  issuer: string,
  opts: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<boolean> {
  try {
    const res = await (opts.fetch ?? fetch)(`${issuer}/api/health`, {
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(opts.timeoutMs ?? 1_500),
    });
    return res.status < 500;
  } catch {
    return false;
  }
}

const adminProbes = new Map<string, { ok: boolean; at: number }>();

/**
 * `probeCodefoxAdmin`, remembered for five seconds per issuer. While Admin does not answer, the page draws itself
 * instead of sending the visitor there.
 */
export async function codefoxAdminAnswering(
  issuer: string,
  opts: { fetch?: typeof fetch; fresh?: boolean } = {},
): Promise<boolean> {
  const now = Date.now();
  const seen = adminProbes.get(issuer);
  if (!opts.fresh && seen && now - seen.at < 5_000) return seen.ok;
  const ok = await probeCodefoxAdmin(issuer, { fetch: opts.fetch });
  if (!ok) console.warn("[auth] Codefox Admin is not answering; the sign-in page draws itself");
  adminProbes.set(issuer, { ok, at: now });
  return ok;
}

/** Tests only: forget every remembered answer. */
export function resetCodefoxAdminProbes(): void {
  adminProbes.clear();
}

/** A page's `searchParams`, as Next hands them over. */
export type PageSearchParams = Record<string, string | string[] | undefined>;

/**
 * Keyed on `jti`, never the token string (base64url is malleable). In memory is enough: assertions live ≤120s +
 * 60s skew and each product is one container.
 */
const seenJtis = new Map<string, number>();
const JTI_TTL_MS = 180_000;

export function jtiAlreadySeen(jti: string, now: Date = new Date()): boolean {
  const at = now.getTime();
  for (const [key, expires] of seenJtis) {
    if (expires <= at) seenJtis.delete(key);
  }
  if (seenJtis.has(jti)) return true;
  seenJtis.set(jti, at + JTI_TTL_MS);
  return false;
}

export function resetSeenJtis(): void {
  seenJtis.clear();
}
