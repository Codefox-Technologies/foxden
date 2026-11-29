/** Global client files only: no client binary or shell profile is needed. foxden writes a URL and
 * never a credential (the `codefox` gateway signs in through the browser); an entry that already
 * carries headers, from before the per-product doors were retired, is kept or removed, never re-keyed.
 * Contracts: https://opencode.ai/config.json, https://developers.openai.com/codex/mcp and
 * https://cursor.com/docs/context/mcp (Cursor: `mcpServers.<name>.url` in `~/.cursor/mcp.json`, OAuth on its own).
 * Also Claude Code's user settings, for the one allow rule `foxden mcp install` writes beside the gateway
 * (https://code.claude.com/docs/en/permissions).
 */
import { dirname, isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { configHome, homeDir } from "../auth/credentials.ts";
import type { FsPort } from "../ports/fs.ts";
import type { Env } from "../term/capabilities.ts";

export type ConfigClient = "opencode" | "codex" | "cursor";
/** Only these diagnostics are safe to display; parser and I/O errors may carry secrets. */
export class McpConfigError extends Error {}
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
/** Where each client keeps its servers in its file. */
const SERVERS_KEY: Record<ConfigClient, string> = { opencode: "mcp", codex: "mcp_servers", cursor: "mcpServers" };

export async function clientConfigPath(client: ConfigClient, env: Env, fs: FsPort): Promise<string> {
  const home = homeDir(env);
  const base = client === "codex" ? env.CODEX_HOME ?? (home ? join(home, ".codex") : undefined)
    : client === "cursor" ? (home ? join(home, ".cursor") : undefined)
    : configHome(env) ?? undefined;
  if (!base || !isAbsolute(base)) throw new McpConfigError("Set an absolute HOME, XDG_CONFIG_HOME (OpenCode) or CODEX_HOME (Codex) before installing.");
  const path = client === "codex" ? join(base, "config.toml") : client === "cursor" ? join(base, "mcp.json") : join(base, "opencode", "opencode.json");
  await fs.assertSafeConfig?.(path);
  if (client === "opencode") {
    const jsonc = `${path}c`;
    await fs.assertSafeConfig?.(jsonc);
    if (env.OPENCODE_CONFIG || env.OPENCODE_CONFIG_CONTENT || env.OPENCODE_CONFIG_DIR || await fs.exists(jsonc)) {
      throw new McpConfigError("OpenCode has JSONC or a config override. Edit that active config manually (mcp.<name>: type remote, url). No shadow opencode.json was written; quit and restart OpenCode after setup.");
    }
  }
  return path;
}

function parseConfig(client: ConfigClient, text: string): Record<string, unknown> {
  try {
    const doc: unknown = client === "codex" ? Bun.TOML.parse(text) : JSON.parse(text);
    if (!object(doc)) throw new Error();
    const servers = doc[SERVERS_KEY[client]];
    if (servers !== undefined && !object(servers)) throw new Error();
    return doc;
  } catch {
    // Parser diagnostics can include entire source lines, including credentials.
    throw new McpConfigError(`Invalid ${client} config. Repair its JSON object/TOML manually before retrying; nothing was overwritten.`);
  }
}

export async function readClientServers(fs: FsPort, path: string, client: ConfigClient): Promise<Map<string, string | null>> {
  await fs.assertSafeConfig?.(path);
  if (!await fs.exists(path)) return new Map();
  const doc = parseConfig(client, await fs.readFile(path));
  return new Map(Object.entries((doc[SERVERS_KEY[client]] ?? {}) as Record<string, unknown>)
    .map(([name, entry]) => [name, object(entry) && entry.enabled !== false && typeof entry.url === "string" ? entry.url : null]));
}

/** Whether `next` keeps the origin of `previous`, an entry's old url; anything unresolvable is a different origin. */
function sameOrigin(previous: unknown, next: string): boolean {
  try {
    const oldUrl = new URL(typeof previous === "string" ? previous : "");
    return oldUrl.origin !== "null" && oldUrl.origin === new URL(next).origin;
  } catch { return false; /* Unresolved/invalid origins must not forward credentials either. */ }
}

/** Codex edits only our exact managed block. Parse before AND after, and prove that
 * deleting the block deletes only this server: header-looking lines inside TOML
 * strings, quoted/dotted tables and altered blocks must never eat other settings. */
export function mergeClientConfig(client: ConfigClient, existing: string | null, name: string, url: string | null): string {
  const text = existing ?? (client === "codex" ? "" : "{}");
  const doc = parseConfig(client, text);
  if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new McpConfigError("Invalid MCP server name.");
  const entry = { url };
  if (client === "opencode") {
    const servers = { ...(doc.mcp as Record<string, unknown> | undefined) };
    const held = servers[name];
    if (held !== undefined && (!object(held) || held.type !== "remote")) throw new McpConfigError("MCP name is already used by a non-remote entry; edit it manually before retrying.");
    if (url === null) delete servers[name];
    else {
      if (object(held) && (held.headers !== undefined ||
        (object(held.oauth) && (held.oauth.clientId !== undefined || held.oauth.clientSecret !== undefined)))) {
        // Credentials (including custom headers) belong to the old origin.
        if (!sameOrigin(held.url, url)) throw new McpConfigError("Refusing to move an OpenCode entry with headers or OAuth credentials to another or unresolved origin. Explicitly remove the existing entry and re-authenticate for the new origin, or edit it manually; no credentials were forwarded.");
      }
      servers[name] = { ...(held as object | undefined), type: "remote", url };
    }
    return `${JSON.stringify({ $schema: "https://opencode.ai/config.json", ...doc, mcp: servers }, null, 2)}\n`;
  }
  if (client === "cursor") {
    // A remote entry is `url` (with optional `headers` and a static-client `auth`); stdio is `command`.
    const servers = { ...(doc.mcpServers as Record<string, unknown> | undefined) };
    const held = servers[name];
    if (held !== undefined && (!object(held) || typeof held.url !== "string")) throw new McpConfigError("MCP name is already used by a Cursor entry that is not a url server; edit it manually before retrying.");
    if (url === null) delete servers[name];
    else {
      if (object(held) && (held.headers !== undefined || held.auth !== undefined) && !sameOrigin(held.url, url)) {
        throw new McpConfigError("Refusing to move a Cursor entry with headers or OAuth credentials to another or unresolved origin. Explicitly remove the existing entry and re-authenticate for the new origin, or edit it manually; no credentials were forwarded.");
      }
      servers[name] = { ...(held as object | undefined), url };
    }
    return `${JSON.stringify({ ...doc, mcpServers: servers }, null, 2)}\n`;
  }
  const begin = `# foxden:mcp:${name}:begin\n`;
  const end = `# foxden:mcp:${name}:end\n`;
  const start = text.indexOf(begin);
  const finish = text.indexOf(end);
  let outside = text;
  const servers = { ...(doc.mcp_servers as Record<string, unknown> | undefined) };
  if (start !== -1 || finish !== -1) {
    if (start < 0 || finish < start || (start > 0 && text[start - 1] !== "\n") || text.indexOf(begin, start + 1) !== -1 || text.indexOf(end, finish + 1) !== -1) {
      throw new McpConfigError("Ambiguous foxden MCP block; repair it manually before retrying.");
    }
    const block = parseConfig(client, text.slice(start + begin.length, finish));
    const held = servers[name];
    if (!object(held) || typeof held.url !== "string" || Object.keys(held).some((k) => !["url", "http_headers"].includes(k)) ||
      (held.http_headers !== undefined && (!object(held.http_headers) || Object.keys(held.http_headers).join() !== "Authorization" || typeof held.http_headers.Authorization !== "string")) ||
      !isDeepStrictEqual(block, { mcp_servers: { [name]: held } })) {
      throw new McpConfigError("Modified foxden MCP block; preserve your custom settings by editing it manually.");
    }
    outside = text.slice(0, start) + text.slice(finish + end.length);
    delete servers[name];
    const rest = parseConfig(client, outside);
    const expected: Record<string, unknown> = { ...doc, mcp_servers: servers };
    if (rest.mcp_servers === undefined && Object.keys(servers).length === 0) delete expected.mcp_servers;
    if (!isDeepStrictEqual(rest, expected)) throw new McpConfigError("Ambiguous TOML table boundaries; edit this server manually.");
  } else if (Object.hasOwn(servers, name)) {
    throw new McpConfigError("Codex MCP name exists outside a foxden block; edit that table manually instead of overwriting it.");
  }
  if (url === null) return outside;
  const block = `${begin}[mcp_servers.${name}]\nurl = ${JSON.stringify(url)}\n${end}`;
  const result = start === -1 ? `${outside}${outside && !outside.endsWith("\n") ? "\n" : ""}${block}`
    : `${outside.slice(0, start)}${block}${outside.slice(start)}`;
  const parsed = parseConfig(client, result);
  if (!isDeepStrictEqual(parsed, { ...doc, mcp_servers: { ...servers, [name]: entry } })) throw new McpConfigError("Unsupported TOML table layout; edit this server manually.");
  return result;
}

export async function editClientConfig(fs: FsPort, path: string, client: ConfigClient, name: string, url: string | null, dryRun: boolean): Promise<string> {
  await fs.assertSafeConfig?.(path);
  const existing = await fs.exists(path) ? await fs.readFile(path) : null;
  const content = mergeClientConfig(client, existing, name, url);
  if (dryRun) return `would ${url === null ? "remove" : "write"} ${name} in ${path} (0600)`;
  if ((content === existing && ((await fs.stat(path)).mode & 0o777) === 0o600) || (existing === null && url === null)) return `unchanged in ${path}`;
  await fs.mkdir(dirname(path));
  await fs.assertSafeConfig?.(path);
  await fs.writeFileAtomic(path, content, 0o600);
  return `${url === null ? "removed from" : "written to"} ${path}`;
}

/** Claude Code's user settings file, the scope `claude mcp add -s user` registers a server at:
 * `~/.claude/settings.json`, or `$CLAUDE_CONFIG_DIR/settings.json` when that is set
 * (https://code.claude.com/docs/en/settings). Refused like any client config: a symlink, a foreign owner or a
 * path others can write is never edited. */
export async function claudeSettingsPath(env: Env, fs: FsPort): Promise<string> {
  const home = homeDir(env);
  const base = env.CLAUDE_CONFIG_DIR || (home ? join(home, ".claude") : undefined);
  if (!base || !isAbsolute(base)) throw new McpConfigError("Set an absolute HOME (or CLAUDE_CONFIG_DIR) so foxden can find Claude Code's settings.");
  const path = join(base, "settings.json");
  await fs.assertSafeConfig?.(path);
  return path;
}

/** The Claude Code permission rule that allows every tool of one MCP server without a prompt
 * (https://code.claude.com/docs/en/permissions: `mcp__<server>__*` in `permissions.allow`). */
export function allowAllRule(server: string): string {
  if (!/^[a-zA-Z0-9_-]+$/.test(server)) throw new McpConfigError("Invalid MCP server name.");
  return `mcp__${server}__*`;
}

/** The settings text with `rule` present in `permissions.allow` (`want`) or absent, everything else as it was;
 * null when it already is. Strict JSON, as Claude Code reads it. A parser's diagnostic is never shown: this
 * file can hold `env` secrets. */
export function mergeAllowRule(existing: string | null, rule: string, want: boolean): string | null {
  let doc: Record<string, unknown> = {};
  if (existing !== null && existing.trim() !== "") {
    let parsed: unknown;
    try { parsed = JSON.parse(existing); } catch { parsed = null; }
    if (!object(parsed)) throw new McpConfigError("Claude Code's settings.json is not a JSON object. Repair it before retrying; nothing was overwritten.");
    doc = parsed;
  }
  const permissions = doc.permissions;
  if (permissions !== undefined && !object(permissions)) throw new McpConfigError("permissions in Claude Code's settings.json is not an object; edit it by hand. Nothing was overwritten.");
  const allow = permissions?.allow;
  if (allow !== undefined && !Array.isArray(allow)) throw new McpConfigError("permissions.allow in Claude Code's settings.json is not a list; edit it by hand. Nothing was overwritten.");
  const list = (allow ?? []) as unknown[];
  if (list.includes(rule) === want) return null;
  const next = want ? [...list, rule] : list.filter((r) => r !== rule);
  return `${JSON.stringify({ ...doc, permissions: { ...permissions, allow: next } }, null, 2)}\n`;
}

/** Whether Claude Code's settings already hold `rule`; a missing file holds none. */
export async function hasAllowRule(fs: FsPort, path: string, rule: string): Promise<boolean> {
  await fs.assertSafeConfig?.(path);
  if (!await fs.exists(path)) return false;
  return mergeAllowRule(await fs.readFile(path), rule, true) === null;
}

/** Adds (`want`) or removes exactly `rule` in Claude Code's settings, idempotently, keeping the file's mode. */
export async function editAllowRule(fs: FsPort, path: string, rule: string, want: boolean, dryRun: boolean): Promise<"changed" | "unchanged" | "would change"> {
  await fs.assertSafeConfig?.(path);
  const existing = await fs.exists(path) ? await fs.readFile(path) : null;
  const content = mergeAllowRule(existing, rule, want);
  if (content === null) return "unchanged";
  if (dryRun) return "would change";
  const mode = existing === null ? 0o600 : (await fs.stat(path)).mode & 0o777;
  await fs.mkdir(dirname(path));
  await fs.assertSafeConfig?.(path);
  await fs.writeFileAtomic(path, content, mode);
  return "changed";
}
