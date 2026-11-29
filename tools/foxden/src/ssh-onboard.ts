/** Getting a person who does not know what SSH is onto a server. `foxden connect` assumes three things only a developer
 * has: a key on this machine, that key on the box, and the box's key trusted here. Missing any, ssh says "Host key
 * verification failed." or "Permission denied (publickey)." and stops. So each becomes a sentence and, where it can, work:
 *   - box never seen before → show its fingerprint and ask the person to check it. Trust-on-first-use without that
 *     question is how a stranger's server gets accepted as yours: not skippable, only answerable ahead (`--trust-host-key`).
 *   - no key on this machine → make one; the commonest first-connect failure.
 *   - key not on the box → print the public half and who to send it to. foxden cannot install it: doing so IS the
 *     permission being asked for.
 * Nothing here ever asks for a password: there is none foxden could accept, and no prompt here to phish. */
import type { FsPort } from "./ports/fs.ts";
import type { CommandRunner } from "./ports/runner.ts";
import { stripEscapes } from "./term/untrusted.ts";

/** Why a connection did not happen, in a form the CLI can act on. */
export type FailureKind =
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
  if (text.includes("host key verification failed") || text.includes("no matching host key")) {
    return {
      kind: "host-key-unknown",
      says: "This machine has never talked to that server before, so it stopped rather than trust it blindly.",
      next: null,
    };
  }
  if (text.includes("remote host identification has changed")) {
    return {
      kind: "host-key-changed",
      says: "That server is answering with a different identity than the one this machine trusted before.",
      next:
        "Do not continue. Either the server was rebuilt, or something is pretending to be it. Ask whoever runs it which, before connecting again.",
    };
  }
  if (text.includes("permission denied")) {
    return {
      kind: "no-permission",
      says: "The server does not recognise this machine yet, so it refused the connection.",
      next: null,
    };
  }
  if (text.includes("could not resolve hostname") || text.includes("name or service not known")) {
    return {
      kind: "no-such-host",
      says: "No server was found at that address.",
      next: "Check the address for a typo: it is usually a name like vps.example.com or a number like 203.0.113.7.",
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
      next: "It may be switched off, or a firewall may be in the way. Whoever runs the server can say which.",
    };
  }
  // The one branch handing ssh's OWN words to the operator: and not only ssh's: sshd sends its pre-auth `Banner` to
  // the client's stderr, so the far end chooses part of this (audit 17 §F5). Filtered here, not at `connect`'s print
  // sites, because `says` is presented as foxden's own explanation.
  const last = stripEscapes(stderr).trim().split("\n").at(-1);
  return { kind: "unknown", says: last || "The connection failed.", next: null };
}

/** The public keys this machine already has, newest form first. */
export const KEY_FILES = ["id_ed25519", "id_ecdsa", "id_rsa"] as const;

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
