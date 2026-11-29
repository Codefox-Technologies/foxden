import { createHash, randomBytes } from "node:crypto";
import { decodeIdTokenClaims } from "./oidc.ts";

/**
 * Microsoft Entra ID sign-in — the suite's second identity provider, beside
 * Google. Fennec signs people in with it, and Admin's console carries the same
 * app registration (`entraOAuthShape` in `../env/index.ts`).
 *
 * **Why this is not `oidc.ts`.** That module is the same authorization-code
 * dance, and everything provider-neutral in it is imported here rather than
 * copied (`decodeIdTokenClaims`, and `statesMatch` at each caller's callback).
 * What it is not is parameterised: its endpoints, its `iss` allowlist and its
 * `provider: "google"` literal are Google's. Entra's tenant-scoped issuer and
 * its `xms_edov` rule do not fit that shape, so the two stay separate modules.
 *
 * **Why `organizations` and never `common`.** The tenant segment of the
 * authority decides which account types Microsoft will even issue a token for.
 * `common` admits personal Microsoft accounts — an outlook.com address with no
 * directory behind it — and those carry the fixed "personal accounts" tenant
 * id, which no allowlist would name. `organizations` restricts the flow to
 * work and school accounts before a token is ever minted, so the tenant check
 * below is a second line rather than the only one.
 *
 * **What "verified" means here, and why `xms_edov` is required.** Google says
 * `email_verified`; Entra does not emit that claim at all. What it emits
 * instead is `xms_edov` — "email domain owner verified" — and requiring it is
 * not belt-and-braces, it is the whole control.
 *
 * The reason is that every product keys an account on its email address
 * (Fennec's `users.email`), and the `email` claim is a mutable directory
 * attribute. A tenant on the allowlist could set one of its members' `mail` to
 * an address belonging to somebody else — a colleague's `@codefox.ai`, say —
 * and that member would sign in AS the existing row, inheriting its role. That
 * is the nOAuth pattern, and it is exactly what `xms_edov: true` refuses:
 * Microsoft only asserts it when the address's domain is one the tenant has
 * proved it owns.
 *
 * So an absent `xms_edov` is a refusal, not a pass. The claim is opt-in per app
 * registration, which means an instance that has not configured it cannot sign
 * anyone in — the correct direction to fail, and the product's `.env.example`
 * gives the two steps. {@link evaluateEntraIdentity} additionally refuses a
 * B2B guest, who carries our `tid` while belonging to another directory.
 *
 * **Who may sign in: the same terms as Google.** A tenant on
 * `ENTRA_ALLOWED_TENANTS` admits its members outright, as a Google Workspace
 * domain on `ALLOWED_EMAIL_DOMAINS` does. With no list (or a tenant not on it),
 * a verified account is held to the product's own rule for a verified Google
 * address: its sign-in domains, an invitation, or an account it already knows.
 * The decision says which (`tenantListed`), and the caller applies its rule.
 */

/** Microsoft's v2.0 endpoints. Constants, not discovery — one fewer network
 *  hop on a login path, and the same reasoning the shared Google module gives. */
const AUTHORITY = "https://login.microsoftonline.com";
/** Work and school accounts only. See the note above on `common`. */
const TENANT_SEGMENT = "organizations";

/**
 * The authority segment to use for a given allowlist.
 *
 * With exactly one allowed tenant — the ordinary case, and Acme's — the
 * tenant id goes in the path, so Microsoft refuses an outsider at its own sign-in
 * page instead of letting them consent and be bounced by us afterwards. With
 * several we have to let the flow span them and rely on the `tid` check, which
 * runs on every path either way.
 */
function segment(allowedTenants: string[]): string {
  return allowedTenants.length === 1 ? allowedTenants[0]! : TENANT_SEGMENT;
}

const authorizeEndpoint = (allowedTenants: string[]) =>
  `${AUTHORITY}/${segment(allowedTenants)}/oauth2/v2.0/authorize`;
const tokenEndpoint = (allowedTenants: string[]) =>
  `${AUTHORITY}/${segment(allowedTenants)}/oauth2/v2.0/token`;

/** Sign-in scopes, and only sign-in scopes. No Graph: mail and calendar
 *  through Microsoft Graph are a separate piece with their own consent, and
 *  asking for a mailbox to log somebody in makes a declined mailbox read as a
 *  failed login. */
export const ENTRA_SIGNIN_SCOPES = ["openid", "email", "profile"] as const;

export interface EntraConfig {
  clientId: string;
  clientSecret: string;
  /** Must match a redirect URI on the app registration, byte for byte. */
  redirectUri: string;
  /** Directory (tenant) ids whose members join outright. May be empty: then
   *  no directory is admitted wholesale and the product's sign-in rule for a
   *  verified address decides (see the note at the top of the file). */
  allowedTenants: string[];
}

/**
 * The three single-use values carried across the redirect in one httpOnly
 * cookie. `state` defeats CSRF, `nonce` defeats ID-token replay, `verifier` is
 * the PKCE secret. PKCE is not required of a confidential client but Microsoft
 * recommends it and the pair costs one hash, so it is here.
 */
export interface EntraOauthState {
  state: string;
  verifier: string;
  nonce: string;
}

export interface EntraAuthorizeRequest extends EntraOauthState {
  url: string;
}

/** Build the URL to send the user to, with fresh single-use secrets. */
/** `prompt: "select_account"` asks Microsoft for the account picker, as Google's "use a different account" does;
 *  `"login"` asks for the credential again (a step-up). */
export function entraAuthorizeRequest(
  config: EntraConfig,
  options: { extraScopes?: readonly string[]; prompt?: "select_account" | "login" } = {},
): EntraAuthorizeRequest {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
  const state = randomBytes(32).toString("base64url");
  const nonce = randomBytes(32).toString("base64url");

  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    response_mode: "query",
    scope: entraScope(options.extraScopes),
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
    ...(options.prompt ? { prompt: options.prompt } : {}),
  });
  return { url: `${authorizeEndpoint(config.allowedTenants)}?${params}`, state, verifier, nonce };
}

/**
 * The sign-in scopes, plus a feature's own when a caller asks for one in a consent of its own (Admin's profile
 * photo import asks for `User.Read`). Sign-in itself never passes any: it stays `openid email profile`.
 */
function entraScope(extra: readonly string[] = []): string {
  const out: string[] = [...ENTRA_SIGNIN_SCOPES];
  for (const scope of extra) if (!out.includes(scope)) out.push(scope);
  return out.join(" ");
}

export function packEntraState(value: EntraOauthState): string {
  return JSON.stringify(value);
}

/** Parse the cookie back, refusing anything that is not three non-empty
 *  strings — a `{state:null}` must not become a state of `null` that a
 *  comparison would happily accept. */
export function unpackEntraState(raw: string | undefined): EntraOauthState | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const { state, verifier, nonce } = parsed as Record<string, unknown>;
    if (typeof state !== "string" || !state) return null;
    if (typeof verifier !== "string" || !verifier) return null;
    if (typeof nonce !== "string" || !nonce) return null;
    return { state, verifier, nonce };
  } catch {
    return null;
  }
}

/** The subset of an Entra v2.0 ID token this module reads. Everything is
 *  `unknown` at the parse boundary and narrowed by the checks — an absent
 *  claim must fail a check, never satisfy one by being `undefined`. */
export interface EntraClaims {
  iss?: unknown;
  aud?: unknown;
  sub?: unknown;
  exp?: unknown;
  nonce?: unknown;
  /** Directory (tenant) id. The identity that matters here. */
  tid?: unknown;
  /** Immutable object id within the tenant. Stable where `sub` is per-app. */
  oid?: unknown;
  email?: unknown;
  preferred_username?: unknown;
  name?: unknown;
  /** 0 = member of the tenant, 1 = guest. Optional. */
  acct?: unknown;
  /** The identity provider, when it is not the tenant itself. Present for
   *  federated and guest accounts. */
  idp?: unknown;
  /** "Email domain owner verified" — Microsoft's own signal that the mail
   *  domain on this account is one the tenant proved it owns. Optional. */
  xms_edov?: unknown;
}

/**
 * Why an Entra identity was refused. Kept coarse for the same reason the
 * Google rejections are: the login page shows one message either way, so a
 * stranger probing the endpoint learns nothing about which tenants exist. The
 * `detail` is for our logs.
 */
export type EntraRejection = "unverified_email" | "tenant_not_allowed";

export type EntraDecision =
  | {
      ok: true;
      email: string;
      name: string | null;
      tenantId: string;
      subject: string;
      /** True when `tenantId` is on the allowlist: its members join outright. False with an empty list. */
      tenantListed: boolean;
    }
  | { ok: false; reason: EntraRejection; detail: string };

/** The address to provision on. `email` when the tenant publishes one,
 *  otherwise the UPN, which for a work account is an address. Anything without
 *  an `@` is not an address and is refused rather than guessed at. */
function addressFromClaims(claims: EntraClaims): string | null {
  for (const raw of [claims.email, claims.preferred_username]) {
    if (typeof raw !== "string") continue;
    const value = raw.trim().toLowerCase();
    if (value.includes("@") && !value.startsWith("@") && !value.endsWith("@")) return value;
  }
  return null;
}

/**
 * Decide whether an Entra identity may sign in.
 *
 * Four independent checks, all required:
 *
 *  1. `tid` names a tenant on the allowlist, when there is one. With an empty
 *     list any work or school tenant passes this step, `tenantListed` is
 *     false, and the caller's own admission rule decides (the same one a
 *     verified Google address meets).
 *  2. `iss` is *that tenant's* issuer. Entra's issuer is tenant-scoped
 *     (`.../{tid}/v2.0`), so a token whose `iss` and `tid` disagree is not a
 *     token Microsoft minted for that directory.
 *  3. Not a guest. A B2B guest carries our `tid` while belonging to somebody
 *     else's directory, and auto-provisioning an outsider as a member is the
 *     failure this whole rule exists to prevent. `acct` says so directly when
 *     present; an `idp` that differs from the issuer says so indirectly.
 *  4. `xms_edov` is true. This is the address check: Microsoft asserts it only
 *     when the mail domain is one the tenant proved it owns, so it is what
 *     stops a member of an allowed tenant signing in as somebody else's
 *     address. Absent is a refusal — the claim is opt-in, and a control that
 *     is off wherever nobody configured it is not a control.
 */
export function evaluateEntraIdentity(
  claims: EntraClaims | null,
  allowedTenants: string[],
): EntraDecision {
  if (!claims) return { ok: false, reason: "unverified_email", detail: "no claims" };

  const tid = typeof claims.tid === "string" ? claims.tid.trim().toLowerCase() : "";
  if (!tid) return { ok: false, reason: "tenant_not_allowed", detail: "token carried no tid" };

  const allowed = allowedTenants.map((t) => t.trim().toLowerCase()).filter(Boolean);
  const tenantListed = allowed.includes(tid);
  if (allowed.length > 0 && !tenantListed) {
    return { ok: false, reason: "tenant_not_allowed", detail: `tenant ${tid} is not allowed` };
  }

  const iss = typeof claims.iss === "string" ? claims.iss.trim() : "";
  if (iss !== `${AUTHORITY}/${tid}/v2.0`) {
    return { ok: false, reason: "tenant_not_allowed", detail: `iss ${iss || "(absent)"} is not tenant ${tid}` };
  }

  if (claims.acct === 1) {
    return { ok: false, reason: "tenant_not_allowed", detail: "guest account (acct=1)" };
  }
  if (typeof claims.idp === "string" && claims.idp.trim() && claims.idp.trim() !== iss) {
    return { ok: false, reason: "tenant_not_allowed", detail: "federated or guest account (idp differs from iss)" };
  }

  // The address check, and the one that closes nOAuth. Absent is a refusal, not
  // a pass: the claim is opt-in per app registration, so treating "not
  // configured" as "fine" would mean the control is off on precisely the
  // instances that never set it up. See the note at the top of the file.
  if (claims.xms_edov !== true) {
    return {
      ok: false,
      reason: "unverified_email",
      detail:
        claims.xms_edov === undefined
          ? "no xms_edov claim — add the optional claim to the app registration"
          : "xms_edov is not true",
    };
  }

  const email = addressFromClaims(claims);
  if (!email) {
    return { ok: false, reason: "unverified_email", detail: "token carried no usable address" };
  }

  const subject =
    (typeof claims.oid === "string" && claims.oid.trim()) ||
    (typeof claims.sub === "string" && claims.sub.trim()) ||
    "";
  const name = typeof claims.name === "string" && claims.name.trim() ? claims.name.trim() : null;

  return { ok: true, email, name, tenantId: tid, subject, tenantListed };
}

export type EntraExchangeFailure =
  /** Microsoft refused the code — expired, already used, or not ours. */
  | "code_rejected"
  /** The token response was missing an `id_token`, or it did not parse. */
  | "malformed_token"
  /** `aud`, `exp` or `nonce` did not check out. */
  | "claims_rejected"
  /** The network call itself failed. Distinct from a refusal: retryable. */
  | "network_error";

export type EntraExchangeResult =
  | {
      ok: true;
      claims: EntraClaims;
      /**
       * The Graph access token Microsoft issued with the ID token, when the flow asked for a Graph scope
       * (`extraScopes`). Used once, at once, and never stored. Absent on a plain sign-in.
       */
      accessToken?: string;
    }
  | { ok: false; failure: EntraExchangeFailure; detail: string };

export interface EntraExchangeOptions {
  verifier: string;
  nonce: string;
  /** The same extra scopes the authorize request asked for, so the access token carries them. */
  extraScopes?: readonly string[];
  fetchImpl?: typeof fetch;
  now?: Date;
  clockToleranceSeconds?: number;
  timeoutMs?: number;
}

/**
 * Exchange an authorization code for the ID token's claims.
 *
 * **On why the ID token's signature is not verified.** The same reasoning the
 * shared Google module sets out, and for the same flow: this is the
 * authorization-code exchange, the token arrives over a direct
 * server-to-server TLS POST carrying our client secret, and OpenID Connect
 * Core §3.1.3.7 clause 6 permits relying on TLS server authentication in
 * exactly that case. The claims are still checked, because those catch a
 * *misconfigured* client rather than a forged token. If a future caller ever
 * receives an Entra ID token from a browser, that token has crossed an
 * attacker-controllable path and its signature MUST be verified against
 * Microsoft's JWKS — do not reuse this function for that.
 *
 * Never throws: a login path that throws on a stale code turns a routine retry
 * into a 500.
 */
export async function exchangeEntraCode(
  config: EntraConfig,
  code: string,
  options: EntraExchangeOptions,
): Promise<EntraExchangeResult> {
  const doFetch = options.fetchImpl ?? fetch;

  let response: Response;
  try {
    response = await doFetch(tokenEndpoint(config.allowedTenants), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: config.redirectUri,
        grant_type: "authorization_code",
        code_verifier: options.verifier,
        scope: entraScope(options.extraScopes),
      }).toString(),
      signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
    });
  } catch (error) {
    return {
      ok: false,
      failure: "network_error",
      detail: error instanceof Error ? error.message : "token endpoint unreachable",
    };
  }

  if (!response.ok) {
    // Microsoft's `error`/`error_description` distinguishes a stale code from a
    // wrong redirect URI, which are the two things that actually go wrong. The
    // request that produced it carried no user data, so the body carries none.
    const body = await response.text().catch(() => "");
    return {
      ok: false,
      failure: "code_rejected",
      detail: `token endpoint returned ${response.status}: ${body.slice(0, 300)}`,
    };
  }

  let payload: { id_token?: unknown; access_token?: unknown };
  try {
    payload = (await response.json()) as { id_token?: unknown; access_token?: unknown };
  } catch {
    return { ok: false, failure: "malformed_token", detail: "token response was not JSON" };
  }
  if (typeof payload.id_token !== "string") {
    return { ok: false, failure: "malformed_token", detail: "token response carried no id_token" };
  }

  const claims = decodeIdTokenClaims(payload.id_token) as EntraClaims | null;
  if (!claims) {
    return { ok: false, failure: "malformed_token", detail: "id_token payload did not decode" };
  }

  // `aud` may be a string or the single-element array the spec allows.
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(config.clientId)) {
    return { ok: false, failure: "claims_rejected", detail: "id_token was minted for another client" };
  }

  const nowSeconds = Math.floor((options.now ?? new Date()).getTime() / 1000);
  const tolerance = options.clockToleranceSeconds ?? 60;
  if (typeof claims.exp !== "number" || claims.exp + tolerance < nowSeconds) {
    return { ok: false, failure: "claims_rejected", detail: "id_token is expired or has no exp" };
  }

  if (typeof claims.nonce !== "string" || claims.nonce !== options.nonce) {
    return { ok: false, failure: "claims_rejected", detail: "nonce did not match this login attempt" };
  }

  return options.extraScopes?.length && typeof payload.access_token === "string" && payload.access_token
    ? { ok: true, claims, accessToken: payload.access_token }
    : { ok: true, claims };
}
