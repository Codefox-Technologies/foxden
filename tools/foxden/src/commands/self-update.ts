/**
 * `foxden self-update`: replace this binary with the newest release.
 * Usage: foxden self-update [--check | --dry-run] [--force] [--allow-unsigned] [--json]
 * NOT `foxden update` (a product's stack on a box): different nouns. A command
 * at all because foxden is published privately, so no package manager sees it.
 * Must stay traceable line-for-line to
 * `products/admin/apps/auth/public/install.sh`: same release resolution,
 * checksum gate before anything executes, pinned-identity cosign check,
 * stage-and-rename install; drift is how one path ends up safe and the other
 * not. ONE DELIBERATE DIVERGENCE, stricter: install.sh continues on the
 * checksum alone when cosign is absent, this refuses unless `--allow-unsigned`.
 * Signed out, it reads the public GitHub releases instead of the console, and
 * verifies them with the same checksum and signature gates.
 * Everything crosses the CommandRunner seam as an argv array (download and
 * hashing included: FsPort speaks utf8, a binary is not), and no secret ever
 * reaches an argv: the token goes to `curl` via a config file on stdin.
 */
import { PUBLIC_REPO, PUBLIC_SIGNER_IDENTITY_REGEXP, compareVersions, parseVersion } from "../release.ts";
import { readCredentials } from "../auth/credentials.ts";
import { RealFs, type FsPort } from "../ports/fs.ts";
import { VERSION } from "../version.ts";
import type { CommandRunner } from "../ports/runner.ts";
import { processCapabilities, type Capabilities, type Env } from "../term/capabilities.ts";
import { emitJson, failJson, note } from "../term/json.ts";
import { emitHelp, flagFailure, wantsHelp } from "../term/usage.ts";
import { statusLine, type StatusLineDeps } from "../term/live.ts";
import { motion } from "../term/motion.ts";
import { paint, symbol } from "../term/render.ts";
import { withRunnerGuard } from "./runner-failure.ts";
import { targetOrRefuse } from "../target.ts";

const USAGE =
  "foxden self-update: usage: foxden self-update [--check | --dry-run] [--force] [--allow-unsigned] [--verbose] [--json]";

export interface SelfUpdateDeps {
  runner?: CommandRunner;
  fs?: FsPort;
  execPath?: string;
  currentVersion?: string;
  /** Threaded from `main`, never read off the process here (plan §10b). */
  env: Env;
  /** Resolved once in `main`; `platform`/`arch` pick the release asset. */
  caps?: Capabilities;
  write?: (s: string) => void;
}

interface ParsedArgs {
  check: boolean;
  force: boolean;
  /** Install even though the release signature could not be checked. */
  allowUnsigned: boolean;
  json: boolean;
  help: boolean;
}

export function parseArgs(args: readonly string[]): ParsedArgs {
  return {
    // `--dry-run` is what `update` calls the same question.
    check: args.includes("--check") || args.includes("--dry-run"),
    force: args.includes("--force"),
    allowUnsigned: args.includes("--allow-unsigned"),
    json: args.includes("--json"),
    // `-h` too: read as `--help` only, it was ignored, so `-h` installed.
    help: wantsHelp(args),
  };
}

/** Signed in: the token `foxden login` wrote, NOT a GitHub credential, GitHub
 * grants release assets only under Contents, so a `GH_TOKEN` could clone the
 * private monorepo. Bytes come from the console. */
export interface ConsoleAuth {
  kind: "console";
  token: string;
  /** Issuer that minted it, and the asset origin: a staging login updates from staging. */
  issuer: string;
}

/** Signed out: the public GitHub releases of `PUBLIC_REPO`, read with no credential at
 * all. Nothing is sent that a browser would not send, and the checksum and
 * signature gates are the same ones the console's bytes pass. */
export interface PublicAuth {
  kind: "public";
}

export type AuthMode = ConsoleAuth | PublicAuth;

export const PUBLIC_AUTH: PublicAuth = { kind: "public" };

/** Where the bytes come from, as a sentence names it. */
export function sourceOf(auth: AuthMode): string {
  return auth.kind === "console" ? auth.issuer : `github.com/${PUBLIC_REPO}`;
}

/** The signed-in mode, or null when this machine holds no sign-in. A caller
 * that can do without one falls back to `PUBLIC_AUTH`. */
export async function resolveAuth(
  fs: FsPort,
  env: Record<string, string | undefined>,
  caps: Capabilities,
): Promise<ConsoleAuth | null> {
  const credentials = await readCredentials(fs, env, caps);
  if (!credentials) return null;
  return {
    kind: "console",
    token: credentials.token,
    issuer: credentials.issuer.replace(/\/+$/, ""),
  };
}

/** `uname` twice, mapped to asset names. Same table as install.sh's
 * detect_os/detect_arch: a mismatch here is a 404 there. Refuses structurally
 * rather than fetching a wrong-arch binary; the `libc` check catches Alpine
 * (musl), which install.sh 404s on. Windows has no `uname`, so `caps` picks. */
export type PlatformPick =
  | { ok: true; asset: string }
  | { ok: false; reason: string };

export async function pickPlatform(runner: CommandRunner, platform: string, hostArch: string): Promise<PlatformPick> {
  // Windows first: no `uname`, no POSIX shell. x64 only.
  if (platform === "win32") {
    if (hostArch === "x64") return { ok: true, asset: "foxden-windows-x64.exe" };
    return { ok: false, reason: `unsupported Windows arch "${hostArch}"; foxden ships windows-x64 only` };
  }
  const os = (await runner.run(["uname", "-s"])).stdout.trim();
  const arch = (await runner.run(["uname", "-m"])).stdout.trim();
  const osPart = os === "Linux" ? "linux" : os === "Darwin" ? "darwin" : null;
  const archPart = arch === "x86_64" || arch === "amd64" ? "x64" : arch === "aarch64" || arch === "arm64" ? "arm64" : null;
  if (!osPart) return { ok: false, reason: `unsupported OS "${os || "(unknown)"}"; foxden ships linux and darwin binaries only` };
  if (!archPart) return { ok: false, reason: `unsupported CPU arch "${arch || "(unknown)"}"; foxden ships x86_64 and aarch64 only` };
  // No musl asset yet: foxden-linux-x64 is glibc-only; name Alpine, don't 404.
  if (osPart === "linux") {
    const ldd = await runner.run(["ldd", "--version"]).catch(() => ({ code: 1, stdout: "", stderr: "" }));
    const text = `${ldd.stdout}\n${ldd.stderr}`.toLowerCase();
    if (text.includes("musl")) {
      return { ok: false, reason: "this host is musl-linked (Alpine); foxden's released Linux binaries are glibc-linked" };
    }
  }
  return { ok: true, asset: `foxden-${osPart}-${archPart}` };
}

/** Back-compat wrapper: null when no asset; forwards `platform` so the Windows
 * early-return works without a shellable box. */
export async function detectPlatform(runner: CommandRunner, platform: string, hostArch: string): Promise<string | null> {
  const pick = await pickPlatform(runner, platform, hostArch);
  return pick.ok ? pick.asset : null;
}

/** The console's rule for a release tag (cli-artifacts TAG_PATTERN); a tag
 * reaches a URL and a filename. Drafts are skipped below: the releases API
 * shows them to any caller with push access, and they have no assets. */
export const TAG_PATTERN = /^foxden-v[0-9A-Za-z.\-+]{1,64}$/;

export function latestTagFrom(json: string): string | null {
  try {
    const releases = JSON.parse(json) as Array<{ tag_name?: unknown; draft?: unknown }>;
    if (!Array.isArray(releases)) return null;
    // Highest version, not first: GitHub orders by tag name, so rc.9 sits
    // above rc.10. Mirrors the console's newestTag().
    let best: string | null = null;
    for (const release of releases) {
      if (release?.draft === true) continue;
      const tag = release?.tag_name;
      if (typeof tag !== "string" || !TAG_PATTERN.test(tag)) continue;
      if (parseVersion(versionOfTag(tag)) === null) continue;
      if (best === null || (compareVersions(versionOfTag(tag), versionOfTag(best)) ?? 0) > 0) best = tag;
    }
    return best;
  } catch {
    return null;
  }
}

/** `foxden-v0.1.0-rc.3` → `0.1.0-rc.3`, the shape `--version` prints. */
export function versionOfTag(tag: string): string {
  return tag.replace(/^foxden-v/, "");
}

/** Why a lookup produced no tag: once one `null` blaming the credential. */
export type ReleaseLookup =
  | { ok: true; tag: string }
  | { ok: false; reason: "auth" | "none" | "network" | "unreadable" | "stale" | "console" | "ratelimited"; detail: string };

/** Splits curl's `write-out` status off the body end. No separator: a curl
 * config unescapes `\n` only inside a quoted value and our quoting escapes the
 * backslash first, so three trailing digits are unambiguous. */
export function splitStatus(stdout: string): { body: string; status: number } {
  const match = /([0-9]{3})\s*$/.exec(stdout);
  if (!match) return { body: stdout, status: 0 };
  return { body: stdout.slice(0, match.index), status: Number(match[1]) };
}

/** One `/api/cli/release` response as a lookup result; exported to test the
 * mapping without a network. */
export function releaseFrom(res: { code: number; stdout: string; stderr: string }): ReleaseLookup {
  const { body, status } = splitStatus(res.stdout);
  type Answer = { tag?: unknown; error?: unknown; message?: unknown };
  let parsed: Answer | null = null;
  try {
    parsed = JSON.parse(body) as Answer;
  } catch {
    parsed = null;
  }
  const said = parsed && typeof parsed.message === "string" ? parsed.message : null;
  if (status === 401 || status === 403) {
    return { ok: false, reason: "auth", detail: `HTTP ${status}` };
  }
  // JSON 404 = no release; an HTML page = a console too old to have the
  // release route (the logout/login-for-an-hour case).
  if (status === 404) {
    return parsed || body.trim() === ""
      ? { ok: false, reason: "none", detail: `HTTP ${status}` }
      : { ok: false, reason: "stale", detail: "HTTP 404 with a page, not JSON; no release route" };
  }
  // Throttled: it answered, so "check outbound HTTPS" is the wrong sentence.
  if (status === 429) return { ok: false, reason: "ratelimited", detail: `HTTP ${status}` };
  // The console named its own problem, not this machine's; only a status with
  // no body reads as the network.
  if (status >= 500 && said) return { ok: false, reason: "console", detail: said };
  if (res.code !== 0 || status >= 400) {
    return {
      ok: false,
      reason: "network",
      detail: (status ? `HTTP ${status}` : `curl exit ${res.code}`) + (res.stderr.trim() ? `; ${res.stderr.trim().split("\n")[0]}` : ""),
    };
  }
  if (!parsed) return { ok: false, reason: "unreadable", detail: "the answer was not JSON" };
  const tag = parsed.tag;
  if (typeof tag === "string" && TAG_PATTERN.test(tag)) return { ok: true, tag };
  return { ok: false, reason: "none", detail: "the answer named no tag" };
}

/** The current tag: one request, credential on stdin. Exported so
 * `update --all` can ask the same question without installing anything: the
 * binary carries the manifests it would install products from, so a stale one
 * is a reason to stop before touching a box. */
export async function latestTag(runner: CommandRunner, auth: AuthMode): Promise<ReleaseLookup> {
  if (auth.kind === "public") {
    const listed = await runner.run(["curl", "-K", "-"], {
      stdin: curlAuthConfig(`https://api.github.com/repos/${PUBLIC_REPO}/releases?per_page=30`, null, {
        accept: "application/vnd.github+json",
        fail: false,
        writeOut: "%{http_code}",
      }),
    });
    return githubReleaseFrom(listed);
  }
  const res = await runner.run(["curl", "-K", "-"], {
    stdin: curlAuthConfig(`${auth.issuer}/api/cli/release`, auth.token, {
      accept: "application/json",
      // The body is read, so `fail` is off and the status comes out of band.
      fail: false,
      writeOut: "%{http_code}",
    }),
  });
  return releaseFrom(res);
}

/** One GitHub `releases` listing as a lookup result: the same newest-by-version
 * rule as the console's, over the public list. A 404 is "no public release",
 * which is the truth until the repository's releases are public. */
export function githubReleaseFrom(res: { code: number; stdout: string; stderr: string }): ReleaseLookup {
  const { body, status } = splitStatus(res.stdout);
  if (status === 404) return { ok: false, reason: "none", detail: `HTTP ${status}` };
  // GitHub throttles an anonymous caller with 403 (or 429), sixty requests an hour.
  if (status === 403 || status === 429) return { ok: false, reason: "ratelimited", detail: `HTTP ${status}` };
  if (res.code !== 0 || status >= 400) {
    return {
      ok: false,
      reason: "network",
      detail: (status ? `HTTP ${status}` : `curl exit ${res.code}`) + (res.stderr.trim() ? `: ${res.stderr.trim().split("\n")[0]}` : ""),
    };
  }
  const tag = latestTagFrom(body);
  return tag ? { ok: true, tag } : { ok: false, reason: "none", detail: "no published foxden release in the list" };
}

/** The foxden a shell would run instead of this one (first on PATH): two
 * installs meant a successful update, then `--version` printing the old number. */
export async function shadowingBinary(
  fs: FsPort,
  env: Record<string, string | undefined>,
  execPath: string,
): Promise<string | null> {
  const dirs = (env.PATH ?? "").split(":").filter(Boolean);
  for (const dir of dirs) {
    const candidate = `${dir.replace(/\/+$/, "")}/foxden`;
    if (candidate === execPath) return null;
    if (await fs.exists(candidate).catch(() => false)) return candidate;
  }
  return null;
}

let installedThisProcess = false;

/** Did this process replace its own binary? The launcher still runs the old
 * code, so it must say so and stop. */
export function updatedThisProcess(): boolean {
  return installedThisProcess;
}

export async function run(args: string[], deps: SelfUpdateDeps): Promise<number> {
  const caps = deps.caps ?? processCapabilities(args, deps.env);
  return withRunnerGuard("foxden self-update", args, caps, () => runSelfUpdate(args, deps, caps));
}

async function runSelfUpdate(args: string[], deps: SelfUpdateDeps, caps: Capabilities): Promise<number> {
  const env = deps.env;
  const parsed = parseArgs(args);
  if (parsed.help) {
    return emitHelp(args, "self-update", USAGE, caps);
  }
  const badFlag = flagFailure("foxden self-update", args, caps, {
    boolean: ["--check", "--dry-run", "--force", "--allow-unsigned", "--verbose"],
    positionals: 0,
  });
  if (badFlag !== null) return badFlag;

  // Refused, not ignored: silently updating the local binary when a box was named.
  const target = targetOrRefuse(args, caps, env);
  if (!target) return 2;
  if (target.host) {
    return failJson(
      parsed.json,
      "foxden self-update: --host updates a remote box's products, not its foxden binary.\n" +
        "  → run `foxden self-update` on that box, or re-run the install one-liner there.", { caps },
    );
  }

  const runner = deps.runner ?? target.runner;
  const execPath = deps.execPath ?? caps.execPath ?? "";
  const current = deps.currentVersion ?? VERSION;
  // `caps` alone cannot see `--no-anim` (term/motion.ts).
  const pulseDeps: StatusLineDeps = { motion: motion(caps, args, env), ...(deps.write ? { write: deps.write } : {}) };

  // Local read; the lookup after it is not, so the pulse stays.
  // Signed out is not an error: the public releases need no sign-in.
  const auth: AuthMode = (await resolveAuth(deps.fs ?? new RealFs(), env, caps)) ?? PUBLIC_AUTH;
  const source = sourceOf(auth);

  const pulse = statusLine(caps, "checking for a newer foxden", pulseDeps);
  const lookup = await latestTag(runner, auth);
  pulse?.stop();
  if (!lookup.ok) {
    // One next step per reason; only one is the credential.
    const message = {
      auth: `foxden self-update: ${source} rejected this machine's credential (${lookup.detail}).\n  → foxden logout, then foxden login`,
      none:
        auth.kind === "public"
          ? `foxden self-update: ${source} has no public foxden release yet (${lookup.detail}), so there is nothing to update to without a Codefox sign-in.\n` +
            "  → foxden login, if you have a Codefox account: its releases come from the console\n" +
            "  → otherwise install the release you were given, and update by installing the next one"
          : `foxden self-update: ${source} has no published foxden release (${lookup.detail}); nothing to update to. Your credential is fine.`,
      network: `foxden self-update: could not reach ${source} (${lookup.detail}).\n  → check this box's outbound HTTPS, then run this again`,
      unreadable: `foxden self-update: ${source} answered with something this build cannot read (${lookup.detail}); is that the Codefox console?`,
      stale:
        `foxden self-update: ${source} runs a console older than this foxden; it has no release route (${lookup.detail}).\n` +
        "  → redeploy the console from main (the admin deploy workflow), then run this again. Signing in again changes nothing.",
      console:
        `foxden self-update: ${source} cannot serve a release right now: ${lookup.detail}\n` +
        "  → that is the console's configuration or its view of GitHub, not this machine; tell whoever runs the console.",
      ratelimited:
        `foxden self-update: ${source} is rate-limiting release lookups (${lookup.detail}).\n` +
        (auth.kind === "public"
          ? "  → GitHub allows an anonymous caller sixty an hour; wait, then run this again, or foxden login"
          : "  → wait a minute, then run this again"),
    }[lookup.reason];
    // Rejected credential = wrong about who we are (2); the rest, nothing to do (1).
    return failJson(parsed.json, message, { extra: { reason: lookup.reason }, code: lookup.reason === "auth" ? 2 : 1, caps });
  }
  const tag = lookup.tag;
  const latest = versionOfTag(tag);
  const fs = deps.fs ?? new RealFs();
  const shadow = await shadowingBinary(fs, env, execPath);
  const warnShadow = (): void => {
    if (!shadow || parsed.json) return;
    note(
      `${paint(caps, symbol(caps, "warn"), "warn")} another foxden at ${shadow} comes first on your PATH; that is the one \`foxden\` runs, and it was not updated.\n` +
        `  → remove it (rm ${shadow}), or run this one as ${execPath}`, undefined, caps,
    );
  };

  if (latest === current && !parsed.force) {
    if (parsed.json) emitJson({ ok: true, current, latest, updated: false, ...(shadow ? { shadowedBy: shadow } : {}) });
    else note(`${paint(caps, symbol(caps, "ok"), "ok")} the foxden command is up to date: ${current}.`, undefined, caps);
    warnShadow();
    return 0;
  }

  // Older, not just different: `latest === current` alone installed an earlier
  // release (rollback, staging console, hijacked answer) as an "update". An
  // unrankable build (dev checkout) is not judged.
  const order = compareVersions(latest, current);
  if (order !== null && order < 0 && !parsed.force) {
    if (parsed.check) {
      if (parsed.json) emitJson({ ok: true, current, latest, updated: false, available: false, older: true });
      else note(`${paint(caps, symbol(caps, "warn"), "warn")} ${source} offers foxden ${latest}, older than the ${current} you are running; nothing to update to.`, undefined, caps);
      warnShadow();
      return 0;
    }
    return failJson(
      parsed.json,
      `foxden self-update: ${source} offers foxden ${latest}, which is OLDER than the ${current} you are running; refusing to downgrade.\n` +
        "  → an older release may lack a fix this build has; to install it anyway: foxden self-update --force",
      { extra: { reason: "downgrade", current, latest }, code: 1, caps },
    );
  }

  if (parsed.check) {
    if (parsed.json) emitJson({ ok: true, current, latest, updated: false, available: true });
    else {
      note(`${paint(caps, symbol(caps, "warn"), "warn")} the foxden command is out of date: ${current}, newest is ${latest}.`, undefined, caps);
      note(paint(caps, "  → foxden self-update", "dim"), undefined, caps);
    }
    return 0;
  }

  const pick = await pickPlatform(runner, caps.platform, caps.arch);
  if (!pick.ok) {
    const message = `foxden self-update: ${pick.reason}. No release asset would match, refusing to download.`;
    return failJson(parsed.json, message, { code: 1, caps });
  }
  const binary = pick.asset;

  // Never overwrite a non-foxden binary: in a dev checkout that is bun itself.
  if (!isFoxdenBinary(execPath)) {
    const message =
      `foxden self-update: this process is running from ${execPath}, which is not an installed foxden binary.\n` +
      "  → self-update replaces a released binary; from a source checkout, build with scripts/build.sh instead.";
    return failJson(parsed.json, message, { caps });
  }

  const verbose = args.includes("--verbose");
  if (!parsed.json) {
    if (order !== null && order < 0) {
      note(`${paint(caps, symbol(caps, "warn"), "warn")} --force: installing foxden ${latest} over the newer ${current} you are running (a downgrade).`, undefined, caps);
    }
    if (verbose) note(paint(caps, `foxden ${current} to ${latest}  (${binary})`, "dim"), undefined, caps);
  }

  const result = await install({
    runner,
    auth,
    tag,
    binary,
    execPath,
    caps,
    pulseDeps,
    json: parsed.json,
    allowUnsigned: parsed.allowUnsigned,
  });
  if (!result.ok) {
    return failJson(parsed.json, result.error, { code: 1, caps });
  }

  installedThisProcess = true;
  // What the new binary SAYS it is, not its tag: rc.7 shipped reporting rc.6,
  // so every run re-offered the same update forever.
  const reported = await runner
    .run([execPath, "--version"])
    .then((r) => (r.code === 0 ? r.stdout.trim() : ""))
    .catch(() => "");
  const stamped = reported === "" || reported === latest ? null : reported;

  if (parsed.json) {
    emitJson({ ok: true, current, latest, updated: true, digest: result.digest, path: execPath, ...(stamped ? { reportedVersion: stamped } : {}), ...(shadow ? { shadowedBy: shadow } : {}) });
  } else {
    if (verbose) note(`${paint(caps, symbol(caps, "ok"), "ok")} verified sha256:${result.digest} at ${execPath}`, undefined, caps);
    note(`${paint(caps, symbol(caps, "ok"), "ok")} foxden updated: ${current} to ${latest}.`, undefined, caps);
    if (stamped) {
      note(
        `${paint(caps, symbol(caps, "warn"), "warn")} the binary released as ${tag} reports itself as ${stamped}; ` +
          "its build stamp does not match its tag, so this command will keep offering the same update.\n" +
          "  → tell whoever cut the release; nothing on this box is wrong.", undefined, caps,
      );
    }
  }
  warnShadow();
  return 0;
}

interface InstallInput {
  runner: CommandRunner;
  auth: AuthMode;
  tag: string;
  binary: string;
  execPath: string;
  caps: Capabilities;
  pulseDeps: StatusLineDeps;
  json: boolean;
  allowUnsigned: boolean;
}

type InstallResult = { ok: true; digest: string } | { ok: false; error: string };

/** Download → verify → stage → rename; nothing is in place before the checksum
 * passes. Mirrors install.sh's last third. */
async function install(input: InstallInput): Promise<InstallResult> {
  const { runner, auth, tag, binary, execPath } = input;

  const tmp = (await runner.run(["mktemp", "-d"])).stdout.trim();
  if (!tmp) return { ok: false, error: "foxden self-update: could not create a temporary directory." };

  // Naming the quick steps too makes the line read as a sequence, not a stall.
  const pulse = statusLine(input.caps, `downloading ${binary} ${tag}`, input.pulseDeps);

  try {
    const fetched = await fetchAssets(runner, auth, tag, binary, tmp);
    if (!fetched.ok) return fetched;

    // The ONE line for our asset, so another platform's entry can't fail the gate.
    pulse.update("verifying the checksum");
    const sums = await runner.run(["grep", "-F", `  ${binary}`, `${tmp}/SHA256SUMS`]);
    // grep -F matches anywhere, so an extending name (…-x64-musl) comes back too.
    const line = sums.stdout
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l.split(/\s+/)[1] === binary) ?? "";
    if (sums.code !== 0 || line === "") {
      return { ok: false, error: `foxden self-update: ${binary} is not listed in ${tag}'s SHA256SUMS.` };
    }
    const digest = line.split(/\s+/)[0] ?? "";

    const got = await sha256Of(runner, `${tmp}/${binary}`);
    if (got === null || got !== digest) {
      return {
        ok: false,
        error: `foxden self-update: checksum verification FAILED for ${binary}; refusing to install.`,
      };
    }

    // Not optional: SHA256SUMS shares the binary's origin, so the checksum
    // says nothing about who wrote the bytes: only cosign against the pinned
    // identity below does. Missing cosign refuses; `--allow-unsigned` is the
    // operator naming the guarantee they drop.
    pulse.update("verifying the signature");
    const signature = await verifySignature(runner, auth, tag, tmp);
    if (signature.kind === "failed") {
      return { ok: false, error: `foxden self-update: ${signature.reason}; refusing to install.` };
    }
    if (signature.kind === "unverified") {
      if (!input.allowUnsigned) {
        pulse.stop();
        return {
          ok: false,
          error:
            `foxden self-update: cannot verify who signed this release; ${signature.reason}.\n` +
            `  The checksum only proves the binary matches a SHA256SUMS from ${sourceOf(auth)}; both came\n` +
            "  from the same place, so neither says the Codefox release workflow produced them.\n" +
            (binary.includes("darwin")
              ? "  → install cosign (brew install cosign), then run this again\n"
              : // Debian 12 and Ubuntu 22.04 and 24.04 have no cosign package (launch test): the release binary does.
                "  → install cosign from its release page, https://github.com/sigstore/cosign/releases/latest\n" +
                "    (Debian 12 and Ubuntu 24.04 have no apt package for it), then run this again\n") +
            "  → or `foxden self-update --allow-unsigned` to install on the checksum alone",
        };
      }
      pulse.stop();
      if (!input.json) {
        note(
          `${symbol(input.caps, "warn")} --allow-unsigned: installing without checking who signed ${tag} (${signature.reason}).\n` +
            `  The only remaining gate is a checksum served by ${sourceOf(auth)} beside the binary itself.`, undefined, input.caps,
        );
      }
    }

    const staged = `${execPath}.new-${Date.now()}`;
    const writable = await runner.run(["test", "-w", dirOf(execPath)]);
    const sudo = writable.code === 0 ? [] : ["sudo"];
    // A sudo prompt and the spinner want the same line; the spinner loses.
    if (sudo.length > 0) {
      pulse.stop();
      if (!input.json) note(`${dirOf(execPath)} is not writable; sudo will ask for your password.`, undefined, input.caps);
    } else {
      pulse.update(`installing into ${execPath}`);
    }
    const installed = await runner.run([...sudo, "install", "-m", "755", `${tmp}/${binary}`, staged]);
    if (installed.code !== 0) {
      return { ok: false, error: `foxden self-update: could not write ${staged}; need root or sudo?` };
    }
    // A darwin binary whose signature does not match its bytes is SIGKILLed at
    // launch, and every foxden up to rc.26 shipped one (cross-compiled on
    // linux). Repair it on the staged copy, so no release can brick the CLI.
    if (binary.includes("darwin")) {
      const valid = await runner.run(["codesign", "--verify", staged]);
      if (valid.code !== 0) {
        const signed = await runner.run([...sudo, "codesign", "--force", "--sign", "-", staged]);
        if (signed.code !== 0) {
          await runner.run([...sudo, "rm", "-f", staged]).catch(() => undefined);
          return { ok: false, error: `foxden self-update: ${binary} ${tag} has an invalid code signature and could not be re-signed; refusing to install.` };
        }
      }
    }
    // Rename, not overwrite: macOS caches a code signature against the inode,
    // so writing in place makes the kernel SIGKILL the next run.
    const moved = await runner.run([...sudo, "mv", "-f", staged, execPath]);
    if (moved.code !== 0) {
      return { ok: false, error: `foxden self-update: could not move the new binary into ${execPath}.` };
    }

    return { ok: true, digest };
  } finally {
    pulse.stop();
    await runner.run(["rm", "-rf", tmp]).catch(() => undefined);
  }
}

/** sha256 of a file, or null. Both spellings: asking for one fails closed on
 * the platform lacking it, reading as tampering. */
async function sha256Of(runner: CommandRunner, file: string): Promise<string | null> {
  for (const argv of [
    ["sha256sum", file],
    ["shasum", "-a", "256", file],
  ]) {
    const res = await runner.run(argv);
    const hex = res.stdout.trim().split(/\s+/)[0] ?? "";
    if (res.code === 0 && /^[0-9a-f]{64}$/.test(hex)) return hex;
  }
  return null;
}

export type SignatureOutcome =
  | { kind: "verified" }
  /** No verification happened, and why. */
  | { kind: "unverified"; reason: string }
  /** cosign ran and refused; fatal. */
  | { kind: "failed"; reason: string };

/** The cosign identity the release workflow signs as. Pinned, not inferred:
 * `verify-blob` without these flags accepts ANY valid Sigstore certificate.
 * The ref suffix is part of the pin: the workflow also signs on
 * `workflow_dispatch`, and a regexp ending at `@` made such a build read as a
 * release. Only a `foxden-v*` tag is. The workflow runs in the private
 * repository, `REPO` (Codefox-Technologies/foxden), which was
 * Codefox-Technologies/foxden until the public repository took that name, so
 * a release signed under either name verifies and no other. The two names are
 * one group because the public copy renames the private repository's
 * `owner/name` to the public one, and must leave this pin as it is. */
export const COSIGN_IDENTITY_REGEXP = "^https://github.com/Codefox-Technologies/(foxden|foxden-private)/\\.github/workflows/foxden-release\\.yml@refs/tags/foxden-v";
/** The public release's signer: `public-release.yml` on main, which builds the
 * binaries from the public copy and publishes them to `PUBLIC_REPO`. A binary
 * from the public releases is checked against this identity and no other, so a
 * console build cannot pass as a public one, nor the other way round. */
export const PUBLIC_COSIGN_IDENTITY_REGEXP = PUBLIC_SIGNER_IDENTITY_REGEXP;
export const COSIGN_OIDC_ISSUER = "https://token.actions.githubusercontent.com";

/** The identity a release from this source must be signed by. */
export function cosignIdentityFor(auth: AuthMode): string {
  return auth.kind === "public" ? PUBLIC_COSIGN_IDENTITY_REGEXP : COSIGN_IDENTITY_REGEXP;
}

async function verifySignature(
  runner: CommandRunner,
  auth: AuthMode,
  tag: string,
  tmp: string,
): Promise<SignatureOutcome> {
  const cosign = await runner.run(["command", "-v", "cosign"]);
  if (cosign.code !== 0) return { kind: "unverified", reason: "cosign is not on PATH" };

  for (const name of ["SHA256SUMS.sig", "SHA256SUMS.pem"]) {
    const res = await downloadAsset(runner, auth, tag, name, tmp);
    if (res.code !== 0) {
      // Missing signature assets aren't tampering: an old release predates
      // signing. Same call install.sh makes.
      return { kind: "unverified", reason: `${name} is not on release ${tag}` };
    }
  }

  const verify = await runner.run([
    "cosign",
    "verify-blob",
    "--certificate",
    `${tmp}/SHA256SUMS.pem`,
    "--signature",
    `${tmp}/SHA256SUMS.sig`,
    "--certificate-identity-regexp",
    cosignIdentityFor(auth),
    "--certificate-oidc-issuer",
    COSIGN_OIDC_ISSUER,
    `${tmp}/SHA256SUMS`,
  ]);
  if (verify.code !== 0) {
    return { kind: "failed", reason: `cosign signature verification FAILED for ${tag}` };
  }
  return { kind: "verified" };
}

/** The installed shapes: `foxden` and kept asset names (`foxden-darwin-arm64`). */
export function isFoxdenBinary(execPath: string): boolean {
  const base = execPath.slice(execPath.lastIndexOf("/") + 1);
  return base === "foxden" || base === "foxden.exe" || /^foxden-(linux|darwin|windows)-/.test(base);
}

function dirOf(p: string): string {
  const idx = p.lastIndexOf("/");
  return idx <= 0 ? "/" : p.slice(0, idx);
}

export async function downloadAsset(
  runner: CommandRunner,
  auth: AuthMode,
  tag: string,
  name: string,
  tmp: string,
) {
  const url =
    auth.kind === "public"
      ? `https://github.com/${PUBLIC_REPO}/releases/download/${encodeURIComponent(tag)}/${name}`
      : `${auth.issuer}/api/cli/download/${name}?tag=${encodeURIComponent(tag)}`;
  return runner.run(["curl", "-K", "-"], {
    stdin: curlAuthConfig(url, auth.kind === "public" ? null : auth.token, { accept: "application/octet-stream", output: `${tmp}/${name}` }),
  });
}

async function fetchAssets(
  runner: CommandRunner,
  auth: AuthMode,
  tag: string,
  binary: string,
  tmp: string,
): Promise<InstallResult> {
  for (const name of [binary, "SHA256SUMS"]) {
    const res = await downloadAsset(runner, auth, tag, name, tmp);
    if (res.code !== 0) {
      return { ok: false, error: `foxden self-update: failed to download ${name} for ${tag}.` };
    }
  }
  return { ok: true, digest: "" };
}

/** One authenticated curl request as a config file for `curl -K -`: a token in
 * argv is a secret in the box's process list for the life of the request. Same
 * reason as `adapters/remote-fetch.ts` and `docker login --password-stdin`. */
export function curlAuthConfig(
  url: string,
  /** Null: an anonymous request, with no Authorization header at all. */
  token: string | null,
  opts: { accept: string; output?: string; writeOut?: string; fail?: boolean },
): string {
  // Line breaks too: one directive per line, so an embedded newline could
  // inject another (`insecure`, a second `url =`).
  const quote = (v: string) =>
    `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t")}"`;
  const lines = [
    `url = ${quote(url)}`,
    "silent",
    "show-error",
    // `fail` discards the body on 4xx/5xx; the release lookup opts out and
    // judges the status itself.
    ...(opts.fail === false ? [] : ["fail"]),
    "location",
    `header = ${quote(`Accept: ${opts.accept}`)}`,
    ...(token === null ? [] : [`header = ${quote(`Authorization: Bearer ${token}`)}`]),
  ];
  if (opts.output) lines.push(`output = ${quote(opts.output)}`);
  if (opts.writeOut) lines.push(`write-out = ${quote(opts.writeOut)}`);
  return `${lines.join("\n")}\n`;
}

