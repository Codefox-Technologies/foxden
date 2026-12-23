/** Shared-proxy configuration. Ports stay on loopback; only these named
 * routes are public. Arctic's bot API is never an upstream here. */
import { composeDollarUnescape } from "../../env/escape.ts";

export const ARCTIC_CONSOLE_PORT = 6080;
export type TlsMode = "public" | "internal";

/** An existing installation keeps its CA choice, including during domain moves. */
export function savedTlsMode(caddyfile: string | null): TlsMode {
  if (caddyfile === null) return "public";
  const match = /^# foxden-tls: (\S+)$/m.exec(caddyfile);
  if (match) {
    if (match[1] === "public" || match[1] === "internal") return match[1];
    throw new Error("Shared ingress has an unknown saved TLS mode; refusing to replace its certificate policy.");
  }
  if (/\blocal_certs\b|\btls\s+internal\b/.test(caddyfile)) {
    throw new Error("Shared ingress has a custom internal CA configuration. Record and review its certificate policy before running init.");
  }
  return "public";
}

export function resolveTlsMode(requested: string | undefined, caddyfile: string | null): TlsMode {
  if (requested !== undefined && requested !== "public" && requested !== "internal") {
    throw new Error("--tls-mode must be public or internal.");
  }
  const saved = savedTlsMode(caddyfile);
  if (caddyfile !== null && requested !== undefined && requested !== saved) {
    throw new Error("Changing an installed TLS mode requires a certificate migration. init preserves the existing CA policy.");
  }
  return requested ?? saved;
}

export interface IngressRoute {
  pathPrefix: string;
  upstreamPort: number;
}

export type ArcticGate =
  | { kind: "basic"; user: string; hash: string }
  | { kind: "session" };

export interface IngressSite {
  host: string;
  upstreamPort: number;
  routes?: readonly IngressRoute[];
  arctic?: ArcticGate;
  /** Where Caddy asks this site's upstream before fetching a certificate for a host no site names (the manifest's
   * `ingress.onDemand.ask`), and the secret that ends the address (its `keyEnv`, as the product's `.env` holds it or
   * as this run made it): with both, the file ends in one catch-all site sending such hosts there. */
  onDemand?: { ask: string; key: string };
}

/** Only the literal off removes Basic Auth. An unconfigured app must never
 * inherit an open front door when moved behind the shared proxy. */
export function arcticGate(values: ReadonlyMap<string, string>): ArcticGate {
  if (values.get("ARCTIC_BASIC_AUTH_GATE") === "off") {
    const sessionSecret = values.get("AUTH_SECRET") || values.get("NEXTAUTH_SECRET");
    const provider = values.get("CODEFOX_AUTH_ISSUER") ||
      (values.get("AUTH_GOOGLE_ID") && values.get("AUTH_GOOGLE_SECRET")) ||
      (values.get("AUTH_OIDC_ID") && values.get("AUTH_OIDC_SECRET") && values.get("AUTH_OIDC_ISSUER"));
    if (!sessionSecret?.trim() || !provider?.trim()) {
      throw new Error("Arctic shared ingress: Basic Auth is off but app sign-in is not configured. Configure sign-in before removing the edge gate.");
    }
    return { kind: "session" };
  }
  const user = values.get("ARCTIC_BASIC_AUTH_USER") ?? "";
  const hash = composeDollarUnescape(values.get("ARCTIC_BASIC_AUTH_HASH") ?? "");
  if (!/^[A-Za-z0-9_.@-]{1,128}$/.test(user) || !/^\$2[aby]\$(0[4-9]|[12][0-9]|3[01])\$[A-Za-z0-9./]{53}$/.test(hash)) {
    throw new Error("Arctic shared ingress: a valid Basic Auth username and bcrypt hash are required while the edge gate is on.");
  }
  return { kind: "basic", user, hash };
}

export function checkedIngressHost(host: string): string {
  if (host.length > 253 || !host.includes(".") || !host.split(".").every((label) =>
    /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label))) {
    throw new Error("Shared ingress requires a bare DNS hostname without a port, path or configuration directives.");
  }
  return host;
}

function checkedPort(port: number): number {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Shared ingress requires a valid loopback port.");
  return port;
}

/** Arctic's routes that machines call, each checking the caller's own credential: the other apps' signatures, and the
 * sealed channel a Google or Microsoft calendar notice carries. */
export const ARCTIC_MACHINE_PATHS = [
  "/api/admin/update", "/api/suite/call", "/api/suite/tools", "/api/suite/read",
  "/api/webhooks/calendar/google", "/api/webhooks/calendar/microsoft",
] as const;

/** The snippet every product site imports: what a browser is shown when the app behind an address does not answer. */
const NOT_ANSWERING_SNIPPET = "foxden_not_answering";

/** A stopped or restarting app, including Admin stopped in the middle of somebody's sign-in, was Caddy's 502 with an
 * empty body: a blank page. This is a plain page in its place, said without a product name (the proxy cannot know
 * which app a person meant) and with nothing to load. 503 and no-store, so nothing keeps it once the app is back.
 * Only Caddy's own errors reach it: an app that answers, whatever its status, is passed through unchanged. */
const NOT_ANSWERING_PAGE = [
  "<!doctype html>",
  '<html lang="en">',
  "<head>",
  '<meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  '<meta name="color-scheme" content="light dark">',
  "<title>Not answering right now</title>",
  "<style>",
  ":root { --bg: #f6f5f2; --card: #ffffff; --line: #e2e0da; --text: #1c1c1a; --muted: #5a5954; }",
  "@media (prefers-color-scheme: dark) { :root { --bg: #141413; --card: #1e1e1c; --line: #33322e; --text: #f0efea; --muted: #b0aea6; } }",
  'body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--bg); color: var(--text); font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }',
  "main { box-sizing: border-box; width: min(100% - 32px, 480px); padding: 28px; background: var(--card); border: 1px solid var(--line); border-radius: 12px; }",
  "h1 { margin: 0 0 8px; font-size: 20px; line-height: 1.3; }",
  "p { margin: 0; color: var(--muted); }",
  "</style>",
  "</head>",
  "<body>",
  "<main>",
  "<h1>This app is not answering right now</h1>",
  "<p>It may be restarting. Try again in a minute. If it stays like this, tell the person who runs your Foxden.</p>",
  "</main>",
  "</body>",
  "</html>",
];

function notAnsweringSnippet(): string {
  return [
    `(${NOT_ANSWERING_SNIPPET}) {`,
    "\thandle_errors 502 503 504 {",
    '\t\theader Content-Type "text/html; charset=utf-8"',
    '\t\theader Cache-Control "no-store"',
    "\t\trespond <<HTML",
    ...NOT_ANSWERING_PAGE.map((line) => `\t\t\t${line}`),
    "\t\t\tHTML 503",
    "\t}",
    "}",
  ].join("\n");
}

const IMPORT_NOT_ANSWERING = `\timport ${NOT_ANSWERING_SNIPPET}`;

/** No compression or buffering here: transcript events and assistant
 * WebSockets must keep streaming. Caddy handles the WebSocket upgrade. */
function arcticBlock(site: IngressSite, gate: ArcticGate): string[] {
  if (site.upstreamPort !== 3000 || site.routes?.length) throw new Error("Arctic shared ingress uses only the app and assistant console routes.");
  return [
    `${site.host} {`,
    IMPORT_NOT_ANSWERING,
    // These exact machine endpoints check their own credential, which no site password can stand in for: a signature by
    // Admin or another app (update, suite/call), the foxden gateway's token (suite/tools) and a Library reader token
    // Admin minted (suite/read). Gated, Admin and the other apps could not reach Arctic at all.
    // All other paths, including the assistant console, retain the edge gate.
    ...(gate.kind === "basic" ? [
      "\t@human {", `\t\tnot path ${ARCTIC_MACHINE_PATHS.join(" ")}`, "\t}",
      "\tbasic_auth @human {", `\t\t${gate.user} ${gate.hash}`, "\t}",
    ] : []),
    "\trequest_body {", "\t\tmax_size 25MB", "\t}",
    "\thandle_path /bot-connect/* {",
    // The shared site password never grants access to an administrator's browser.
    "\t\tforward_auth 127.0.0.1:3000 {",
    "\t\t\turi /api/connect/authz",
    // The auth probe is an ordinary GET, even for a WebSocket handshake.
    "\t\t\theader_up -Connection", "\t\t\theader_up -Upgrade", "\t\t}",
    `\t\treverse_proxy 127.0.0.1:${ARCTIC_CONSOLE_PORT}`, "\t}",
    "\thandle {", "\t\treverse_proxy 127.0.0.1:3000", "\t}", "}",
  ];
}

/** An address a domain move left behind: it answers with a redirect to the same path on the address that replaced it. */
export interface IngressRedirect {
  from: string;
  to: string;
}

/** The redirects an earlier move wrote, read back from their marker lines, so a later rewrite (another move, a
 * product added by `init`) keeps the old addresses answering. */
export function savedRedirects(caddyfile: string | null): IngressRedirect[] {
  if (caddyfile === null) return [];
  const bare = (host: string): boolean => {
    try { return checkedIngressHost(host) === host; } catch { return false; }
  };
  // A marker somebody edited into something that is not two hostnames is not a redirect: it is left out, not obeyed.
  return [...caddyfile.matchAll(/^# foxden-redirect: (\S+) -> (\S+)$/gm)]
    .map((m) => ({ from: m[1]!, to: m[2]! }))
    .filter((r) => bare(r.from) && bare(r.to));
}

/** One old address. 307, not 301 or 308: the method and body are kept, and a browser does not remember it, so a
 * suite that moves back is not sent round in a circle. */
function redirectBlock(redirect: IngressRedirect): string {
  return [
    `# foxden-redirect: ${redirect.from} -> ${redirect.to}`,
    `${redirect.from} {`,
    `\tredir https://${redirect.to}{uri} 307`,
    "}",
  ].join("\n");
}

export function ingressCaddyfile(
  sites: readonly IngressSite[],
  acmeEmail: string,
  tlsMode: TlsMode = "public",
  /** Old addresses that redirect to a new one. One that names a host a product is served at is dropped: the product wins. */
  redirects: readonly IngressRedirect[] = [],
): string {
  if (tlsMode !== "public" && tlsMode !== "internal") throw new Error("Shared ingress has an invalid TLS mode.");
  if (tlsMode === "public" && (!/^[A-Za-z0-9_.+@-]+$/.test(acmeEmail) || !acmeEmail.includes("@"))) throw new Error("Shared ingress requires an ACME email address.");
  const hosts = new Set<string>();
  const blocks = sites.map((site) => {
    checkedIngressHost(site.host);
    const key = site.host.toLowerCase();
    if (hosts.has(key)) throw new Error("Shared ingress cannot assign one hostname to two apps.");
    hosts.add(key);
    checkedPort(site.upstreamPort);
    if (site.arctic) {
      // Validate typed inputs too: the type is not a security boundary.
      const gate = site.arctic.kind === "basic" ? arcticGate(new Map([
        ["ARCTIC_BASIC_AUTH_USER", site.arctic.user], ["ARCTIC_BASIC_AUTH_HASH", site.arctic.hash],
      ])) : site.arctic;
      return arcticBlock(site, gate).join("\n");
    }
    const routes = site.routes ?? [];
    if (routes.length === 0) return [`${site.host} {`, IMPORT_NOT_ANSWERING, `\treverse_proxy 127.0.0.1:${site.upstreamPort}`, "}"].join("\n");
    return [
      `${site.host} {`,
      IMPORT_NOT_ANSWERING,
      ...routes.flatMap((route) => {
        if (!/^\/[A-Za-z0-9_./-]*$/.test(route.pathPrefix)) throw new Error("Shared ingress has an invalid route prefix.");
        return [`\thandle ${route.pathPrefix}* {`, `\t\treverse_proxy 127.0.0.1:${checkedPort(route.upstreamPort)}`, "\t}"];
      }),
      "\thandle {", `\t\treverse_proxy 127.0.0.1:${site.upstreamPort}`, "\t}", "}",
    ].join("\n");
  });
  const moved = redirects.flatMap((redirect) => {
    const from = checkedIngressHost(redirect.from).toLowerCase();
    const to = checkedIngressHost(redirect.to).toLowerCase();
    if (hosts.has(from) || from === to) return [];
    hosts.add(from);
    return [redirectBlock({ from, to })];
  });
  const onDemand = onDemandOf(sites);
  const asking = onDemand ? askLines(onDemand) : [];
  const global = tlsMode === "internal"
    ? ["# foxden-tls: internal", "{", "\tlocal_certs", ...asking, "}"].join("\n")
    : ["{", `\temail ${acmeEmail}`, ...asking, "}"].join("\n");
  return [global, notAnsweringSnippet(), ...blocks, ...moved, ...(onDemand ? [catchAllBlock(onDemand, tlsMode)] : [])].join("\n\n") + "\n";
}

/** The one site whose upstream answers Caddy's ask, or null. Two would send the same unknown host to two apps. */
function onDemandOf(sites: readonly IngressSite[]): { ask: string; key: string; upstreamPort: number } | null {
  const asking = sites.filter((site) => site.onDemand !== undefined);
  if (asking.length === 0) return null;
  if (asking.length > 1) throw new Error("Shared ingress can send unknown hosts to one app only.");
  const site = asking[0]!;
  if (!/^\/[A-Za-z0-9_./-]+$/.test(site.onDemand!.ask)) throw new Error("Shared ingress has an invalid on-demand ask path.");
  // A path segment of the ask's address, compared by the product in constant time: letters, digits, - and _ only.
  if (!ON_DEMAND_KEY.test(site.onDemand!.key)) throw new Error("Shared ingress has an invalid on-demand key.");
  return { ask: site.onDemand!.ask, key: site.onDemand!.key, upstreamPort: checkedPort(site.upstreamPort) };
}

/** What an on-demand key looks like: `foxden install` makes 64 hex characters. */
export const ON_DEMAND_KEY = /^[A-Za-z0-9_-]{32,128}$/;

/** The global block's lines that make Caddy ask before each on-demand certificate: the app's door, its secret last. */
const askLines = (o: { ask: string; key: string; upstreamPort: number }): string[] => ["\ton_demand_tls {", `\t\task http://127.0.0.1:${o.upstreamPort}${o.ask}/${o.key}`, "\t}"];

/** Marks the catch-all, so a rewrite can tell it is there. */
const CATCH_ALL_MARK = "# foxden-on-demand: hosts the box does not name, each certificate fetched on its first visit once the app's ask says yes";

/** Any host no site above names, over https, sent to the app whose ask approved its certificate (Caddy asks before it
 * fetches one, so a host the app never added gets none and its handshake fails). */
function catchAllBlock(onDemand: { upstreamPort: number }, tlsMode: TlsMode): string {
  return [
    CATCH_ALL_MARK,
    "https:// {",
    IMPORT_NOT_ANSWERING,
    tlsMode === "internal" ? "\ttls internal {" : "\ttls {",
    "\t\ton_demand",
    "\t}",
    `\treverse_proxy 127.0.0.1:${onDemand.upstreamPort}`,
    "}",
  ].join("\n");
}

/** Whether a Caddyfile already sends unknown hosts to an app (an older init wrote none). */
export const hasCatchAll = (caddyfile: string | null): boolean => caddyfile !== null && caddyfile.includes(CATCH_ALL_MARK);

/**
 * A Caddyfile an older `init` wrote, with the catch-all a newer manifest asks for added (`foxden update`): the ask
 * inside its global block, the site at the end, everything else as it was. Unchanged when it is already there.
 */
export function withCatchAll(caddyfile: string, site: Pick<IngressSite, "upstreamPort" | "onDemand">): string {
  if (hasCatchAll(caddyfile)) return caddyfile;
  const onDemand = onDemandOf([{ host: "unused.invalid", ...site }]);
  if (onDemand === null) return caddyfile;
  const lines = caddyfile.split("\n");
  // The global block is the file's first: an optional TLS marker, then `{` alone on its line, closed by `}` alone.
  const open = lines.findIndex((line) => !line.startsWith("#") && line.trim() !== "");
  const close = lines.indexOf("}", open);
  if (open < 0 || lines[open] !== "{" || close < 0) throw new Error("Shared ingress has no global block foxden wrote; add the on-demand site by hand or run foxden install.");
  lines.splice(close, 0, ...askLines(onDemand));
  return `${lines.join("\n").replace(/\n+$/, "")}\n\n${catchAllBlock(onDemand, savedTlsMode(caddyfile))}\n`;
}
