/**
 * Redirect URIs a code may be handed to: http loopback (RFC 8252 §7.3), a private-use scheme (§7.1), and an https
 * callback.
 * What keeps a stranger's callback from receiving a code is the consent screen, not this list: the page names the
 * host, and an unfamiliar one (`isUnfamiliarMcpRedirectUri`) needs a ticked box, which `decideAuthorization`
 * enforces.
 * Refused outright: schemes a browser runs or reads locally, plain http off the loopback, credentials in the URI,
 * and a fragment.
 */
export const CLAUDE_MCP_REDIRECT_URIS: readonly string[] = [
  "https://claude.ai/api/mcp/auth_callback",
  "https://claude.com/api/mcp/auth_callback",
  // VS Code's hosted relay, named in its client metadata document.
  "https://vscode.dev/redirect",
];

/** Schemes that are never an app's callback: a browser runs, reads or sends them itself. */
const REFUSED_SCHEMES: ReadonlySet<string> = new Set([
  "javascript:",
  "vbscript:",
  "data:",
  "blob:",
  "file:",
  "filesystem:",
  "about:",
  "view-source:",
  "ws:",
  "wss:",
  "ftp:",
  "mailto:",
  "tel:",
  "sms:",
]);

function isLoopbackHttpUrl(u: URL): boolean {
  if (u.protocol !== "http:") return false;
  // WHATWG URL keeps IPv6 hosts bracketed ("[::1]"), so compare that form.
  return u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]";
}

export function isAllowedMcpRedirectUri(uri: string): boolean {
  if (CLAUDE_MCP_REDIRECT_URIS.includes(uri)) return true;
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.username || u.password || u.hash || uri.includes("#")) return false;
  if (isLoopbackHttpUrl(u)) return true;
  if (u.protocol === "https:") return u.hostname.length > 0;
  if (u.protocol === "http:") return false;
  return /^[a-z][a-z0-9+.-]*:$/.test(u.protocol) && !REFUSED_SCHEMES.has(u.protocol);
}

/**
 * Not loopback, not on `CLAUDE_MCP_REDIRECT_URIS`, not on a trusted origin: every other https callback, whatever
 * host serves the client's document, and every private-use scheme, since any app can claim one. Consent then needs
 * a checkbox naming `redirectDisplayTarget(uri)`.
 */
export function isUnfamiliarMcpRedirectUri(uri: string, trustedOrigins: readonly string[] = []): boolean {
  if (CLAUDE_MCP_REDIRECT_URIS.includes(uri)) return false;
  if (isTrustedRelyingPartyRedirectUri(uri, trustedOrigins)) return false;
  try {
    return !isLoopbackHttpUrl(new URL(uri));
  } catch {
    return true;
  }
}

/** The host of an https or loopback callback, or an app's scheme and host (`cursor://anysphere.cursor-mcp`). */
export function redirectDisplayTarget(uri: string): string {
  try {
    const u = new URL(uri);
    if (u.protocol === "https:" || u.protocol === "http:") return u.host;
    return u.host ? `${u.protocol}//${u.host}` : u.protocol.slice(0, -1);
  } catch {
    return uri;
  }
}

/**
 * A loopback redirect may vary port and spelling (localhost / 127.0.0.1 / [::1]); every other component must
 * match. Hosted callbacks stay exact.
 */
export function matchesRegisteredMcpRedirectUri(
  registeredUris: readonly string[],
  requestedUri: string
): boolean {
  if (registeredUris.includes(requestedUri)) return true;

  let requested: URL;
  try {
    requested = new URL(requestedUri);
  } catch {
    return false;
  }
  if (!isLoopbackHttpUrl(requested)) return false;

  return registeredUris.some((registeredUri) => {
    let registered: URL;
    try {
      registered = new URL(registeredUri);
    } catch {
      return false;
    }
    return (
      isLoopbackHttpUrl(registered) &&
      registered.protocol === requested.protocol &&
      registered.pathname === requested.pathname &&
      registered.search === requested.search &&
      registered.username === requested.username &&
      registered.password === requested.password &&
      registered.hash === requested.hash
    );
  });
}

/** Redemption match: same callback as issuance, port included; only the loopback spelling may differ. */
export function matchesMcpGrantRedirectUri(
  authorizedUri: string,
  redemptionUri: string
): boolean {
  if (authorizedUri === redemptionUri) return true;

  let authorized: URL;
  let redemption: URL;
  try {
    authorized = new URL(authorizedUri);
    redemption = new URL(redemptionUri);
  } catch {
    return false;
  }

  return (
    isLoopbackHttpUrl(authorized) &&
    isLoopbackHttpUrl(redemption) &&
    authorized.protocol === redemption.protocol &&
    authorized.port === redemption.port &&
    authorized.pathname === redemption.pathname &&
    authorized.search === redemption.search &&
    authorized.username === redemption.username &&
    authorized.password === redemption.password &&
    authorized.hash === redemption.hash
  );
}

/**
 * An exact https URI on an origin the operator named as a trusted relying party. Only for clients an operator
 * creates by hand as confidential: DCR and CIMD never take this path.
 */
export function isTrustedRelyingPartyRedirectUri(uri: string, trustedOrigins: readonly string[]): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  return (
    u.protocol === "https:" &&
    !u.username &&
    !u.password &&
    !u.hash &&
    u.pathname.length > 1 &&
    trustedOrigins.includes(u.origin)
  );
}
