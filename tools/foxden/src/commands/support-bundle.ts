/**
 * `foxden support-bundle`: everything a Codefox engineer needs to diagnose
 * this box, in one file, with the secrets taken out.
 * Flags: see USAGE below. `--offline` (or FOXDEN_OFFLINE) suppresses every
 * outbound probe: GHCR, /health, DNS, the enrichment provider, Resend, which
 * then read as "could not check".
 * **Redaction is by construction, not by review.** Two rules, in order:
 *   1. `.env` contributes KEY NAMES ONLY: never a value, not even a masked
 *      prefix. Which keys are set is diagnostic; their values never are.
 *   2. Every `.env` value is then redacted from everything else, because a
 *      container that logs its own configuration would leak what rule 1
 *      withheld. Exact-match beats pattern matching; SECRET_SHAPES is a second
 *      net for tokens that never came from this box's .env.
 * Rule 2 is enforced on the SERIALISED bundle, once, just before it is written
 * or printed: never per field: passed to `collectLogs` alone, `network`
 * (proxy URLs can embed basic auth), `health`, `checks` and `services` went in
 * verbatim (audit 05 §5 / red-team F6). Redacting the finished text is the only
 * form a new call site cannot lose. The text is JSON, so a value with a quote,
 * backslash or newline appears ESCAPED: `makeRedactor` substitutes each value's
 * JSON and percent-encoded forms too.
 * JSON, not a tarball: one file to attach, readable without unpacking.
 */
import { composeBaseArgv, presentComposeFiles, readComposeEnv } from "../stack/compose.ts";
import { composePs, dockerVersion } from "../adapters/docker.ts";
import { artifactPrefixOf, formatBytes, listBackupArtifacts, newestOf } from "./backup.ts";
import { isOffline, networkProfile } from "../network.ts";
import { looksSecretName, redactShapes } from "../secret-names.ts";
import { readConnection } from "../connection.ts";
import { muxHost, parseHost } from "../adapters/ssh-runner.ts";
import { RealFs } from "../ports/fs.ts";
import { runChecks } from "./doctor/checks.ts";
import { gatherFacts } from "./doctor/facts.ts";
import { askIf, resolveProduct, rootedAt } from "./resolve-product.ts";
import { productOrRefuse } from "../product.ts";
import { splitTarget } from "../target.ts";
import { refuseOnLaptop } from "./laptop.ts";
import { processCapabilities, type Capabilities, type Env } from "../term/capabilities.ts";
import { defaultStreams } from "../term/streams.ts";
import type { Ask } from "../term/ask.ts";
import type { Manifest } from "../manifest/schema.ts";
import type { FsPort } from "../ports/fs.ts";
import type { CommandRunner } from "../ports/runner.ts";
import { NOT_READY_EXIT_CODE, withRunnerGuard } from "./runner-failure.ts";
import { emitJson, failJson, note, SCHEMA_VERSION } from "../term/json.ts";
import { emitHelp, flagFailure, GLOBAL_FLAGS } from "../term/usage.ts";
import { VERSION } from "../version.ts";

const USAGE =
  "foxden support-bundle: usage: foxden support-bundle [--out <path>|-] [--lines N] [--since <dur>] " +
  "[--product <id>] [--install-dir <dir>] [--offline] [--json]";

/** The full page, for `--help` only; a mistyped flag gets the one usage line. */
const HELP = [
  USAGE,
  "",
  "  foxden support-bundle                  write ./foxden-support-<product>-<time>.json",
  "  foxden support-bundle --out -          print it instead, to pipe or paste",
  "  foxden support-bundle --out - --json   the same on one line, stamped v/ok like every --json document",
  "  foxden support-bundle --offline        the same file on a box allowed to talk to nobody",
  "  foxden support-bundle --lines 1000     more log per service, when the fault is older",
  "  foxden support-bundle --since 6h       log from a window, not just the last N lines",
  "",
  "What it does",
  "  Writes one JSON file describing this box: what foxden checks and what it",
  "  found, the health answer, which containers are up and the exact image each",
  "  one is running, the last few hundred log lines per container, the backup",
  "  state, what Docker is using the disk for, and the names of the keys in",
  "  .env. Attach it to a support thread and the first four questions are",
  "  already answered.",
  "",
  "What it leaves out",
  "  Every value in .env. Key names and whether each is set are in the file;",
  "  the values never are, not even shortened. Each value is also substituted",
  "  out of everything else (logs, checks, health, the network block), so a",
  "  container that prints its own configuration cannot leak what the file",
  "  withheld. Token-shaped strings are removed by pattern as a second net.",
  "  The file is written 0600 all the same: it describes somebody's production",
  "  box.",
  "",
  "  What it does NOT leave out: the log lines themselves. They are included",
  "  verbatim, so whatever your containers print (customer names, email",
  "  addresses, request bodies) travels with the bundle. Use --lines 0 if the",
  "  fault can be diagnosed without them.",
  "",
  "Options",
  "  --out <path>            where to write it; `-` prints to stdout instead",
  "  --lines N               log lines per container (default 200; 0 = none)",
  "  --since <dur>           only log from the last <dur> (e.g. 1h, 30m, 6h). A",
  "                          three-hour-old fault is already off a 200-line tail",
  "  --product <id>          which installed product to describe",
  "  --install-dir <dir>     read the install at this directory instead of the usual one",
  "  --offline               make no outbound call at all; those answers read",
  "                          as \"could not check\" rather than being guessed",
  "  --json                  one JSON document on stdout, prose on stderr; with",
  "                          --out - the bundle itself is that document, compact",
].join("\n");

/** Per service. Enough to see a crash loop, small enough to read. */
const DEFAULT_LOG_LINES = 200;

/** Every probe is bounded: the box is already misbehaving, so a wedged daemon
 * costs ten seconds, not the session. */
const PROBE_TIMEOUT_MS = 10_000;

/** Values this long are redacted whatever the key is called: every generated
 * secret is `openssl rand -hex 32` or a bcrypt hash, and nothing descriptive in
 * a `.env` is this long. */
const ALWAYS_REDACT_LENGTH = 32;

// Untyped keys whose NAME says they hold a secret: `looksSecretName` in
// `src/secret-names.ts`, shared with `foxden config`'s masking.

/** Below this a value is not distinctive enough to substitute safely: blanking
 * every `true`/`80`/`dev` would destroy what the bundle exists to show. */
const MIN_REDACTABLE_VALUE = 4;

// The last net: shapes that are secrets wherever they appear, is
// `redactShapes` in `src/secret-names.ts`, narrow on purpose: it must never eat
// an image digest or commit sha, which is what a version problem is.

export interface Redactor {
  (text: string): string;
}

/**
 * Builds the scrubber for one box. Substituted, in decreasing authority: a
 * manifest key typed `secret: true`, a key whose NAME says so, or any value long
 * enough to be a generated secret. Deliberately NOT `STACK_NAME`, `NODE_ENV`,
 * `PUBLIC_BASE_URL`: blanking those leaves logs with no diagnostic value.
 * Longest values first, so a URL containing a password leaves no fragment behind.
 */
export function makeRedactor(
  envValues: Record<string, string>,
  secretKeys: readonly string[] = [],
): Redactor {
  const declared = new Set(secretKeys);
  const pairs = Object.entries(envValues)
    .filter(([key, value]) => {
      if (value.length === 0) return false;
      // Declared secret: no length floor, that only guards the heuristics.
      if (declared.has(key)) return true;
      if (value.length < MIN_REDACTABLE_VALUE) return false;
      return looksSecretName(key) || value.length >= ALWAYS_REDACT_LENGTH;
    })
    .sort((a, b) => b[1].length - a[1].length);

  // Every form a value can take in the finished document: literal, JSON-escaped
  // (a literal pass walks past an escaped secret) and percent-encoded (in a URL).
  const needles: Array<{ needle: string; key: string }> = [];
  for (const [key, value] of pairs) {
    const forms = new Set<string>([value]);
    forms.add(JSON.stringify(value).slice(1, -1));
    try {
      forms.add(encodeURIComponent(value));
    } catch {
      // Lone surrogate: nothing to add; the literal form still applies.
    }
    for (const needle of forms) if (needle.length > 0) needles.push({ needle, key });
  }
  // Longest needle first, across keys as well as forms.
  needles.sort((a, b) => b.needle.length - a.needle.length);

  return (text: string): string => {
    let out = text;
    for (const { needle, key } of needles) {
      out = out.split(needle).join(`«redacted:${key}»`);
    }
    return redactShapes(out);
  };
}

interface ParsedArgs {
  out: string | null;
  lines: number;
  since?: string;
  installDir?: string;
  json: boolean;
  help: boolean;
  error?: string;
}

const SUPPORT_BUNDLE_FLAGS = {
  valued: ["--out", "--lines", "--since", "--install-dir"],
  positionals: 0,
} as const;

function parseArgs(args: string[]): ParsedArgs {
  const parsed: ParsedArgs = { out: null, lines: DEFAULT_LOG_LINES, json: false, help: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "support-bundle") continue;
    else if (arg === "--out") {
      const value = args[++i];
      if (!value) parsed.error = "--out needs a path (or - for stdout)";
      else parsed.out = value;
    } else if (arg?.startsWith("--out=")) parsed.out = arg.slice("--out=".length);
    else if (arg === "--lines") {
      const value = Number(args[++i]);
      if (!Number.isInteger(value) || value < 0) parsed.error = "--lines needs a whole number";
      else parsed.lines = value;
    } else if (arg === "--since") {
      const value = args[++i];
      if (!value) parsed.error = "--since needs a duration (e.g. 1h)";
      else parsed.since = value;
    } else if (arg === "--install-dir") {
      const value = args[++i];
      if (!value) parsed.error = "--install-dir needs a path";
      else parsed.installDir = value;
    } else if (arg === "--json") parsed.json = true;
    else if (arg === "--help" || arg === "-h") parsed.help = true;
    // Unknown flags and extra words are refused by `flagFailure` before this runs.
    else if (arg === "--product" || (arg !== undefined && GLOBAL_FLAGS.valued.includes(arg))) i++;
  }
  return parsed;
}

/** `docker compose logs`, scrubbed, split per service by compose's own prefix. */
async function collectLogs(
  runner: CommandRunner,
  files: readonly string[],
  env: Record<string, string>,
  installDir: string,
  lines: number,
  redact: Redactor,
  since?: string,
): Promise<Record<string, string[]>> {
  if (lines === 0) return {};
  const argv = composeBaseArgv(installDir, files);
  argv.push("logs", "--no-color", "--tail", String(lines));
  // A tail alone lies about time: an old fault is already off a 200-line tail.
  // Same flag and spelling as `foxden logs --since` (audit 18 §22).
  if (since) argv.push("--since", since);

  const res = await runner.run(argv, { env, timeoutMs: 30_000 });
  if (res.code !== 0) return {};

  const byService: Record<string, string[]> = {};
  for (const raw of redact(res.stdout).split("\n")) {
    if (!raw.trim()) continue;
    // compose prefixes "service-1  | ...". A line without one goes to "_":
    // dropping evidence is what this file must never do.
    const match = /^([^|]+?)\s*\|\s?(.*)$/.exec(raw);
    const service = match ? match[1]!.trim() : "_";
    (byService[service] ??= []).push(match ? match[2]! : raw);
  }
  return byService;
}

/** The four blocks below are every hard ticket's second round trip. Runner calls
 * only: no `fetch`, so `--offline` costs them nothing, and each answers with a
 * `note` rather than throwing: a missing field is a noted absence. */

export interface RunningImage {
  /** Container name, as `docker ps` reports it. */
  container: string;
  /** The image reference the container was started from: usually a tag. */
  image: string;
  /** Local image id (`sha256:…`), full length. */
  imageId: string | null;
  /** `RepoDigests`. THIS is what is running: a tag is what somebody typed, and
   * `:latest` on two boxes is two builds. Empty for a locally built image. */
  digests: string[];
}

export interface ImagesBlock {
  /** The compose project the containers were filtered by. */
  project: string;
  containers: RunningImage[];
  note: string | null;
}

/** Running containers with the digest each is actually running: the roster, then
 * one batched image inspect. */
async function collectImages(runner: CommandRunner, project: string): Promise<ImagesBlock> {
  const ps = await runner
    .run(
      [
        "docker",
        "ps",
        "-a",
        "--no-trunc",
        "--filter",
        `label=com.docker.compose.project=${project}`,
        "--format",
        "{{.Names}}\t{{.Image}}\t{{.ImageID}}",
      ],
      { timeoutMs: PROBE_TIMEOUT_MS },
    )
    .catch(() => null);
  if (!ps || ps.code !== 0) {
    return { project, containers: [], note: "docker ps did not answer; no image digests in this bundle" };
  }

  const containers: RunningImage[] = [];
  for (const raw of ps.stdout.split("\n")) {
    if (!raw.trim()) continue;
    const [container, image, imageId] = raw.split("\t");
    if (!container) continue;
    containers.push({
      container: container.trim(),
      image: (image ?? "").trim(),
      imageId: imageId?.trim() ? imageId.trim() : null,
      digests: [],
    });
  }
  if (containers.length === 0) {
    return { project, containers, note: `no container carries the label com.docker.compose.project=${project}` };
  }

  const ids = [...new Set(containers.map((c) => c.imageId).filter((id): id is string => id !== null))];
  if (ids.length === 0) return { project, containers, note: "docker reported no image id for any container" };

  const inspect = await runner
    .run(["docker", "image", "inspect", "--format", '{{.Id}}\t{{join .RepoDigests ","}}', ...ids], {
      timeoutMs: PROBE_TIMEOUT_MS,
    })
    .catch(() => null);
  if (!inspect || inspect.code !== 0) {
    return { project, containers, note: "docker image inspect did not answer; image ids only, no repo digests" };
  }
  const byId = new Map<string, string[]>();
  for (const raw of inspect.stdout.split("\n")) {
    if (!raw.trim()) continue;
    const [id, digests] = raw.split("\t");
    if (!id?.trim()) continue;
    byId.set(id.trim(), (digests ?? "").split(",").map((d) => d.trim()).filter(Boolean));
  }
  for (const c of containers) if (c.imageId) c.digests = byId.get(c.imageId) ?? [];
  return { project, containers, note: null };
}

export interface UpdaterBlock {
  /** The container the journal was read from, or null when there is none. */
  container: string | null;
  lines: string[];
  note: string | null;
}

/** The updater sidecar's container log, timestamped. Deliberately NOT the
 * `/status` document (`updater/client.ts`): that needs the live shared secret
 * and an unbounded `docker exec` into the often-wedged container. */
async function collectUpdaterJournal(
  runner: CommandRunner,
  manifest: Manifest,
  lines: number,
): Promise<UpdaterBlock> {
  if (!manifest.updater) {
    return { container: null, lines: [], note: `${manifest.name} ships no updater sidecar` };
  }
  const container = `${manifest.stack.name}-${manifest.updater.container}-1`;
  if (lines === 0) return { container, lines: [], note: "--lines 0" };

  const res = await runner
    .run(["docker", "logs", "--timestamps", "--tail", String(lines), container], {
      timeoutMs: PROBE_TIMEOUT_MS,
    })
    .catch(() => null);
  if (!res || res.code !== 0) {
    return { container, lines: [], note: `docker logs ${container} did not answer; the sidecar may not be up` };
  }
  // docker multiplexes: the sidecar writes its progress to stderr, dropping
  // it drops the journal.
  const out = `${res.stdout}\n${res.stderr}`
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.length > 0);
  return { container, lines: out, note: out.length === 0 ? "the sidecar has logged nothing" : null };
}

export interface BackupBlock {
  dir: string;
  newest: { name: string; bytes: number | null; size: string | null; mtimeMs: number; ageHours: number } | null;
  /** Path from .env and whether the file is still there; null when
   * BACKUP_PASSPHRASE_FILE is unset. */
  passphraseFile: { path: string | null; present: boolean | null };
  note: string | null;
}

/** Newest artifact, its age and size, and whether its passphrase still exists.
 * Prefix rule, listing parse and byte formatting are imported from `backup.ts`,
 * never restated: disagreeing with `foxden backup` would be worse than no
 * block. Only the `ls` call is ours: it separates "could not list" from
 * "listed, nothing matched". */
async function collectBackupState(
  runner: CommandRunner,
  fs: FsPort,
  manifest: Manifest,
  installDir: string,
  passphrasePath: string | null,
  passphrasePresent: boolean | null,
  nowMs: number,
): Promise<BackupBlock> {
  const dir = `${installDir}/backups`;
  const passphraseFile = { path: passphrasePath, present: passphrasePresent };
  if (!(await fs.exists(dir).catch(() => false))) {
    return { dir, newest: null, passphraseFile, note: `${dir} does not exist; this box has never backed up` };
  }
  const prefix = artifactPrefixOf(manifest);
  const artifacts = await listBackupArtifacts(runner, fs, dir, prefix, { timeoutMs: PROBE_TIMEOUT_MS });
  if (artifacts === null) return { dir, newest: null, passphraseFile, note: `could not list ${dir}` };

  const latest = newestOf(artifacts);
  const newest: BackupBlock["newest"] = latest && {
    name: latest.name,
    bytes: latest.bytes,
    size: latest.bytes === null ? null : formatBytes(latest.bytes),
    mtimeMs: latest.mtimeMs,
    ageHours: Math.round(((nowMs - latest.mtimeMs) / 3_600_000) * 10) / 10,
  };
  return {
    dir,
    newest,
    passphraseFile,
    note: newest ? null : `no ${prefix}* artifact in ${dir}`,
  };
}

export interface DiskUsageBlock {
  lines: string[];
  note: string | null;
}

/** `docker system df -v`, verbatim: which image/volume/build cache ate the disk
 * is not derivable from `box.diskAvailBytes`. */
async function collectDockerDiskUsage(runner: CommandRunner): Promise<DiskUsageBlock> {
  const res = await runner
    .run(["docker", "system", "df", "-v"], { timeoutMs: PROBE_TIMEOUT_MS })
    .catch(() => null);
  if (!res || res.code !== 0) return { lines: [], note: "docker system df did not answer" };
  const lines = res.stdout.split("\n").map((l) => l.trimEnd()).filter((l) => l.length > 0);
  return { lines, note: lines.length === 0 ? "docker system df printed nothing" : null };
}

export interface SupportBundleDeps {
  runner?: CommandRunner;
  fs?: FsPort;
  /** THIS machine's filesystem: where the bundle is written. */
  localFs?: FsPort;
  fetchImpl?: typeof fetch;
  /** The environment this run sees, threaded from `main` (plan §10b). */
  env: Env;
  /** The terminal, resolved once in `main`; its `platform`/`arch` go in the bundle. */
  caps?: Capabilities;
  now?: () => Date;
  /** Test seam: the "which product?" prompt on a multi-product box. */
  ask?: Ask;
  /** Forces the interactive path on or off (defaults to the terminal). */
  interactive?: boolean;
  /** Overrides `caps.platform`: the laptop refusal and the ssh block. */
  platform?: string;
}

export async function run(args: string[], deps: SupportBundleDeps): Promise<number> {
  const env = deps.env;
  const caps = deps.caps ?? processCapabilities(args, env);
  const platform = deps.platform ?? caps.platform;
  const now = deps.now ?? (() => new Date());

  // The argv AFTER the target is split off: parsing the raw one made
  // `foxden --host x support-bundle` "unknown option '--host'" (SB1.3).
  const parsed = parseArgs(splitTarget(args).rest);
  if (parsed.help) {
    // Help goes to stdout (term/json.ts): `--help | less` used to be empty.
    return emitHelp(args, "support-bundle", HELP, caps);
  }
  // `foxden support-bundle zz` used to write a bundle; the shared gate refuses
  // it, and an unknown flag, exactly as every other command does.
  const badFlag = flagFailure("foxden support-bundle", args, caps, SUPPORT_BUNDLE_FLAGS);
  if (badFlag !== null) return badFlag;
  if (parsed.error) {
    return failJson(parsed.json, `foxden support-bundle: ${parsed.error}\n${USAGE}`, { caps });
  }

  // The connected box, like every operate command.
  const product = productOrRefuse(args, caps, env);
  if (!product) return 2;
  const refused = refuseOnLaptop({
    command: "foxden support-bundle",
    verb: "describes",
    target: product.target,
    injectedRunner: deps.runner !== undefined,
    json: parsed.json,
    platform,
    caps,
    env,
  });
  if (refused !== null) return refused;
  const runner = deps.runner ?? product.target.runner;
  const fs = deps.fs ?? product.target.fs;
  // Where the bundle is WRITTEN: this machine. Through `product.target.fs` the
  // file landed on the remote box instead (SB1.3). An injected `fs` wins.
  const localFs = deps.localFs ?? deps.fs ?? new RealFs();
  const interactive = deps.interactive ?? caps.interactive;
  const resolved = await resolveProduct(args, fs, env, askIf(interactive, deps.ask));
  if (!resolved.ok) {
    if (resolved.cancelled) return 130;
    return failJson(parsed.json, resolved.error, { caps });
  }
  const manifest = rootedAt(resolved.manifest, parsed.installDir);
  const installDir = parsed.installDir ?? manifest.installDir;

  // `--offline` used to be parsed and ignored: gatherFacts still probed GHCR,
  // /health, DNS, the enrichment provider and Resend with their live keys
  // (audit 05 §5). Honoured by handing it outbound ports that refuse, and it
  // beats an injected fetchImpl: no outbound call, from anyone.
  const offline = isOffline(args, env);
  const refuseOutbound = (async () => {
    throw new Error("foxden --offline: outbound call suppressed");
  }) as unknown as typeof fetch;

  return withRunnerGuard("foxden support-bundle", args, caps, async () => {
    const facts = await gatherFacts({
      runner,
      fs,
      manifest,
      installDir,
      ...(offline
        ? { fetchImpl: refuseOutbound, dnsResolver: { resolveA: async () => null, resolveTxt: async () => null } }
        : deps.fetchImpl
          ? { fetchImpl: deps.fetchImpl }
          : {}),
    });
    const redact = makeRedactor(
      facts.envValues,
      // `secret` exists only on the union members that can carry one.
      manifest.env.filter((e) => "secret" in e && e.secret === true).map((e) => e.key),
    );
    // noIpLookup: never a third-party call the operator did not ask for, and
    // nobody here to announce it to.
    const checks = runChecks(facts, manifest, { noIpLookup: true });

    const files = await presentComposeFiles(fs, installDir, manifest);
    const composeFiles = files.present.length > 0 ? files.present : manifest.stack.composeFiles;
    const composeEnvironment = facts.envFileExists ? await readComposeEnv(fs, installDir) : { COMPOSE_PROFILES: "" };
    const profiles = composeEnvironment.COMPOSE_PROFILES!.split(",").map((p) => p.trim()).filter(Boolean);

    const [services, docker, logs, images, updater, backup, dockerDiskUsage] = await Promise.all([
      composePs(runner, installDir, composeFiles, profiles),
      dockerVersion(runner),
      collectLogs(runner, composeFiles, composeEnvironment, installDir, parsed.lines, redact, parsed.since),
      // The compose label if a container is up, else the manifest's constant.
      collectImages(runner, facts.composeProjectLabel ?? manifest.stack.name),
      collectUpdaterJournal(runner, manifest, parsed.lines),
      collectBackupState(
        runner,
        fs,
        manifest,
        installDir,
        facts.envValues.BACKUP_PASSPHRASE_FILE?.trim() || null,
        facts.backupPassphraseFileExists ?? null,
        now().getTime(),
      ),
      collectDockerDiskUsage(runner),
    ]);

    // How the operator connects. The connection file is local even when the
    // bundle describes a remote box, so it goes through RealFs.
    const connection = await readConnection(new RealFs(), env, caps).catch(() => null);
    const ssh = connection
      ? (() => {
          const parsed = parseHost(connection.host);
          const muxed = parsed ? muxHost(parsed, env, platform) : null;
          return {
            host: connection.host,
            identityConfigured: connection.identity !== undefined,
            multiplex: muxed?.controlPath !== undefined,
            platform,
          };
        })()
      : null;
    const network = networkProfile(args, env);
    const bundle = {
      // So the recipient sees what was withheld without trusting a claim.
      redaction:
        "env values are omitted (keys only) and every .env value is substituted out of the whole " +
        "document: logs, checks, health, services, images, the updater journal, the backup and " +
        "disk blocks and the network block alike, in its literal, " +
        "JSON-escaped and percent-encoded forms; token-shaped strings are redacted by pattern as " +
        "a second net",
      foxden: { version: VERSION, platform, arch: caps.arch },
      generatedAt: now().toISOString(),
      product: { id: manifest.id, name: manifest.name, installDir },
      box: {
        isRoot: facts.isRoot,
        hasAptGet: facts.hasAptGet,
        docker,
        nproc: facts.nproc,
        ramBytes: facts.ramBytes,
        diskAvailBytes: facts.diskAvailBytes,
        listeningPorts: facts.listeningPorts,
        composeProject: facts.composeProjectLabel,
      },
      checks,
      health: facts.healthResult,
      // The operator's side of the wire: values only, no credential.
      ...(ssh ? { ssh } : {}),
      network,
      services,
      // Inside `bundle`, so the single redaction pass below covers them.
      images,
      updater,
      backup,
      dockerDiskUsage,
      env: {
        path: `${installDir}/.env`,
        exists: facts.envFileExists,
        // Permission bits only: unmasked st_mode said "100600" on a real box
        // and "600" on a fake.
        mode: facts.envFileMode === null ? null : (facts.envFileMode & 0o7777).toString(8),
        // Names and set-ness only. See the file header, rule 1.
        keys: Object.entries(facts.envValues)
          .map(([key, value]) => ({ key, set: value.length > 0 }))
          .sort((a, b) => a.key.localeCompare(b.key)),
      },
      logs,
    };

    // The one place rule 2 is applied: nothing reaches disk or stdout without
    // passing here. Under `--out - --json` the bundle IS the document, so `v`/`ok`
    // are stamped here: `emitJson` cannot redact what it writes.
    const text = parsed.out === "-" && parsed.json
      ? `${redact(JSON.stringify({ v: SCHEMA_VERSION, ok: true, ...bundle }))}\n`
      : `${redact(JSON.stringify(bundle, null, 2))}\n`;

    if (parsed.out === "-") {
      defaultStreams().out(text);
      return 0;
    }

    const stamp = now().toISOString().replace(/[:.]/g, "-");
    const outPath = parsed.out ?? `./foxden-support-${manifest.id}-${stamp}.json`;
    // 0600: a complete description of somebody's production box, usually landing
    // in a shared directory.
    await localFs.writeFileAtomic(outPath, text, 0o600);

    const failures = checks.filter((c) => c.status === "fail").length;
    if (parsed.json) emitJson({ ok: true, path: outPath, checks: checks.length, failures });
    else {
      note(`Support bundle written to ${outPath}`, undefined, caps);
      note(
        failures > 0
          ? `  ${failures} check(s) failing; send this file to Codefox, or read it yourself: the checks are near the top.`
          : "  No failing checks. Send this file if you are still stuck.", undefined, caps,
      );
      if (parsed.lines > 0) {
        note(
          "  It carries the last log lines of every container verbatim. Read it before " +
            "forwarding: those lines may contain customer data. `--lines 0` leaves them out.", undefined, caps,
        );
      }
    }
    return 0;
  });
}

export { NOT_READY_EXIT_CODE };
