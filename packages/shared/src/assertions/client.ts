/**
 * The one assertion verifier; plain Node, jose only. `alg` is pinned to EdDSA and checked, never read to choose.
 * One signature has many base64url spellings: key single-use on `claims.jti`, never on the token string.
 * Non-canonical encodings are refused.
 */

import { createRemoteJWKSet, customFetch, jwtVerify } from "jose";
import type { JSONWebKeySet, JWTPayload, JWTVerifyGetKey, JWTVerifyOptions } from "jose";
import type { AppId } from "../contracts/events.ts";
import { SIGNATURE_HEADER, signBody, signedBodyPayload } from "../contracts/hmac.ts";
import {
  ASSERTION_ALG,
  ASSERTION_CLOCK_SKEW_SECONDS,
  ASSERTION_HTTP_TIMEOUT_MS,
  ASSERTION_MAX_BYTES,
  ASSERTION_MAX_LIFETIME_SECONDS,
  ASSERTION_TYP,
  BACKCHANNEL_LOGOUT_EVENT,
  JWKS_CACHE_MAX_AGE_MS,
  JWKS_COOLDOWN_MS,
  LOGOUT_TOKEN_MAX_LIFETIME_SECONDS,
  LOGOUT_TOKEN_TYP,
  TOKEN_REFUSAL_CODES,
  type AssertionClaims,
  type AssertionClient,
  type AssertionClientOptions,
  type AssertionErrorCode,
  type AssertionGrant,
  type AssertionRejectCode,
  type LogoutTokenResult,
  type LogoutVerifierOptions,
  type RedeemResult,
  type ReportLinkInput,
  type ReportLinkResult,
  type VerifyResult,
} from "./types.ts";
import { personLink } from "../suite/to-admin-messages.ts";
import { tellAdmin } from "../suite/to-admin.ts";

const TIMESTAMP_HEADER = "x-codefox-timestamp";

const ED25519_SIGNATURE_BYTES = 64;

const BASE64URL_SEGMENT = /^[A-Za-z0-9_-]+$/;

/** Never thrown out of this module — `verify` converts it to a result. */
class Refusal extends Error {
  code: AssertionErrorCode;

  constructor(code: AssertionErrorCode) {
    super(code);
    this.name = "Refusal";
    this.code = code;
  }
}

/** Alphabet check plus round-trip (rejects non-zero unused bits): only the canonical spelling passes. */
function decodeCanonical(segment: string): Buffer | null {
  if (!BASE64URL_SEGMENT.test(segment)) return null;
  const bytes = Buffer.from(segment, "base64url");
  if (bytes.toString("base64url") !== segment) return null;
  return bytes;
}

function parseJsonObject(bytes: Buffer): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  return parsed as Record<string, unknown>;
}

/** Everything decidable before any key: refuses hostile tokens without a JWKS fetch. */
function checkStructure(jws: string, typ: string | readonly string[]): AssertionRejectCode | null {
  if (typeof jws !== "string" || jws.length === 0) return "malformed";
  if (Buffer.byteLength(jws, "utf8") > ASSERTION_MAX_BYTES) return "malformed";

  const parts = jws.split(".");
  if (parts.length !== 3) return "malformed";
  const [headerSeg = "", payloadSeg = "", signatureSeg = ""] = parts;

  const headerBytes = decodeCanonical(headerSeg);
  const payloadBytes = decodeCanonical(payloadSeg);
  const signatureBytes = decodeCanonical(signatureSeg);
  if (headerBytes === null || payloadBytes === null || signatureBytes === null) return "malformed";

  const header = parseJsonObject(headerBytes);
  if (header === null) return "malformed";
  // Before the width check so an HS256 (32-byte MAC) confusion attempt reports as such.
  if (header.alg !== ASSERTION_ALG) return "alg_not_pinned";
  // The contract defines no extensions, so any `crit` must be refused.
  if ("crit" in header) return "crit_unsupported";
  // Exact match against the accepted spelling (or the list a renamed class accepts); jose's own
  // `typ` check, which is looser, is only handed the single-string case below.
  if (!(Array.isArray(typ) ? typ : [typ]).includes(header.typ as string)) return "typ_mismatch";
  if (typeof header.kid !== "string" || header.kid.length === 0) return "kid_unknown";

  if (signatureBytes.length !== ED25519_SIGNATURE_BYTES) return "malformed";
  return null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function optionalString(value: unknown): { ok: true; value: string | null } | { ok: false } {
  if (value === undefined || value === null) return { ok: true, value: null };
  const str = nonEmptyString(value);
  return str === null ? { ok: false } : { ok: true, value: str };
}

function parseGrants(value: unknown): AssertionGrant[] | null {
  if (!Array.isArray(value)) return null;
  const grants: AssertionGrant[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) return null;
    const app = nonEmptyString((entry as { app?: unknown }).app);
    const role = nonEmptyString((entry as { role?: unknown }).role);
    if (app === null || role === null) return null;
    grants.push({ app, role });
  }
  return grants;
}

/** Checks jose does not make: `aud` must be one string (not a list), `iat` not in the future, lifetime ceiling. */
function validateClaims(payload: JWTPayload, appId: AppId, now: Date): VerifyResult {
  const nowSeconds = Math.floor(now.getTime() / 1000);

  if (typeof payload.aud !== "string") return { ok: false, code: "aud_mismatch" };
  const { exp, iat } = payload;
  if (typeof exp !== "number" || typeof iat !== "number") return { ok: false, code: "claims_invalid" };
  if (iat > nowSeconds + ASSERTION_CLOCK_SKEW_SECONDS) return { ok: false, code: "iat_in_future" };
  if (exp - iat > ASSERTION_MAX_LIFETIME_SECONDS) return { ok: false, code: "lifetime_too_long" };

  const iss = nonEmptyString(payload.iss);
  const sub = nonEmptyString(payload.sub);
  const jti = nonEmptyString(payload.jti);
  const email = nonEmptyString(payload.email);
  const orgId = nonEmptyString(payload.orgId);
  const appRole = nonEmptyString(payload.app_role);
  const name = optionalString(payload.name);
  const appUserId = optionalString(payload.app_user_id);
  const grants = parseGrants(payload.grants);
  const sid = optionalString(payload.sid);
  // Optional; when sent it must be a whole number of seconds, or the assertion is malformed (never ignored).
  const authTime = payload.auth_time;
  const authTimeOk = authTime === undefined || (typeof authTime === "number" && Number.isSafeInteger(authTime) && authTime > 0);
  if (
    iss === null ||
    sub === null ||
    jti === null ||
    email === null ||
    orgId === null ||
    appRole === null ||
    !name.ok ||
    !appUserId.ok ||
    !sid.ok ||
    !authTimeOk ||
    grants === null
  ) {
    return { ok: false, code: "claims_invalid" };
  }

  const claims: AssertionClaims = {
    iss,
    aud: appId,
    sub,
    exp,
    iat,
    jti,
    email,
    name: name.value,
    orgId,
    app_user_id: appUserId.value,
    app_role: appRole,
    grants,
    // Only when sent, so a product that compares claims whole sees what it always did from an older issuer.
    ...(sid.value === null ? {} : { sid: sid.value }),
    ...(typeof authTime === "number" ? { auth_time: authTime } : {}),
  };
  return { ok: true, claims };
}

/** Map a thrown error to one closed code, never to its message. */
function refusalCode(error: unknown): AssertionErrorCode {
  if (error instanceof Refusal) return error.code;
  const joseCode =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code: unknown }).code)
      : "";
  switch (joseCode) {
    case "ERR_JWT_EXPIRED":
      return "expired";
    case "ERR_JWS_SIGNATURE_VERIFICATION_FAILED":
      return "signature_invalid";
    case "ERR_JOSE_ALG_NOT_ALLOWED":
      return "alg_not_pinned";
    case "ERR_JOSE_NOT_SUPPORTED":
      return "crit_unsupported";
    case "ERR_JWKS_NO_MATCHING_KEY":
    case "ERR_JWKS_MULTIPLE_MATCHING_KEYS":
      return "kid_unknown";
    case "ERR_JWKS_TIMEOUT":
      return "jwks_unavailable";
    case "ERR_JWS_INVALID":
    case "ERR_JWT_INVALID":
    case "ERR_JWK_INVALID":
    case "ERR_JWKS_INVALID":
      return "malformed";
    case "ERR_JWT_CLAIM_VALIDATION_FAILED": {
      const claim = String((error as { claim?: unknown }).claim ?? "");
      if (claim === "iss") return "iss_mismatch";
      if (claim === "aud") return "aud_mismatch";
      if (claim === "typ") return "typ_mismatch";
      return "claims_invalid";
    }
    default:
      return "verify_failed";
  }
}

function refusalFromBody(body: unknown): AssertionErrorCode {
  if (typeof body === "object" && body !== null) {
    // Server codes pass through only when on the closed list.
    const raw = (body as { error?: unknown; code?: unknown }).error ?? (body as { code?: unknown }).code;
    if (typeof raw === "string" && (TOKEN_REFUSAL_CODES as readonly string[]).includes(raw)) {
      return raw as AssertionErrorCode;
    }
  }
  return "http_error";
}

/** Refuses `kid` confusion: every key published under this `kid` must be Ed25519. */
function ed25519KeyResolver(jwksUri: string, fetchImpl: typeof fetch): JWTVerifyGetKey {
  const remoteJwks = createRemoteJWKSet(new URL(jwksUri), {
    cacheMaxAge: JWKS_CACHE_MAX_AGE_MS,
    // Forged kids cannot become a request stream at the auth service.
    cooldownDuration: JWKS_COOLDOWN_MS,
    timeoutDuration: ASSERTION_HTTP_TIMEOUT_MS,
    [customFetch]: (url, init) => fetchImpl(url, init),
  });

  const resolveKey: JWTVerifyGetKey = async (header, token) => {
    if (header.alg !== ASSERTION_ALG) throw new Refusal("alg_not_pinned");
    const kid = header.kid;
    if (typeof kid !== "string" || kid.length === 0) throw new Refusal("kid_unknown");

    let key: Awaited<ReturnType<typeof remoteJwks>> | undefined;
    let failure: unknown;
    try {
      key = await remoteJwks(header, token);
    } catch (error) {
      failure = error;
    }

    const published: JSONWebKeySet | undefined = remoteJwks.jwks();
    if (published === undefined) throw new Refusal("jwks_unavailable");
    const forKid = published.keys.filter((jwk) => jwk.kid === kid);
    if (forKid.length === 0) throw new Refusal("kid_unknown");
    if (forKid.some((jwk) => jwk.kty !== "OKP" || jwk.crv !== "Ed25519")) {
      throw new Refusal("kid_unknown");
    }
    if (key === undefined) throw failure ?? new Refusal("verify_failed");
    return key;
  };
  return resolveKey;
}

export function createAssertionClient(options: AssertionClientOptions): AssertionClient {
  const { appId, fetchImpl = fetch, clock = () => new Date(), typ = ASSERTION_TYP } = options;
  // Normalised once; this exact string is what `iss` must equal.
  const issuer = options.issuer.replace(/\/+$/, "");
  if (!URL.canParse(issuer)) {
    throw new TypeError("createAssertionClient: `issuer` must be an absolute URL");
  }
  const clientId = options.clientId ?? appId;
  const linkSecret = options.linkSecret;
  const tokenUrl = `${issuer}/api/token`;
  const linkUrl = `${issuer}/api/link`;
  const jwksUri = options.jwksUri ?? `${issuer}/.well-known/jwks.json`;

  const resolveKey = ed25519KeyResolver(jwksUri, fetchImpl);

  async function verify(jws: string): Promise<VerifyResult> {
    const structural = checkStructure(jws, typ);
    if (structural !== null) return { ok: false, code: structural };

    const now = clock();
    // A list was already matched exactly in `checkStructure`, so jose's looser check runs only for a single string.
    const options: JWTVerifyOptions = {
      algorithms: [ASSERTION_ALG],
      issuer,
      audience: appId,
      clockTolerance: ASSERTION_CLOCK_SKEW_SECONDS,
      currentDate: now,
      // Without `exp` required, a token lacking one never expires.
      requiredClaims: ["iss", "aud", "sub", "exp", "iat", "jti"],
    };
    const accepted = Array.isArray(typ) ? typ : [typ];
    if (accepted.length === 1) options.typ = accepted[0];
    try {
      const { payload } = await jwtVerify(jws, resolveKey, options);
      return validateClaims(payload, appId, now);
    } catch (error) {
      return { ok: false, code: refusalCode(error) };
    }
  }

  async function post(
    url: string,
    body: string,
    headers: Record<string, string>,
    /** Asked first, with `send` for the address above. */
    through: (send: () => Promise<Response>, signal: AbortSignal) => Promise<Response> = (send) => send(),
  ): Promise<{ ok: true; json: unknown } | { ok: false; code: AssertionErrorCode }> {
    let response: Response;
    try {
      const signal = AbortSignal.timeout(ASSERTION_HTTP_TIMEOUT_MS);
      response = await through(() => fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body,
        signal,
      }), signal);
    } catch {
      // Never the error object: its URL can carry the code.
      return { ok: false, code: "transport_error" };
    }
    let json: unknown;
    try {
      json = await response.json();
    } catch {
      json = undefined;
    }
    if (!response.ok) return { ok: false, code: refusalFromBody(json) };
    return { ok: true, json };
  }

  async function redeem(code: string, codeVerifier: string): Promise<RedeemResult> {
    const result = await post(
      tokenUrl,
      JSON.stringify({ code, code_verifier: codeVerifier, client_id: clientId }),
      {},
    );
    if (!result.ok) return { ok: false, code: result.code };

    const body = typeof result.json === "object" && result.json !== null ? result.json : {};
    const assertion = (body as { assertion?: unknown }).assertion;
    const expiresIn = (body as { expires_in?: unknown }).expires_in;
    if (typeof assertion !== "string" || typeof expiresIn !== "number") {
      return { ok: false, code: "response_invalid" };
    }

    // Redemption always verifies, so "forgot to verify" is impossible.
    const verified = await verify(assertion);
    if (!verified.ok) return verified;
    return { ok: true, claims: verified.claims, expiresIn };
  }

  async function reportLink(input: ReportLinkInput): Promise<ReportLinkResult> {
    if (linkSecret === undefined) return { ok: false, code: "link_not_configured" };
    const rawBody = JSON.stringify({
      identityId: input.identityId,
      app: appId,
      externalUserId: input.externalUserId,
    });
    const timestamp = String(Math.floor(clock().getTime() / 1000));
    // Timestamp is inside the signed string, so a captured body cannot be replayed.
    const result = await post(linkUrl, rawBody, {
      [TIMESTAMP_HEADER]: timestamp,
      [SIGNATURE_HEADER]: signBody(signedBodyPayload(timestamp, rawBody), linkSecret),
    }, (send, signal) => tellAdmin(personLink, { identityId: input.identityId, externalUserId: input.externalUserId }, { app: appId, origin: issuer, secret: linkSecret, signal, now: clock, fetchImpl }, send));
    return result.ok ? { ok: true } : { ok: false, code: result.code };
  }

  return { redeem, verify, reportLink };
}

/** The one env reader in this subpath; a missing issuer throws at boot. */
export function createAssertionClientFromEnv(
  appId: AppId,
  env: NodeJS.ProcessEnv = process.env,
): AssertionClient {
  const issuer = env.CODEFOX_AUTH_ISSUER;
  if (!issuer) {
    throw new TypeError("createAssertionClientFromEnv: CODEFOX_AUTH_ISSUER is required");
  }
  return createAssertionClient({
    issuer,
    appId,
    clientId: env.CODEFOX_AUTH_CLIENT_ID,
    linkSecret: env.CODEFOX_AUTH_LINK_SECRET,
    jwksUri: env.CODEFOX_AUTH_JWKS_URI,
  });
}

/**
 * Checks a `logout_token` Admin POSTed (OpenID Connect Back-Channel Logout 1.0, section 2.6) and says which `sid`
 * it ends. Its own `typ`: a sign-in assertion is never a logout, and a logout never signs anyone in. The caller
 * deletes the sessions with that `sid` and keys single use on `jti`.
 */
export function createLogoutTokenVerifier(options: LogoutVerifierOptions): (jws: string) => Promise<LogoutTokenResult> {
  const { appId, fetchImpl = fetch, clock = () => new Date() } = options;
  const issuer = options.issuer.replace(/\/+$/, "");
  if (!URL.canParse(issuer)) {
    throw new TypeError("createLogoutTokenVerifier: `issuer` must be an absolute URL");
  }
  const resolveKey = ed25519KeyResolver(options.jwksUri ?? `${issuer}/.well-known/jwks.json`, fetchImpl);

  return async function verifyLogoutToken(jws: string): Promise<LogoutTokenResult> {
    const structural = checkStructure(jws, LOGOUT_TOKEN_TYP);
    if (structural !== null) return { ok: false, code: structural };
    const now = clock();
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(jws, resolveKey, {
        algorithms: [ASSERTION_ALG],
        issuer,
        audience: appId,
        typ: LOGOUT_TOKEN_TYP,
        clockTolerance: ASSERTION_CLOCK_SKEW_SECONDS,
        currentDate: now,
        requiredClaims: ["iss", "aud", "exp", "iat", "jti"],
      }));
    } catch (error) {
      return { ok: false, code: refusalCode(error) };
    }
    if (typeof payload.aud !== "string") return { ok: false, code: "aud_mismatch" };
    const { exp, iat } = payload;
    if (typeof exp !== "number" || typeof iat !== "number") return { ok: false, code: "claims_invalid" };
    if (iat > Math.floor(now.getTime() / 1000) + ASSERTION_CLOCK_SKEW_SECONDS) return { ok: false, code: "iat_in_future" };
    if (exp - iat > LOGOUT_TOKEN_MAX_LIFETIME_SECONDS) return { ok: false, code: "lifetime_too_long" };
    // Section 2.6: the event must be named, and a nonce is forbidden (it would make the token look like an ID token).
    const events = payload.events;
    if (typeof events !== "object" || events === null || !(BACKCHANNEL_LOGOUT_EVENT in events)) {
      return { ok: false, code: "claims_invalid" };
    }
    if ("nonce" in payload) return { ok: false, code: "claims_invalid" };
    // This suite always names the session: a logout of "everything this person has" is not one it sends.
    const sid = nonEmptyString(payload.sid);
    const jti = nonEmptyString(payload.jti);
    if (sid === null || jti === null) return { ok: false, code: "claims_invalid" };
    return { ok: true, sid, jti, sub: nonEmptyString(payload.sub), exp };
  };
}
