import { ASSERTION_CLOCK_SKEW_SECONDS, type AssertionClaims, type AssertionClient } from "../assertions/types.ts";
import { jtiAlreadySeen, type CodefoxOauthState, type CodefoxStepUpState } from "./codefox-client.ts";
import { statesMatch } from "./oidc.ts";

/**
 * A product maps its own words onto these; it never invents another. `not_configured`: no issuer here; `refused`:
 * Admin holds no live grant; `failed`: state, code, redeem or replay; `account_disabled`: the local account is
 * switched off. `provision` may add its own (`ProvisionRefusal`).
 */
export type CodefoxRefusal = "not_configured" | "refused" | "failed" | "account_disabled";

/**
 * Refuses for a reason of the product's own rather than as a switched-off account (`null`). Nothing is linked for
 * a refused person.
 */
export interface ProvisionRefusal<R extends string> {
  refuse: R;
}

function isProvisionRefusal<R extends string>(value: unknown): value is ProvisionRefusal<R> {
  return typeof value === "object" && value !== null && typeof (value as { refuse?: unknown }).refuse === "string";
}

export type CodefoxCallbackResult =
  | { ok: true; client: AssertionClient; claims: AssertionClaims }
  | { ok: false; reason: CodefoxRefusal; redirect: string };

function refuse<R extends string>(reason: R, loginPath: string) {
  return { ok: false as const, reason, redirect: `${loginPath}?error=${reason}` };
}

/**
 * State before code, redeem (which verifies the assertion), then `jti` replay. Admission is the grant Admin
 * checked at issuance, so there is no domain allowlist here.
 */
export async function verifyCodefoxCallback(input: {
  params: URLSearchParams;
  stored: CodefoxOauthState | null;
  client: AssertionClient | null;
  /** Where a refusal lands; `?error=<reason>` is appended. Defaults to `/login`. */
  loginPath?: string;
}): Promise<CodefoxCallbackResult> {
  const { params, stored, client } = input;
  const loginPath = input.loginPath ?? "/login";
  if (!client) return refuse("not_configured", loginPath);

  // `no_grant` is a refusal, not a transient failure; the code is logged, not shown.
  const authorizeError = params.get("error");
  if (authorizeError) {
    console.warn(`[codefox-sso] authorize refused: ${authorizeError}`);
    return refuse(authorizeError === "no_grant" ? "refused" : "failed", loginPath);
  }

  if (!stored || !statesMatch(stored.state, params.get("state"))) return refuse("failed", loginPath);
  const code = params.get("code");
  if (!code) return refuse("failed", loginPath);

  let redeemed: Awaited<ReturnType<AssertionClient["redeem"]>>;
  try {
    redeemed = await client.redeem(code, stored.verifier);
  } catch (err) {
    console.warn(`[codefox-sso] redeem threw: ${err instanceof Error ? err.message : String(err)}`);
    return refuse("failed", loginPath);
  }
  if (!redeemed.ok) {
    console.warn(`[codefox-sso] redeem failed: ${redeemed.code}`);
    // A grant revoked between authorize and redeem is still a refusal, not a glitch.
    return refuse(redeemed.code === "no_grant" ? "refused" : "failed", loginPath);
  }

  // The issuer burns the code; this stops a re-presented assertion.
  if (jtiAlreadySeen(redeemed.claims.jti)) return refuse("failed", loginPath);

  return { ok: true, client, claims: redeemed.claims };
}

export type CodefoxSignInResult<U, R extends string = never> =
  | { ok: true; user: U; claims: AssertionClaims }
  | { ok: false; reason: CodefoxRefusal | R; redirect: string };

/**
 * The whole relying-party leg, minus `provision` and minting the session (the caller, afterwards).
 * - `provision` returns the local user, or `null` when the account is switched off: SSO must never be a way around
 * the switch. Match on `app_user_id` first, then email.
 * - The link report is best-effort: an Admin that is down must not fail a sign-in.
 * - `refreshAccess` is the access runtime's `refreshNow`. Without it a granted person's first sign-in is refused
 * `no_grant` for up to a poll interval. It must not throw.
 * - `syncPeople` is the fold of Admin's people. It runs only when the account is switched off, for somebody Admin
 * has let back in; only a grant given after the switch-off switches anybody on.
 */
export async function completeCodefoxSignIn<U extends { id: string }, R extends string = never>(input: {
  params: URLSearchParams;
  stored: CodefoxOauthState | null;
  client: AssertionClient | null;
  provision: (claims: AssertionClaims) => Promise<U | null | ProvisionRefusal<R>>;
  refreshAccess?: () => Promise<void>;
  syncPeople?: () => Promise<unknown>;
  loginPath?: string;
}): Promise<CodefoxSignInResult<U, R>> {
  const loginPath = input.loginPath ?? "/login";
  const verified = await verifyCodefoxCallback(input);
  if (!verified.ok) return verified;
  const { client, claims } = verified;

  let provisioned: U | null | ProvisionRefusal<R>;
  try {
    provisioned = await input.provision(claims);
    if (provisioned === null && input.syncPeople) {
      await input.syncPeople();
      provisioned = await input.provision(claims);
    }
  } catch (err) {
    console.error("[codefox-sso] provisioning failed:", err);
    return refuse("failed", loginPath);
  }
  if (isProvisionRefusal<R>(provisioned)) {
    console.warn(`[codefox-sso] refused by the product: ${provisioned.refuse}`);
    return refuse(provisioned.refuse, loginPath);
  }
  const user = provisioned;
  if (!user) {
    console.warn("[codefox-sso] refused disabled account");
    return refuse("account_disabled", loginPath);
  }

  let linked = false;
  try {
    const link = await client.reportLink({ identityId: claims.sub, externalUserId: user.id });
    linked = link.ok;
    if (!link.ok) console.warn(`[codefox-sso] link report failed: ${link.code}`);
  } catch (err) {
    console.warn(`[codefox-sso] link report threw: ${err instanceof Error ? err.message : String(err)}`);
  }
  // Before the caller mints a session and redirects: its first decision must see the grant admin just re-emitted.
  if (linked) await input.refreshAccess?.();

  return { ok: true, user, claims };
}

/** How long a step-up may take, from the person's click to the callback, the provider's own prompt included. */
export const STEP_UP_MAX_SECONDS = 600;

/** The callback's own reasons, `stale` (no proof of a sign-in made after the step-up began) or `wrong_person`. */
export type CodefoxStepUpRefusal = CodefoxRefusal | "stale" | "wrong_person";

export type CodefoxStepUpResult =
  | { ok: true; claims: AssertionClaims }
  | { ok: false; reason: CodefoxStepUpRefusal };

/**
 * A signed-in person confirms who they are by signing in at Admin again. After {@link verifyCodefoxCallback}'s
 * checks:
 * - `auth_time` must be present and no earlier than `stored.startedAt` (less the clock skew), so an Admin session
 * already open never passes.
 * - The step-up began at most {@link STEP_UP_MAX_SECONDS} ago, by this server's clock.
 * - `app_user_id` is the signed-in user's id or, while unlinked, the address is theirs.
 * The caller marks its session re-authenticated only on `ok`, never from anything the browser sent.
 */
export async function verifyCodefoxStepUp(input: {
  params: URLSearchParams;
  stored: CodefoxStepUpState | null;
  client: AssertionClient | null;
  user: { id: string; email: string };
  now?: Date;
}): Promise<CodefoxStepUpResult> {
  const verified = await verifyCodefoxCallback(input);
  if (!verified.ok) return { ok: false, reason: verified.reason };
  const { claims } = verified;
  const stored = input.stored!; // verifyCodefoxCallback refuses a callback with no stored state
  const now = Math.floor((input.now ?? new Date()).getTime() / 1000);

  if (now - stored.startedAt > STEP_UP_MAX_SECONDS || stored.startedAt > now + ASSERTION_CLOCK_SKEW_SECONDS) {
    return { ok: false, reason: "stale" };
  }
  const authTime = claims.auth_time;
  if (
    typeof authTime !== "number" ||
    authTime < stored.startedAt - ASSERTION_CLOCK_SKEW_SECONDS ||
    authTime > now + ASSERTION_CLOCK_SKEW_SECONDS
  ) {
    console.warn("[codefox-sso] step-up refused: no fresh sign-in in the assertion");
    return { ok: false, reason: "stale" };
  }
  const samePerson = claims.app_user_id
    ? claims.app_user_id === input.user.id
    : claims.email.trim().toLowerCase() === input.user.email.trim().toLowerCase();
  if (!samePerson) {
    console.warn("[codefox-sso] step-up refused: a different person signed in at Admin");
    return { ok: false, reason: "wrong_person" };
  }
  return { ok: true, claims };
}
