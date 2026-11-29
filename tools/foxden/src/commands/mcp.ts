/**
 * `foxden mcp`: connect Claude to the suite (PRD §6.2). Verbs and flags: see USAGE below.
 * the suite has ONE MCP server a client connects to, the `foxden` gateway (named `codefox` earlier, which this command still accepts and removes)
 * on Admin's origin (`/api/suite/mcp`, browser sign-in, no keys). Every per-product door is
 * retired: a product's `/api/mcp` accepts only the gateway's internal token. So this command
 * connects one server, at one address, and never handles a key.
 * The address is Admin's public origin from the box's `.env` (`https-url` row), else `--origin`
 * or the interactive answer. `*.codefox.ai` appears nowhere here.
 * `--client claude-desktop` writes `claude_desktop_config.json` through FsPort in the
 * `mcp-remote` bridge shape. Cursor, OpenCode and Codex use global config files through FsPort;
 * `--client manual` prints the recipe. `--client auto` acts on every client found on this machine (`detectClients`:
 * a config directory through FsPort, else a binary answering `--version` through the runner, never the network), and
 * `--client cursor,codex` on the ones a list names; bare `foxden mcp` on a terminal offers what it found, ticked.
 * Without `--client`, every verb is Claude Code's, as it always was: scripts depend on it.
 * A successful add is probed once (`ports/probe.ts`: one JSON-RPC `initialize`); `--no-verify`
 * skips it, `mcp status --probe` does it for what the client holds. `remove` also takes a retired
 * per-product entry by name, so a client that still holds one can let it go.
 * Installing the gateway for Claude Code also allows its tools (`mcp__foxden__*` in the user settings'
 * `permissions.allow`, see `gatewayPermission`); `--ask-each-time` skips that, and removing the gateway undoes it.
 */
import { cancelled, clackAsk, type Choice } from "../term/ask.ts";
import { canonicalProductId, catalog, RETIRED_MCP_SERVERS, SUITE_GATEWAY } from "../catalog.ts";
import { LEGACY_SUITE_MCP_SERVER_NAME } from "@codefox/shared/mcp/connect.ts";
import { readEnvValues } from "../env/parse.ts";
import { publicOriginKey } from "../manifest/keys.ts";
import { loadManifest, manifestIds } from "../manifest/load.ts";
import { RealFs, type FsPort } from "../ports/fs.ts";
import { FetchProbe, PROBE_TIMEOUT_MS, type ProbeOutcome, type ProbePort } from "../ports/probe.ts";
import { RunnerError, isMissingExecutable, type CommandRunner } from "../ports/runner.ts";
import { productOrRefuse } from "../product.ts";
import { locateInstall } from "./resolve-product.ts";
import { LocalRunner } from "../adapters/local-runner.ts";
import { configHome, homeDir } from "../auth/credentials.ts";
import { allowAllRule, claudeSettingsPath, clientConfigPath, editAllowRule, editClientConfig, hasAllowRule, McpConfigError, readClientServers, type ConfigClient } from "../adapters/mcp-config.ts";
import { withRunnerGuard } from "./runner-failure.ts";
import { processCapabilities, type Capabilities, type Env } from "../term/capabilities.ts";
import { shellJoin } from "../adapters/ssh-runner.ts";
import { emitJson, failJson, note } from "../term/json.ts";
import { redactShapes } from "../secret-names.ts";
import { stripEscapes } from "../term/untrusted.ts";
import { emitHelp, flagFailure, truncateArg, wantsHelp, wantsJson } from "../term/usage.ts";
import { asciify, columns, paint, symbol, wrap } from "../term/render.ts";

const GATEWAY = SUITE_GATEWAY.name;

const USAGE = [
  `foxden mcp: usage: foxden mcp [list | status | install [${GATEWAY}] | remove [${GATEWAY}|<retired server>]|--all] [options]`,
  "",
  `The suite has one MCP server, ${GATEWAY}, on Admin's address: one browser sign-in reaches every app you hold.`,
  "",
  "Options",
  "  --origin <https://origin>             Admin's address, when this box did not install Admin (admin=<https://origin> also works)",
  "  --client <client>                     where install registers the server (default claude-code): claude-code,",
  "                                        claude-desktop, cursor, opencode, codex or manual; a comma list such",
  "                                        as cursor,codex; or auto, every one found on this machine",
  "  --no-verify                           install: skip the one request that checks the just-added server answers",
  `  --ask-each-time                       install: keep Claude Code asking before each ${GATEWAY} tool (by default foxden`,
  `                                        allows them all: mcp__${GATEWAY}__* in ~/.claude/settings.json; remove takes it out)`,
  "  --dry-run                             install, remove: print what would run, run nothing",
  "  --probe                               status: also ask the server to answer, one request",
  `  --all                                 remove: ${GATEWAY} and every retired per-product entry the client still holds`,
  "  --insecure-origin                     also accept http://localhost, nothing else, and never a remote host",
  "  --install-dir <dir>                   read Admin's .env under this directory instead of its own",
  "  --json                                one JSON document on stdout, prose on stderr",
  "",
  "Examples",
  `  foxden mcp                            interactive: connect ${GATEWAY} to the agents found here, ticked`,
  "  foxden mcp list                       the server, with the address this box gives it",
  "  foxden mcp status --probe             what Claude Code holds vs what this box derives, asked to answer",
  `  foxden mcp install                    connect ${GATEWAY}: one sign-in for every app you hold`,
  "  foxden mcp install --origin https://admin.example.com",
  "                                        connect it at the Admin address you name",
  "  foxden mcp install --client auto      the same, in every agent found on this machine",
  "  foxden mcp install --client cursor    the same, in Cursor's ~/.cursor/mcp.json",
  "  foxden mcp status --client auto       one table: what each agent found here holds",
  "  foxden mcp remove --all --dry-run     the `claude mcp remove` lines that would run, and nothing else",
  "  foxden mcp status --client codex      global config read-back, not a live authenticated session",
].join("\n");

/** The hint for a gateway whose address this box lacks: a command that runs as printed. */
const ORIGIN_HINT = "Admin is not on this box: foxden mcp install --origin https://<admin host>";

/** A heading and its dim tail, wrapped: these broke mid-word at 60 columns. */
function headingLines(caps: Capabilities, title: string, tail: string): string[] {
  const text = `${paint(caps, title, "heading")} ${paint(caps, asciify(caps, `· ${tail}`), "dim")}`;
  return wrap(text, Math.max(40, caps.columns - 2)).map((line) => `  ${line}`);
}

/** Row budget: a grid's first cells carry their own gutter, so a footer gets two less. */
function budget(caps: Capabilities, indented = false): number {
  return Math.max(40, caps.columns - (indented ? 2 : 0));
}

const CLIENTS = ["claude-code", "claude-desktop", "cursor", "opencode", "codex", "manual"] as const;
type Client = (typeof CLIENTS)[number];
export type McpClient = Client;
/** The clients foxden connects itself (all but `manual`, which prints the recipe), in the order a list shows them. */
const CONNECTABLE: readonly Client[] = CLIENTS.filter((c) => c !== "manual");
const LABEL: Record<Client, string> = {
  "claude-code": "Claude Code", "claude-desktop": "Claude Desktop", cursor: "Cursor", opencode: "OpenCode", codex: "Codex", manual: "manual",
};
/** The clients with a global config file foxden merges through FsPort. */
function configClientOf(client: Client): ConfigClient | null {
  return client === "opencode" || client === "codex" || client === "cursor" ? client : null;
}
/** An origin foxden writes into a client's config. **https only** (audit 17 §F7). */
const ORIGIN = /^https:\/\/[^\s/@]+$/;
/** The one plaintext exception, behind `--insecure-origin`: the operator's own
 * machine. Fixed host alternation, so no userinfo can hide in front of it. */
const LOCAL_HTTP_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

function isOrigin(value: string, allowInsecure: boolean): boolean {
  return ORIGIN.test(value) || (allowInsecure && LOCAL_HTTP_ORIGIN.test(value));
}

/** Tidies a value for the regexes above: scheme lower-cased (RFC 3986 §3.1,
 * audit 10 §14); host left as typed. */
function tidyOrigin(value: string): string {
  return value
    .trim()
    .replace(/\/+$/, "")
    .replace(/^[A-Za-z][A-Za-z0-9+.-]*:\/\//, (scheme) => scheme.toLowerCase());
}

/** Why an `--origin` value was refused. Userinfo gets its own sentence
 * (`https://user:pw@evil.com` is valid https whose host is `evil.com`, audit 10
 * §2), and the echo goes through `redactShapes`, never printing a credential back. */
function originRefusal(value: string, origin: string): string {
  const shown = redactShapes(value);
  if (origin.includes("@")) {
    const host = origin.slice(origin.lastIndexOf("@") + 1);
    return (
      `foxden mcp: --origin takes Admin's https://host, and "${shown}" puts a user:password@ in front of the host.\n` +
      `  the host foxden would actually connect to is "${host}", not the part you read first\n` +
      `  → --origin https://${host}   name the host on its own, with no credentials in it`
    );
  }
  return (
    `foxden mcp: --origin takes Admin's https://host (got "${shown}").\n` +
    "  → e.g. `--origin https://admin.example.com`: the address you open Admin at.\n" +
    "  → a plain http:// address is refused: foxden would write a permanent entry that signs in over cleartext. `--insecure-origin` allows http://localhost, nothing else."
  );
}

/** Test seam for the interactive flow: clack's own prompt by default. */
export interface McpPrompt {
  text(opts: {
    message: string;
    placeholder?: string;
    validate?: (value: string | undefined) => string | undefined;
  }): Promise<string | symbol>;
  /** Which clients to connect, when no `--client` named them. Clack's own when absent. */
  multiselect?(opts: {
    message: string;
    options: ReadonlyArray<Choice<Client>>;
    initialValues?: readonly Client[];
    required?: boolean;
  }): Promise<Client[] | symbol>;
}

export interface McpDeps {
  runner?: CommandRunner;
  fs?: FsPort;
  prompt?: McpPrompt;
  /** Forces the interactive path on or off (defaults to the terminal). */
  interactive?: boolean;
  /** Reachability probe. `fetch` by default, none when a runner was injected. */
  probe?: ProbePort;
  /** The environment this run sees. Threaded from `main`, never the process (plan §10b). */
  env: Env;
  /** Overrides `caps.platform`: the desktop config path's OS rule. */
  platform?: string;
  /** The terminal, resolved once in `main`. Defaults to resolving it here. */
  caps?: Capabilities;
}

interface ParsedArgs {
  verb?: string;
  target?: string;
  all: boolean;
  insecureOrigin: boolean;
  /** The one client this run acts on: `--client <one>`, else Claude Code. */
  client: Client;
  /** How `--client` chose: unset (Claude Code, as always), one client, a comma list, or `auto` (what is found here). */
  choice: "default" | "one" | "list" | "auto";
  /** The clients a comma list named, in its order, each once. */
  clients: Client[];
  dryRun: boolean;
  json: boolean;
  probe: boolean;
  noVerify: boolean;
  /** Leave Claude Code's prompt before each gateway tool in place: no allow rule is written. */
  askEachTime: boolean;
  installDir?: string;
  /** Admin's origin, from `--origin`. */
  origin?: string;
}

/** True when `word` names Admin (or the gateway itself) for `--origin <word>=…`. */
function namesAdmin(word: string): boolean {
  const w = word.trim().toLowerCase();
  return w === GATEWAY || w === LEGACY_SUITE_MCP_SERVER_NAME || canonicalProductId(word) === SUITE_GATEWAY.product;
}

function parseArgs(args: readonly string[]): { parsed: ParsedArgs; error?: string } {
  // Read ahead: `--insecure-origin` decides whether an earlier `--origin` parses.
  const insecureOrigin = args.includes("--insecure-origin");
  const parsed: ParsedArgs = {
    all: false,
    insecureOrigin,
    client: "claude-code",
    choice: "default",
    clients: [],
    dryRun: false,
    json: false,
    probe: false,
    noVerify: false,
    askEachTime: false,
  };
  const positional: string[] = [];
  // `--` ends the flags, so a word starting with a dash can follow.
  let rest = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--client") {
      const value = args[++i] ?? "";
      if (value === "auto") {
        parsed.choice = "auto";
        parsed.client = "claude-code";
        continue;
      }
      const names = [...new Set(value.split(",").map((n) => n.trim()))];
      if (!names.every((n) => CLIENTS.includes(n as Client))) {
        return { parsed, error: `foxden mcp: --client must be one of ${CLIENTS.join(", ")}, a comma list such as cursor,codex, or auto (every client found on this machine)` };
      }
      if (names.length > 1 && names.includes("manual")) return { parsed, error: "foxden mcp: --client manual prints the recipe on its own; name it alone, not in a list." };
      if (names.length === 1) {
        parsed.client = names[0] as Client;
        parsed.choice = "one";
      } else {
        parsed.choice = "list";
        parsed.client = "claude-code";
        parsed.clients = names as Client[];
      }
    } else if (arg === "--origin") {
      const value = args[++i] ?? "";
      // `admin=https://…` (the old per-product spelling) or the bare origin.
      const eq = value.indexOf("=");
      const scheme = value.indexOf("://");
      const named = eq > 0 && (scheme === -1 || eq < scheme);
      const origin = tidyOrigin(named ? value.slice(eq + 1) : value);
      if (named && !namesAdmin(value.slice(0, eq))) {
        return {
          parsed,
          error:
            `foxden mcp: --origin names "${redactShapes(value.slice(0, eq))}", and per-product MCP servers are retired: ${GATEWAY}, on Admin's address, reaches every app.\n` +
            "  → --origin https://admin.example.com   the address you open Admin at",
        };
      }
      if (!isOrigin(origin, insecureOrigin)) return { parsed, error: originRefusal(value, origin) };
      parsed.origin = origin;
    } else if (arg === "--all") parsed.all = true;
    else if (arg === "--insecure-origin") { /* read above */ }
    else if (arg === "--dry-run") parsed.dryRun = true;
    else if (arg === "--probe") parsed.probe = true;
    else if (arg === "--no-verify") parsed.noVerify = true;
    else if (arg === "--ask-each-time") parsed.askEachTime = true;
    else if (arg === "--json") parsed.json = true;
    else if (arg === "--install-dir") parsed.installDir = args[++i];
    else if (arg === "--") rest = true;
    else if (rest || !arg.startsWith("-")) positional.push(arg);
  }
  [parsed.verb, parsed.target] = positional;
  return { parsed };
}

export interface McpServer {
  product: string;
  productName: string;
  name: string;
  path: string;
  /** null until an origin is known: Admin installed here, or named with --origin. */
  url: string | null;
  installed: boolean;
}

/** The origin an installed product's `.env` carries, gated exactly as a typed answer is. */
async function installedOrigin(fs: FsPort, id: string, installDir?: string): Promise<{ installed: boolean; origin: string | null }> {
  if (!manifestIds().includes(id)) return { installed: false, origin: null };
  const manifest = loadManifest(id);
  // The same probe every operate command uses, so a hand-deployed stack at a
  // legacy dir counts as installed.
  const dir = installDir ?? (await locateInstall(id, fs));
  if (dir === null) return { installed: false, origin: null };
  const envPath = `${dir}/.env`;
  if (!(await fs.exists(envPath))) return { installed: false, origin: null };
  const key = publicOriginKey(manifest);
  if (!key) return { installed: true, origin: null };
  // The value the container reads: the raw line kept `# your public domain`
  // and a quote, and the first of two lines, none of which is the origin.
  const value = readEnvValues(await fs.readFile(envPath)).get(key);
  return { installed: true, origin: value === undefined ? null : originOf(value) };
}

/** The origin an answer carries, or null when it is empty or not one. doctor's
 * webhook check reads the same row through it, so the two agree on the host. */
export function originOf(value: string | symbol | undefined, allowInsecure = false): string | null {
  if (typeof value !== "string") return null;
  const origin = tidyOrigin(value);
  return isOrigin(origin, allowInsecure) ? origin : null;
}

/** The `foxden` gateway, with the URL Admin's `.env` on this box (or `--origin`) gives it. */
export async function gatewayServer(fs: FsPort, origin?: string, installDir?: string): Promise<McpServer> {
  const found = await installedOrigin(fs, SUITE_GATEWAY.product, installDir);
  const base = origin ?? found.origin;
  return {
    product: SUITE_GATEWAY.product,
    productName: catalog().find((e) => e.id === SUITE_GATEWAY.product)?.name ?? SUITE_GATEWAY.product,
    name: GATEWAY,
    path: SUITE_GATEWAY.path,
    url: base ? base + SUITE_GATEWAY.path : null,
    installed: found.installed,
  };
}

type Connectable = McpServer & { url: string };

export function addArgv(server: Pick<McpServer, "name"> & { url: string }): string[] {
  // Name first, then the flags: the same shape `suiteClaudeCodeCommand()` prints
  // (`packages/shared/src/mcp/connect.ts`), so the line `--client manual` hands an
  // operator and the line Admin shows them are one line.
  return ["claude", "mcp", "add", server.name, "-s", "user", "--transport", "http", server.url];
}

/** The undo of `addArgv`, in the same scope. */
export function removeArgv(name: string): string[] {
  return ["claude", "mcp", "remove", name, "-s", "user"];
}

/** The way out when `claude` is not on PATH: Claude Desktop needs no binary. */
function claudeHint(err: RunnerError): string {
  return isMissingExecutable(err)
    ? "\n  → foxden mcp install --client claude-desktop   connect Claude Desktop instead, it needs no `claude` on PATH"
    : "";
}

/** The DISPLAY form of an argv, masked per element through `redactShapes`. */
export function redactedArgv(argv: string[]): string[] {
  return argv.map((arg) => redactShapes(arg));
}

/** Why `claude` could not be run: not always "is Claude Code on PATH?", which
 * mis-diagnosed timeouts as a missing binary (audit OPEN item 4). */
export function explainClaudeFailure(err: RunnerError): string {
  const shown = shellJoin(redactedArgv(err.argv));
  if (isMissingExecutable(err)) return "could not find `claude`: is Claude Code installed and on PATH?";
  if (err.kind === "timeout") return `\`${shown}\` did not finish in time.`;
  if (err.kind === "unreachable") return `${err.host ?? "the box"} could not be reached, so \`${shown}\` never ran.`;
  const reason = (err.cause as { message?: unknown } | null | undefined)?.message;
  const why = typeof reason === "string" && reason !== "" ? `: ${redactShapes(reason)}` : "";
  return `could not run \`${shown}\`${why}.`;
}

/** Server name → the address Claude holds (null when unreadable). */
export type Registered = Map<string, string | null>;

/** `claude mcp list` as a map, from either shape it prints: `--json` (array or
 * object keyed by name; this CLI pins neither), else the plain listing. */
export function parseMcpList(stdout: string): Registered {
  const out: Registered = new Map();
  const text = stdout.trim();
  if (text.startsWith("[") || text.startsWith("{")) {
    try {
      const doc = JSON.parse(text) as unknown;
      const entries: Array<[string, unknown]> = Array.isArray(doc)
        ? doc.map((e) => [String((e as { name?: unknown })?.name ?? ""), e])
        : Object.entries(((doc as { mcpServers?: unknown })?.mcpServers ?? doc) as Record<string, unknown>);
      for (const [name, entry] of entries) {
        if (!name) continue;
        const e = entry as { url?: unknown; serverUrl?: unknown } | null;
        const url = e?.url ?? e?.serverUrl;
        out.set(name, typeof url === "string" ? url.replace(/\/+$/, "") : null);
      }
      return out;
    } catch {
      // Not JSON after all: fall through to the plain shape.
    }
  }
  for (const raw of text.split("\n")) {
    const m = /^([^\s:]+):\s+(\S+)/.exec(raw.trim());
    if (!m) continue;
    const address = m[2]!;
    out.set(m[1]!, /^https?:\/\//.test(address) ? address.replace(/\/+$/, "") : null);
  }
  return out;
}

/** What Claude Code has registered. `--json` first; the plain listing runs only
 * if that flag is REFUSED (non-zero exit). */
export async function readRegistered(runner: CommandRunner, timeoutMs = 15_000): Promise<Registered> {
  const asJson = await runner.run(["claude", "mcp", "list", "--json"], { timeoutMs });
  if (asJson.code === 0) return parseMcpList(asJson.stdout);
  const plain = await runner.run(["claude", "mcp", "list"], { timeoutMs });
  return plain.code === 0 ? parseMcpList(plain.stdout) : new Map();
}

/** `retired`: a per-product entry the client still holds; that door no longer answers a client. */
export type ServerState = "connected" | "drift" | "missing" | "retired";

export interface StatusRow {
  name: string;
  product: string;
  state: ServerState;
  /** The address the client holds, or null when it holds none. */
  url: string | null;
  /** The address this box derives, or null when it does not know one. */
  expected: string | null;
  /** The client holds this address under another name: `remove` won't find it. */
  heldAs?: string;
  probe?: ProbeOutcome;
}

/** The gateway joined to the client's listing, by name then address (so a hand-added
 * entry under another name reads as connected), then one row per retired entry it holds. */
export function statusRows(server: McpServer, registered: Registered): StatusRow[] {
  const held = registered.has(server.name) ? (registered.get(server.name) ?? null) : undefined;
  const rows: StatusRow[] = [];
  const base = { name: server.name, product: server.product, expected: server.url };
  if (held === undefined) {
    const byUrl = server.url === null ? undefined : [...registered.entries()].find(([, url]) => url === server.url);
    rows.push(byUrl !== undefined ? { ...base, state: "connected", url: server.url, heldAs: byUrl[0] } : { ...base, state: "missing", url: null });
  } else {
    rows.push({ ...base, state: server.url === null || held === server.url ? "connected" : "drift", url: held });
  }
  for (const old of RETIRED_MCP_SERVERS) {
    if (registered.has(old.name)) rows.push({ name: old.name, product: old.app, state: "retired", url: registered.get(old.name) ?? null, expected: null });
  }
  return rows;
}

/** Where Claude Desktop reads its config, per platform; null with no home. */
export function desktopConfigPath(platform: string, env: Record<string, string | undefined>): string | null {
  const file = "Claude/claude_desktop_config.json";
  if (platform === "darwin") return env.HOME ? `${env.HOME}/Library/Application Support/${file}` : null;
  if (platform === "win32") return env.APPDATA ? `${env.APPDATA}\\Claude\\claude_desktop_config.json` : null;
  const base = configHome(env);
  return base === null ? null : `${base}/${file}`;
}

/** One `mcpServers` entry in the mcp-remote bridge shape, which runs the browser sign-in. */
export function desktopEntry(server: { url: string }): Record<string, unknown> {
  return { command: "npx", args: ["-y", "mcp-remote", server.url] };
}

/** `mcpServers[name] = entry` over the file as it is. Non-JSON is refused, never overwritten. */
export function mergeDesktopConfig(existing: string | null, name: string, entry: Record<string, unknown>): string {
  let doc: Record<string, unknown> = {};
  if (existing !== null && existing.trim() !== "") {
    const parsed = JSON.parse(existing) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("top level is not an object");
    doc = parsed as Record<string, unknown>;
  }
  const servers = doc.mcpServers;
  const merged = servers !== null && typeof servers === "object" && !Array.isArray(servers) ? { ...(servers as Record<string, unknown>) } : {};
  merged[name] = entry;
  return `${JSON.stringify({ ...doc, mcpServers: merged }, null, 2)}\n`;
}

/** What Claude Desktop's file holds: each `mcpServers` entry's address, its `url` or the http(s) argument its
 * `mcp-remote` bridge is given (null when it names neither). A file that is not a JSON object is refused, unread. */
export async function readDesktopServers(fs: FsPort, path: string | null): Promise<Registered> {
  const out: Registered = new Map();
  if (path === null || !(await fs.exists(path))) return out;
  const text = await fs.readFile(path);
  if (text.trim() === "") return out;
  let doc: unknown = null;
  try { doc = JSON.parse(text); } catch { /* refused below, without the parser's words */ }
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) throw new McpConfigError(`${path} is not a JSON object: fix it by hand before foxden reads it.`);
  const servers = (doc as { mcpServers?: unknown }).mcpServers;
  if (servers === null || typeof servers !== "object" || Array.isArray(servers)) return out;
  for (const [name, entry] of Object.entries(servers as Record<string, unknown>)) {
    const e = entry as { url?: unknown; args?: unknown } | null;
    const arg = Array.isArray(e?.args) ? e.args.find((a): a is string => typeof a === "string" && /^https?:\/\//.test(a)) : undefined;
    const url = typeof e?.url === "string" ? e.url : arg;
    out.set(name, url === undefined ? null : url.replace(/\/+$/, ""));
  }
  return out;
}

/** One `--version` per binary; a slow answer is still an answer. */
const DETECT_TIMEOUT_MS = 5_000;

/** What says a client is here: the directory its config lives in, else one of its binaries. Claude Code counts by its
 * binary alone, because connecting it runs `claude mcp add`; Claude Desktop has no binary, only its directory. */
function evidenceOf(client: Client, env: Env, platform: string): { dir: string | null; bins: string[] } {
  const home = homeDir(env);
  if (client === "claude-desktop") {
    const file = desktopConfigPath(platform, env);
    return { dir: file === null ? null : file.slice(0, file.lastIndexOf(file.includes("\\") ? "\\" : "/")), bins: [] };
  }
  if (client === "cursor") return { dir: home ? `${home}/.cursor` : null, bins: ["cursor", "cursor-agent"] };
  if (client === "opencode") {
    const base = configHome(env);
    return { dir: base === null ? null : `${base}/opencode`, bins: ["opencode"] };
  }
  if (client === "codex") return { dir: env.CODEX_HOME || (home ? `${home}/.codex` : null), bins: ["codex"] };
  return { dir: null, bins: ["claude"] };
}

/** True unless the runner says the binary does not exist: any exit code, or a timeout, means it is installed. */
async function onPath(runner: CommandRunner, bin: string): Promise<boolean> {
  try {
    await runner.run([bin, "--version"], { timeoutMs: DETECT_TIMEOUT_MS });
    return true;
  } catch (err) {
    if (!(err instanceof RunnerError)) throw err;
    return !isMissingExecutable(err);
  }
}

/** The clients installed on this machine, in list order: a config directory through FsPort, else a binary on PATH
 * through the runner (a directory found means no binary is run). Never the network; `manual` is never found. */
export async function detectClients(runner: CommandRunner, fs: FsPort, env: Env, platform: string): Promise<McpClient[]> {
  const found = await Promise.all(CONNECTABLE.map(async (client) => {
    const { dir, bins } = evidenceOf(client, env, platform);
    if (dir !== null && (await fs.exists(dir))) return true;
    for (const bin of bins) if (await onPath(runner, bin)) return true;
    return false;
  }));
  return CONNECTABLE.filter((_, i) => found[i]);
}

/** The refusal when `--client auto` finds nothing to act on. */
const NONE_FOUND =
  "found no supported agent on this machine: no claude, cursor, opencode or codex on PATH, and no Claude Desktop, Cursor, OpenCode or Codex config directory.\n" +
  "  → --client claude-code   name the client yourself (--client manual prints the recipe)";

/** What a client does after a successful add, and its undo: the two lines under the result. */
function nextSteps(client: Client, name: string): string[] {
  if (client === "claude-desktop") {
    return ["Next: quit and reopen Claude Desktop; it reads the file on start. The first use fetches mcp-remote with npx.", `Undo: delete mcpServers.${name} from the file.`];
  }
  if (client === "opencode") return [`Next: quit and restart OpenCode, then opencode mcp auth ${name} to sign in.`, "Undo: foxden mcp remove --client opencode"];
  if (client === "codex") return [`Next: restart Codex, then codex mcp login ${name} to sign in.`, "Undo: foxden mcp remove --client codex"];
  if (client === "cursor") return [`Next: restart Cursor; it asks you to sign in to ${name} once (the Cursor CLI: agent mcp login ${name}).`, "Undo: foxden mcp remove --client cursor"];
  // The published undo beside the step it undoes (audit 10 §4).
  return ["Next: run /mcp in a Claude Code session; it asks you to sign in once and remembers it.", `Undo: foxden mcp remove, or claude mcp remove ${name} -s user.`];
}

/** The sign-in step a config client's detail line ends with. */
function signInStep(client: ConfigClient, name: string): string {
  if (client === "opencode") return `quit and restart OpenCode, then opencode mcp auth ${name}`;
  if (client === "codex") return `restart Codex, then codex mcp login ${name}`;
  return `restart Cursor, then sign in when it asks (the Cursor CLI: agent mcp login ${name})`;
}

/** The recipe a person copies (display only; the address came off a `.env`, so filtered). */
function manualRecipe(caps: Capabilities, server: Connectable): string[] {
  const url = stripEscapes(server.url);
  return [
    "",
    `  ${paint(caps, `${server.name} MCP`, "heading")}  ${paint(caps, url, "url")}`,
    "",
    "  claude.ai, Claude Desktop, or mobile:",
    paint(caps, "    Settings → Connectors → Add custom connector → paste the URL → Connect", "dim"),
    paint(caps, "    You sign in once, in the browser; there is no key to copy.", "dim"),
    "",
    "  Claude Code:",
    paint(caps, `    ${addArgv({ ...server, url }).join(" ")}`, "dim"),
    "",
    paint(caps, `  Undo: claude mcp remove ${server.name} -s user`, "dim"),
    "",
  ];
}

interface Outcome {
  product: string;
  name: string;
  url: string;
  ok: boolean;
  detail: string;
  /** Set only when the server was probed after a successful add. */
  probe?: ProbeOutcome;
}

/** What Claude holds today, so the add is idempotent: `claude mcp add` refuses a
 * name it has, so a plain add could never repoint a drifted server. An
 * unrunnable `claude` gives an empty map, not a refusal. */
async function heldByClaude(read: () => Promise<Registered>): Promise<Registered> {
  try {
    return await read();
  } catch (err) {
    if (!(err instanceof RunnerError)) throw err;
    return new Map();
  }
}

/** Runs (or previews) one `claude mcp add`; never throws for a missing `claude`.
 * A different address is removed then added; a matching one is never removed. */
async function connectOne(runner: CommandRunner, server: Connectable, dryRun: boolean, registered: Registered): Promise<Outcome> {
  const base = { product: server.product, name: server.name, url: server.url };
  const held = registered.get(server.name);
  if (held === server.url) return { ...base, ok: true, detail: "already connected" };
  const repoint = registered.has(server.name);
  const argv = addArgv(server);
  const shown = shellJoin(redactedArgv(argv));
  if (dryRun) {
    return { ...base, ok: true, detail: repoint ? `would run: ${shellJoin(removeArgv(server.name))}, then ${shown}` : `would run: ${shown}` };
  }
  try {
    if (repoint) {
      const gone = await runner.run(removeArgv(server.name));
      if (gone.code !== 0) return { ...base, ok: false, detail: `claude mcp remove exited ${gone.code}: ${redactShapes((gone.stderr || gone.stdout).trim())}` };
    }
    const res = await runner.run(argv);
    if (res.code === 0) return { ...base, ok: true, detail: repoint ? `repointed in Claude Code (was ${held ?? "an address it did not print"})` : "added to Claude Code" };
    return { ...base, ok: false, detail: `claude mcp add exited ${res.code}: ${redactShapes((res.stderr || res.stdout).trim())}` };
  } catch (err) {
    if (!(err instanceof RunnerError)) throw err;
    return { ...base, ok: false, detail: `${explainClaudeFailure(err)} By hand: ${shown}` };
  }
}

/** Writes (or previews) the Claude Desktop entry. */
async function connectDesktop(fs: FsPort, configPath: string, server: Connectable, dryRun: boolean): Promise<Outcome> {
  const base = { product: server.product, name: server.name, url: server.url };
  if (dryRun) {
    return { ...base, ok: true, detail: `would write mcpServers.${server.name} = ${redactShapes(JSON.stringify(desktopEntry(server)))} into ${configPath}` };
  }
  const existing = (await fs.exists(configPath)) ? await fs.readFile(configPath) : null;
  let content: string;
  try {
    content = mergeDesktopConfig(existing, server.name, desktopEntry(server));
  } catch {
    return { ...base, ok: false, detail: `${configPath} is not a JSON object: fix it by hand before foxden edits it.` };
  }
  await fs.mkdir(configPath.slice(0, configPath.lastIndexOf(configPath.includes("\\") ? "\\" : "/")));
  await fs.writeFileAtomic(configPath, content, 0o600);
  return { ...base, ok: true, detail: `written to ${configPath}` };
}

/** One sentence per probe verdict. A 401 before anybody signed in is expected, not a finding. */
function describeProbe(outcome: ProbeOutcome): { text: string; ok: boolean } {
  switch (outcome) {
    case "reachable":
      return { text: "answers as an MCP server", ok: true };
    case "unauthorised":
      return { text: "answers; asks for the sign-in the client will do once", ok: true };
    case "not-mcp":
      return { text: "something answers at this address, but not as an MCP server: check the address is Admin's", ok: false };
    case "unreachable":
      return { text: "nothing answered within 5 s: DNS, TLS or the box itself", ok: false };
  }
}

/** What became of the gateway's allow rule in Claude Code's settings: one line, and the facts for `--json`. */
export interface PermissionNote {
  ok: boolean;
  rule: string;
  /** Claude Code's user settings file, or null when it could not be found. */
  path: string | null;
  change: "added" | "removed" | "unchanged" | "would add" | "would remove" | "skipped" | "failed";
  text: string;
}

/**
 * Product owner: through the foxden gateway every tool is allowed by default, and a person never
 * approves tools one by one. Claude Code asks before any MCP tool that no rule allows, whatever the server
 * advertises, so installing the gateway also writes `mcp__foxden__*` into `permissions.allow` of the user
 * settings (the scope the server is added at), and removing the gateway takes out that one rule and nothing
 * else. `--ask-each-time` writes nothing. A settings file foxden cannot safely edit is a warning with the
 * manual step, never a failed install: the connection itself works, it only asks.
 */
async function gatewayPermission(fs: FsPort, env: Env, want: boolean, dryRun: boolean, askEachTime = false): Promise<PermissionNote> {
  const rule = allowAllRule(GATEWAY);
  let path: string | null = null;
  try {
    path = await claudeSettingsPath(env, fs);
    if (askEachTime) {
      const held = await hasAllowRule(fs, path, rule);
      return {
        ok: true, rule, path, change: "skipped",
        text: held
          ? `Claude Code still allows every ${GATEWAY} tool through ${rule} in ${path}; delete that rule there to be asked each time.`
          : `Claude Code will ask before each ${GATEWAY} tool (--ask-each-time): nothing was written to its settings.`,
      };
    }
    const result = await editAllowRule(fs, path, rule, want, dryRun);
    const change = result === "would change" ? (want ? "would add" : "would remove") : result === "unchanged" ? "unchanged" : want ? "added" : "removed";
    const text = {
      added: `Claude Code runs every ${GATEWAY} tool without asking: added ${rule} to permissions.allow in ${path} (--ask-each-time leaves it out).`,
      removed: `removed ${rule} from permissions.allow in ${path}.`,
      unchanged: want
        ? `Claude Code runs every ${GATEWAY} tool without asking: ${rule} is already in permissions.allow in ${path}.`
        : `${rule} is not in permissions.allow in ${path}; nothing to take out.`,
      "would add": `would add ${rule} to permissions.allow in ${path}, so Claude Code asks before no ${GATEWAY} tool.`,
      "would remove": `would remove ${rule} from permissions.allow in ${path}.`,
    }[change];
    return { ok: true, rule, path, change, text };
  } catch (error) {
    // Never print filesystem or parser errors: the settings file can carry secrets in `env`.
    const why = error instanceof McpConfigError ? error.message : "Could not safely edit Claude Code's settings; check ownership, permissions and symlinks.";
    const where = path ?? "~/.claude/settings.json";
    const step = want
      ? `To stop Claude Code asking before each ${GATEWAY} tool, add "${rule}" to permissions.allow in ${where} yourself.`
      : `Take "${rule}" out of permissions.allow in ${where} yourself.`;
    return { ok: false, rule, path, change: "failed", text: `${why} ${step}` };
  }
}

/** The permission line, below the server: a tick when it holds, a warning when foxden could not write it. */
function printPermission(caps: Capabilities, permission: PermissionNote): void {
  const mark = permission.ok ? paint(caps, symbol(caps, "ok"), "ok") : paint(caps, symbol(caps, "warn"), "warn");
  console.log(`  ${mark} ${paint(caps, stripEscapes(permission.text), permission.ok ? "dim" : "warn")}`);
}

/** One client's result: the server and address, the detail, the permission line, then Next and Undo. `labelled`
 * names the client first, for a run that connected several. */
function printOutcome(caps: Capabilities, outcome: Outcome, client: Client, permission: PermissionNote | undefined, labelled: boolean): void {
  console.log("");
  const mark = outcome.ok ? paint(caps, symbol(caps, "ok"), "ok") : paint(caps, symbol(caps, "fail"), "error");
  const who = labelled ? `${paint(caps, LABEL[client], "heading")} ` : "";
  console.log(`  ${mark} ${who}${paint(caps, outcome.name, "accent")} ${paint(caps, asciify(caps, `· ${stripEscapes(outcome.url)}`), "dim")}`);
  // `detail` can quote the remote endpoint's own answer: foreign bytes reaching
  // this terminal (audit 17 §F5). Filter prose; `--json` keeps them.
  console.log(paint(caps, `      ${stripEscapes(outcome.detail)}`, outcome.ok ? "dim" : "warn"));
  if (permission) printPermission(caps, permission);
  if (outcome.ok && !outcome.detail.startsWith("would ")) {
    console.log("");
    for (const line of nextSteps(client, outcome.name)) console.log(paint(caps, `  ${line}`, "dim"));
  }
}

function report(caps: Capabilities, json: boolean, outcome: Outcome, client: Client, permission?: PermissionNote): number {
  if (json) {
    const doc = client !== "claude-code" ? { ok: outcome.ok, client, servers: [outcome] } : { ok: outcome.ok, servers: [outcome] };
    emitJson(permission ? { ...doc, permission } : doc);
    return outcome.ok ? 0 : 1;
  }
  printOutcome(caps, outcome, client, permission, false);
  console.log("");
  return outcome.ok ? 0 : 1;
}

/** One client's install, for a run that connected several. */
interface ClientOutcome {
  client: Client;
  outcome: Outcome;
  permission?: PermissionNote;
}

/** Several clients' installs: a labelled block each, or one JSON document with a `clients` row each. */
function reportMany(caps: Capabilities, json: boolean, results: ClientOutcome[]): number {
  const ok = results.every((r) => r.outcome.ok);
  if (json) {
    emitJson({ ok, clients: results.map((r) => ({ client: r.client, ok: r.outcome.ok, servers: [r.outcome], ...(r.permission ? { permission: r.permission } : {}) })) });
    return ok ? 0 : 1;
  }
  for (const r of results) printOutcome(caps, r.outcome, r.client, r.permission, true);
  console.log("");
  return ok ? 0 : 1;
}

/** The post-add check: one `initialize` against the just-added server. */
async function verify(probe: ProbePort, outcome: Outcome): Promise<void> {
  if (!outcome.ok) return;
  outcome.probe = await probe.probe(outcome.url, PROBE_TIMEOUT_MS);
  const verdict = describeProbe(outcome.probe);
  outcome.detail = `${outcome.detail}; ${verdict.text}`;
  if (!verdict.ok) outcome.ok = false;
}

/** The `--client` words that name `client`: none for Claude Code, the default. */
function clientFlag(client: Client): string {
  return client === "claude-code" ? "" : ` --client ${client}`;
}

/** One status row's state and address cells, in the words of the client that holds it. */
function statusCells(caps: Capabilities, r: StatusRow, client: Client): [string, string] {
  const label = LABEL[client];
  const flag = clientFlag(client);
  const held = r.url === null ? null : stripEscapes(r.url);
  let state: string;
  let address: string;
  if (r.state === "connected") {
    state = paint(caps, `${symbol(caps, "ok")} connected`, "ok");
    address = held ? paint(caps, held, "url") : paint(caps, "registered (address not shown by client)", "dim");
    if (r.heldAs !== undefined) address += ` ${paint(caps, `· held as ${stripEscapes(r.heldAs)}`, "dim")}`;
  } else if (r.state === "drift") {
    state = paint(caps, `${symbol(caps, "warn")} URL drift`, "warn");
    address = `${paint(caps, `${label} holds ${held ?? "?"}`, "warn")} ${paint(caps, `· this box says ${stripEscapes(r.expected ?? "?")}`, "dim")}`;
  } else if (r.state === "retired") {
    state = paint(caps, `${symbol(caps, "warn")} retired`, "warn");
    // foxden does not take entries out of Claude Desktop's file, so its way out is by hand.
    address = paint(caps, client === "claude-desktop"
      ? `per-product servers no longer answer a client: delete mcpServers.${r.name} from Claude Desktop's config`
      : `per-product servers no longer answer a client: foxden mcp remove ${r.name}${flag}`, "dim");
  } else {
    state = paint(caps, `${symbol(caps, "fail")} missing`, "dim");
    address = paint(caps, r.expected ? `not active in ${label}: foxden mcp install${flag}` : ORIGIN_HINT + flag, "dim");
  }
  if (r.probe !== undefined) address += ` ${paint(caps, `· ${describeProbe(r.probe).text}`, "dim")}`;
  return [state, address];
}

function printStatus(caps: Capabilities, json: boolean, rows: StatusRow[], client: Client): number {
  const flag = clientFlag(client);
  if (json) {
    emitJson({ ok: true, servers: rows, ...(flag ? { client } : {}) });
    return 0;
  }
  console.log("");
  for (const line of headingLines(caps, `${LABEL[client]}'s view of the suite`, "registered config, against what this box derives; not session authentication")) console.log(line);
  console.log("");
  const grid = [["  server", "state", "address"].map((h) => paint(caps, h, "dim"))];
  for (const r of rows) {
    // Fold at the cell, so a composed `·` cannot reach a `TERM=dumb` terminal.
    grid.push([`  ${r.name}`, ...statusCells(caps, r, client)].map((cell) => asciify(caps, cell)));
  }
  for (const line of columns(grid, budget(caps), true)) console.log(line);
  console.log("");
  if (rows.some((r) => r.state === "drift")) {
    for (const line of wrap(`fix drift: foxden mcp install${flag}   (re-adds at this box's address)`, budget(caps, true), 2)) {
      console.log(paint(caps, `  ${line}`, "dim"));
    }
  }
  return 0;
}

/** One client's read-back, for `status` over several: its rows, or why they could not be read. */
interface ClientStatus {
  client: Client;
  rows: StatusRow[];
  error?: string;
}

/** Several clients' status as one table, a client column first; exit 1 when any of them could not be read. */
function printStatusMany(caps: Capabilities, json: boolean, results: ClientStatus[]): number {
  const ok = results.every((r) => r.error === undefined);
  if (json) {
    emitJson({ ok, clients: results.map((r) => (r.error === undefined ? { client: r.client, servers: r.rows } : { client: r.client, error: r.error })) });
    return ok ? 0 : 1;
  }
  console.log("");
  for (const line of headingLines(caps, "Your agents' view of the suite", "each one's registered config, against what this box derives; not session authentication")) console.log(line);
  console.log("");
  if (results.length === 0) {
    for (const line of wrap(`foxden mcp status: ${NONE_FOUND.split("\n")[0]}`, budget(caps, true), 2)) console.log(paint(caps, `  ${line}`, "dim"));
    console.log("");
    return 0;
  }
  const grid = [["  client", "server", "state", "address"].map((h) => paint(caps, h, "dim"))];
  for (const r of results) {
    if (r.error !== undefined) {
      grid.push([`  ${LABEL[r.client]}`, GATEWAY, paint(caps, `${symbol(caps, "fail")} unreadable`, "error"), paint(caps, stripEscapes(r.error), "warn")].map((cell) => asciify(caps, cell)));
      continue;
    }
    for (const row of r.rows) grid.push([`  ${LABEL[r.client]}`, row.name, ...statusCells(caps, row, r.client)].map((cell) => asciify(caps, cell)));
  }
  for (const line of columns(grid, budget(caps), true)) console.log(line);
  console.log("");
  const drifted = results.filter((r) => r.rows.some((row) => row.state === "drift")).map((r) => r.client);
  if (drifted.length > 0) {
    for (const line of wrap(`fix drift: foxden mcp install --client ${drifted.join(",")}   (re-adds at this box's address)`, budget(caps, true), 2)) {
      console.log(paint(caps, `  ${line}`, "dim"));
    }
  }
  return ok ? 0 : 1;
}

/** One client's removal, for `remove` over several. */
interface ClientRemoval {
  client: Client;
  ok: boolean;
  servers: Array<{ product: string; name: string; ok: boolean; detail: string }>;
  permission?: PermissionNote;
  error?: string;
}

/** Several clients' removals: a line per entry, labelled with its client, or one JSON document. */
function printRemovals(caps: Capabilities, json: boolean, results: ClientRemoval[]): number {
  const ok = results.every((r) => r.ok);
  if (json) {
    emitJson({ ok, clients: results.map(({ client, ok, servers, permission, error }) => ({ client, ok, servers, ...(permission ? { permission } : {}), ...(error ? { error } : {}) })) });
    return ok ? 0 : 1;
  }
  if (results.length === 0) {
    note(`foxden mcp remove: nothing to remove: ${NONE_FOUND.split("\n")[0]}`, undefined, caps);
    return 0;
  }
  console.log("");
  const mark = (good: boolean) => (good ? paint(caps, symbol(caps, "ok"), "ok") : paint(caps, symbol(caps, "fail"), "error"));
  for (const r of results) {
    const who = paint(caps, LABEL[r.client], "heading");
    if (r.error !== undefined) console.log(`  ${mark(false)} ${who} ${paint(caps, stripEscapes(r.error), "warn")}`);
    else if (r.servers.length === 0) console.log(`  ${mark(true)} ${who} ${paint(caps, "holds none of the suite's servers", "dim")}`);
    for (const o of r.servers) console.log(`  ${mark(o.ok)} ${who} ${paint(caps, o.name, "accent")} ${paint(caps, stripEscapes(o.detail), o.ok ? "dim" : "warn")}`);
    if (r.permission) printPermission(caps, r.permission);
  }
  console.log("");
  return ok ? 0 : 1;
}

function listServer(caps: Capabilities, json: boolean, server: McpServer): number {
  if (json) {
    emitJson({ servers: [server] });
    return 0;
  }
  console.log("");
  for (const line of headingLines(caps, "The suite's MCP server", "one browser sign-in reaches every app you hold")) console.log(line);
  console.log("");
  const rows = [
    ["  server", "sign-in", "address"].map((h) => paint(caps, h, "dim")),
    [
      `  ${server.name}`,
      paint(caps, "oauth", "dim"),
      server.url
        ? paint(caps, stripEscapes(server.url), "url")
        : paint(caps, server.installed ? "Admin is installed, but its .env has no public origin yet" : ORIGIN_HINT, "dim"),
    ],
  ];
  for (const line of columns(rows, budget(caps), true)) console.log(line);
  console.log("");
  for (const line of wrap(asciify(caps, "connect: foxden mcp (interactive) · foxden mcp install · foxden mcp install --client manual"), budget(caps, true), 2)) {
    console.log(paint(caps, `  ${line}`, "dim"));
  }
  return 0;
}

/** Esc / ^C at any prompt: exit 130 and one line saying nothing changed. */
function cancelledRun(caps: Capabilities): number {
  note("foxden mcp: cancelled, nothing changed.", undefined, caps);
  return 130;
}

/** One client a run reads or writes: its config file (Cursor, OpenCode, Codex, Claude Desktop), and what it holds. */
interface Session {
  client: Client;
  configClient: ConfigClient | null;
  configPath: string | null;
  registered: () => Promise<Registered>;
}

/** Every entry `remove --all` may take out: the gateway, its pre-rename spelling, then each retired per-product server. */
const SUITE_ENTRIES: ReadonlyArray<{ name: string; product: string }> = [
  { name: GATEWAY, product: SUITE_GATEWAY.product },
  { name: LEGACY_SUITE_MCP_SERVER_NAME, product: SUITE_GATEWAY.product },
  ...RETIRED_MCP_SERVERS.map((s) => ({ name: s.name, product: s.app })),
];

/** The client entry `word` names for `remove`: the gateway (either spelling), or a retired per-product
 * entry by its old server name or its product's word; null when it names neither. */
function removeTarget(word: string | undefined): { name: string; product: string } | null {
  if (word === undefined || word === GATEWAY) return { name: GATEWAY, product: SUITE_GATEWAY.product };
  // The gateway's pre-rename name: a client config of an install from earlier holds it.
  if (word === LEGACY_SUITE_MCP_SERVER_NAME) return { name: word, product: SUITE_GATEWAY.product };
  const byName = RETIRED_MCP_SERVERS.find((s) => s.name === word);
  if (byName) return { name: byName.name, product: byName.app };
  const id = canonicalProductId(word);
  const byProduct = RETIRED_MCP_SERVERS.find((s) => s.app === id);
  return byProduct ? { name: byProduct.name, product: byProduct.app } : null;
}

export async function run(args: string[], deps: McpDeps): Promise<number> {
  const caps = deps.caps ?? processCapabilities(args, deps.env);
  return withRunnerGuard("foxden mcp", args, caps, () => runMcp(args, deps, caps));
}

async function runMcp(args: string[], deps: McpDeps, caps: Capabilities): Promise<number> {
  const product = productOrRefuse(args, caps, deps.env);
  if (!product) return 2;
  // Claude Code runs HERE: the client config belongs to this machine, not the box.
  const runner = deps.runner ?? new LocalRunner(deps.env);
  const fs = deps.fs ?? product.target.fs;
  if (wantsHelp(args)) {
    return emitHelp(args, "mcp", USAGE, caps);
  }
  // Positional limit per verb: `mcp list extra` refuses (audit 02 §MEDIUM-3).
  const badFlag = flagFailure("foxden mcp", args, caps, {
    boolean: ["--all", "--dry-run", "--insecure-origin", "--probe", "--no-verify", "--ask-each-time"],
    valued: ["--client", "--origin", "--install-dir"],
    positionals: (words) => (words[0] === "install" || words[0] === "remove" ? 2 : 1),
  });
  if (badFlag !== null) return badFlag;
  const { parsed, error } = parseArgs(product.rest);
  // parseArgs stops at the bad flag, so a later `--json` never reached `parsed`.
  if (error) return failJson(wantsJson(product.rest), error, { caps });
  const interactive = deps.interactive ?? caps.interactive;
  const server = await gatewayServer(fs, parsed.origin, parsed.installDir);
  // `--client auto` or a comma list: each client opens its own session below, so none is opened here.
  const many = parsed.choice === "auto" || parsed.choice === "list";
  const configClient = many ? null : configClientOf(parsed.client);
  const localFs = deps.fs ?? new RealFs();
  const platform = deps.platform ?? caps.platform;
  let configPath: string | null = null;
  if (configClient && parsed.verb !== "list" && (parsed.verb !== undefined || interactive)) {
    try { configPath = await clientConfigPath(configClient, deps.env, localFs); } catch (error) {
      return failJson(parsed.json, `foxden mcp: ${error instanceof McpConfigError ? error.message : "Unsafe or unreadable client config path; check ownership, permissions and symlinks."}\n  → foxden mcp list   the server's name and URL for manual setup`, { code: 1, caps });
    }
  }
  // What matters is whether the server answers from where the client runs.
  const probe = deps.probe ?? (deps.runner === undefined ? new FetchProbe() : null);

  /** One client this run reads or writes: its file, and what it holds, read once. */
  const session = (client: Client, path: string | null): Session => {
    const cc = configClientOf(client);
    // `claude mcp list` once per run: the slowest thing here.
    let held: Promise<Registered> | null = null;
    return {
      client, configClient: cc, configPath: path,
      registered: () => (held ??= cc ? readClientServers(localFs, path!, cc)
        : client === "claude-desktop" ? readDesktopServers(localFs, path) : readRegistered(runner)),
    };
  };
  const single = session(parsed.client, configClient ? configPath : parsed.client === "claude-desktop" ? desktopConfigPath(platform, deps.env) : null);
  /** One of several clients' sessions, or the sentence (safe to print) saying why its file cannot be used. */
  const open = async (client: Client): Promise<Session | string> => {
    const cc = configClientOf(client);
    if (!cc) return session(client, client === "claude-desktop" ? desktopConfigPath(platform, deps.env) : null);
    try { return session(client, await clientConfigPath(cc, deps.env, localFs)); } catch (error) {
      return error instanceof McpConfigError ? error.message : "Unsafe or unreadable client config path; check ownership, permissions and symlinks.";
    }
  };
  /** What a multi-client run acts on: every client found on this machine (`auto`), or the ones the list named. */
  const chosenClients = async (): Promise<Client[]> => (parsed.choice === "auto" ? detectClients(runner, localFs, deps.env, platform) : parsed.clients);
  /** Why a client's read-back failed, in words safe to print; anything but a runner failure of Claude Code's is a bug. */
  const unreadable = (err: unknown, s: Session): string => {
    if (err instanceof RunnerError) return explainClaudeFailure(err);
    if (s.client === "claude-code") throw err;
    return "could not safely read its config; check ownership and syntax manually.";
  };

  /** Connects (or previews) the gateway at `target` in one client, allows its tools, then verifies it. */
  const connect = async (s: Session, target: Connectable): Promise<{ outcome: Outcome; permission?: PermissionNote }> => {
    let outcome: Outcome;
    const base = { product: target.product, name: target.name, url: target.url };
    if (s.configClient) {
      try {
        const detail = await editClientConfig(localFs, s.configPath!, s.configClient, target.name, target.url, parsed.dryRun);
        outcome = { ...base, ok: true, detail: `${detail}; ${signInStep(s.configClient, target.name)}` };
      } catch (error) {
        // Never print filesystem/parser errors with potentially secret-bearing content.
        outcome = { ...base, ok: false, detail: `${error instanceof McpConfigError ? error.message : "Could not safely edit client config; check ownership, permissions and symlinks."} Next: foxden mcp list.` };
      }
    } else if (s.client === "claude-desktop") {
      // The laptop's file whatever box the origin came from. One `--client claude-desktop` was refused before this
      // when there is no file to find; one of several clients says so in its own row.
      outcome = s.configPath === null
        ? { ...base, ok: false, detail: "cannot find Claude Desktop's config directory: HOME (or APPDATA on Windows) is unset." }
        : await connectDesktop(localFs, s.configPath, target, parsed.dryRun);
    } else {
      outcome = await connectOne(runner, target, parsed.dryRun, await heldByClaude(s.registered));
    }
    // Claude Code holds the gateway now (or would): allow its tools, before the probe judges the address.
    const permission = s.client === "claude-code" && outcome.ok
      ? await gatewayPermission(localFs, deps.env, true, parsed.dryRun, parsed.askEachTime)
      : undefined;
    if (!parsed.dryRun && !parsed.noVerify && probe !== null) await verify(probe, outcome);
    return { outcome, permission };
  };
  /** Connects the gateway in each client, in order, and reports them together. */
  const connectMany = async (target: Connectable, clients: Client[]): Promise<number> => {
    if (clients.length === 0) return failJson(parsed.json, `foxden mcp install: ${NONE_FOUND}`, { code: 3, caps });
    const results: ClientOutcome[] = [];
    for (const client of clients) {
      const s = await open(client);
      if (typeof s === "string") results.push({ client, outcome: { product: target.product, name: target.name, url: target.url, ok: false, detail: `${s} Next: foxden mcp list.` } });
      else results.push({ client, ...(await connect(s, target)) });
    }
    return reportMany(caps, parsed.json, results);
  };
  /** The client's view: the gateway joined to what it holds, `--probe` asked of each held address. */
  const rowsFor = async (s: Session, registered: Registered): Promise<StatusRow[]> => {
    const rows = statusRows(server, registered);
    if (s.configClient) for (const row of rows) if (row.url === null && row.state !== "retired") row.state = "missing";
    if (parsed.probe && probe !== null) {
      for (const row of rows) {
        if (row.url !== null && row.state !== "retired") row.probe = await probe.probe(row.url, PROBE_TIMEOUT_MS);
      }
    }
    return rows;
  };
  /** Takes the gateway (or `target`, or with `--all` every suite entry) out of one of several clients, only where it
   * is held. Claude Desktop's file is never edited to remove: its row says where the entry is. */
  const removeFrom = async (client: Client, target: { name: string; product: string } | null): Promise<ClientRemoval> => {
    const s = await open(client);
    if (typeof s === "string") return { client, ok: false, servers: [], error: s };
    let registered: Registered;
    try { registered = await s.registered(); } catch (err) {
      return { client, ok: false, servers: [], error: unreadable(err, s) };
    }
    const chosen = (target ? [target] : SUITE_ENTRIES).filter((x) => registered.has(x.name));
    const servers: ClientRemoval["servers"] = [];
    if (s.client === "claude-desktop") {
      for (const x of chosen) servers.push({ ...x, ok: false, detail: `foxden does not take entries out of Claude Desktop's file: delete mcpServers.${x.name} from ${s.configPath} by hand, then restart it.` });
      return { client, ok: servers.length === 0, servers };
    }
    if (s.configClient) {
      const [cc, path] = [s.configClient, s.configPath!];
      try {
        // Refuse a later name conflict before removing any earlier entry.
        if (!parsed.dryRun && chosen.length > 1) for (const x of chosen) await editClientConfig(localFs, path, cc, x.name, null, true);
        for (const x of chosen) servers.push({ ...x, ok: true, detail: await editClientConfig(localFs, path, cc, x.name, null, parsed.dryRun) });
      } catch (error) {
        return { client, ok: false, servers, error: error instanceof McpConfigError ? error.message : "could not safely edit its config; check ownership, permissions and symlinks." };
      }
      return { client, ok: true, servers };
    }
    for (const x of chosen) {
      const argv = removeArgv(x.name);
      const shown = shellJoin(redactedArgv(argv));
      if (parsed.dryRun) {
        servers.push({ ...x, ok: true, detail: `would run: ${shown}` });
        continue;
      }
      try {
        const res = await runner.run(argv);
        servers.push(res.code === 0
          ? { ...x, ok: true, detail: "removed from Claude Code" }
          : { ...x, ok: false, detail: `claude mcp remove exited ${res.code}: ${redactShapes((res.stderr || res.stdout).trim())}` });
      } catch (err) {
        if (!(err instanceof RunnerError)) throw err;
        servers.push({ ...x, ok: false, detail: `${explainClaudeFailure(err)} By hand: ${shown}` });
      }
    }
    // The gateway's allow rule goes with the gateway, as it does for Claude Code alone.
    const permission = (target ? target.name === GATEWAY : registered.has(GATEWAY)) ? await gatewayPermission(localFs, deps.env, false, parsed.dryRun) : undefined;
    return { client, ok: servers.every((o) => o.ok), servers, ...(permission ? { permission } : {}) };
  };
  const noDesktopHome = (): number | null =>
    parsed.client === "claude-desktop" && desktopConfigPath(platform, deps.env) === null
      ? failJson(
        parsed.json,
        "foxden mcp install: cannot find Claude Desktop's config directory: HOME (or APPDATA on Windows) is unset.\n" +
          "  → set HOME, or add the server in Claude Desktop → Settings → Connectors instead",
        { code: 1, caps },
      )
      : null;

  if (parsed.verb === "list") return listServer(caps, parsed.json, server);
  // Claude Desktop's entry is read back for status, but only ever taken out by hand.
  if (!many && ((parsed.client === "manual" && parsed.verb === "status") || ((parsed.client === "manual" || parsed.client === "claude-desktop") && parsed.verb === "remove"))) {
    return failJson(parsed.json, `foxden mcp: ${parsed.verb} is not supported for --client ${parsed.client}; inspect or remove the entry in that client's config manually.\n  → foxden mcp list   the server's name`, { caps });
  }

  if (parsed.verb === "status") {
    if (many) {
      const results: ClientStatus[] = [];
      for (const client of await chosenClients()) {
        const s = await open(client);
        if (typeof s === "string") {
          results.push({ client, rows: [], error: s });
          continue;
        }
        try {
          results.push({ client, rows: await rowsFor(s, await s.registered()) });
        } catch (err) {
          results.push({ client, rows: [], error: unreadable(err, s) });
        }
      }
      return printStatusMany(caps, parsed.json, results);
    }
    let registered: Registered;
    try {
      registered = await single.registered();
    } catch (err) {
      if (configClient || parsed.client === "claude-desktop") return failJson(parsed.json, "foxden mcp status: could not safely read client config; check ownership and syntax manually.\n  → foxden mcp list", { code: 1, caps });
      if (!(err instanceof RunnerError)) throw err;
      return failJson(parsed.json, `foxden mcp status: ${explainClaudeFailure(err)}${claudeHint(err)}`, { code: 3, caps });
    }
    return printStatus(caps, parsed.json, await rowsFor(single, registered), parsed.client);
  }

  if (parsed.verb === "remove") {
    if (many) {
      const target = parsed.all ? null : removeTarget(parsed.target);
      if (!parsed.all && !target) {
        return failJson(
          parsed.json,
          `foxden mcp remove: "${truncateArg(parsed.target ?? "")}" is not a server foxden connects. The suite has one: ${GATEWAY}.\n  → foxden mcp status --client auto   what each client holds today`,
          { caps },
        );
      }
      const results: ClientRemoval[] = [];
      for (const client of await chosenClients()) results.push(await removeFrom(client, target));
      return printRemovals(caps, parsed.json, results);
    }
    let chosen: Array<{ name: string; product: string }>;
    if (parsed.all) {
      // Only what the client holds, under --dry-run too: else it is not a preview.
      let registered: Registered;
      try {
        registered = await single.registered();
      } catch (err) {
        if (configClient) return failJson(parsed.json, "foxden mcp remove: could not safely read client config; check ownership and syntax manually.\n  → foxden mcp list", { code: 1, caps });
        if (!(err instanceof RunnerError)) throw err;
        return failJson(parsed.json, `foxden mcp remove: ${explainClaudeFailure(err)}${claudeHint(err)}`, { code: 3, caps });
      }
      chosen = SUITE_ENTRIES.filter((s) => registered.has(s.name));
      if (chosen.length === 0) {
        // Not a refusal: nothing is wrong, there is simply nothing to undo.
        note(`foxden mcp remove: nothing to remove: ${configClient ?? "Claude Code"} holds none of the suite's servers.`, undefined, caps);
        if (parsed.json) emitJson({ ok: true, ...(configClient ? { client: configClient } : {}), servers: [] });
        return 0;
      }
    } else {
      const target = removeTarget(parsed.target);
      if (!target) {
        return failJson(
          parsed.json,
          `foxden mcp remove: "${truncateArg(parsed.target ?? "")}" is not a server foxden connects. The suite has one: ${GATEWAY}.\n  → foxden mcp status   what the client holds today`,
          { caps },
        );
      }
      chosen = [target];
    }
    if (configClient) {
      try {
        // Refuse a later name conflict before removing any earlier entry.
        if (!parsed.dryRun && chosen.length > 1) for (const s of chosen) {
          await editClientConfig(localFs, configPath!, configClient, s.name, null, true);
        }
        const outcomes = [];
        for (const s of chosen) outcomes.push({ ...s, ok: true,
          detail: await editClientConfig(localFs, configPath!, configClient, s.name, null, parsed.dryRun) });
        if (parsed.json) emitJson({ ok: true, client: configClient, servers: outcomes });
        else console.log(outcomes.map((o) => stripEscapes(`${o.name}: ${o.detail}`)).join("\n"));
        return 0;
      } catch (error) {
        return failJson(parsed.json, `foxden mcp remove: ${error instanceof McpConfigError ? error.message : "could not safely edit client config; check ownership, permissions and symlinks."}\n  → foxden mcp list`, { code: 1, caps });
      }
    }
    const outcomes: Array<{ product: string; name: string; ok: boolean; detail: string }> = [];
    // A dry run must say whether the real run could: this exited 0 with a clean
    // preview on a machine with no `claude`.
    let claudeMissing = false;
    if (parsed.dryRun) {
      try {
        await single.registered();
      } catch (err) {
        if (!(err instanceof RunnerError)) throw err;
        claudeMissing = isMissingExecutable(err);
      }
    }
    // Every remove failing on an unrunnable `claude` is `status`'s not-ready refusal.
    let notRun: RunnerError | null = null;
    let spawnFailures = 0;
    for (const s of chosen) {
      const argv = removeArgv(s.name);
      if (parsed.dryRun) {
        outcomes.push({ ...s, ok: true, detail: `would run: ${shellJoin(redactedArgv(argv))}` });
        continue;
      }
      try {
        const res = await runner.run(argv);
        outcomes.push(
          res.code === 0
            ? { ...s, ok: true, detail: "removed from Claude Code" }
            : { ...s, ok: false, detail: `claude mcp remove exited ${res.code}: ${(res.stderr || res.stdout).trim()}` },
        );
      } catch (err) {
        if (!(err instanceof RunnerError)) throw err;
        notRun = err;
        spawnFailures++;
        outcomes.push({ ...s, ok: false, detail: `${explainClaudeFailure(err)} By hand: ${shellJoin(redactedArgv(argv))}` });
      }
    }
    // The gateway's allow rule goes with it, whether or not `claude` could run: a rule naming a server that is
    // gone would allow whatever is next added under that name. Only that one rule; every other is left alone.
    const permission = chosen.some((s) => s.name === GATEWAY) ? await gatewayPermission(localFs, deps.env, false, parsed.dryRun) : undefined;
    if (notRun !== null && spawnFailures === outcomes.length) {
      return failJson(parsed.json, `foxden mcp remove: ${explainClaudeFailure(notRun)}${claudeHint(notRun)}`, { code: 3, extra: { servers: outcomes, ...(permission ? { permission } : {}) }, caps });
    }
    const ok = outcomes.every((o) => o.ok);
    if (parsed.json) {
      emitJson({ ok, servers: outcomes, ...(permission ? { permission } : {}), ...(claudeMissing ? { claude: "not found" } : {}) });
      return ok ? 0 : 1;
    }
    console.log("");
    for (const o of outcomes) {
      const mark = o.ok ? paint(caps, symbol(caps, "ok"), "ok") : paint(caps, symbol(caps, "fail"), "error");
      console.log(`  ${mark} ${paint(caps, o.name, "accent")} ${paint(caps, stripEscapes(o.detail), o.ok ? "dim" : "warn")}`);
    }
    if (permission) printPermission(caps, permission);
    console.log("");
    if (claudeMissing) note("foxden mcp remove: could not find `claude`: the preview above would not run as it stands.", undefined, caps);
    return ok ? 0 : 1;
  }

  if (parsed.verb === "install") {
    // The gateway's pre-rename spelling installs the same server: an old scripted line keeps working.
    if (parsed.target !== undefined && parsed.target !== GATEWAY && parsed.target !== LEGACY_SUITE_MCP_SERVER_NAME) {
      const retired = removeTarget(parsed.target);
      return failJson(
        parsed.json,
        (retired
          ? `foxden mcp install: per-product MCP servers are retired; ${GATEWAY} reaches ${truncateArg(parsed.target)} and every other app you hold, with one sign-in.\n`
          : `foxden mcp install: "${truncateArg(parsed.target)}" is not a server. The suite has one: ${GATEWAY}.\n`) +
          `  → foxden mcp install   connect ${GATEWAY}`,
        { caps },
      );
    }
    if (server.url === null) {
      // Exit 3, not 1: the published "box is not ready" code (audit 12 §M5).
      return failJson(
        parsed.json,
        server.installed
          ? `foxden mcp install: ${server.productName}'s .env has no public origin yet: finish foxden init (the domain step) first.`
          : `foxden mcp install: Admin is not installed on this box, so foxden does not know where ${GATEWAY} runs.\n` +
            "  → foxden mcp install --origin https://admin.example.com   name Admin's address yourself",
        { code: server.installed ? 1 : 3, caps },
      );
    }
    const target = server as Connectable;
    if (many) return connectMany(target, await chosenClients());
    if (parsed.client === "manual") {
      if (parsed.json) {
        emitJson({ ok: true, client: "manual", servers: [{ product: target.product, name: target.name, url: target.url }] });
        return 0;
      }
      for (const line of manualRecipe(caps, target)) console.log(line);
      return 0;
    }
    const refused = noDesktopHome();
    if (refused !== null) return refused;
    const { outcome, permission } = await connect(single, target);
    return report(caps, parsed.json, outcome, parsed.client, permission);
  }

  // --- interactive (no verb) --------------------------------------------------
  // No verb in a pipe degrades to `mcp list`; an unknown verb is a usage error.
  if (parsed.verb !== undefined) {
    // One line and the way to the page, not the whole page.
    return failJson(
      parsed.json,
      `foxden mcp: unknown verb "${truncateArg(parsed.verb)}".\n  ${USAGE.split("\n")[0]!.replace(/^foxden mcp: /, "")}\n  → foxden mcp --help   every verb and option`, { caps },
    );
  }
  if (!interactive) return listServer(caps, parsed.json, server);
  const refused = noDesktopHome();
  if (refused !== null) return refused;
  const prompt: McpPrompt = deps.prompt ?? clackAsk;
  // No `--client`: find the agents on this machine and offer every client, those ticked, once the address is known.
  const asking = parsed.choice === "default";
  const title = asking || many ? "Connect your agents to the suite" : `Connect ${parsed.client} to the suite`;
  console.log("");
  console.log(`  ${paint(caps, title, "heading")} ${paint(caps, `${GATEWAY}: one sign-in for every app you hold`, "dim")}`);
  console.log("");
  let url = server.url;
  if (url === null) {
    // The placeholder is a hint, not a default: an empty line is clack's
    // `undefined`, so validate in-prompt.
    const answer = await prompt.text({
      message: `Admin's public address (${GATEWAY} lives there)`,
      placeholder: "https://admin.example.com",
      validate: (value) =>
        originOf(value, parsed.insecureOrigin) ? undefined : "Enter the full https address, e.g. https://admin.example.com",
    });
    if (cancelled(answer)) return cancelledRun(caps);
    const origin = originOf(answer, parsed.insecureOrigin);
    if (!origin) return failJson(parsed.json, `foxden mcp: "${redactShapes(String(answer ?? ""))}" is not an https://host origin; nothing connected.`, { code: 1, caps });
    url = origin + server.path;
  }
  const target = { ...server, url };
  if (parsed.client === "manual") {
    for (const line of manualRecipe(caps, target)) console.log(line);
    return 0;
  }
  if (!asking && !many) {
    const { outcome, permission } = await connect(single, target);
    return report(caps, parsed.json, outcome, parsed.client, permission);
  }
  if (many) return connectMany(target, await chosenClients());
  const found = await detectClients(runner, localFs, deps.env, platform);
  const question = {
    message: `Connect ${GATEWAY} to which agents? (space to pick, enter when done)`,
    options: CONNECTABLE.map((c) => ({ value: c, label: LABEL[c], ...(found.includes(c) ? { hint: "found on this machine" } : {}) })),
    initialValues: found,
    required: true,
  };
  const picked = prompt.multiselect ? await prompt.multiselect(question) : await clackAsk.multiselect(question);
  if (cancelled(picked)) return cancelledRun(caps);
  return connectMany(target, picked);
}
