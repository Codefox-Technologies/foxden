/**
 * Redirect URIs an MCP OAuth server may hand a code to. Every MCP client in use
 * names one of three kinds, and each is accepted ("every client,
 * not only Claude"):
 *
 *  - **http loopback** (RFC 8252 §7.3): Claude Code, VS Code, Zed, Goose, most CLIs.
 *  - **a private-use scheme** (RFC 8252 §7.1): Cursor (`cursor://`), VS Code
 *    (`vscode://`), Windsurf and other desktop apps.
 *  - **an https callback** on the client's own site: claude.ai, chatgpt.com,
 *    vscode.dev's relay, and any hosted client.
 *
 * What keeps a stranger's callback from receiving a teammate's code is not this
 * list but the consent screen: nothing is issued without the person pressing
 * Allow on a page that names the host the code is sent to and, for a callback
 * Codefox does not recognise (`isUnfamiliarMcpRedirectUri`), ticking a box
 * naming it, which `decideAuthorization` enforces on the server. The code is
 * bound to the client's PKCE verifier. Refused outright:
 * schemes a browser runs or reads locally (`javascript:`, `data:`, `file:`...),
 * plain http off the loopback, credentials in the URI, and a fragment
 * (RFC 6749 §3.1.2).
 */
export const CLAUDE_MCP_REDIRECT_URIS: readonly string[] = [
  "https://claude.ai/api/mcp/auth_callback",
  "https://claude.com/api/mcp/auth_callback",
  // VS Code's hosted relay: it hands the code on to the editor's own loopback
  // or vscode:// handler. Named in VS Code's client metadata document.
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
 * A callback Codefox does not recognise: anything that is not loopback, not on
 * the familiar list (`CLAUDE_MCP_REDIRECT_URIS`) and not on an origin the
 * operator trusts. That is every other https callback (where a stranger could
 * receive a teammate's code, whatever host serves the client's metadata
 * document) and every private-use scheme (any app can claim one). Consent needs
 * the person's explicit confirmation for these: a checkbox naming
 * `redirectDisplayTarget(uri)`, enforced by `decideAuthorization`. Loopback
 * lands on the person's own computer.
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

/**
 * Where a consent screen says the code goes: the host of an https or loopback
 * callback, the scheme and host of an app's own (`cursor://anysphere.cursor-mcp`).
 */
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
 * Registration match: a loopback redirect may vary port and spelling (localhost / 127.0.0.1 / [::1]);
 * every other component must match. Hosted callbacks stay exact.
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
 * An exact https redirect URI on an origin the operator has named as a trusted
 * relying party (a first-party server completing the consent on behalf of its
 * signed-in user, not a desktop or browser MCP client). Used only for clients an
 * operator creates by hand as confidential: DCR and CIMD never take this path.
 * No credentials or fragment in the URI, and the origin must match exactly.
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
