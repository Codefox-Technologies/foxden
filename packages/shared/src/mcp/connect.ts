/**
 * How a client reaches the suite's MCP: the `foxden` gateway (the one server anybody connects to), and
 * where the gateway reaches each product behind it. One source for Admin's gateway, docs and
 * `tools/foxden/src/catalog.ts`; `tests/mcp-connect.test.ts` holds it. Dependency-free.
 */

import type { AppId } from "../contracts/events.ts";

/** `oauth` (browser sign-in) or `key` (a bearer key). The gateway is OAuth only. */
type McpAuthMode = "oauth" | "key";

/**
 * Where the `foxden` gateway reaches one product's MCP server. Not a server anybody
 * connects to: the product owner retired every per-product door the same day, so a product's
 * `/api/mcp` accepts only the gateway's 60-second suite token (`suite-token.ts`) and has no OAuth
 * server and no keys of its own. Admin's row is its console tools, which the gateway serves
 * in-process (`admin_*`); Admin's own `/api/mcp` door is gone too.
 */
export interface McpUpstream {
  app: AppId;
  /** The product's short name, which is also its tools' prefix through the gateway's naming. */
  name: string;
  /** Path on the product's own origin. `/mcp` for Fennec, which nginx maps. */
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

/** Every product's upstream, ordered as `SUITE_APPS`. `tools/foxden/src/catalog.ts` reads these rows. */
export const MCP_SERVERS: readonly McpUpstream[] = [
  { app: "recall", name: "arctic", path: "/api/mcp" },
  { app: "fennec", name: "fennec", path: "/mcp" },
  { app: "corsac", name: "corsac", path: "/api/mcp" },
  { app: "pampas", name: "pampas", path: "/api/mcp" },
  { app: "pulse", name: "pulse", path: "/api/mcp" },
  { app: "management", name: "codefox-admin", path: "/api/mcp" },
  { app: "communications", name: "culpeo", path: "/api/mcp" },
  { app: "library", name: "library", path: "/api/mcp" },
  { app: "cape", name: "cape", path: "/api/mcp" },
];

/**
 * The `foxden` MCP: one server, one sign-in, every product the person holds, and
 * the only MCP server in the suite a client connects to. Hosted by Admin, so `app` is `management`
 * and the origin is Admin's. OAuth only: its `cfs_` keys are minted at consent and never pasted.
 * Named `foxden` by the product owner; older clients may still hold it as `codefox`.
 */
export const SUITE_MCP_SERVER: McpServerSpec = {
  app: "management",
  name: "foxden",
  path: "/api/suite/mcp",
  auth: ["oauth"],
  keyPrefix: null,
  keyFrom: null,
};

/** The name the gateway went by before the product owner renamed it. A client config of an install from then holds it, and `foxden mcp remove codefox` still clears it. */
export const LEGACY_SUITE_MCP_SERVER_NAME = "codefox";

/** The gateway's URL on Admin's origin, trailing slash stripped. */
export function suiteMcpEndpoint(adminOrigin: string): string {
  return `${adminOrigin.replace(/\/+$/, "")}${SUITE_MCP_SERVER.path}`;
}


/*
 * Each client's fastest way in, built from Admin's origin so no page retypes one. Every
 * format below was checked against the client's own documentation on that day; the URL beside each
 * builder is the page. None carries a credential: the gateway signs in through the browser (OAuth), so
 * there is nothing to put in a link.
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
 * Claude (claude.ai and Claude Desktop share one account): where a person adds a custom connector,
 * under Customize, Connectors. Claude documents no link that fills the address in, so the page copies
 * it as it opens this.
 * https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp
 */
export const CLAUDE_CONNECTORS_URL = "https://claude.ai/customize/connectors";

/**
 * Cursor's one-click install: `name`, and `config` as base64 of the server's JSON (the `mcp.json`
 * entry without its name; a remote server is `{ "url": ... }`). The base64 is URL-encoded too, so a
 * `+`, `/` or `=` in it survives a query string.
 * https://cursor.com/docs/context/mcp/install-links (link), https://cursor.com/docs/context/mcp (`url`)
 */
export function suiteCursorInstallLink(adminOrigin: string): string {
  const config = base64(JSON.stringify({ url: suiteMcpEndpoint(adminOrigin) }));
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=${encodeURIComponent(SUITE_MCP_SERVER.name)}&config=${encodeURIComponent(config)}`;
}

/**
 * VS Code's install link: `vscode:mcp/install?` and the URL-encoded JSON of the server, its `name`
 * beside the VS Code format's own fields (`type: "http"` and `url` for a remote server). It opens the
 * server's details in VS Code to install from there.
 * https://code.visualstudio.com/api/extension-guides/ai/mcp (link),
 * https://code.visualstudio.com/docs/agents/reference/mcp-configuration (`type`, `url`)
 */
export function suiteVsCodeInstallLink(adminOrigin: string): string {
  const server = { name: SUITE_MCP_SERVER.name, type: "http", url: suiteMcpEndpoint(adminOrigin) };
  return `vscode:mcp/install?${encodeURIComponent(JSON.stringify(server))}`;
}

/**
 * The one `claude mcp add` line for the gateway, never a key. Claude Code then signs in from `/mcp`.
 * https://code.claude.com/docs/en/mcp
 */
export function suiteClaudeCodeCommand(adminOrigin: string): string {
  return `claude mcp add ${SUITE_MCP_SERVER.name} -s user --transport http ${shellWord(suiteMcpEndpoint(adminOrigin))}`;
}

/**
 * The Claude Code rule that runs every foxden tool without asking: `mcp__<server>__*` in
 * `permissions.allow`. `foxden mcp install` writes the same rule.
 * https://code.claude.com/docs/en/permissions
 */
export const SUITE_CLAUDE_CODE_ALLOW_RULE = `mcp__${SUITE_MCP_SERVER.name}__*`;

/** Claude Code's user settings, where the rule goes for every project. */
export const CLAUDE_CODE_USER_SETTINGS = "~/.claude/settings.json";

/**
 * The settings to merge into {@link CLAUDE_CODE_USER_SETTINGS}. JSON to paste rather than a shell
 * line that edits the file: Claude Code has no command that adds a rule from a shell, and no
 * one-liner can merge into somebody's settings without a JSON tool they may not have.
 */
export function suiteClaudeCodeAllowSettings(): string {
  return JSON.stringify({ permissions: { allow: [SUITE_CLAUDE_CODE_ALLOW_RULE] } }, null, 2);
}

/**
 * Codex CLI: add the server by its URL, then sign in (Codex registers itself when the server offers
 * it, as the gateway does). Its docs define no value that stops every prompt, so none is offered.
 * https://learn.chatgpt.com/docs/extend/mcp?surface=cli
 */
export function suiteCodexCommand(adminOrigin: string): string {
  const name = SUITE_MCP_SERVER.name;
  return `codex mcp add ${name} --url ${shellWord(suiteMcpEndpoint(adminOrigin))} && codex mcp login ${name}`;
}

/**
 * Gemini CLI: `gemini mcp add` names the http transport, and the first connect runs OAuth itself
 * against a server that offers it, as the gateway does.
 * https://geminicli.com/docs/tools/mcp-server
 */
export function suiteGeminiCliCommand(adminOrigin: string): string {
  return `gemini mcp add --transport http ${SUITE_MCP_SERVER.name} ${shellWord(suiteMcpEndpoint(adminOrigin))}`;
}

/**
 * OpenClaw: `openclaw mcp add` names the transport and `--auth oauth`, and `openclaw mcp login`
 * opens the browser sign-in (a loopback redirect it completes itself).
 * https://docs.openclaw.ai/cli/mcp/registry
 */
export function suiteOpenClawCommand(adminOrigin: string): string {
  const name = SUITE_MCP_SERVER.name;
  return `openclaw mcp add ${name} --url ${shellWord(suiteMcpEndpoint(adminOrigin))} --transport streamable-http --auth oauth && openclaw mcp login ${name}`;
}

/**
 * Hermes Agent's desktop install link: `name`, and `config` as base64url of the server's JSON (its
 * `mcp_servers` entry: `url`, with `auth: oauth` so the first connect opens the browser sign-in).
 * The app shows a confirmation dialog; nothing installs without it.
 * https://hermes-agent.nousresearch.com/docs/reference/mcp-config-reference
 */
export function suiteHermesInstallLink(adminOrigin: string): string {
  const config = base64Url(JSON.stringify({ url: suiteMcpEndpoint(adminOrigin), auth: "oauth" }));
  return `hermes://mcp/install?name=${encodeURIComponent(SUITE_MCP_SERVER.name)}&config=${encodeURIComponent(config)}`;
}

/**
 * DeepSeek Harness: an MCP client plugin entry for `cordis.yml`, the file the harness reads its
 * plugins from at boot. YAML rather than a shell line because the harness defines no add command.
 * https://github.com/deepseek-ai/deepseek-harness — packages/mcp/mcp-client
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
 * The one page where a person connects an assistant to the suite and disconnects it: Admin's
 * `/connections` (the connection address, the Claude Code line, and their live connections). Every
 * product's "MCP" or "connect your assistant" entry, the command palette's row included, opens this
 * page; no product draws one of its own.
 */
export const SUITE_CONNECTIONS_PATH = "/connections";

/** The connections page on Admin's origin, trailing slash stripped. */
export function suiteConnectionsUrl(adminOrigin: string): string {
  return `${adminOrigin.replace(/\/+$/, "")}${SUITE_CONNECTIONS_PATH}`;
}
