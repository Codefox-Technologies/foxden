/**
 * The auth service as the CLI sees it: four calls, one injected `fetch`.
 * Same seam as the GHCR adapter: `fetch` is a parameter, so tests run against
 * recorded responses and CI needs no network. Nothing retries on its own: RFC
 * 8628 gives the client the interval, so pacing is the caller's loop, and a
 * silent retry inside a poll would break the `slow_down` contract.
 */

export type FetchLike = typeof fetch;

const TIMEOUT_MS = 15_000;

export interface DeviceCodeResponse {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  expiresInSeconds: number;
  intervalSeconds: number;
}

/** RFC 8628 §3.5's vocabulary, kept verbatim so the command can branch on it. */
export type PollOutcome =
  | { kind: "pending" }
  | { kind: "slow_down" }
  | { kind: "denied" }
  | { kind: "expired" }
  | { kind: "issued"; token: string; email: string; expiresAt: string }
  /** No answer worth reading: the issuer was unreachable or answered 5xx. The
   * device code is still good, so the caller keeps polling until its deadline. */
  | { kind: "transient"; message: string }
  | { kind: "error"; message: string };

export class IssuerError extends Error {}

async function post(
  fetchImpl: FetchLike,
  url: string,
  body: unknown,
  token?: string,
): Promise<Response> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  try {
    return await fetchImpl(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (cause) {
    throw new IssuerError(`could not reach ${url}`, { cause });
  }
}

export async function requestDeviceCode(
  fetchImpl: FetchLike,
  issuer: string,
): Promise<DeviceCodeResponse> {
  const res = await post(fetchImpl, `${issuer}/api/device/code`, {});
  if (!res.ok) {
    throw new IssuerError(
      res.status === 429
        ? `${issuer} is rate-limiting sign-in requests; wait a minute and try again`
        : `${issuer} answered ${res.status} when starting sign-in`,
    );
  }
  const body = (await res.json()) as Record<string, unknown>;
  const deviceCode = str(body.device_code);
  const userCode = str(body.user_code);
  const verificationUri = str(body.verification_uri);
  if (!deviceCode || !userCode || !verificationUri) {
    throw new IssuerError(`${issuer} returned an incomplete device authorization`);
  }
  // Both URIs are shown to the operator and one is handed to
  // `open`/`xdg-open`, so a type check is not enough: `file:///…`, a bare
  // path, or another origin would let the server choose what this machine
  // opens. Refuse the whole response rather than fix up one field.
  const complete = str(body.verification_uri_complete);
  for (const uri of [verificationUri, complete]) {
    if (uri && !sameOrigin(issuer, uri)) {
      throw new IssuerError(`${issuer} returned a sign-in address at another origin (${uri}); refusing it`);
    }
  }
  return {
    deviceCode,
    userCode,
    verificationUri,
    verificationUriComplete: complete || verificationUri,
    expiresInSeconds: num(body.expires_in) ?? 600,
    intervalSeconds: clampInterval(num(body.interval) ?? 5),
  };
}

/** RFC 8628 §3.5 lets the issuer choose the poll interval, and this client
 * took whatever it said: `interval: 0` was a tight loop hammering the token
 * route, an hour-long one a login that looked hung. One second is the honest
 * floor; a minute the most anyone waits on a code that expires in ten. */
export const MIN_POLL_INTERVAL_S = 1;
export const MAX_POLL_INTERVAL_S = 60;

function clampInterval(seconds: number): number {
  return Math.min(MAX_POLL_INTERVAL_S, Math.max(MIN_POLL_INTERVAL_S, seconds));
}

export async function pollForToken(
  fetchImpl: FetchLike,
  issuer: string,
  deviceCode: string,
  label?: string,
): Promise<PollOutcome> {
  let res: Response;
  try {
    res = await post(fetchImpl, `${issuer}/api/device/token`, {
      device_code: deviceCode,
      ...(label ? { label } : {}),
    });
  } catch (error) {
    if (error instanceof IssuerError) return { kind: "transient", message: error.message };
    throw error;
  }
  if (res.status >= 500) return { kind: "transient", message: `the issuer answered ${res.status}` };
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;

  if (res.ok) {
    const token = str(body.access_token);
    if (!token) return { kind: "error", message: "the issuer returned no token" };
    const identity = (body.identity ?? {}) as Record<string, unknown>;
    const expiresIn = num(body.expires_in) ?? 0;
    return {
      kind: "issued",
      token,
      email: str(identity.email),
      expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
    };
  }

  switch (str(body.error)) {
    case "authorization_pending":
      return { kind: "pending" };
    case "slow_down":
      return { kind: "slow_down" };
    case "access_denied":
      return { kind: "denied" };
    case "expired_token":
      return { kind: "expired" };
    default:
      return { kind: "error", message: `the issuer answered ${res.status}` };
  }
}

export interface WhoAmI {
  email: string;
  name: string | null;
}

/** `null` means the token is no longer good: revoked, expired, suspended.
 * The caller reports "signed out", not an error. */
export async function whoAmI(
  fetchImpl: FetchLike,
  issuer: string,
  token: string,
): Promise<WhoAmI | null> {
  let res: Response;
  try {
    res = await fetchImpl(`${issuer}/api/cli/whoami`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (cause) {
    throw new IssuerError(`could not reach ${issuer}`, { cause });
  }
  if (res.status === 401) return null;
  if (!res.ok) throw new IssuerError(`${issuer} answered ${res.status}`);
  const body = (await res.json()) as Record<string, unknown>;
  const identity = (body.identity ?? {}) as Record<string, unknown>;
  return { email: str(identity.email), name: str(identity.name) || null };
}

/** Revoke server-side. Best-effort by contract: `logout` clears the local
 * file regardless, so a laptop with no network can still forget its token. */
export async function revokeToken(
  fetchImpl: FetchLike,
  issuer: string,
  token: string,
): Promise<boolean> {
  try {
    const res = await post(fetchImpl, `${issuer}/api/cli/logout`, {}, token);
    return res.ok;
  } catch {
    return false;
  }
}

/** Is `candidate` an http(s) URL at exactly the issuer's origin? */
function sameOrigin(issuer: string, candidate: string): boolean {
  try {
    const url = new URL(candidate);
    if (url.protocol !== "https:" && url.protocol !== "http:") return false;
    return url.origin === new URL(issuer).origin;
  } catch {
    return false;
  }
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

// --- Hosted names: a free `<label>.hosted.codefox.ai` for a rented server ---------------------------------------------
// Admin's `/api/cli/hosted-names`. No login: a name is tied to control
// of the IP, proved over HTTP, never to an account. The release secret is the name's only owner credential; this is
// the one place it is sent (security-check.sh check 4 allows the bearer header here).

/** The service's refusal codes, verbatim from the contract, so the caller can branch on them. */
export type HostedNameCode =
  | "bad_request"
  | "ip_not_public"
  | "rate_limited"
  | "capacity"
  | "not_configured"
  | "not_found"
  | "not_pending"
  | "expired"
  | "challenge_failed"
  | "dns_failed"
  | "unauthorized";

/** A refusal, or one of the two ways there is no answer to read: `unreachable` (nothing came back in time) and
 * `unexpected` (a status or a body outside the contract: a proxy's error page, an older console). */
export interface HostedRefusal {
  ok: false;
  code: HostedNameCode | "unreachable" | "unexpected";
  /** The HTTP status, or null when nothing came back. */
  status: number | null;
  /** The service's one sentence, cleaned to one printable line; else what happened, in ours. */
  message: string;
}

export type HostedAnswer<T> = { ok: true; value: T } | HostedRefusal;

export interface HostedClaim {
  id: string;
  label: string;
  fqdn: string;
  /** From the network: `hosted.ts` holds both to strict patterns before either goes near a shell. */
  challenge: { path: string; body: string };
  expiresAt: string;
}

export interface HostedGrant {
  label: string;
  fqdn: string;
  ipv4: string;
  releaseSecret: string;
}

/** Verify waits on the service fetching the box (5 s) and writing two DNS records; the other two are one row each. */
const VERIFY_TIMEOUT_MS = 30_000;

/** What each route may refuse with, by code and status (§4). */
const CLAIM_REFUSALS: Partial<Record<HostedNameCode, number>> = { bad_request: 400, ip_not_public: 422, rate_limited: 429, capacity: 503, not_configured: 503 };
const VERIFY_REFUSALS: Partial<Record<HostedNameCode, number>> = {
  not_found: 404,
  not_pending: 409,
  expired: 410,
  challenge_failed: 422,
  rate_limited: 429,
  dns_failed: 502,
  not_configured: 503,
};
/** `rate_limited` is not in §4's list for release; the service limits it per caller IP all the same. */
const RELEASE_REFUSALS: Partial<Record<HostedNameCode, number>> = { unauthorized: 401, rate_limited: 429, dns_failed: 502, not_configured: 503 };

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const FQDN = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const SECRET = /^[A-Za-z0-9._~+/=-]{16,512}$/;

/** A sentence from the network, made one printable line: no escape, no control character, no bidi override (it would
 * reorder the line it is quoted in), at most 200 characters. */
export function networkSentence(text: string): string {
  const clean = text
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)?/g, "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return clean.length > 200 ? `${clean.slice(0, 199)}…` : clean;
}

async function hostedCall(
  fetchImpl: FetchLike,
  url: string,
  init: { method: string; body?: unknown; secret?: string; timeoutMs?: number },
): Promise<{ res: Response; body: Record<string, unknown> } | HostedRefusal> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  if (init.secret !== undefined) headers.Authorization = `Bearer ${init.secret}`;
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: init.method,
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      // Never follow: a redirect would carry the bearer header to wherever it points.
      redirect: "manual",
      signal: AbortSignal.timeout(init.timeoutMs ?? TIMEOUT_MS),
    });
  } catch {
    return { ok: false, code: "unreachable", status: null, message: `could not reach ${new URL(url).origin}` };
  }
  const parsed: unknown = await res.json().catch(() => null);
  const body = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  return { res, body };
}

/** A non-2xx answer as the contract's code: the body's own word when this route may say it, else the one code this
 * route answers that status with; anything else is `unexpected`. */
function refusal(res: Response, body: Record<string, unknown>, allowed: Partial<Record<HostedNameCode, number>>, origin: string): HostedRefusal {
  const said = str(body.error);
  const byBody = (Object.keys(allowed) as HostedNameCode[]).find((c) => c === said);
  const byStatus = (Object.entries(allowed) as Array<[HostedNameCode, number]>).filter(([, s]) => s === res.status).map(([c]) => c);
  const code = byBody ?? (byStatus.length === 1 ? byStatus[0]! : "unexpected");
  const message = networkSentence(str(body.message)) || `${origin} answered ${res.status}`;
  return { ok: false, code, status: res.status, message };
}

function malformed(origin: string, status: number, what: string): HostedRefusal {
  return { ok: false, code: "unexpected", status, message: `${origin} answered with ${what} this foxden will not use` };
}

/** `POST /api/cli/hosted-names`: ask for a name for `(name, ipv4)`. */
export async function claimHostedName(
  fetchImpl: FetchLike,
  issuer: string,
  ask: { name: string; ipv4: string },
): Promise<HostedAnswer<HostedClaim>> {
  const got = await hostedCall(fetchImpl, `${issuer}/api/cli/hosted-names`, { method: "POST", body: ask });
  if ("ok" in got) return got;
  const { res, body } = got;
  if (res.status < 200 || res.status > 299) return refusal(res, body, CLAIM_REFUSALS, issuer);
  const challenge = (body.challenge ?? {}) as Record<string, unknown>;
  const claim: HostedClaim = {
    id: str(body.id),
    label: str(body.label),
    fqdn: str(body.fqdn),
    challenge: { path: str(challenge.path), body: str(challenge.body) },
    expiresAt: str(body.expiresAt),
  };
  if (!ID.test(claim.id) || !LABEL.test(claim.label) || !FQDN.test(claim.fqdn) || !claim.fqdn.startsWith(`${claim.label}.`)) {
    return malformed(issuer, res.status, "a name");
  }
  if (claim.challenge.path === "" || claim.challenge.body === "") return malformed(issuer, res.status, "a check");
  return { ok: true, value: claim };
}

/** `POST /api/cli/hosted-names/<id>/verify`: the service fetches the challenge from the box; on a match the name is
 * live and the release secret comes back, once. */
export async function verifyHostedName(fetchImpl: FetchLike, issuer: string, id: string): Promise<HostedAnswer<HostedGrant>> {
  if (!ID.test(id)) return { ok: false, code: "unexpected", status: null, message: `"${networkSentence(id)}" is not a name request this foxden made` };
  const got = await hostedCall(fetchImpl, `${issuer}/api/cli/hosted-names/${encodeURIComponent(id)}/verify`, { method: "POST", timeoutMs: VERIFY_TIMEOUT_MS });
  if ("ok" in got) return got;
  const { res, body } = got;
  if (res.status < 200 || res.status > 299) return refusal(res, body, VERIFY_REFUSALS, issuer);
  const grant: HostedGrant = { label: str(body.label), fqdn: str(body.fqdn), ipv4: str(body.ipv4), releaseSecret: str(body.releaseSecret) };
  if (!LABEL.test(grant.label) || !FQDN.test(grant.fqdn) || !grant.fqdn.startsWith(`${grant.label}.`) || !IPV4.test(grant.ipv4)) {
    return malformed(issuer, res.status, "a name");
  }
  if (!SECRET.test(grant.releaseSecret)) return malformed(issuer, res.status, "a release secret");
  return { ok: true, value: grant };
}

/** `DELETE /api/cli/hosted-names/<label>` with the release secret as the bearer: 200 also when it was released
 * already. The only request that carries the secret. */
export async function releaseHostedName(
  fetchImpl: FetchLike,
  issuer: string,
  label: string,
  releaseSecret: string,
): Promise<HostedAnswer<{ released: true }>> {
  if (!LABEL.test(label)) return { ok: false, code: "unexpected", status: null, message: `"${networkSentence(label)}" is not a name Codefox gives` };
  const got = await hostedCall(fetchImpl, `${issuer}/api/cli/hosted-names/${encodeURIComponent(label)}`, { method: "DELETE", secret: releaseSecret });
  if ("ok" in got) return got;
  const { res, body } = got;
  if (res.status < 200 || res.status > 299) return refusal(res, body, RELEASE_REFUSALS, issuer);
  return { ok: true, value: { released: true } };
}
