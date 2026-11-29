/**
 * Where to send a browser to end its session at the OIDC provider: OpenID
 * Connect RP-Initiated Logout 1.0. The provider's `end_session_endpoint`
 * comes from its discovery document, with `client_id` and
 * `post_logout_redirect_uri` (the client's registered post-logout URI). Arctic
 * keeps no ID token, so `id_token_hint` is not sent; the spec allows
 * `client_id` in its place.
 *
 * Used by the suite sign-out (`app/api/auth/suite-signout/route.ts`): without
 * it, "Continue with single sign-on" would sign straight back in through the
 * provider's own session.
 */

const DISCOVERY_TIMEOUT_MS = 5_000;

export type EndSessionResult =
  | { ok: true; url: string }
  | { ok: false; reason: string };

/** The discovery document's URL for an issuer, per OIDC Discovery 1.0 section 4. */
export function discoveryUrl(issuer: string): string {
  return `${issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`;
}

/**
 * Build the end-session URL from a discovery document. Pure, so every refusal
 * is testable: the document must be for this issuer (a mismatch means the URL
 * or the document is wrong, and its endpoints are not to be trusted), and the
 * endpoint must be https on the issuer's own origin, so a tampered or
 * misconfigured document cannot send a signing-out browser somewhere else.
 */
export function endSessionUrlFrom(
  doc: unknown,
  { issuer, clientId, postLogoutRedirectUri }: { issuer: string; clientId: string; postLogoutRedirectUri: string },
): EndSessionResult {
  if (!doc || typeof doc !== "object") return { ok: false, reason: "discovery document is not a JSON object" };
  const meta = doc as Record<string, unknown>;
  if (meta.issuer !== issuer) {
    return { ok: false, reason: `discovery issuer ${JSON.stringify(meta.issuer)} is not ${JSON.stringify(issuer)}` };
  }
  const endpoint = meta.end_session_endpoint;
  if (typeof endpoint !== "string" || !endpoint) {
    return { ok: false, reason: "the provider publishes no end_session_endpoint" };
  }
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return { ok: false, reason: "end_session_endpoint is not a URL" };
  }
  if (url.protocol !== "https:" || url.origin !== new URL(issuer).origin) {
    return { ok: false, reason: "end_session_endpoint is not https on the issuer's origin" };
  }
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("post_logout_redirect_uri", postLogoutRedirectUri);
  return { ok: true, url: url.toString() };
}

/** Fetch the issuer's discovery document and build the end-session URL. */
export async function endSessionUrl(
  args: { issuer: string; clientId: string; postLogoutRedirectUri: string },
  fetchImpl: typeof fetch = fetch,
): Promise<EndSessionResult> {
  let doc: unknown;
  try {
    const res = await fetchImpl(discoveryUrl(args.issuer), {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
      cache: "no-store",
    });
    if (!res.ok) return { ok: false, reason: `discovery answered HTTP ${res.status}` };
    doc = await res.json();
  } catch (err) {
    return { ok: false, reason: `discovery failed: ${err instanceof Error ? err.message : String(err)}` };
  }
  return endSessionUrlFrom(doc, args);
}
