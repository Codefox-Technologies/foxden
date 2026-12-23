/** Getting a person who does not know what SSH is onto a server. ssh needs three things only a developer has: a key on
 * this computer, that key on the server, and the server's own key trusted here. Missing any, it says "Host key
 * verification failed." or "Permission denied (publickey)." and stops. So each becomes a sentence and work:
 *   - a server never met before → its fingerprint, and the person says whether it is theirs. Trusting it unasked is how
 *     a stranger's server gets accepted as yours: the question can be answered ahead (`--trust-host-key`), not skipped.
 *   - no key on this computer → one is made.
 *   - a key the server does not know → put there with the server's password, which the person types to ssh itself.
 * foxden never asks for that password, never sees it and has no prompt for it to be phished from. */
import { shellJoin, type SshHost } from "./adapters/ssh-runner.ts";
import type { FsPort } from "./ports/fs.ts";
import type { CommandRunner } from "./ports/runner.ts";
import { stripEscapes } from "./term/untrusted.ts";

/** Why a connection did not happen, in a form the CLI can act on. */
type FailureKind =
  | "host-key-unknown"
  | "host-key-changed"
  | "no-permission"
  | "no-such-host"
  | "unreachable"
  | "unknown";

export interface Failure {
  kind: FailureKind;
  /** One plain sentence: what happened, no jargon. */
  says: string;
  /** What to do about it, or null when the caller offers the fix itself. */
  next: string | null;
}

/** ssh's own words, classified. The matched strings are OpenSSH's and long stable; anything unrecognised keeps ssh's
 * message verbatim, because a wrong explanation is worse than an unexplained error. */
export function classifyFailure(stderr: string): Failure {
  const text = stderr.toLowerCase();
  // Before the one below: ssh ends both with "Host key verification failed.".
  if (text.includes("remote host identification has changed")) {
    return {
      kind: "host-key-changed",
      says: "It is not the server this computer met at that address before: its fingerprint changed.",
      next:
        "A server that was reinstalled or made again does this, and so does somebody standing between you and it. If you made it again: ssh-keygen -R <address>, then try again.",
    };
  }
  if (text.includes("host key verification failed") || text.includes("no matching host key")) {
    return {
      kind: "host-key-unknown",
      says: "This computer has not met that server before.",
      next: null,
    };
  }
  if (text.includes("permission denied")) {
    return {
      kind: "no-permission",
      says: "The server does not know this computer yet.",
      next: null,
    };
  }
  if (text.includes("could not resolve hostname") || text.includes("name or service not known")) {
    return {
      kind: "no-such-host",
      says: "No server was found at that address.",
      next: "Check it for a typo. It is a number like 203.0.113.7, or a name like vps.example.com.",
    };
  }
  if (
    text.includes("connection refused") ||
    text.includes("connection timed out") ||
    text.includes("operation timed out") ||
    text.includes("no route to host") ||
    text.includes("network is unreachable")
  ) {
    return {
      kind: "unreachable",
      says: "The server did not answer.",
      next: "Check the address, and that the server is on. A firewall may be closed for SSH (port 22): your provider's page shows it.",
    };
  }
  // The one branch handing ssh's OWN words to the operator: and not only ssh's: sshd sends its pre-auth `Banner` to
  // the client's stderr, so the far end chooses part of this (audit 17 §F5). Filtered here, not at `connect`'s print
  // sites, because `says` is presented as foxden's own explanation.
  const last = stripEscapes(stderr).trim().split("\n").at(-1);
  return { kind: "unknown", says: last || "The connection failed.", next: null };
}

/** The public keys this machine already has, newest form first. */
const KEY_FILES = ["id_ed25519", "id_ecdsa", "id_rsa"] as const;

export async function localPublicKeys(
  fs: FsPort,
  env: Record<string, string | undefined>,
): Promise<string[]> {
  const home = env.HOME || env.USERPROFILE;
  if (!home) return [];
  const found: string[] = [];
  for (const name of KEY_FILES) {
    const path = `${home}/.ssh/${name}.pub`;
    if (await fs.exists(path)) found.push(path);
  }
  return found;
}

/** This machine's key: ed25519, no passphrase, in the standard place. No passphrase deliberately, the alternative asks
 * someone who has never seen a terminal to invent and retype a secret every command, which ends with it written down
 * somewhere worse than a 0600 file in their home directory. */
export async function createKey(
  runner: CommandRunner,
  env: Record<string, string | undefined>,
  comment: string,
): Promise<{ path: string; publicPath: string }> {
  const home = env.HOME || env.USERPROFILE;
  if (!home) throw new Error("this machine has no home directory, so there is nowhere to keep a key");
  const path = `${home}/.ssh/${KEY_FILES[0]}`;
  const res = await runner.run(
    ["ssh-keygen", "-t", "ed25519", "-N", "", "-C", comment, "-f", path],
    { timeoutMs: 30_000 },
  );
  if (res.code !== 0) {
    throw new Error(`could not create a key: ${res.stderr.trim() || res.stdout.trim() || `ssh-keygen exited ${res.code}`}`);
  }
  return { path, publicPath: `${path}.pub` };
}

/** The command that adds one public key to the account it signs in to, whatever is in the file already. */
const LET_IN =
  'umask 077; f="$HOME/.ssh/authorized_keys"; mkdir -p "$HOME/.ssh" && { [ -z "$(tail -c1 "$f" 2>/dev/null)" ] || echo >> "$f"; } && printf "%s\\n" "$1" >> "$f" && { restorecon -R "$HOME/.ssh" 2>/dev/null || true; }';

/** `ssh`, asking for the server's password in this terminal, once, to put `publicKey` there. The server must already be
 * one the person said is theirs: a password never goes to a server nobody vouched for. */
export function letInArgv(host: SshHost, publicKey: string): string[] {
  return [
    "ssh",
    "-o", "StrictHostKeyChecking=yes",
    "-o", "PubkeyAuthentication=no",
    "-o", "ConnectTimeout=10",
    "-o", "LogLevel=ERROR",
    ...(host.port === undefined ? [] : ["-p", String(host.port)]),
    ...(host.proxyJump ? ["-J", host.proxyJump] : []),
    "--",
    host.destination,
    shellJoin(["sh", "-c", LET_IN, "sh", publicKey]),
  ];
}

/** The box's fingerprint, asked of it directly. `ssh-keyscan` does not read `~/.ssh/config`, so the caller passes the
 * real hostname behind an alias. Null when the box would not say: itself informative. */
export async function hostFingerprint(
  runner: CommandRunner,
  hostName: string,
  port: number | undefined,
): Promise<string | null> {
  const scan = await runner.run(
    port === undefined ? ["ssh-keyscan", "--", hostName] : ["ssh-keyscan", "-p", String(port), "--", hostName],
    { timeoutMs: 20_000 },
  );
  const keys = scan.stdout.split("\n").filter((line) => line.trim() && !line.startsWith("#"));
  if (keys.length === 0) return null;
  const print = await runner.run(["ssh-keygen", "-l", "-f", "-"], {
    stdin: `${keys.join("\n")}\n`,
    timeoutMs: 20_000,
  });
  if (print.code !== 0) return null;
  // One line per key ("256 SHA256:… host (ED25519)"); ed25519 is offered first.
  const lines = print.stdout.split("\n").filter((l) => l.includes("SHA256:"));
  const preferred = lines.find((l) => l.includes("(ED25519)")) ?? lines[0];
  return preferred?.match(/SHA256:[A-Za-z0-9+/=]+/)?.[0] ?? null;
}

/** What a person pastes, turned into what ssh takes: the whole `ssh deploy@203.0.113.7` line, or an address with a
 * scheme and trailing slash from a browser bar. Not worth a red error and a second attempt, so it is simply removed. */
export function normalizeSpec(input: string): string {
  let spec = input.trim();
  spec = spec.replace(/^\$\s*/, "");
  spec = spec.replace(/^ssh\s+/i, "");
  spec = spec.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  spec = spec.replace(/\/+$/, "");
  return spec.trim();
}
