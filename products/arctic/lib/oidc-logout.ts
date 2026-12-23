/**
 * RP-Initiated Logout 1.0. Arctic keeps no ID token, so `client_id` is sent instead of `id_token_hint`, which
 * the spec allows. Without this the provider's own session would sign the person straight back in.
 */

const DISCOVERY_TIMEOUT_MS = 5_000;

export type EndSessionResult =
  | { ok: true; url: string }
  | { ok: false; reason: string };

/** OIDC Discovery 1.0, section 4. */
export function discoveryUrl(issuer: string): string {
  return `${issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`;
}

/**
 * The document must be for this issuer, and the endpoint https on the issuer's own origin, so a tampered
 * document cannot send the browser somewhere else.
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
