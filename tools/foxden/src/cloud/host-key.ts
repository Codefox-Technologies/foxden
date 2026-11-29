/**
 * How a rented box is trusted without asking a stranger to compare
 * fingerprints. `connect`'s rule stands: a host key is never trusted
 * silently: and for a box foxden is about to create it is kept the way
 * `foxden-admin provision` keeps it: the host keypair is generated HERE,
 * travels to the box in its cloud-init, and its public half is written into
 * `~/.ssh/known_hosts` against the box's address before the first connection.
 * So the first ssh verifies the box; nothing is accepted on first sight.
 *
 * What that costs, said once: the host's private key sits in the cloud's
 * user-data for the box (readable from inside it, and by anyone holding the
 * cloud account: who own the box regardless) and in the 0700 server directory
 * on this machine. AWS boxes get IMDSv2 with a hop limit of 1, so a container
 * on the box cannot read it.
 */
import type { FsPort } from "../ports/fs.ts";
import type { CommandRunner } from "../ports/runner.ts";
import { stripEscapes } from "../term/untrusted.ts";

export interface HostKey {
  private: string;
  /** `ssh-ed25519 AAAA… host key`. */
  public: string;
}

/** A fresh ed25519 keypair, made in `dir` (which must exist) and read back; the files are removed. */
export async function generateHostKey(runner: CommandRunner, fs: FsPort, dir: string): Promise<HostKey> {
  const path = `${dir}/host-ed25519`;
  // A crash between keygen and unlink leaves the pair; ssh-keygen would then stop to ask "Overwrite?".
  await fs.unlink(path);
  await fs.unlink(`${path}.pub`);
  const res = await runner.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "host key", "-f", path], { timeoutMs: 30_000 });
  if (res.code !== 0) throw new Error(`ssh-keygen could not make the server's host key: ${stripEscapes(res.stderr).trim()}`);
  try {
    return { private: await fs.readFile(path), public: (await fs.readFile(`${path}.pub`)).trim() };
  } finally {
    await fs.unlink(path);
    await fs.unlink(`${path}.pub`);
  }
}

/**
 * `<ip> ssh-ed25519 <key>` in `knownHosts`, replacing whatever that address was
 * trusted as before: a cloud reuses addresses, and a stale line for the last
 * tenant is what ssh calls "REMOTE HOST IDENTIFICATION HAS CHANGED".
 * `ssh-keygen -R` removes every form of the old entry, hashed ones included.
 */
export async function trustHostKey(
  runner: CommandRunner,
  fs: FsPort,
  knownHosts: string,
  ip: string,
  publicKey: string,
): Promise<void> {
  const line = publicKey.trim();
  const [type, key] = line.split(/\s+/);
  if (/[\r\n]/.test(line) || type !== "ssh-ed25519" || key === undefined || !/^[A-Za-z0-9+/=]+$/.test(key)) {
    throw new Error("the server's host key is not an ssh-ed25519 public key line");
  }
  const dir = knownHosts.slice(0, knownHosts.lastIndexOf("/"));
  // Made private when it is missing; an existing ~/.ssh is the operator's and left as it is.
  if (!(await fs.exists(dir))) await fs.mkdir(dir, 0o700);
  if (await fs.exists(knownHosts)) {
    // Exit 0 whether or not a line was found; a failure here leaves the old line, and ssh then refuses loudly.
    await runner.run(["ssh-keygen", "-R", ip, "-f", knownHosts], { timeoutMs: 30_000 });
  }
  const existing = (await fs.exists(knownHosts)) ? await fs.readFile(knownHosts) : "";
  const body = existing === "" || existing.endsWith("\n") ? existing : `${existing}\n`;
  await fs.writeFileAtomic(knownHosts, `${body}${ip} ${type} ${key}\n`, 0o600);
}

/**
 * The key the operator signs in to this one server with: ed25519, no
 * passphrase (the same choice `connect` makes for a first key: a passphrase
 * nobody is there to type is a server nobody can reach), comment naming the
 * server. Its own key rather than `~/.ssh/id_ed25519`, because three of the
 * clouds refuse a public key the account already holds.
 */
export async function generateOperatorKey(runner: CommandRunner, fs: FsPort, path: string, server: string): Promise<void> {
  await fs.unlink(path);
  await fs.unlink(`${path}.pub`);
  const res = await runner.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", `foxden ${server}`, "-f", path], { timeoutMs: 30_000 });
  if (res.code !== 0) throw new Error(`ssh-keygen could not make the key for ${server}: ${stripEscapes(res.stderr).trim()}`);
}
