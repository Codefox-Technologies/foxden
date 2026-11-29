/**
 * `foxden backup`: run, schedule-report, or verify the nightly backup
 * (plan T13).
 * Flags: see USAGE below (no flag on a terminal: pick one; in a pipe = --schedule).
 * Owns no backup logic: `products/arctic/deploy/backup.sh` and
 * `deploy/restore-verify.sh` are the fleet's one backup design; `foxden init`
 * stages both and installs the 01:35 root cron (T9 gap fix).
 * **Documented CommandRunner exception**: `--now`/`--verify` must INHERIT stdio
 * so the script's progress reaches the operator live (a backup silent for four
 * minutes reads as a hang), which a piped runner cannot do. Argv is still an
 * array, never a shell string; see commands/logs.ts for the same exception.
 */
import { productOrRefuse } from "../product.ts";
import { refuseOnLaptop } from "./laptop.ts";
import type { FsPort } from "../ports/fs.ts";
import { QUICK_TIMEOUT_MS, RunnerError, type CommandRunner } from "../ports/runner.ts";
import { withRunnerGuard } from "./runner-failure.ts";
import { readDiskAvailBytes } from "../adapters/box-resources.ts";
import { askIf, productFlag, resolveProduct, resolveProducts, rootedAt } from "./resolve-product.ts";
import type { Manifest } from "../manifest/schema.ts";
import { processCapabilities, type Capabilities, type Env } from "../term/capabilities.ts";
import { emitJson, note, refuseThrough, type EmitJson } from "../term/json.ts";
import { emitHelp, flagFailure } from "../term/usage.ts";
import { stripEscapes } from "../term/untrusted.ts";
import { progressBar } from "../term/bar.ts";
import { motion } from "../term/motion.ts";
import { playSettle } from "../term/settle.ts";
import { formatBytes as houseFormatBytes } from "../term/format.ts";
import { paint, symbol } from "../term/render.ts";
import { cancelled, clackAsk } from "../term/ask.ts";
import { busyMessage, envValuesAt, updateInFlight } from "./update-busy.ts";
import type { OperateDeps } from "./deps.ts";
import { OFFSITE_COPY_FILE, parseCopyState, readDestination, type OffsiteCopy } from "../offsite.ts";

const USAGE = [
  "foxden backup: usage: foxden backup [--schedule | --now | --verify] [--product <id>] [--json] [--install-dir <dir>]",
  "  foxden backup             on a terminal: pick; in a pipe: the schedule",
  "  foxden backup --now       run one now, streaming the script's output",
  "  foxden backup --verify    prove the newest artifact restores",
  "  foxden backup offsite     where a copy of every backup goes; `backup offsite set` sets it (its own --help)",
].join("\n");

/** Flags whose next word is their value, so it is never read as the verb. */
const VALUED_BEFORE_VERB = new Set(["--host", "--identity", "--product", "--install-dir", "--box"]);

/** Where `offsite` stands as the first bare word of `args`, or -1: `backup offsite …` is that verb's own command. */
export function offsiteVerbAt(args: readonly string[]): number {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (VALUED_BEFORE_VERB.has(arg)) i++;
    else if (!arg.startsWith("-")) return arg === "offsite" ? i : -1;
  }
  return -1;
}

const RESTORE_VERIFY_SCRIPT = "deploy/restore-verify.sh";
const BACKUPS_DIR = "backups";

/** Backup artifact prefix: the manifest's own, else `<id>-`, backup.sh names
 * artifacts after the product, not the compose project. */
function artifactPrefix(manifest: Manifest): string {
  return manifest.backup.artifactPrefix ?? `${manifest.id}-`;
}

/** One schedule found somewhere cron (or systemd) can hold one. */
export interface CronSchedule {
  /** Where it was found: `crontab -l`, or an absolute file path. */
  source: string;
  line: string;
}

/** Everywhere a schedule can hide on Debian/Ubuntu; one `grep -R` covers all. */
const CRON_SEARCH_PATHS = [
  "/etc/crontab",
  "/etc/cron.d",
  "/etc/cron.daily",
  "/etc/cron.hourly",
  "/etc/cron.weekly",
  "/etc/cron.monthly",
  "/etc/systemd/system",
];

/** Every schedule on this box that runs `needle`, from TWO round trips. Reading
 * only the root crontab called a `/etc/cron.d` schedule "not scheduled", so
 * foxden advised installing a second one: the runbook's CRM backup that runs
 * twice a night and corrupts itself (audit 13 F3). Both calls swallow their own
 * failures, so a box with no `crontab` binary still gets the grep's rows. */
export async function gatherCronSchedules(
  runner: CommandRunner,
  needle: string,
  opts: { timeoutMs?: number } = {},
): Promise<CronSchedule[]> {
  const run = { timeoutMs: opts.timeoutMs ?? QUICK_TIMEOUT_MS };
  const found: CronSchedule[] = [];

  // Both probes go out together: they read different places and the dedupe
  // below does not care which answered first. Serially this was two round-trips
  // per status redraw, at a 2 s watch interval.
  const [crontab, grep] = await Promise.all([
    runner.run(["crontab", "-l"], run).catch(() => null),
    // -s: silent about missing paths. -F: the needle is a path, not a pattern.
    // `--with-filename` is spelled long because security-check.sh check 4 greps
    // every argv for `-H` (a header in argv is a secret in the process list).
    runner
      .run(["grep", "-R", "-s", "--with-filename", "-F", "-e", needle, ...CRON_SEARCH_PATHS], run)
      .catch(() => null),
  ]);

  if (crontab && crontab.code === 0) {
    for (const raw of crontab.stdout.split("\n")) {
      const line = raw.trim();
      if (line === "" || line.startsWith("#") || !line.includes(needle)) continue;
      found.push({ source: "crontab -l", line });
    }
  }

  if (grep) {
    for (const raw of grep.stdout.split("\n")) {
      const at = raw.indexOf(":");
      if (at <= 0) continue;
      const source = raw.slice(0, at);
      const line = raw.slice(at + 1).trim();
      if (line === "" || line.startsWith("#")) continue;
      if (!source.startsWith("/")) continue; // not a path: not a grep hit
      if (found.some((f) => f.source === source && f.line === line)) continue;
      found.push({ source, line });
    }
  }
  return found;
}

/** `stdoutToStderr` is the `--json` shape: the child's progress must not land in
 * a stdout the caller is parsing (audit 03 §6). */
export type SpawnInherit = (argv: string[], opts?: { stdoutToStderr?: boolean; env?: Record<string, string> }) => Promise<number>;

export interface BackupDeps extends OperateDeps {
  /** Streams a child's stdio to this terminal: the `--now`/`--verify` path. */
  spawnInherit?: SpawnInherit;
  /** Clock seam so the `--now` receipt's elapsed time is deterministic. */
  now?: () => number;
  write?: (s: string) => void;
  /** Where the `--json` document goes; `checkup` passes a collector so the
   * drill's document rides inside its own, and a runner failure is thrown to
   * the caller's guard rather than written past the seam. */
  emit?: EmitJson;
  /** No prose on stderr: `checkup` draws its own rung from the document. */
  quiet?: boolean;
}

type Mode = "schedule" | "now" | "verify";

interface ParsedArgs {
  mode: Mode;
  /** A mode flag was given: the operator chose, so a terminal does not ask. */
  explicit: boolean;
  json: boolean;
  installDir?: string;
  help: boolean;
}

function parseArgs(args: readonly string[]): ParsedArgs {
  const parsed: ParsedArgs = { mode: "schedule", explicit: false, json: false, help: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--help" || arg === "-h") parsed.help = true;
    else if (arg === "--now") (parsed.mode = "now"), (parsed.explicit = true);
    else if (arg === "--verify") (parsed.mode = "verify"), (parsed.explicit = true);
    else if (arg === "--schedule") (parsed.mode = "schedule"), (parsed.explicit = true);
    else if (arg === "--json") parsed.json = true;
    else if (arg === "--install-dir") parsed.installDir = args[++i];
    else if (arg === "--product") i++; // consumed by resolveProduct
  }
  return parsed;
}

/** Same argv-array-only contract as LocalRunner: nothing reaches a shell. Stdio
 * is inherited so the script's progress reaches the operator live. The child
 * sees the run's environment plus the caller's: never the process's.
 * `restore` spawns its two scripts through this same factory: one reviewed
 * spawn site for both (scripts/security-check.sh check 6). */
export function realSpawnInherit(runEnv: Env): SpawnInherit {
  return async (argv, opts) => {
    let proc;
    try {
      // fd 2, not "inherit": under --json stdout belongs to the document.
      proc = Bun.spawn(argv, {
        env: { ...runEnv, ...opts?.env },
        stdin: "inherit",
        stdout: opts?.stdoutToStderr ? 2 : "inherit",
        stderr: "inherit",
      });
    } catch (cause) {
      // Same failure the port raises, so the command's guard can explain it.
      throw new RunnerError(`failed to spawn: ${argv.join(" ")}`, argv, "spawn", cause);
    }
    return proc.exited;
  };
}

export interface Artifact {
  name: string;
  path: string;
  mtimeMs: number;
  /** Size in bytes, from the same listing. null only on the busybox fallback. */
  bytes: number | null;
}

/** Backup artifact prefix. Exported for `doctor/facts.ts`, which imports this
 * module: so this one must never import facts.ts. */
export function artifactPrefixOf(manifest: Manifest): string {
  return artifactPrefix(manifest);
}

/** Every `<prefix>*` artifact in `<installDir>/backups` from ONE runner call:
 * `ls -l --time-style=+%s` replaces `ls -1` + a per-file stat, which over SSH
 * was 200 round trips for 200 artifacts (audit 13 F11). Never bets on `ls`'s
 * ordering: "newest" compares parsed epochs. `--time-style` is GNU coreutils,
 * so a busybox `ls` falls back to `ls -1` + stat rather than reporting none. */
async function listArtifacts(
  runner: CommandRunner,
  fs: FsPort,
  installDir: string,
  prefix: string,
): Promise<Artifact[]> {
  const dir = `${installDir}/${BACKUPS_DIR}`;
  if (!(await fs.exists(dir))) return [];
  return (await listBackupArtifacts(runner, fs, dir, prefix)) ?? [];
}

/** The listing above, for a `dir` the caller knows exists: null when neither
 * `ls` answered (could not list), `[]` when it answered with no artifact.
 * Exported so `doctor/facts.ts` and `support-bundle.ts` get the same busybox
 * fallback: on an Alpine box `backup` named the newest artifact while doctor
 * reported the row absent and a bundle said `no recall-* artifact` (OPEN §3.3). */
export async function listBackupArtifacts(
  runner: CommandRunner,
  fs: FsPort,
  dir: string,
  prefix: string,
  opts: { timeoutMs?: number; companions?: boolean } = {},
): Promise<Artifact[] | null> {
  const timeoutMs = opts.timeoutMs ?? QUICK_TIMEOUT_MS;
  // `companions`: every file of the product, the archive written beside a dump included (`newestBackupSet`).
  const keep = opts.companions === true ? (name: string) => name.startsWith(prefix) : (name: string) => isArtifactName(name, prefix);
  const long = await runner.run(["ls", "-l", "--time-style=+%s", dir], { timeoutMs }).catch(() => null);
  if (long && long.code === 0) {
    const parsed = parseListing(long.stdout, dir, keep);
    if (parsed !== null) return parsed;
  }
  return listArtifactsByStat(runner, fs, dir, keep, timeoutMs);
}

/** A backup artifact of this product: the database dump. Pampas and Fennec also write a
 * `<prefix>uploads-<stamp>.tar.gpg` beside it in the same run; it starts with the same prefix and
 * lands last, so it was read as "the newest backup": the one `backup --now` named and sized,
 * and the one the shrink canary watched instead of the dump. It is the dump's companion, not a
 * backup of its own. */
function isArtifactName(name: string, prefix: string): boolean {
  return name.startsWith(prefix) && !name.startsWith(`${prefix}uploads-`);
}

/** `-rw------- 1 root root 432644096 1756731900 recall-2026-09-01.db.gpg`.
 * null (not []) when no line had that shape, so the caller falls back rather
 * than reporting an empty backups directory. Exported because this parse
 * existed three times (here, `doctor/facts.ts`, `support-bundle.ts`) and a
 * drifting parse reports a different newest backup in each. */
export function parseArtifactListing(stdout: string, dir: string, prefix: string): Artifact[] | null {
  return parseListing(stdout, dir, (name) => isArtifactName(name, prefix));
}

function parseListing(stdout: string, dir: string, keep: (name: string) => boolean): Artifact[] | null {
  const out: Artifact[] = [];
  let sawRow = false;
  for (const raw of stdout.split("\n")) {
    const line = raw.trimEnd();
    if (line === "" || line.startsWith("total ")) continue;
    const fields = line.split(/\s+/);
    if (fields.length < 7) continue;
    const bytes = Number(fields[4]);
    const epoch = Number(fields[5]);
    if (!Number.isFinite(bytes) || !Number.isFinite(epoch)) continue;
    sawRow = true;
    if (line.startsWith("d")) continue; // a directory is not an artifact
    const name = fields.slice(6).join(" ");
    if (!keep(name)) continue;
    out.push({ name, path: `${dir}/${name}`, mtimeMs: epoch * 1000, bytes });
  }
  return sawRow ? out : null;
}

/** The pre-GNU path: a plain listing plus one stat per matching file. */
async function listArtifactsByStat(
  runner: CommandRunner,
  fs: FsPort,
  dir: string,
  keep: (name: string) => boolean,
  timeoutMs: number,
): Promise<Artifact[] | null> {
  const listing = await runner.run(["ls", "-1", dir], { timeoutMs }).catch(() => null);
  if (!listing || listing.code !== 0) return null;
  const out: Artifact[] = [];
  for (const line of listing.stdout.split("\n")) {
    const name = line.trim();
    if (!keep(name)) continue;
    const target = `${dir}/${name}`;
    const stat = await fs.stat(target).catch(() => null);
    if (!stat) continue;
    out.push({ name, path: target, mtimeMs: stat.mtimeMs, bytes: null });
  }
  return out;
}

/** Newest of a parsed listing, by mtime; first wins on a tie. Shared, like the parse. */
export function newestOf(artifacts: readonly Artifact[]): Artifact | null {
  let newest: Artifact | null = null;
  for (const a of artifacts) if (!newest || a.mtimeMs > newest.mtimeMs) newest = a;
  return newest;
}

/** One backup: every file a single run of the backup script wrote. */
export interface BackupSet {
  /** The run's stamp (`20261113-013500`), the one in each of its file names; null for a file that carries none. */
  stamp: string | null;
  /** The database dump of the set, or its first file where no name says dump. */
  name: string;
  path: string;
  /** When the run finished writing: its newest file's time. */
  mtimeMs: number;
  /** Every file of the set together; null when a size could not be read. */
  bytes: number | null;
  files: number;
}

/** The stamp every backup script puts in the files of one run (`date +%Y%m%d-%H%M%S`). */
const RUN_STAMP = /\d{8}-\d{6}/;

/**
 * The newest backup among a product's files. A backup is the set of files sharing one run's stamp: Corsac, Fennec
 * and Pampas write a dump and, beside it, an archive of the files its rows point at. Taking the newest FILE named
 * the archive (it lands last) and its size, so a 23 KB backup read as 173 B. A file with no stamp is a set of one.
 */
export function newestBackupSet(files: readonly Artifact[], prefix: string): BackupSet | null {
  const sets = new Map<string, Artifact[]>();
  for (const file of files) {
    const key = RUN_STAMP.exec(file.name)?.[0] ?? file.name;
    sets.set(key, [...(sets.get(key) ?? []), file]);
  }
  let newest: BackupSet | null = null;
  for (const [key, members] of sets) {
    const primary = members.find((m) => /\.(dump|db|sql)(\.|$)/.test(m.name)) ?? members.find((m) => isArtifactName(m.name, prefix)) ?? members[0]!;
    const set: BackupSet = {
      stamp: RUN_STAMP.test(key) ? key : null,
      name: primary.name,
      path: primary.path,
      mtimeMs: Math.max(...members.map((m) => m.mtimeMs)),
      bytes: members.some((m) => m.bytes === null) ? null : members.reduce((sum, m) => sum + (m.bytes ?? 0), 0),
      files: members.length,
    };
    if (newest === null || set.mtimeMs > newest.mtimeMs) newest = set;
  }
  return newest;
}

/** The newest backup in `<installDir>/backups`, as a set. */
async function newestSetIn(runner: CommandRunner, fs: FsPort, installDir: string, prefix: string): Promise<BackupSet | null> {
  const dir = `${installDir}/${BACKUPS_DIR}`;
  if (!(await fs.exists(dir))) return null;
  return newestBackupSet((await listBackupArtifacts(runner, fs, dir, prefix, { companions: true })) ?? [], prefix);
}

/** What the backup script last said of its off-site copy (`<installDir>/backups/.offsite-copy`), or null. */
async function offsiteCopyIn(fs: FsPort, installDir: string): Promise<OffsiteCopy | null> {
  const path = `${installDir}/${BACKUPS_DIR}/${OFFSITE_COPY_FILE}`;
  if (!(await fs.exists(path))) return null;
  return parseCopyState(await fs.readFile(path).catch(() => null));
}

/** The newest `<prefix>*` file in `<installDir>/backups`, by mtime. */
async function newestArtifact(
  runner: CommandRunner,
  fs: FsPort,
  installDir: string,
  prefix: string,
): Promise<Artifact | null> {
  return newestOf(await listArtifacts(runner, fs, installDir, prefix));
}

function spanOf(deltaMs: number): string {
  const hours = deltaMs / 3_600_000;
  if (hours < 1) return `${Math.max(0, Math.round(hours * 60))}m`;
  if (hours < 48) return `${hours.toFixed(1)}h`;
  return `${(hours / 24).toFixed(1)}d`;
}

function ageOf(mtimeMs: number, now: number): string {
  return `${spanOf(now - mtimeMs)} ago`;
}

function elapsedOf(deltaMs: number): string {
  const seconds = Math.max(0, Math.round(deltaMs / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}m`;
}

/** Human-readable bytes: the house `formatBytes`, `"exact"` style. */
export function formatBytes(bytes: number): string {
  return houseFormatBytes(bytes, "exact");
}

/** Size via `ls -l` field 5 (busybox fallback only); null rather than a guess. */
async function sizeOf(runner: CommandRunner, path: string): Promise<string | null> {
  const res = await runner.run(["ls", "-l", path], { timeoutMs: QUICK_TIMEOUT_MS }).catch(() => null);
  if (!res || res.code !== 0) return null;
  const bytes = Number(res.stdout.trim().split(/\s+/)[4]);
  return Number.isFinite(bytes) ? formatBytes(bytes) : null;
}

/** Free bytes on `dir`'s filesystem, or null when `df` is unreadable: the probe
 * this command never made before writing gigabytes (audit 13 F4). */
async function availBytes(runner: CommandRunner, dir: string): Promise<number | null> {
  // Blank is "df said nothing", not "zero free" (box-resources.ts): Number("")
  // is 0, which refused every backup on a box whose df is missing.
  return readDiskAvailBytes(runner, dir, { timeoutMs: QUICK_TIMEOUT_MS });
}

/** Free space this backup needs. `2 x` the newest artifact is the audit's floor
 * (a fresh artifact beside the old ones plus a same-size working copy). With no
 * previous artifact the manifest's `diskGb` is NOT the fallback: it is a
 * whole-disk tier requirement and would refuse the first backup on every box; a
 * flat 1 GiB is the honest floor. */
const FIRST_BACKUP_FLOOR_BYTES = 1024 ** 3;

function requiredBytes(previous: Artifact | null): { need: number; why: string } {
  if (previous?.bytes != null && previous.bytes > 0) {
    return { need: previous.bytes * 2, why: `2 x ${formatBytes(previous.bytes)} (${previous.name})` };
  }
  return { need: FIRST_BACKUP_FLOOR_BYTES, why: "no previous artifact to size against" };
}

/** The size-regression line, or null. `< 50%` of the previous artifact is the
 * audit's threshold; both sizes must be known. */
const SHRINK_RATIO = 0.5;

export function shrinkWarning(after: Artifact, before: Artifact | null): string | null {
  if (before === null || after.bytes === null || before.bytes === null) return null;
  if (before.bytes <= 0 || after.bytes >= before.bytes * SHRINK_RATIO) return null;
  const pct = Math.round((after.bytes / before.bytes) * 100);
  return (
    `${formatBytes(after.bytes)} is ${pct}% of the previous artifact (${formatBytes(before.bytes)}): ` +
    "a backup that shrank this much is unproven; run `foxden backup --verify` before trusting it"
  );
}

/** The receipt after `--now`'s child exits. Nothing prints before or during the
 * run: backup.sh streams its own progress on inherited stdio, and anything
 * painted alongside would sit between the operator and it (PRD 9.8 rule 3).
 * Best-effort: a failed listing degrades, the exit code is the child's. */
async function printReceipt(
  caps: Capabilities,
  runner: CommandRunner,
  fs: FsPort,
  installDir: string,
  prefix: string,
  before: Artifact | null,
  childCode: number,
  elapsedMs: number,
  offsiteRemote: string,
  scriptName: string,
  verbose: boolean,
): Promise<void> {
  const after = await newestArtifact(runner, fs, installDir, prefix);
  const isNew = after !== null && (before === null || after.path !== before.path || after.mtimeMs !== before.mtimeMs);

  if (!isNew) {
    console.log(
      `${paint(caps, symbol(caps, "fail"), "error")} no new artifact in ${installDir}/${BACKUPS_DIR}; nothing was written`,
    );
    return;
  }
  const artifact = after as Artifact;

  // A file appeared anyway: where a half-written artifact is most likely.
  if (childCode !== 0) {
    console.log(
      `${paint(caps, symbol(caps, "warn"), "warn")} ${scriptName} exited ${childCode} but wrote ${artifact.name}; treat it as unproven`,
    );
    return;
  }

  const size = artifact.bytes !== null ? formatBytes(artifact.bytes) : await sizeOf(runner, artifact.path);
  console.log(
    `${paint(caps, symbol(caps, "ok"), "ok")} Backed up ${artifact.name}${size ? `, ${size}` : ""}, in ${elapsedOf(elapsedMs)}`,
  );
  // Where it is and what came before are reference detail, behind --verbose.
  if (verbose) {
    console.log(paint(caps, `  ${artifact.path}`, "dim"));
    console.log(
      paint(
        caps,
        before
          ? `  previous: ${before.name}, ${spanOf(artifact.mtimeMs - before.mtimeMs)} before this one`
          : `  first artifact in ${installDir}/${BACKUPS_DIR}`,
        "dim",
      ),
    );
  }
  // Corruption canary: a child exiting 0 with a near-empty artifact rendered as
  // a clean tick (audit 13 F4). A halving is not proof, so it warns.
  const shrink = shrinkWarning(artifact, before);
  if (shrink) console.log(`  ${paint(caps, symbol(caps, "warn"), "warn")} ${shrink}`);
  if (!offsiteRemote) {
    console.log(`  ${paint(caps, symbol(caps, "warn"), "warn")} kept on this server only (no off-site copy)`);
  }
  console.log(paint(caps, "  → foxden backup --verify   prove it restores", "dim"));
}

/** Why `--now` did not end in a backup that can be trusted, as one sentence with no path, code or command in it. */
function nowFailure(isNew: boolean, copy: OffsiteCopy | null, bucket: string | null): string {
  if (!isNew) return "No backup was made: the backup stopped before it wrote one.";
  if (copy !== null && !copy.ok) return `The backup was made, but the copy to ${bucket ?? "the off-site storage"} failed: ${copy.reason}.`;
  return "The backup was written but did not finish, so it is unproven.";
}

export async function run(args: string[], deps: BackupDeps = {}): Promise<number> {
  const verbAt = offsiteVerbAt(args);
  if (verbAt !== -1) return (await import("./offsite.ts")).run([...args.slice(0, verbAt), ...args.slice(verbAt + 1)], deps);
  // See `BackupDeps.emit`: the guard's refusal would be a second document.
  if (deps.emit !== undefined) return runBackup(args, deps);
  return withRunnerGuard("foxden backup", args, deps.caps ?? processCapabilities(args), () => runBackup(args, deps));
}

async function runBackup(args: string[], deps: BackupDeps): Promise<number> {
  const runEnv = deps.env ?? {};
  const spawnInherit = deps.spawnInherit ?? realSpawnInherit(runEnv);
  const clock = deps.now ?? Date.now;
  const resolvedCaps = deps.caps ?? processCapabilities(args);
  const caps = deps.platform === undefined ? resolvedCaps : { ...resolvedCaps, platform: deps.platform };
  const product = productOrRefuse(args, caps, runEnv);
  if (!product) return 2;
  const parsed = parseArgs(product.rest);
  // The one predicate (term/motion.ts): `caps` alone cannot see `--no-anim`.
  const allowMotion = motion(caps, args, runEnv);
  const termDeps = deps.write ? { write: deps.write } : {};
  if (parsed.help) {
    return emitHelp(args, "backup", USAGE, resolvedCaps);
  }
  // Before the platform refusal: `backup --frob` on a Mac answered "this is a
  // Mac" without mentioning the flag (audit 13 F10 edge 3).
  const badFlag = flagFailure("foxden backup", args, resolvedCaps, {
    boolean: ["--schedule", "--now", "--verify", "--verbose"],
    valued: ["--install-dir"],
    positionals: 0,
  });
  if (badFlag !== null) return badFlag;
  const refused = refuseOnLaptop({
    command: "foxden backup",
    verb: "backs up",
    target: product.target,
    injectedRunner: deps.runner !== undefined,
    json: parsed.json,
    caps,
    env: runEnv,
  });
  if (refused !== null) return refused;
  const runner = deps.runner ?? product.target.runner;
  const fs = deps.fs ?? product.target.fs;
  const interactive = deps.interactive ?? caps.interactive;
  const emit = deps.emit ?? emitJson;
  const refuse = refuseThrough(deps.emit, parsed.json, caps, deps.quiet ?? false);
  if (!parsed.explicit && interactive && !parsed.json) {
    const picked = await (deps.ask ?? clackAsk).select<Mode>({
      message: "Backups: what would you like to do?",
      options: [
        // Read-only, and it says whether the other two are needed.
        { value: "schedule", label: "show the schedule", hint: "cron slot, newest artifact, off-site target", recommended: true },
        { value: "now", label: "run one now", hint: "the script's own output, live" },
        { value: "verify", label: "verify the newest artifact restores", hint: "the restore drill" },
      ],
    });
    if (cancelled(picked)) return 130;
    parsed.mode = picked;
  }

  // The schedule of a server with several products and none named: each product's in turn, not a refusal (
  //  launch test). `--now` and `--verify` still name one product.
  if (parsed.mode === "schedule" && parsed.installDir === undefined && productFlag(args) === undefined && !runEnv.FOXDEN_PRODUCT) {
    const every = await resolveProducts(args, fs, runEnv);
    if (every.ok && !every.defaulted && every.manifests.length > 1) {
      const docs: unknown[] = [];
      let worst = 0;
      for (const [i, m] of every.manifests.entries()) {
        if (!parsed.json) console.log(`${i > 0 ? "\n" : ""}${paint(caps, m.name, "heading")}`);
        const one = await runBackup([...args, "--schedule", "--product", m.id], { ...deps, ...(parsed.json ? { emit: (doc) => void docs.push(doc) } : {}) });
        worst = Math.max(worst, one);
      }
      if (parsed.json) emit({ ok: worst === 0, products: docs });
      return worst;
    }
  }
  const resolved = await resolveProduct(args, fs, runEnv, askIf(interactive, deps.ask));
  if (!resolved.ok) {
    if (resolved.cancelled) return 130;
    return refuse(resolved.error);
  }
  const manifest = rootedAt(resolved.manifest, parsed.installDir);
  const installDir = parsed.installDir ?? manifest.installDir;
  const backupScript = `${installDir}/${manifest.backup.script}`;
  const verifyScript = `${installDir}/${RESTORE_VERIFY_SCRIPT}`;
  // Both scripts default COMPOSE_DIR to their own directory, so a bare spawn
  // backed up the wrong place under `--install-dir` (audit D F1/F7). Over
  // `--host` the argv carries it; locally the spawn does.
  const scriptEnv = { COMPOSE_DIR: installDir };
  const spawnEnv = product.target.host === null ? scriptEnv : {};

  // Refusal 1: nothing to run. Name the command that installs it.
  if (!(await fs.exists(backupScript))) {
    return refuse(
      `foxden backup: ${backupScript} is not installed.\n` +
        "  → run `foxden init` (it stages deploy/backup.sh + deploy/restore-verify.sh and installs the " +
        `${manifest.backup.cron} cron), or \`foxden init --resume\` if an earlier run stopped part-way.`,
      { extra: { installed: false, script: backupScript }, code: 3 },
    );
  }

  const env = Object.fromEntries(await envValuesAt(fs, installDir));
  const passphraseFile = env.BACKUP_PASSPHRASE_FILE ?? "";

  // Mid-update the database may be half-migrated, or being put back from the
  // updater's own snapshot: an artifact taken then restores neither version.
  if (parsed.mode === "now") {
    const busy = await updateInFlight(runner, fs, manifest, installDir);
    if (busy) {
      return refuse(busyMessage("foxden backup", manifest, busy, "archive a database mid-migration"), {
        extra: { reason: "update in progress", journal: busy },
        code: 1,
      });
    }
  }

  // Refusal 2: never take an unencrypted backup silently. Only the two modes
  // that touch data check it: `--schedule` still reports.
  if (parsed.mode !== "schedule") {
    if (passphraseFile === "") {
      return refuse(
        `foxden backup: BACKUP_PASSPHRASE_FILE is not set in ${installDir}/.env; refusing to run an unencrypted backup.\n` +
          "  → set BACKUP_PASSPHRASE_FILE to a root-only 0600 file holding the passphrase (`foxden init` generates one), then re-run.",
        { extra: { reason: "BACKUP_PASSPHRASE_FILE unset" }, code: 3 },
      );
    }
    if (!(await fs.exists(passphraseFile))) {
      return refuse(
        `foxden backup: BACKUP_PASSPHRASE_FILE=${passphraseFile} (from ${installDir}/.env) does not exist.\n` +
          `  → restore that file from your escrow (every existing backup is encrypted with it), or point BACKUP_PASSPHRASE_FILE at the copy you still have. A new passphrase will NOT open the old artifacts.`,
        { extra: { reason: "BACKUP_PASSPHRASE_FILE missing", passphraseFile }, code: 3 },
      );
    }
  }

  // Refusal 3: no room for what is about to be written, a backup that fills
  // root takes down the database it protects (audit 13 F4). One-directional: an
  // unreadable `df` proceeds, a readable one that says no refuses.
  const prefix = artifactPrefix(manifest);
  const scriptName = manifest.backup.script.split("/").pop() ?? manifest.backup.script;
  // The M3 bar frames only what foxden does BEFORE the script gets the terminal,
  // and is erased before the child spawns: nothing of ours may redraw beside
  // bytes we do not filter. An M5 settle closes the region on return.
  const framing =
    parsed.mode !== "schedule" && allowMotion
      ? progressBar(caps, `foxden backup: preparing ${scriptName}`, { allowMotion }, termDeps)
      : null;
  const settle = async (name: string, code: number, elapsedMs: number): Promise<void> => {
    if (!allowMotion) return;
    await playSettle(caps, code === 0 ? "ok" : "fail", `${name} ${code === 0 ? "finished" : `exited ${code}`} in ${elapsedOf(elapsedMs)}`, {
      ...termDeps,
      allowMotion,
    });
  };
  const before = parsed.mode === "schedule" ? null : newestOf(await listArtifacts(runner, fs, installDir, prefix));
  if (parsed.mode !== "schedule") {
    const avail = await availBytes(runner, installDir);
    const { need, why } = requiredBytes(before);
    if (avail !== null && avail < need) {
      framing?.stop();
      return refuse(
        `foxden backup: ${formatBytes(avail)} free on ${installDir}; this run needs about ${formatBytes(need)} (${why}).\n` +
          "  → free space first (`foxden doctor` shows the headroom; old artifacts live in " +
          `${installDir}/${BACKUPS_DIR}). A backup that fills the disk takes the database it is protecting down with it.`,
        { extra: { reason: "insufficient disk", availBytes: avail, requiredBytes: need }, code: 3 },
      );
    }
  }

  if (parsed.mode === "now") {
    // Under --quiet the post-run listing is skipped; --json still makes it. The
    // PRE-run listing is not optional: the disk preflight sizes from it.
    const receipt = !parsed.json && !caps.quiet;
    const argv = await product.target.inheritArgv([backupScript], scriptEnv);
    framing?.stop();
    if (!deps.quiet) note(`foxden backup: running ${backupScript}`, undefined, resolvedCaps);
    const startedAt = clock();
    const code = await spawnInherit(argv, { stdoutToStderr: parsed.json, env: spawnEnv });
    const elapsedMs = clock() - startedAt;
    await settle(scriptName, code, elapsedMs);
    if (receipt) {
      await printReceipt(
        caps,
        runner,
        fs,
        installDir,
        prefix,
        before,
        code,
        elapsedMs,
        env.BACKUP_RCLONE_REMOTE ?? "",
        scriptName,
        args.includes("--verbose"),
      );
    }
    if (parsed.json) {
      // The script streamed to stderr, so this is stdout's only content (audit 03 §6).
      const after = await newestArtifact(runner, fs, installDir, prefix);
      const isNew = after !== null && (before === null || after.path !== before.path || after.mtimeMs !== before.mtimeMs);
      // What the script said of its off-site copy, when it is this run's: the stamp it wrote is in the new file's name.
      const said = env.BACKUP_RCLONE_REMOTE ? await offsiteCopyIn(fs, installDir) : null;
      const copy = said !== null && isNew && after!.name.includes(said.stamp) ? said : null;
      const ok = code === 0 && isNew;
      emit({
        ok,
        mode: "now",
        code,
        seconds: Math.round(elapsedMs / 1000),
        artifact: isNew ? { name: after!.name, path: after!.path, mtimeMs: after!.mtimeMs } : null,
        offsiteRemote: env.BACKUP_RCLONE_REMOTE || null,
        // Whether this backup reached the off-site destination; null when there is none or the script did not say.
        copied: copy === null ? null : copy.ok,
        // A failed run says why in a sentence a person can be shown: the script's own output went to the log.
        ...(ok ? {} : { error: nowFailure(isNew, copy, readDestination(env.BACKUP_RCLONE_REMOTE).bucket) }),
      });
    }
    return code;
  }

  if (parsed.mode === "verify") {
    if (!(await fs.exists(verifyScript))) {
      framing?.stop();
      return refuse(
        `foxden backup: ${verifyScript} is not installed.\n` +
          "  → run `foxden init --resume` (it stages restore-verify.sh alongside backup.sh).",
        { extra: { installed: false, script: verifyScript }, code: 3 },
      );
    }
    const argv = await product.target.inheritArgv([verifyScript], scriptEnv);
    framing?.stop();
    if (!deps.quiet) note(`foxden backup: running ${verifyScript}`, undefined, resolvedCaps);
    const startedAt = clock();
    const code = await spawnInherit(argv, { stdoutToStderr: parsed.json, env: spawnEnv });
    await settle(RESTORE_VERIFY_SCRIPT.split("/").pop()!, code, clock() - startedAt);
    if (parsed.json) emit({ ok: code === 0, mode: "verify", code, script: verifyScript });
    return code;
  }

  // --- schedule (the default) ---------------------------------------------
  // Every place a schedule can live: see gatherCronSchedules' header.
  // A line that runs the script with a mode of its own (Cape's `--recordings`) is another job, not a second nightly.
  const found = await gatherCronSchedules(runner, backupScript);
  const ownMode = (sc: CronSchedule) => sc.line.slice(sc.line.indexOf(backupScript) + backupScript.length).trimStart().startsWith("--");
  const schedules = found.filter((sc) => !ownMode(sc));
  const cronLine = schedules[0]?.line ?? null;
  const left = manifest.backup.leavesOut;
  const leftOut = left && !(left.needs.every((key) => env[key]) && (left.runs === undefined || found.some((sc) => ownMode(sc) && sc.line.includes(`${backupScript} ${left.runs}`))))
    ? left : null;
  // The newest backup is a set: the dump and the archive written beside it in one run (`newestBackupSet`).
  const latest = await newestSetIn(runner, fs, installDir, prefix);
  const copy = await offsiteCopyIn(fs, installDir);
  const now = Date.now();

  if (parsed.json) {
    emit({
      // Two schedules is the double-run corruption the runbook documents on CRM.
      ok: schedules.length === 1,
      installDir,
      script: backupScript,
      expectedCron: manifest.backup.cron,
      scheduled: cronLine !== null,
      cronLine,
      schedules: schedules.map((sc) => ({ source: sc.source, line: sc.line })),
      passphraseFile: passphraseFile || null,
      offsiteRemote: env.BACKUP_RCLONE_REMOTE || null,
      notBackedUp: leftOut ? { what: leftOut.what, fix: leftOut.fix } : null,
      // The newest backup: its dump's name, when the run finished, and every file of the run together (`files` of
      // them, `bytes` in all; null only where a busybox `ls` could not give a size). `stamp` is the run's.
      latest: latest ? { name: latest.name, path: latest.path, mtimeMs: latest.mtimeMs, bytes: latest.bytes, files: latest.files, stamp: latest.stamp } : null,
      // What the backup script last said of its off-site copy: which run, and whether it arrived. Null when it has
      // said nothing (no copy tried yet, or a script that keeps no record).
      offsiteCopy: copy,
    });
    return schedules.length === 1 ? 0 : 1;
  }

  if (schedules.length > 1) {
    console.log(
      paint(caps, `${symbol(caps, "fail")} scheduled ${schedules.length} times; this backup runs more than once a night`, "error"),
    );
    for (const sc of schedules) console.log(paint(caps, `    ${sc.source}: ${stripEscapes(sc.line)}`, "dim"));
    console.log(
      paint(caps, "  → delete all but one. Concurrent runs of the same backup script corrupt each other's artifact.", "dim"),
    );
  } else if (cronLine) {
    // A crontab line is the box's bytes: quoted verbatim, so filtered first.
    console.log(`${symbol(caps, "ok")} scheduled: ${stripEscapes(cronLine).trim()} (${schedules[0]!.source})`);
  } else {
    console.log(
      paint(caps, `${symbol(caps, "warn")} not scheduled: no crontab line runs ${manifest.backup.script}`, "warn"),
    );
    console.log(paint(caps, `  → run \`foxden init --resume\` to install the ${manifest.backup.cron} cron`, "dim"));
  }

  if (latest) {
    console.log(`${symbol(caps, "ok")} newest artifact: ${latest.name} (${ageOf(latest.mtimeMs, now)})`);
  } else {
    console.log(paint(caps, `${symbol(caps, "warn")} no artifact yet in ${installDir}/${BACKUPS_DIR}`, "warn"));
    console.log(paint(caps, "  → run `foxden backup --now` to take one, then `foxden backup --verify`", "dim"));
  }

  console.log(
    passphraseFile
      ? `${symbol(caps, "ok")} encrypted with BACKUP_PASSPHRASE_FILE=${passphraseFile}`
      : paint(caps, `${symbol(caps, "warn")} not encrypted`, "warn"),
  );
  console.log(
    env.BACKUP_RCLONE_REMOTE
      ? `${symbol(caps, "ok")} off-site copy: ${env.BACKUP_RCLONE_REMOTE}`
      : paint(caps, `${symbol(caps, "warn")} kept on this server only (no off-site copy)`, "warn"),
  );
  if (env.BACKUP_RCLONE_REMOTE && copy !== null && !copy.ok && latest !== null && copy.stamp === latest.stamp) {
    console.log(paint(caps, `${symbol(caps, "warn")} the newest backup is not there: its copy failed (${copy.reason})`, "warn"));
  }
  if (leftOut) {
    const said = leftOut.runs === undefined ? "are not copied off this server" : "are not backed up";
    console.log(paint(caps, `${symbol(caps, "warn")} ${leftOut.what} ${said}: they stay only on this box`, "warn"));
    console.log(paint(caps, `  → ${leftOut.fix}`, "dim"));
  }

  return schedules.length === 1 ? 0 : 1;
}
