/**
 * The boxes already in `~/.ssh/config`, so `connect` need not ask for them
 * again. An alias IS a valid `--host` (ssh resolves the rest), so these entries
 * are for SHOWING, not for rebuilding a destination.
 * Deliberately small: Host/HostName/User/Port/IdentityFile, `K v` and `K=v`.
 * Wildcards and aliases ssh's grammar would refuse are dropped. `Include` is
 * followed the way ssh does: relative to `~/.ssh`, `~` expanded, a `*`/`?` glob
 * in the file name: because tools write their hosts there (OrbStack, Colima,
 * a team's `config.d/`), and a box hidden behind one line is still a box.
 */
import type { FsPort } from "./ports/fs.ts";

export interface SshConfigHost {
  /** The name to pass ssh: and therefore `foxden connect`. */
  alias: string;
  hostName?: string;
  user?: string;
  port?: number;
  identity?: string;
  /** `ProxyJump`; ssh hops: carried only so support bundles name the chain. */
  proxyJump?: string;
  /** `ProxyCommand`. Never overridden: that breaks corporate-VPN setups. */
  proxyCommand?: string;
}

/** The same shape `parseHost` accepts, so a listed alias is always usable. */
const ALIAS = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function tokens(line: string): string[] {
  const stripped = line.trim();
  if (stripped === "" || stripped.startsWith("#")) return [];
  // Keyword splits on whitespace or one `=`; arguments on whitespace only, so
  // `-oProxyCommand=evil` stays one word and is refused as one.
  const split = stripped.match(/^(\S+?)(?:\s*=\s*|\s+)(.*)$/);
  if (!split) return [stripped];
  const values = split[2]!.match(/"[^"]*"|\S+/g) ?? [];
  return [split[1]!, ...values.map((v) => (v.startsWith('"') ? v.slice(1, -1) : v))];
}

export function parseSshConfig(text: string): SshConfigHost[] {
  const hosts: SshConfigHost[] = [];
  let current: SshConfigHost[] = [];
  for (const line of text.split("\n")) {
    const [keyword, ...values] = tokens(line);
    if (!keyword) continue;
    const key = keyword.toLowerCase();
    if (key === "match") {
      // A `Match` block's settings are not the previous Host's; conditions are unevaluated.
      current = [];
      continue;
    }
    if (key === "host") {
      // One `Host` line can name several aliases; the settings below apply to all.
      current = values.filter((alias) => ALIAS.test(alias)).map((alias) => ({ alias }));
      hosts.push(...current);
      continue;
    }
    const value = values[0];
    if (value === undefined || current.length === 0) continue;
    for (const host of current) {
      if (key === "hostname") {
        // Literal IPv6 is often bracketed so it cannot clash with :port; ssh
        // strips the brackets and so do we.
        host.hostName = value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
      }
      else if (key === "user") host.user = value;
      else if (key === "port") {
        const port = Number(value);
        if (Number.isInteger(port) && port >= 1 && port <= 65535) host.port = port;
      } else if (key === "identityfile") host.identity = value;
      // Multi-word directives keep their tail; ssh joins on a single space.
      else if (key === "proxyjump") host.proxyJump = values.join(" ");
      else if (key === "proxycommand") host.proxyCommand = values.join(" ");
    }
  }
  return hosts;
}

export function sshConfigPath(env: Record<string, string | undefined>): string | null {
  // Windows OpenSSH reads %USERPROFILE% and Node leaves HOME unset there. With
  // neither set there is NO config: the old `.` fallback read `./.ssh/config`,
  // a file anyone who can write the cwd chose (SB1.10).
  const home = env.HOME || env.USERPROFILE;
  return home ? `${home}/.ssh/config` : null;
}

/** The files an `Include` line names. Kept apart from `parseSshConfig`, which
 * stays pure: following one is I/O. */
export function includesOf(text: string): string[] {
  const found: string[] = [];
  for (const line of text.split("\n")) {
    const [keyword, ...values] = tokens(line);
    if (keyword?.toLowerCase() === "include") found.push(...values);
  }
  return found;
}

/** ssh's own nesting limit is 16; four is every real config with room to spare. */
const MAX_INCLUDE_DEPTH = 4;
const MAX_INCLUDED_FILES = 32;

/** One `Include` argument as paths: `~` expanded, relative to `~/.ssh`, and a
 * glob in the LAST segment matched against the directory. A glob higher up is
 * not followed: no real config has one, and it would mean walking a tree. */
async function resolveInclude(fs: FsPort, home: string, pattern: string): Promise<string[]> {
  const path = pattern.startsWith("~/") ? `${home}${pattern.slice(1)}` : pattern.startsWith("/") ? pattern : `${home}/.ssh/${pattern}`;
  const slash = path.lastIndexOf("/");
  const dir = path.slice(0, slash);
  const name = path.slice(slash + 1);
  if (/[*?[]/.test(dir)) return [];
  if (!/[*?]/.test(name)) return [path];
  if (!fs.listDir) return [];
  const match = new RegExp(`^${name.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`);
  const names = await fs.listDir(dir).catch(() => [] as string[]);
  // ssh expands a glob in sorted order, and the first value set wins.
  return names.filter((n) => match.test(n)).sort().map((n) => `${dir}/${n}`);
}

/** The operator's boxes, or none: an unreadable config is never an error, and
 * neither is an unreadable `Include`. */
export async function readSshHosts(
  fs: FsPort,
  env: Record<string, string | undefined>,
): Promise<SshConfigHost[]> {
  const path = sshConfigPath(env);
  if (path === null) return [];
  const home = (env.HOME || env.USERPROFILE)!;
  const hosts: SshConfigHost[] = [];
  const read = new Set<string>();
  const visit = async (file: string, depth: number): Promise<void> => {
    if (read.has(file) || read.size >= MAX_INCLUDED_FILES) return;
    read.add(file);
    let text: string;
    try {
      if (!(await fs.exists(file))) return;
      text = await fs.readFile(file);
    } catch {
      return;
    }
    hosts.push(...parseSshConfig(text));
    if (depth >= MAX_INCLUDE_DEPTH) return;
    for (const pattern of includesOf(text)) {
      for (const included of await resolveInclude(fs, home, pattern)) await visit(included, depth + 1);
    }
  };
  await visit(path, 0);
  return hosts;
}

/** Aliases nearly every config carries that are not boxes to install onto. */
const NOT_A_SERVER = new Set(["github.com", "gitlab.com", "bitbucket.org", "ssh.dev.azure.com", "codeberg.org"]);

/** The entries worth offering as a VPS. */
export function likelyServers(hosts: readonly SshConfigHost[]): SshConfigHost[] {
  return hosts.filter((h) => !NOT_A_SERVER.has((h.hostName ?? h.alias).toLowerCase()));
}

/** `user@host:port` for a hint line; empty when the block adds nothing. */
export function describeSshHost(host: SshConfigHost): string {
  if (!host.hostName) return "";
  const port = host.port !== undefined && host.port !== 22 ? `:${host.port}` : "";
  return `${host.user ? `${host.user}@` : ""}${host.hostName}${port}`;
}
