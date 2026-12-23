/**
 * How a client reaches the suite's MCP: the `foxden` gateway, the only server. Read by Admin's gateway, the docs
 * and `tools/foxden/src/catalog.ts`. Dependency-free.
 */

import type { AppId } from "../contracts/events.ts";

/** `oauth` (browser sign-in) or `key` (a bearer key). The gateway is OAuth only. */
type McpAuthMode = "oauth" | "key";

/**
 * Where the gateway reaches one product's tools. Not a server anybody connects to: `TOOL_ENDPOINT_PATH` accepts
 * only the gateway's 60-second suite token. Admin's tools are served in-process. The names are also the client
 * entries `foxden mcp install` removes from a machine that still holds one.
 */
/** `serveToolEndpoint` in `server.ts`. */
export const TOOL_ENDPOINT_PATH = "/api/suite/tools";

export interface McpUpstream {
  app: AppId;
  /** The product's short name, which is also its tools' prefix through the gateway's naming. */
  name: string;
  /** Path on the product's own origin. */
  path: string;
}

/** The one server a person connects to. */
export interface McpServerSpec extends McpUpstream {
  auth: readonly McpAuthMode[];
  /** Minted key prefix; null on an OAuth-only server. */
  keyPrefix: string | null;
  /** Where a key is minted; null when there is none. */
  keyFrom: string | null;
}

/** Ordered as `SUITE_APPS`. */
export const TOOL_BACKENDS: readonly McpUpstream[] = [
  { app: "recall", name: "arctic", path: TOOL_ENDPOINT_PATH },
  { app: "fennec", name: "fennec", path: TOOL_ENDPOINT_PATH },
  { app: "corsac", name: "corsac", path: TOOL_ENDPOINT_PATH },
  { app: "pampas", name: "pampas", path: TOOL_ENDPOINT_PATH },
  { app: "pulse", name: "pulse", path: TOOL_ENDPOINT_PATH },
  { app: "management", name: "codefox-admin", path: TOOL_ENDPOINT_PATH },
  { app: "communications", name: "culpeo", path: TOOL_ENDPOINT_PATH },
  { app: "library", name: "library", path: TOOL_ENDPOINT_PATH },
  { app: "cape", name: "cape", path: TOOL_ENDPOINT_PATH },
  { app: "sechura", name: "sechura", path: TOOL_ENDPOINT_PATH },
  { app: "growth", name: "growth", path: TOOL_ENDPOINT_PATH },
];

/**
 * Hosted by Admin, so `app` is `management`. OAuth only: its `cfs_` keys are minted at consent and never pasted.
 * Older clients may still hold it as `codefox`.
 */
export const SUITE_MCP_SERVER: McpServerSpec = {
  app: "management",
  name: "foxden",
  path: "/api/suite/mcp",
  auth: ["oauth"],
  keyPrefix: null,
  keyFrom: null,
};

/** The gateway's earlier name. Older client configs still hold it, and `foxden mcp remove codefox` clears it. */
export const LEGACY_SUITE_MCP_SERVER_NAME = "codefox";

/** The gateway's URL on Admin's origin, trailing slash stripped. */
export function suiteMcpEndpoint(adminOrigin: string): string {
  return `${adminOrigin.replace(/\/+$/, "")}${SUITE_MCP_SERVER.path}`;
}


/*
 * Each client's fastest way in, in the format its own documentation gives at the URL beside each builder. None
 * carries a credential: the gateway signs in through the browser.
 */

/** A shell word for a URL: bare when every character is inert in bash and zsh, single-quoted otherwise. */
function shellWord(value: string): string {
  return /^[A-Za-z0-9._:/%+@,=-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Base64 of UTF-8 text, in a browser or in Node (both have `btoa` and `TextEncoder`). */
function base64(text: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Base64url of UTF-8 text (RFC 4648 §5, unpadded), for a query string a client decodes itself. */
function base64Url(text: string): string {
  return base64(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Where a person adds a custom connector. Claude documents no link that fills the address in, so the page copies
 * it as it opens this.
 * https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp
 */
export const CLAUDE_CONNECTORS_URL = "https://claude.ai/customize/connectors";

/**
 * `name`, and `config` as base64 of the server's JSON, URL-encoded so a `+`, `/` or `=` survives a query string.
 * https://cursor.com/docs/context/mcp/install-links
 */
export function suiteCursorInstallLink(adminOrigin: string): string {
  const config = base64(JSON.stringify({ url: suiteMcpEndpoint(adminOrigin) }));
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=${encodeURIComponent(SUITE_MCP_SERVER.name)}&config=${encodeURIComponent(config)}`;
}

/**
 * `vscode:mcp/install?` and the URL-encoded JSON of the server, its `name` beside VS Code's own fields.
 * https://code.visualstudio.com/api/extension-guides/ai/mcp
 */
export function suiteVsCodeInstallLink(adminOrigin: string): string {
  const server = { name: SUITE_MCP_SERVER.name, type: "http", url: suiteMcpEndpoint(adminOrigin) };
  return `vscode:mcp/install?${encodeURIComponent(JSON.stringify(server))}`;
}

/**
 * Runs every foxden tool without asking, from `permissions.allow`. `foxden mcp install` writes the same rule.
 * https://code.claude.com/docs/en/permissions
 */
export const SUITE_CLAUDE_CODE_ALLOW_RULE = `mcp__${SUITE_MCP_SERVER.name}__*`;

/** Claude Code's user settings, where the rule goes for every project. */
export const CLAUDE_CODE_USER_SETTINGS = "~/.claude/settings.json";

/**
 * JSON to merge into {@link CLAUDE_CODE_USER_SETTINGS}, not a shell line: Claude Code has no command that adds a
 * rule, and a one-liner cannot merge safely.
 */
export function suiteClaudeCodeAllowSettings(): string {
  return JSON.stringify({ permissions: { allow: [SUITE_CLAUDE_CODE_ALLOW_RULE] } }, null, 2);
}

/**
 * Add the server by its URL, then sign in. Codex documents no value that stops every prompt, so none is offered.
 * https://learn.chatgpt.com/docs/extend/mcp?surface=cli
 */
export function suiteCodexCommand(adminOrigin: string): string {
  const name = SUITE_MCP_SERVER.name;
  return `codex mcp add ${name} --url ${shellWord(suiteMcpEndpoint(adminOrigin))} && codex mcp login ${name}`;
}

/**
 * `add` names the transport and `--auth oauth`; `login` opens the browser sign-in.
 * https://docs.openclaw.ai/cli/mcp/registry
 */
export function suiteOpenClawCommand(adminOrigin: string): string {
  const name = SUITE_MCP_SERVER.name;
  return `openclaw mcp add ${name} --url ${shellWord(suiteMcpEndpoint(adminOrigin))} --transport streamable-http --auth oauth && openclaw mcp login ${name}`;
}

/**
 * `name`, and `config` as base64url of the server's `mcp_servers` entry, with `auth: oauth` so the first connect
 * opens the browser sign-in. https://hermes-agent.nousresearch.com/docs/reference/mcp-config-reference
 */
export function suiteHermesInstallLink(adminOrigin: string): string {
  const config = base64Url(JSON.stringify({ url: suiteMcpEndpoint(adminOrigin), auth: "oauth" }));
  return `hermes://mcp/install?name=${encodeURIComponent(SUITE_MCP_SERVER.name)}&config=${encodeURIComponent(config)}`;
}

/**
 * A plugin entry for `cordis.yml`: YAML, because the harness defines no add command.
 * https://github.com/deepseek-ai/deepseek-harness (packages/mcp/mcp-client)
 */
export function suiteDeepSeekHarnessSnippet(adminOrigin: string): string {
  return [
    "- id: mcp-foxden",
    "  name: '@deepseek-ai/dsh-mcp-client'",
    "  config:",
    `    serverName: ${SUITE_MCP_SERVER.name}`,
    "    transport: streamable-http",
    `    url: ${suiteMcpEndpoint(adminOrigin)}`,
  ].join("\n");
}

/**
 * Admin's page where a person connects and disconnects an assistant. Every product's entry opens it; no product
 * draws one of its own.
 */
export const SUITE_CONNECTIONS_PATH = "/connections";

/** On Admin's origin, trailing slash stripped. */
export function suiteConnectionsUrl(adminOrigin: string): string {
  return `${adminOrigin.replace(/\/+$/, "")}${SUITE_CONNECTIONS_PATH}`;
}
