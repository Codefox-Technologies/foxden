/**
 * Reaching a mirror's repository (§5.7): `git ls-remote` for the poll, `git fetch` into the mirror's
 * own bare clone for a run. Argv arrays, never a shell; git never prompts (`GIT_TERMINAL_PROMPT=0`)
 * and speaks only https, ssh and file.
 *
 * The credential reaches git only through the child's environment and, for a deploy key, a file
 * readable by this process alone that lives for one command: a token as an `Authorization` header
 * scoped to the repository's own origin (`http.<origin>.extraHeader`, so a redirect elsewhere never
 * carries it), a key as `ssh -i`. Never in an argument, a URL, a config file or a log.
 */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { overSsh } from "./paths";

const run = promisify(execFile);

export interface Remote {
  repository: string;
  /** A token (https) or a deploy key's private half (ssh), opened from its secretbox; null for none. */
  credential: string | null;
}

const quote = (p: string) => `'${p.replace(/'/g, "'\\''")}'`;

/**
 * Runs `fn` with the environment git is given for this remote. `knownHosts` keeps host keys between
 * runs: a deploy key's first fetch trusts the host's key, and every fetch after is held to it.
 */
export async function withGitEnv<T>(remote: Remote, knownHosts: string, fn: (env: NodeJS.ProcessEnv) => Promise<T>): Promise<T> {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "https:ssh:file", GCM_INTERACTIVE: "never" };
  const ssh = ["ssh", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=accept-new", "-o", `UserKnownHostsFile=${quote(knownHosts)}`];
  if (!remote.credential) return fn({ ...env, GIT_SSH_COMMAND: ssh.join(" ") });
  if (!overSsh(remote.repository)) {
    // Appended to any configuration the environment already carries (GIT_CONFIG_COUNT), never replacing it.
    const n = Number(process.env.GIT_CONFIG_COUNT ?? 0);
    const basic = Buffer.from(`x-access-token:${remote.credential.trim()}`).toString("base64");
    return fn({
      ...env,
      GIT_CONFIG_COUNT: String(n + 1),
      [`GIT_CONFIG_KEY_${n}`]: `http.${new URL(remote.repository).origin}/.extraHeader`,
      [`GIT_CONFIG_VALUE_${n}`]: `Authorization: Basic ${basic}`,
    });
  }
  const dir = await mkdtemp(path.join(os.tmpdir(), "library-mirror-key-"));
  try {
    const key = path.join(dir, "key");
    // A key pasted with its line breaks written as \n still opens; ssh wants the final newline.
    await writeFile(key, `${remote.credential.replace(/\\n/g, "\n").trim()}\n`, { mode: 0o600 });
    return await fn({ ...env, GIT_SSH_COMMAND: [...ssh, "-o", "IdentitiesOnly=yes", "-i", quote(key)].join(" ") });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** git's own words for a failure, first line only, with nothing of the environment in them. */
function failure(e: unknown): Error {
  const err = e as { stderr?: string; message?: string; killed?: boolean };
  if (err.killed) return new Error("git took too long and was stopped.");
  const line = (err.stderr ?? err.message ?? String(e)).split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("hint:"));
  return new Error(line ?? "git failed.");
}

/** The branch's head on the remote, or null when it has no such branch. */
export async function remoteHead(remote: Remote, branch: string, knownHosts: string): Promise<string | null> {
  try {
    const { stdout } = await withGitEnv(remote, knownHosts, (env) =>
      run("git", ["ls-remote", "--heads", "--", remote.repository, `refs/heads/${branch}`], { env, timeout: 30_000, encoding: "utf8" }),
    );
    return /^([0-9a-f]{40,64})\t/m.exec(stdout)?.[1] ?? null;
  } catch (e) {
    throw failure(e);
  }
}

/**
 * Brings the mirror's bare clone at `dir` up to the remote branch (made on first use, kept between
 * runs, so a run fetches only what is new) and answers the head it fetched.
 */
export async function fetchBranch(remote: Remote, branch: string, dir: string, knownHosts: string): Promise<string> {
  const exists = await stat(dir).then(() => true, () => false);
  if (!exists) {
    await mkdir(path.dirname(dir), { recursive: true });
    await run("git", ["init", "--bare", "--quiet", dir]);
  }
  try {
    await withGitEnv(remote, knownHosts, (env) =>
      run("git", ["-C", dir, "fetch", "--quiet", "--no-tags", "--force", "--update-head-ok", "--", remote.repository, `+refs/heads/${branch}:refs/heads/${branch}`], {
        env,
        timeout: 15 * 60_000,
        maxBuffer: 1 << 24,
      }),
    );
  } catch (e) {
    throw failure(e);
  }
  return (await run("git", ["-C", dir, "rev-parse", "--verify", `refs/heads/${branch}^{commit}`], { encoding: "utf8" })).stdout.trim();
}

/** Whether `ancestor` is in `head`'s history (false after a force push rewrote it, or when the clone lacks it). */
export async function isAncestor(dir: string, ancestor: string, head: string): Promise<boolean> {
  try {
    await run("git", ["-C", dir, "merge-base", "--is-ancestor", ancestor, head]);
    return true;
  } catch {
    return false;
  }
}
