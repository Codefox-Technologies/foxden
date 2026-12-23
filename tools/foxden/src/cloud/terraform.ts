/**
 * Terraform, for someone who has never heard of it. `foxden server rent` writes a
 * plain `main.tf.json` into a directory the operator owns and drives the
 * Terraform CLI over it: `init`, `plan`, `apply`, `output`, `destroy`, every
 * call an argv through `CommandRunner`, every credential in the child's
 * environment and never in argv.
 *
 * Which Terraform: an explicit `FOXDEN_TERRAFORM`, else `tofu` on PATH, else
 * `terraform` on PATH, else foxden's own copy: the Terraform release pinned below,
 * downloaded from releases.hashicorp.com on first use and refused unless its
 * SHA-256 matches the pin below. The pin is in the signed foxden binary, so
 * the trust root is the binary the operator already chose to run; HashiCorp's
 * own SHA256SUMS is not consulted, because a file fetched beside the archive
 * vouches for nothing the archive's server could not also change.
 *
 * The provider plugins Terraform itself fetches on `init` are pinned to an
 * exact version in every document and signature-checked by Terraform against
 * the registry's keys; `.terraform.lock.hcl` then records their hashes, so a
 * later `destroy` runs exactly the plugin `create` did.
 */
import { createHash } from "node:crypto";
import { makeRedactor, type Redactor } from "../commands/support-bundle.ts";
import type { FsPort } from "../ports/fs.ts";
import { isMissingExecutable, type CommandRunner, type RunResult } from "../ports/runner.ts";
import type { Env } from "../term/capabilities.ts";
import { stripEscapes } from "../term/untrusted.ts";
import { extractEntry } from "./unzip.ts";

export const TERRAFORM_VERSION = "1.16.5";

/** `terraform_<version>_<platform>.zip` SHA-256, read off releases.hashicorp.com
 * on 2026-10-02 and checked against an unpacked binary. A version bump is a
 * change to all five, in one commit, from that file. */
export const TERRAFORM_SHA256: Readonly<Record<string, string>> = {
  darwin_amd64: "9809158e481cf2d3a8433e59179f397b8edb5172397711bd98f6bb32edcaf53b",
  darwin_arm64: "ecdef65e24193d627f27c39baeda31295f08c938d8a3d4764f442fb916d4b7dc",
  linux_amd64: "2bc2fcfff033265c9e02ca0351f01794eb122f62a9b2a49a3294b9e49eaab5e4",
  linux_arm64: "61a50b00485ee4810cf20581ef080fc54d34d666e175c58d9a10501c65c1ccde",
  windows_amd64: "01700102b7291f95c0ab61394b55bfd5f57a12ac65632c2c1958691c8cf438ef",
};

/** The oldest Terraform (or OpenTofu) whose JSON syntax and `-chdir` these documents rely on. */
const MIN_VERSION = [1, 5, 0] as const;

export class TerraformError extends Error {
  constructor(
    message: string,
    /** The tail of what Terraform printed, cleaned for a terminal; empty when there was none. */
    readonly detail: string = "",
  ) {
    super(message);
    this.name = "TerraformError";
  }
}

export interface TerraformBinary {
  /** argv[0]: a name on PATH or an absolute path. */
  path: string;
  kind: "terraform" | "tofu";
  version: string;
  /** Where it came from, for the one line that says so. */
  source: "FOXDEN_TERRAFORM" | "PATH" | "foxden";
}

export interface TerraformDeps {
  runner: CommandRunner;
  fs: FsPort;
  env: Env;
  caps: { platform: string; arch: string };
  /** `~/.config/foxden/cloud`: the binary goes under `bin/`, plugins under `plugins/`. */
  cloudDir: string;
  /** The archive pins, for a test to verify against a zip it built. Code only: never an env var or a flag. */
  pins?: Readonly<Record<string, string>>;
}

/** `linux_amd64` for this machine, or null where HashiCorp ships nothing foxden pins. */
export function releasePlatform(caps: { platform: string; arch: string }): string | null {
  const os = caps.platform === "win32" ? "windows" : caps.platform === "darwin" || caps.platform === "linux" ? caps.platform : null;
  const arch = caps.arch === "x64" ? "amd64" : caps.arch === "arm64" ? "arm64" : null;
  if (os === null || arch === null) return null;
  const key = `${os}_${arch}`;
  return key in TERRAFORM_SHA256 ? key : null;
}

export function releaseUrl(platform: string): string {
  return `https://releases.hashicorp.com/terraform/${TERRAFORM_VERSION}/terraform_${TERRAFORM_VERSION}_${platform}.zip`;
}

function binaryName(caps: { platform: string }): string {
  return caps.platform === "win32" ? "terraform.exe" : "terraform";
}

/** Where foxden keeps its own copy. Versioned, so a pin bump never runs the old bytes. */
export function ownBinaryPath(deps: Pick<TerraformDeps, "cloudDir" | "caps">): string {
  return `${deps.cloudDir}/bin/terraform-${TERRAFORM_VERSION}${deps.caps.platform === "win32" ? ".exe" : ""}`;
}

function atLeast(version: string, min: readonly number[]): boolean {
  const parts = version.split(".").map((p) => Number.parseInt(p, 10));
  for (let i = 0; i < min.length; i++) {
    const v = parts[i] ?? 0;
    if (!Number.isFinite(v)) return false;
    if (v !== min[i]) return v > min[i]!;
  }
  return true;
}

/** `<bin> version -json` → its version, or null for a binary that is absent or not Terraform. */
async function probe(runner: CommandRunner, path: string): Promise<string | null> {
  let res: RunResult;
  try {
    res = await runner.run([path, "version", "-json"], { timeoutMs: 30_000 });
  } catch (err) {
    if (isMissingExecutable(err)) return null;
    throw err;
  }
  if (res.code !== 0) return null;
  try {
    const doc = JSON.parse(res.stdout) as { terraform_version?: unknown };
    return typeof doc.terraform_version === "string" && /^\d+\.\d+\.\d+/.test(doc.terraform_version) ? doc.terraform_version : null;
  } catch {
    return null;
  }
}

/** The Terraform this machine already has, by the order in the header; null when there is none yet. */
export async function findTerraform(deps: TerraformDeps): Promise<TerraformBinary | null> {
  const explicit = deps.env.FOXDEN_TERRAFORM;
  if (explicit) {
    const version = await probe(deps.runner, explicit);
    if (version === null) {
      throw new TerraformError(`FOXDEN_TERRAFORM is set to ${explicit}, which does not answer \`version -json\` like Terraform or OpenTofu.`);
    }
    if (!atLeast(version, MIN_VERSION)) {
      throw new TerraformError(`FOXDEN_TERRAFORM is Terraform ${version}; foxden needs ${MIN_VERSION.join(".")} or newer.`);
    }
    return { path: explicit, kind: /tofu/i.test(explicit) ? "tofu" : "terraform", version, source: "FOXDEN_TERRAFORM" };
  }
  for (const kind of ["tofu", "terraform"] as const) {
    const version = await probe(deps.runner, kind);
    // Too old to read these documents: not an error, just not a candidate.
    if (version !== null && atLeast(version, MIN_VERSION)) return { path: kind, kind, version, source: "PATH" };
  }
  const own = ownBinaryPath(deps);
  if (await deps.fs.exists(own)) {
    // Run only what nobody else could have rewritten since it was verified.
    if ((await deps.fs.stat(own)).mode & 0o022) {
      throw new TerraformError(`${own} is writable by other users on this machine; refusing to run it.\n  → rm ${own}   foxden downloads and verifies it again`);
    }
    const version = await probe(deps.runner, own);
    if (version !== null) return { path: own, kind: "terraform", version, source: "foxden" };
  }
  return null;
}

/** Download, verify, unpack, run once. Nothing executable exists at the final path until the checksum passed. */
export async function installTerraform(deps: TerraformDeps): Promise<TerraformBinary> {
  const platform = releasePlatform(deps.caps);
  if (platform === null) {
    throw new TerraformError(
      `foxden has no pinned Terraform for ${deps.caps.platform}/${deps.caps.arch}.\n` +
        "  → install OpenTofu (https://opentofu.org/docs/intro/install/) or Terraform yourself; foxden uses either from PATH",
    );
  }
  if (!deps.fs.readBytes || !deps.fs.writeBytesAtomic) {
    throw new TerraformError("this file adapter cannot write a binary; install OpenTofu or Terraform on PATH instead");
  }
  const binDir = `${deps.cloudDir}/bin`;
  await deps.fs.mkdir(deps.cloudDir, 0o700);
  await deps.fs.mkdir(binDir, 0o700);
  const zip = `${binDir}/.terraform-${TERRAFORM_VERSION}-${platform}.zip.part`;
  const url = releaseUrl(platform);
  try {
    let res: RunResult;
    try {
      res = await deps.runner.run(
        ["curl", "--fail", "--silent", "--show-error", "--location", "--proto", "=https", "--tlsv1.2", "--max-time", "600", "--output", zip, url],
        { timeoutMs: 620_000 },
      );
    } catch (err) {
      if (isMissingExecutable(err)) throw new TerraformError("downloading Terraform needs curl, and this machine has none on PATH");
      throw err;
    }
    if (res.code !== 0) {
      throw new TerraformError(`could not download Terraform ${TERRAFORM_VERSION} from releases.hashicorp.com`, stripEscapes(res.stderr).trim());
    }
    const bytes = await deps.fs.readBytes(zip);
    const digest = createHash("sha256").update(bytes).digest("hex");
    const pinned = (deps.pins ?? TERRAFORM_SHA256)[platform];
    if (digest !== pinned) {
      throw new TerraformError(
        `the Terraform archive's SHA-256 is ${digest}, not the ${pinned} foxden pins; refusing to run it.\n` +
          "  → a proxy rewriting downloads, or a tampered mirror; nothing was installed",
      );
    }
    const binary = extractEntry(bytes, binaryName(deps.caps));
    const dest = ownBinaryPath(deps);
    await deps.fs.writeBytesAtomic(dest, binary, 0o700);
    const version = await probe(deps.runner, dest);
    if (version === null) throw new TerraformError(`the Terraform foxden unpacked at ${dest} does not run on this machine`);
    return { path: dest, kind: "terraform", version, source: "foxden" };
  } finally {
    await deps.fs.unlink(zip);
  }
}

/** Inherited variables that would change what Terraform does with these files, or where it writes what it
 * sees: extra arguments, other variables, another state, a debug log full of request headers. Blanked. */
const INHERITED_SWITCHES = /^(TF_CLI_ARGS(_\w+)?|TF_VAR_\w+|TF_DATA_DIR|TF_WORKSPACE|TF_LOG(_\w+)?|TF_REATTACH_PROVIDERS|TF_STATE_PERSIST_INTERVAL)$/;

/**
 * Everything a Terraform call gets on top of the inherited environment: no
 * prompts, no phoning home, one plugin cache, foxden's own CLI config (the
 * registry only) so neither a `~/.terraformrc` nor a local plugin mirror can
 * change where plugins come from, the inherited
 * switches above blanked, the provider's conflicting variables blanked when
 * foxden supplies the credentials itself: and the credentials.
 */
export function terraformEnv(
  cloudDir: string,
  credentials: Record<string, string>,
  inherited: Env = {},
  blank: readonly string[] = [],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of Object.keys(inherited)) if (INHERITED_SWITCHES.test(key)) out[key] = "";
  for (const key of blank) if (!(key in credentials)) out[key] = "";
  return {
    ...out,
    TF_IN_AUTOMATION: "1",
    TF_INPUT: "0",
    CHECKPOINT_DISABLE: "1",
    TF_PLUGIN_CACHE_DIR: `${cloudDir}/plugins`,
    TF_CLI_CONFIG_FILE: cliConfigPath(cloudDir),
    ...credentials,
  };
}

/** foxden's Terraform CLI config: the registry and nothing else (`CLI_CONFIG` in create.ts; see `terraformEnv`). */
export function cliConfigPath(cloudDir: string): string {
  return `${cloudDir}/terraformrc`;
}

/** `plan-destroy` is `plan -destroy`: a destroy is planned, read, and only then applied, so a plan that finds
 * nothing of what was made is seen before it is taken for "already gone". */
export type TerraformStep = "init" | "plan" | "plan-destroy" | "apply" | "output";

/** The plan file `plan` writes and `apply` consumes: it holds variable values, so it is deleted after. */
export const PLAN_FILE = "foxden.tfplan";

/** The argv for one step, run in `dir` by `-chdir` (so the runner's cwd never matters). */
export function stepArgv(bin: TerraformBinary, dir: string, step: TerraformStep): string[] {
  const head = [bin.path, `-chdir=${dir}`];
  switch (step) {
    case "init":
      return [...head, "init", "-input=false", "-no-color"];
    case "plan":
      return [...head, "plan", "-input=false", "-no-color", `-out=${PLAN_FILE}`];
    case "apply":
      return [...head, "apply", "-input=false", "-no-color", "-auto-approve", PLAN_FILE];
    case "plan-destroy":
      return [...head, "plan", "-destroy", "-input=false", "-no-color", `-out=${PLAN_FILE}`];
    case "output":
      return [...head, "output", "-json", "-no-color"];
  }
}

const STEP_TIMEOUT_MS: Record<TerraformStep, number> = {
  init: 10 * 60_000,
  plan: 10 * 60_000,
  "plan-destroy": 10 * 60_000,
  apply: 30 * 60_000,
  output: 60_000,
};

export interface Session {
  bin: TerraformBinary;
  /** The server's directory. */
  dir: string;
  /** Provider credentials by their env names, for the child's environment only. */
  credentials: Record<string, string>;
  /** Which of those are secrets: masked in anything shown, however short. */
  secretKeys: readonly string[];
  /** Provider variables to blank when foxden supplies the credentials (an AWS_PROFILE beside pasted keys). */
  blank?: readonly string[];
}

/** What Terraform printed, made safe to show: escapes dropped, every credential value masked. */
function redactorFor(session: Pick<Session, "credentials" | "secretKeys">): Redactor {
  const mask = makeRedactor(session.credentials, session.secretKeys);
  return (text) => mask(stripEscapes(text));
}

/** One step; throws `TerraformError` carrying the (redacted) tail of what Terraform said. `onLine` sees each redacted line. */
export async function runStep(
  deps: Pick<TerraformDeps, "runner" | "cloudDir" | "env">,
  session: Session,
  step: TerraformStep,
  onLine?: (line: string) => void,
): Promise<RunResult> {
  const redact = redactorFor(session);
  let pending = "";
  const res = await deps.runner.run(stepArgv(session.bin, session.dir, step), {
    env: terraformEnv(deps.cloudDir, session.credentials, deps.env, session.blank ?? []),
    timeoutMs: STEP_TIMEOUT_MS[step],
    onOutput:
      onLine === undefined
        ? undefined
        : (chunk) => {
            pending += chunk;
            const lines = pending.split("\n");
            pending = lines.pop() ?? "";
            for (const line of lines) {
              const clean = redact(line).trimEnd();
              if (clean !== "") onLine(clean);
            }
          },
  });
  if (res.code !== 0) {
    throw new TerraformError(`terraform ${step} failed`, redact(errorTail(`${res.stdout}\n${res.stderr}`)));
  }
  return res;
}

/** The `Error:` blocks Terraform printed, cleaned and capped, what a person needs, not 400 lines of plan. */
export function errorTail(output: string, maxLines = 24): string {
  const lines = stripEscapes(output).split("\n").map((l) => l.trimEnd());
  // Terraform frames each diagnostic in box-drawing: \u2577 opens, \u2502 runs down the side, \u2575 closes.
  const first = lines.findIndex((l) => /^\s*(\u2502\s*)?Error:/.test(l));
  const from = first === -1 ? Math.max(0, lines.length - maxLines) : first;
  return lines
    .slice(from)
    .map((l) => l.replace(/^\s*\u2502\s?/, "").replace(/^\s*[\u2575\u2577]\s*$/, ""))
    .filter((l, i, all) => l !== "" || (i > 0 && all[i - 1] !== ""))
    .slice(0, maxLines)
    .join("\n")
    .trim();
}

/** `Plan: 5 to add, 0 to change, 0 to destroy.` → the three numbers; null when the plan said nothing countable. */
export function planCounts(output: string): { add: number; change: number; destroy: number } | null {
  if (/No changes\./.test(output)) return { add: 0, change: 0, destroy: 0 };
  const m = /Plan: (\d+) to add, (\d+) to change, (\d+) to destroy/.exec(output);
  return m ? { add: Number(m[1]), change: Number(m[2]), destroy: Number(m[3]) } : null;
}

/** A line `apply` or `destroy` prints when one resource is done, else null. */
export function finishedResource(line: string): string | null {
  const m = /^([A-Za-z0-9_.\-[\]"]+): (Creation|Destruction|Modifications) complete/.exec(line);
  return m ? m[1]! : null;
}

/** `terraform output -json` → `{ name: value }` for the string outputs. */
export function parseOutputs(stdout: string): Record<string, string> {
  let doc: unknown;
  try {
    doc = JSON.parse(stdout);
  } catch {
    throw new TerraformError("terraform output did not print JSON");
  }
  const out: Record<string, string> = {};
  if (doc && typeof doc === "object") {
    for (const [key, entry] of Object.entries(doc as Record<string, unknown>)) {
      const { value, sensitive } = (entry ?? {}) as { value?: unknown; sensitive?: unknown };
      // A sensitive output is printed in plain text by `output -json`; foxden never wants one.
      if (sensitive === true) continue;
      if (typeof value === "string" || typeof value === "number") out[key] = stripEscapes(String(value));
    }
  }
  return out;
}

/** What went wrong, in words, from what Terraform printed. Provider-specific words win; these are the shapes every cloud shares. */
export function explainFailure(output: string, provider?: { name: string; explain?(output: string): string | null }): string | null {
  const own = provider?.explain?.(output);
  if (own) return own;
  const name = provider?.name ?? "the cloud";
  if (/Failed to (install|query) (provider|available provider packages)|could not connect to registry|registry\.terraform\.io.*(timeout|refused|no such host)/i.test(output)) {
    // OpenTofu (foxden's first choice) resolves the same plugin names against its own registry and downloads from GitHub.
    const hosts = /registry\.opentofu\.org/i.test(output) ? "registry.opentofu.org and github.com" : "registry.terraform.io";
    return `Terraform could not download the provider plugin: this machine needs to reach ${hosts} (check the network or HTTPS_PROXY).`;
  }
  if (/Error acquiring the state lock/i.test(output)) {
    return "another foxden server rent run is working on this server right now; let it finish, then try again.";
  }
  // Word-bounded: AWS's 403 is spelled `UnauthorizedOperation`.
  if (/\b401\b|\bUnauthorized\b|unauthenticated|invalid (api )?token|token is invalid|AuthFailure|InvalidClientTokenId|SignatureDoesNotMatch|could not find default credentials|authentication failed|invalid_grant/i.test(output)) {
    return `${name} did not accept the credentials; check the value you pasted (and that it has not expired or been deleted).`;
  }
  if (/\b403\b|Forbidden|AccessDenied|UnauthorizedOperation|not authorized to perform|PERMISSION_DENIED|AuthorizationFailed|NotAuthorized/i.test(output)) {
    return `${name} recognised the credentials but they are not allowed to create servers; give them the permissions \`foxden server rent --list\` lists.`;
  }
  if (/billing/i.test(output)) return `${name} says billing is not set up on this account; add a payment method in its console, then try again.`;
  if (/quota|limit exceeded|LimitExceeded|resource_limit|too many|insufficient capacity|out of (host )?capacity/i.test(output)) {
    return `${name} refused because of an account limit or capacity in that region; try a smaller size, another region, or ask ${name} to raise the limit.`;
  }
  return null;
}
