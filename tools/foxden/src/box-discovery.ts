/**
 * The boxes this machine already knows about, so `connect` (and `init`, which
 * connects first when no box is saved) offers them instead of asking for an
 * address, a user and a key. Four places, in the order they are offered:
 *
 *   1. `~/.ssh/config`, `Include`s followed (`ssh-config.ts`): what the
 *      operator wrote down on purpose;
 *   2. shell history: every `ssh deploy@203.0.113.7 -i ~/.ssh/vps -p 2222`
 *      this person has typed, newest first, with its user, port and key;
 *   3. the Hetzner Cloud and DigitalOcean CLIs, when installed and signed in:
 *      every server on the account, by its own name, as `root@<ipv4>`;
 *   4. nothing else. `known_hosts` is not read: it is hashed on most Linux
 *      installs and never says which user, so it could only ever guess.
 *
 * Everything is read on THIS machine and nothing leaves it: of a history file
 * only the destination of an `ssh` line is kept, and a cloud CLI is run with
 * the account it is already signed in to. Every source fails soft: a missing
 * file, a CLI that is not installed, signed out or slow is simply no rows.
 * Every value is validated as an ssh destination (`parseHost`) before it can
 * reach a picker, and a cloud server's name is printed with every control
 * character removed, since another API chose it.
 */
import { parseHost } from "./adapters/ssh-runner.ts";
import { isBoxName } from "./connection.ts";
import type { FsPort } from "./ports/fs.ts";
import type { CommandRunner } from "./ports/runner.ts";
import { describeSshHost, likelyServers, readSshHosts, type SshConfigHost } from "./ssh-config.ts";

/** Another API's text as one plain line for a hint: every escape sequence and
 * control character gone (`stripEscapes` keeps colour, which a hint has no use for). */
function plain(text: string, max: number): string {
  return text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/[\x00-\x1f\x7f-\x9f]/g, "").slice(0, max);
}

export interface BoxCandidate {
  /** What ssh is handed: an alias, or `[user@]host[:port]`. */
  spec: string;
  /** The machine itself, lower-cased: one row per box, however many names it has. */
  address: string;
  /** A private key the operator used for it (`ssh -i`), checked to exist. */
  identity?: string;
  /** The name to save it under: a cloud server's own, when it is a valid box name. */
  name?: string;
  /** Where it was found, for the picker's hint. */
  where: string;
}

/** ssh's options that take a value (`man ssh`); every other `-x` is a flag. */
const VALUED = new Set("BbcDEeFIiJLlmOoPpQRSWw".split(""));

/** What one `ssh …` command line says about where it went. */
export interface SshCommand {
  destination: string;
  user?: string;
  port?: number;
  identity?: string;
  /** Went through a bastion: a connection foxden cannot save, so not offered. */
  jumped: boolean;
}

/** One shell command, if it is an interactive `ssh` to a box. Deliberately
 * plain: whitespace-split, no quoting, a quoted ssh argument is a remote
 * command, which comes after the destination and is never read. */
export function parseSshCommand(line: string): SshCommand | null {
  const words = line.trim().split(/\s+/);
  // `sudo ssh …`, `command ssh …`, `exec ssh …` are still ssh.
  while (words.length > 0 && ["sudo", "command", "exec", "env", "noglob"].includes(words[0]!)) words.shift();
  if (words[0] !== "ssh") return null;
  const out: SshCommand = { destination: "", jumped: false };
  for (let i = 1; i < words.length; i++) {
    const word = words[i]!;
    if (word === "--") {
      out.destination = words[i + 1] ?? "";
      break;
    }
    if (!word.startsWith("-") || word === "-") {
      out.destination = word;
      break;
    }
    // A cluster of flags (`-At`), the last of which may take a value: glued
    // (`-p2222`) or as the next word (`-p 2222`).
    for (let j = 1; j < word.length; j++) {
      const flag = word[j]!;
      if (!VALUED.has(flag)) continue;
      const value = j + 1 < word.length ? word.slice(j + 1) : (words[++i] ?? "");
      if (flag === "p") out.port = Number(value);
      else if (flag === "l") out.user = value;
      else if (flag === "i") out.identity = value;
      else if (flag === "J") out.jumped = true;
      else if (flag === "o") {
        const [key, ...rest] = value.split("=");
        const v = rest.join("=");
        const k = (key ?? "").toLowerCase();
        if (k === "port") out.port = Number(v);
        else if (k === "user") out.user = v;
        else if (k === "identityfile") out.identity = v;
        else if (k === "proxyjump" || k === "proxycommand") out.jumped = true;
      }
      break;
    }
  }
  if (!out.destination) return null;
  // `ssh://user@host:port`, which ssh accepts too.
  const url = out.destination.match(/^ssh:\/\/(?:([^@/]+)@)?([^:/]+)(?::(\d+))?\/?$/);
  if (url) {
    out.destination = url[2]!;
    if (url[1]) out.user = url[1];
    if (url[3]) out.port = Number(url[3]);
  } else {
    const at = out.destination.lastIndexOf("@");
    if (at > 0) {
      out.user = out.destination.slice(0, at);
      out.destination = out.destination.slice(at + 1);
    }
  }
  if (out.port !== undefined && !(Number.isInteger(out.port) && out.port >= 1 && out.port <= 65535)) return null;
  return out;
}

/** Not a VPS: the git forges every developer pushes to, and this machine. */
const NOT_A_SERVER = /^(github\.com|gitlab\.com|bitbucket\.org|ssh\.dev\.azure\.com|codeberg\.org|localhost|127\.\d+\.\d+\.\d+|::1)$/i;

/** A name only DNS can resolve: an IP, or something with a dot. A bare word in
 * history is an `~/.ssh/config` alias (offered from there, with its settings) or
 * an `/etc/hosts` name that means nothing on the next machine. */
function looksLikeAServer(host: string): boolean {
  if (NOT_A_SERVER.test(host)) return false;
  return host.includes(".") || host.includes(":");
}

function expandHome(path: string, home: string): string {
  return path === "~" ? home : path.startsWith("~/") ? `${home}${path.slice(1)}` : path;
}

/** The history files a shell keeps, newest command last in each. */
function historyFiles(env: Record<string, string | undefined>, home: string): Array<{ path: string; shown: string }> {
  const data = env.XDG_DATA_HOME || `${home}/.local/share`;
  const files = [
    { path: env.HISTFILE, shown: "your shell history" },
    { path: `${home}/.zsh_history`, shown: "~/.zsh_history" },
    { path: `${home}/.bash_history`, shown: "~/.bash_history" },
    { path: `${data}/fish/fish_history`, shown: "fish history" },
  ];
  const seen = new Set<string>();
  return files.filter((f): f is { path: string; shown: string } => {
    if (!f.path || seen.has(f.path)) return false;
    seen.add(f.path);
    return true;
  });
}

/** One history line as the command typed: zsh's `: <ts>:0;cmd`, fish's
 * `- cmd: cmd`, bash's plain line (its `#<ts>` lines are not commands). */
function commandOf(line: string): string {
  return line.replace(/^: \d+:\d+;/, "").replace(/^- cmd: /, "");
}

/** How far back history is read, per file: a year of a busy shell is ~50k
 * lines and the boxes worth offering are the recent ones. */
const HISTORY_TAIL = 5000;
/** History rows offered at most; the config and the cloud carry the rest. */
const HISTORY_ROWS = 8;

/** Boxes this person has ssh'd to, newest first. */
export async function historyCandidates(
  fs: FsPort,
  env: Record<string, string | undefined>,
): Promise<BoxCandidate[]> {
  const home = env.HOME || env.USERPROFILE;
  if (!home) return [];
  const found: Array<BoxCandidate & { order: number }> = [];
  const bySpec = new Map<string, number>();
  for (const file of historyFiles(env, home)) {
    let text: string;
    try {
      if (!(await fs.exists(file.path))) continue;
      text = await fs.readFile(file.path);
    } catch {
      continue;
    }
    const lines = text.split("\n").slice(-HISTORY_TAIL);
    for (let n = 0; n < lines.length; n++) {
      const ssh = parseSshCommand(commandOf(lines[n]!));
      if (!ssh || ssh.jumped || !looksLikeAServer(ssh.destination)) continue;
      const user = ssh.user ? `${ssh.user}@` : "";
      const ported = ssh.port !== undefined && ssh.port !== 22;
      // A colon-bearing address takes its port in brackets (`parseHost`).
      const host = ported && ssh.destination.includes(":") ? `[${ssh.destination}]` : ssh.destination;
      const spec = `${user}${host}${ported ? `:${ssh.port}` : ""}`;
      if (!parseHost(spec)) continue;
      const identity = ssh.identity ? expandHome(ssh.identity, home) : undefined;
      // Recency within a file is line order; across files, the later file wins
      // nothing: each keeps its own newest-last order.
      const order = n / lines.length;
      const at = bySpec.get(spec);
      if (at === undefined) {
        bySpec.set(spec, found.length);
        found.push({ spec, address: ssh.destination.toLowerCase(), where: `you ssh'd here (${file.shown})`, order, ...(identity ? { identity } : {}) });
      } else if (order >= found[at]!.order) {
        const seen = found[at]!;
        seen.order = order;
        seen.where = `you ssh'd here (${file.shown})`;
        if (identity) seen.identity = identity;
      }
    }
  }
  found.sort((a, b) => b.order - a.order);
  const out: BoxCandidate[] = [];
  for (const { order: _order, ...c } of found) {
    // A key that is no longer there would only make ssh fail with a worse message.
    if (c.identity !== undefined && !(await fs.exists(c.identity).catch(() => false))) delete c.identity;
    out.push(c);
    if (out.length >= HISTORY_ROWS) break;
  }
  return out;
}

/** A box name `connect --name` accepts, or nothing. */
function boxName(name: unknown): string | undefined {
  return typeof name === "string" && isBoxName(name) ? name : undefined;
}

interface CloudServer {
  name: unknown;
  ip: unknown;
  status: unknown;
}

/** One provider's CLI: the argv that lists servers as JSON, and how to read it. */
interface CloudCli {
  label: string;
  argv: string[];
  servers: (doc: unknown) => CloudServer[];
}

const CLOUD_CLIS: readonly CloudCli[] = [
  {
    label: "Hetzner Cloud",
    argv: ["hcloud", "server", "list", "-o", "json"],
    servers: (doc) =>
      (Array.isArray(doc) ? doc : []).map((s: any) => ({ name: s?.name, ip: s?.public_net?.ipv4?.ip, status: s?.status })),
  },
  {
    label: "DigitalOcean",
    argv: ["doctl", "compute", "droplet", "list", "--output", "json"],
    servers: (doc) =>
      (Array.isArray(doc) ? doc : []).map((s: any) => ({
        name: s?.name,
        ip: (Array.isArray(s?.networks?.v4) ? s.networks.v4 : []).find((n: any) => n?.type === "public")?.ip_address,
        status: s?.status,
      })),
  },
];

const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

/** A CLI that answers in under this is signed in and reachable; a slower one
 * costs the picker more than its rows are worth. */
const CLOUD_TIMEOUT_MS = 4000;

/** Every server on each cloud account this machine's CLIs are signed in to.
 * Both providers' images log in as root, so that is the user offered: the
 * probe says plainly if the box wants another. */
export async function cloudCandidates(runner: CommandRunner): Promise<BoxCandidate[]> {
  const lists = await Promise.all(
    CLOUD_CLIS.map(async (cli) => {
      try {
        const res = await runner.run(cli.argv, { timeoutMs: CLOUD_TIMEOUT_MS });
        if (res.code !== 0) return [];
        return cli.servers(JSON.parse(res.stdout)).flatMap((s): BoxCandidate[] => {
          if (typeof s.ip !== "string" || !IPV4.test(s.ip)) return [];
          const name = boxName(s.name);
          const shown = typeof s.name === "string" ? plain(s.name, 40) : "";
          const status = typeof s.status === "string" && s.status !== "running" && s.status !== "active" ? ` (${plain(s.status, 20)})` : "";
          return [{
            spec: `root@${s.ip}`,
            address: s.ip,
            where: `${cli.label}${shown ? `: ${shown}` : ""}${status}`,
            ...(name ? { name } : {}),
          }];
        });
      } catch {
        // Not installed (a spawn error), timed out, or not JSON: no rows.
        return [];
      }
    }),
  );
  return lists.flat();
}

/** `~/.ssh/config`'s boxes as candidates. */
export function configCandidates(hosts: readonly SshConfigHost[]): BoxCandidate[] {
  return likelyServers(hosts).map((h) => {
    const where = describeSshHost(h);
    return { spec: h.alias, address: (h.hostName ?? h.alias).toLowerCase(), where: where ? `~/.ssh/config: ${where}` : "~/.ssh/config" };
  });
}

export interface DiscoverDeps {
  fs: FsPort;
  env: Record<string, string | undefined>;
  /** The LOCAL runner a cloud CLI is spawned through. */
  runner: CommandRunner;
  /** `--offline`: the cloud CLIs are network calls, so they are skipped. */
  offline: boolean;
}

/** Every box worth offering, one row per machine: config first, then history,
 * then the cloud: a later source naming a machine already listed lends it a
 * name (a cloud server's) or a key (history's) rather than a second row. */
export async function discoverBoxes(deps: DiscoverDeps): Promise<BoxCandidate[]> {
  const [config, history, cloud] = await Promise.all([
    readSshHosts(deps.fs, deps.env).then(configCandidates),
    historyCandidates(deps.fs, deps.env),
    deps.offline ? Promise.resolve([]) : cloudCandidates(deps.runner),
  ]);
  const out: BoxCandidate[] = [];
  const byAddress = new Map<string, BoxCandidate>();
  for (const candidate of [...config, ...history, ...cloud]) {
    const known = byAddress.get(candidate.address);
    if (known) {
      if (known.name === undefined && candidate.name !== undefined) known.name = candidate.name;
      // A key is only lent to the same destination: root's key is not deploy's.
      if (known.identity === undefined && candidate.identity !== undefined && known.spec === candidate.spec) known.identity = candidate.identity;
      continue;
    }
    const copy = { ...candidate };
    byAddress.set(candidate.address, copy);
    out.push(copy);
  }
  return out;
}
