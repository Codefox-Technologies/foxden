import { readPrivateFile, type FsPort } from "../ports/fs.ts";
import type { Capabilities } from "../term/capabilities.ts";
import { note } from "../term/json.ts";
import { BUILD_ISSUER } from "../version.ts";

/**
 * Where `foxden login` keeps its bearer token. Written 0600 via
 * `writeFileAtomic` (tmp + rename): no half-written credential, never
 * world-readable even between create and chmod. Read via `readFilePrivate`,
 * which refuses a file another user can read, write or own: writing 0600 says
 * nothing about a file that already exists.
 */

export interface Credentials {
  /** The device grant's opaque token. Never logged, never printed. */
  token: string;
  issuer: string;
  email: string;
  /** ISO 8601, advisory: the server decides, this drives a warning. */
  expiresAt: string;
  /** Only `login --insecure-issuer` writes this; the only way a plain `http:`
   * issuer reads back. See `issuerProblem`. */
  insecure?: true;
}

/** The console asked when nothing names one, or null: only Codefox's own release build has one (`BUILD_ISSUER`). */
export const DEFAULT_ISSUER: string | null = BUILD_ISSUER;

/** What an issuer looks like, for the sentences that say so. */
const EXAMPLE_ISSUER = "https://admin.example.com";

/**
 * Why this issuer may not be used, or `null`. The issuer is the UPDATE CHANNEL:
 * `self-update` fetches the next binary AND the SHA256SUMS it is checked
 * against from it, and it used to accept any string, `http:` included. So
 * `https:` is the rule; the escape hatch is `login --insecure-issuer`, a typed
 * flag, never an env var, since the environment is what a poisoned `.zshrc`
 * owns. The stored `insecure` marker is not a boundary (whoever rewrites the
 * file can write it); the boundary is the file's 0600/owner check.
 */
export function issuerProblem(issuer: string, insecureAllowed: boolean): string | null {
  let url: URL;
  try {
    url = new URL(issuer);
  } catch {
    return `'${issuer}' is not a URL; the issuer is an origin, e.g. ${EXAMPLE_ISSUER}`;
  }
  if (url.protocol === "https:") return null;
  if (url.protocol === "http:") {
    return insecureAllowed
      ? null
      : `'${issuer}' is plain http; sign-in would send this machine's credential in the clear, and\n` +
          "  `foxden update foxden` would fetch its next binary over it.\n" +
          "  → use https, or pass --insecure-issuer if this is a development console you run yourself";
  }
  return `'${issuer}' is not an http(s) origin; the issuer is where the Codefox console runs, e.g. ${EXAMPLE_ISSUER}`;
}

/**
 * The ONE definition of foxden's config home: `$XDG_CONFIG_HOME`, else
 * `$HOME/.config`, else `%USERPROFILE%/.config` (Windows, where Node leaves
 * `HOME` unset: `sshConfigPath`'s rule); null when there is no home.
 * Once three disagreeing expressions, two ending `${HOME ?? "."}`, so a process
 * with no `HOME` (cron, systemd, Windows) wrote its bearer token to
 * `./.config/foxden/credentials.json` invisibly (2026-09-04 audit, 20.F6).
 * The `sudo` trap: under `sudo` `$HOME` is root's, so `sudo foxden login` saves
 * to `/root` where the unprivileged `foxden` cannot see it: hence `login`
 * refuses to run as root.
 */
export function configHome(env: Record<string, string | undefined>): string | null {
  if (env.XDG_CONFIG_HOME) return env.XDG_CONFIG_HOME;
  const home = homeDir(env);
  return home === null ? null : `${home}/.config`;
}

/** The home as `configHome` reads it. One spelling: `connect`'s `~` expansion
 * carried its own copy. */
export function homeDir(env: Record<string, string | undefined>): string | null {
  if (env.HOME) return env.HOME;
  if (env.USERPROFILE) return env.USERPROFILE;
  return null;
}

/** `configHome` or a refusal, for callers about to WRITE: a write with no home
 * landed in `.`, and a credential there is one `git add .` from a commit. Reads
 * degrade instead (null = "not signed in", which is true). */
export function requireConfigHome(env: Record<string, string | undefined>): string {
  const base = configHome(env);
  if (base !== null) return base;
  throw new Error(
    "foxden has no home directory to save this in: HOME, XDG_CONFIG_HOME and USERPROFILE are all unset, " +
      "and writing a private file to the current directory is not a safe default. " +
      "→ set HOME (or XDG_CONFIG_HOME) to say where foxden's config belongs.",
  );
}

/** `$XDG_CONFIG_HOME/foxden/credentials.json`, else `~/.config/foxden/`; null with no home. */
export function credentialsPath(env: Record<string, string | undefined>): string | null {
  const base = configHome(env);
  return base === null ? null : `${base}/foxden/credentials.json`;
}

export async function readCredentials(
  fs: FsPort,
  env: Record<string, string | undefined>,
  caps: Capabilities,
): Promise<Credentials | null> {
  const path = credentialsPath(env);
  // No home to have saved one in: reads as signed out, which is true.
  if (path === null) return null;
  if (!(await fs.exists(path))) return null;
  const raw = await readPrivateFile(fs, path, caps);
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const { token, issuer, email, expiresAt, insecure } = parsed as Record<string, unknown>;
    if (typeof token !== "string" || !token) return null;
    if (typeof issuer !== "string" || !issuer) return null;
    // Second gate on the update channel: `login` is not the only writer.
    const problem = issuerProblem(issuer, insecure === true);
    if (problem) {
      note(`foxden: the saved issuer in ${path} is refused; ${problem}\n  → foxden login`, undefined, caps);
      return null;
    }
    return {
      token,
      issuer,
      email: typeof email === "string" ? email : "",
      expiresAt: typeof expiresAt === "string" ? expiresAt : "",
      ...(insecure === true ? { insecure: true as const } : {}),
    };
    // A corrupt file reads as "signed out"; the recovery is `foxden login`.
  } catch {
    return null;
  }
}

export async function writeCredentials(
  fs: FsPort,
  env: Record<string, string | undefined>,
  credentials: Credentials,
): Promise<string> {
  // Refuses rather than writing the token to `./.config` (20.F6).
  const path = `${requireConfigHome(env)}/foxden/credentials.json`;
  // 0700 on the directory too: it used to be created with no mode (0755).
  await fs.mkdir(path.slice(0, path.lastIndexOf("/")), 0o700);
  await fs.writeFileAtomic(path, `${JSON.stringify(credentials, null, 2)}\n`, 0o600);
  return path;
}

/** Best-effort: signing out must succeed with the file already gone. */
export async function clearCredentials(
  fs: FsPort,
  env: Record<string, string | undefined>,
): Promise<boolean> {
  const path = credentialsPath(env);
  if (path === null) return false;
  const existed = await fs.exists(path);
  await fs.unlink(path);
  return existed;
}
