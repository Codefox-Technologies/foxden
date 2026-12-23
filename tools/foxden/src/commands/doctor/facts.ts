/**
 * Every raw fact `foxden doctor`'s checks need, through the injected adapters
 * (never the world directly), concurrently and with short timeouts, so
 * `checks.ts` stays pure functions over `Facts`.
 * Every reader is defensive on its own: a missing binary, non-zero exit or
 * timeout resolves to the documented absent value (`null`/`[]`/`false`) so a
 * flaky probe degrades only its own check; `Promise.allSettled` is the second
 * line of defence, not the only one.
 * NOT gathered here: the third-party public-IP fallback
 * (`adapters/dns.ts#publicIpLookup`): conditional on the DNS result and must
 * be announced first, both the command layer's job.
 */
import { statfsSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import * as path from "node:path";
import { composeProjectOf, probeDockerVersion, psNames } from "../../adapters/docker.ts";
import { defaultDnsResolver, interfaceAddrs, type DnsResolver } from "../../adapters/dns.ts";
import { bodyHealthy, probeHealth } from "../../adapters/health.ts";
import {
  readDiskAvailBytes as probeDiskAvailBytes,
  readDiskUse,
  readNproc as probeNproc,
  readRamBytes as probeRamBytes,
} from "../../adapters/box-resources.ts";
import { gatherHostFacts, readEgressHttps, type HostFacts } from "../../adapters/host-facts.ts";
import { listWebhooks, type ResendResult } from "../../adapters/resend.ts";
import { effectiveValue, parseEnv, readEnvValues } from "../../env/parse.ts";
import { CONTROL_SOCKET_PATH, CONTROL_UNIT } from "../../control/contract.ts";
import { ADMIN_ID } from "../console.ts";
import { SUITE_ENV_PATH } from "../../suite-record.ts";
import type { Manifest } from "../../manifest/schema.ts";
import { publicOriginKey } from "../../manifest/keys.ts";
import type { FsPort } from "../../ports/fs.ts";
import { RunnerError, type CommandRunner } from "../../ports/runner.ts";
import { gatewayServer, readRegistered, type McpServer } from "../mcp.ts";
// backup.ts owns the artifact-prefix rule and widened cron gather; read, never
// copied, and one direction: backup.ts must not import this.
import { artifactPrefixOf, gatherCronSchedules, listBackupArtifacts, newestOf, type CronSchedule } from "../backup.ts";
import { stackFilePaths } from "../../stack/files.ts";
import { SUITE_PROGRAMS, suiteProduct, type SuiteProgram } from "../../stack/suite-container.ts";
import { sha256Hex } from "../../stack/shipped.ts";
import { status as updaterStatus, updaterContainerName, type UpdaterJournal } from "../../updater/client.ts";
import { readDbFacts, type DbFacts } from "../../stack/postgres.ts";

const DEFAULT_TIMEOUT_MS = 5000;
/** `claude mcp list` health-checks each server first, so it regularly outlives
 * the box probes' 5 s; `foxden mcp status` allows the same. */
const MCP_LIST_TIMEOUT_MS = 15_000;

interface HealthResult {
  ok: boolean;
  db: unknown;
  version: string | null;
}

export interface Facts {
  isRoot: boolean;
  hasAptGet: boolean;
  dockerVersion: string | null;
  /** The `docker --version` probe itself did not run (timeout, refused ssh channel): `dockerVersion` null then means
   * "unknown", not "not installed". */
  dockerProbeFailed?: boolean;
  /** `docker compose version --short`. null = the v2 plugin answered nothing;
   * `undefined` only for callers predating the fact (checkDockerVersion). */
  composeVersion?: string | null;
  listeningPorts: number[];
  composeContainerNames: string[];
  composeProjectLabel: string | null;
  nproc: number | null;
  ramBytes: number | null;
  diskAvailBytes: number | null;
  envFileExists: boolean;
  envFileMode: number | null;
  envValues: Record<string, string>;
  /** `/etc/foxden/suite.env`, effective values; absent or null when the box has no suite record. */
  suiteEnv?: Record<string, string> | null;
  /** This product's programs in the suite container (packages/suite), when the box runs one with it; absent or null
   * on the per-product layout. */
  suiteContainer?: { container: string; programs: SuiteProgram[] } | null;
  domain: string | null;
  dnsA: string[] | null;
  interfaceAddrs: string[];
  /** Set only by the command layer, after a conditional, announced lookup. */
  publicIp: string | null;
  lookupPerformed: boolean;
  egressGhcrReachable: boolean;
  /** The registry host that egress was probed against: the product's `<X>_REGISTRY` mirror, or absent for ghcr.io. */
  egressRegistry?: string;
  healthResult: HealthResult | null;
  cronContainsBackup: boolean;
  /** Every schedule running this backup script, not just the root crontab
   * (audit 13 F3); two or more is the double-run corruption once seen
   * on CRM. Optional only so other tests' `Facts` literals compile. */
  backupCronSchedules?: CronSchedule[];
  /** The size of the disk the products live on, in bytes (`df`), for how full it is; null when unread. */
  diskTotalBytes?: number | null;
  /** Newest backup artifact's mtime; null = no directory or no artifact. */
  backupArtifactMtimeMs?: number | null;
  /** The `.env`'s mtime: written by the install, so a box younger than its first backup says so. */
  envFileMtimeMs?: number | null;
  /** Does `BACKUP_PASSPHRASE_FILE`'s file exist? null = key unset. False means
   * every artifact is encrypted with a passphrase this box has lost. */
  backupPassphraseFileExists?: boolean | null;
  /** Wall-clock at gather time, so `backup-fresh` stays a pure function. */
  nowMs?: number;
  /** Host snapshot for the host-* checks; `null` only if the gather threw. */
  hostFacts: HostFacts | null;
  /** R11: days since the bot identity's last re-auth (that file's mtime); null
   * with no botIdentity declared, or no file. */
  botAuthAgeDays: number | null;
  /** botIdentity declared but no file: "never authed", not "no such product". */
  botAuthFileMissing: boolean;
  /** R13: enrichment provider probe; null with no service declared or no key. */
  enrichmentProbe: EnrichmentProbeResult | null;
  /** R12: email deliverability. `null`/empty = the check skips. */
  emailSendingDomain: string | null;
  emailSpfTxt: string[] | null;
  emailDkimTxt: Record<string, string[] | null>;
  emailDmarcTxt: string[] | null;
  emailResendWebhooks: ResendResult | null;
  /** What Claude Code holds vs what the box derives (`mcp-connected`). Absent =
   * not asked (no `localRunner`); `null` = asked and `claude` would not run.
   * Both omit the check: say nothing about a tool the operator may not use.
   * Read through `localRunner`: Claude Code lives where the operator sits. */
  mcp?: McpFacts | null;
  /** `stack-files`: the sha256 of each staged stack file this box runs, by path
   * under the install dir. Absent = not gathered, and the row is omitted. */
  stackFiles?: StackFileFact[] | null;
  /** `updater-auto`: the box updater's `/status` for this product. Absent for
   * a product with no updater; null when `.env` holds no secret to ask with. */
  updater?: UpdaterFacts | null;
  /** `db-major`, `db-app-superuser`, `db-drill-image` and init's `db-major-staged`: the product's own Postgres.
   * Absent or null = not installed here, no `db` service, or not gathered; every db row is then omitted. */
  db?: DbFacts | null;
  /** `admin-control`: the console's control service, Admin's companion. Absent
   * on a product that is not Admin; null when the probes would not run. */
  control?: ControlFacts | null;
}

export interface UpdaterFacts {
  journal: UpdaterJournal | null;
}

/** The box updater's `/status` for this product. */
export async function readUpdaterFacts(
  runner: CommandRunner,
  manifest: Manifest,
  envValues: Record<string, string>,
): Promise<UpdaterFacts | null> {
  const updater = manifest.updater;
  if (!updater) return null;
  const secret = effectiveValue(envValues[updater.secretEnv] ?? "");
  if (!secret) return null;
  return { journal: await updaterStatus(runner, updater.appId, secret).catch(() => null) };
}

export interface ControlFacts {
  /** Admin's `control` container is running (the always-on mode: a service in
   * Admin's own stack). */
  containerRunning: boolean;
  /** The systemd unit is active (the hand mode, `foxden console on`). */
  unitActive: boolean;
  /** `/run/foxden/control.sock` exists. A file is not a listener: the check
   * pairs this with one of the two above. */
  socket: boolean;
}

/** The control service's two ways of running:
 * a container in Admin's stack, always on wherever Admin is installed, or the
 * systemd unit an operator starts by hand. Doctor asks docker and systemd and
 * never opens the socket: a request would need the control key. */
export async function readControlFacts(
  runner: CommandRunner,
  fs: FsPort,
  manifest: Manifest,
  timeoutMs: number,
): Promise<ControlFacts> {
  // The compose service is `control` (products/admin/apps/auth/docker-compose.deploy.yml);
  // the container name follows the stack's compose project, like the updater's.
  const container = updaterContainerName(manifest.stack.name, "control");
  const [inspectR, unitR] = await Promise.allSettled([
    runner.run(["docker", "inspect", "--format", "{{.State.Running}}", container], { timeoutMs }),
    runner.run(["systemctl", "is-active", CONTROL_UNIT], { timeoutMs }),
  ]);
  const inspect = inspectR.status === "fulfilled" ? inspectR.value : null;
  const unit = unitR.status === "fulfilled" ? unitR.value : null;
  return {
    containerRunning: inspect !== null && inspect.code === 0 && inspect.stdout.trim() === "true",
    unitActive: unit !== null && unit.code === 0 && unit.stdout.trim() === "active",
    socket: await fs.exists(CONTROL_SOCKET_PATH),
  };
}

export interface StackFileFact {
  path: string;
  sha256: string;
}

/** The one staged file only a cron entry makes live. */
const DISK_GUARD = "scripts/disk-guard.sh";

/**
 * The staged files this box actually runs, hashed for `stack-files`. A path is
 * left out when absent or unreadable: nothing to compare, and the disk guard
 * also when no cron entry runs it: the fleet box keeps a pre-#896 copy whose
 * cron line was removed by hand, and a script nothing runs is not a finding.
 * The env example is reference text, never run. Null when this binary embeds
 * nothing for the product.
 */
export async function readStackFiles(
  runner: CommandRunner,
  fs: FsPort,
  manifest: Manifest,
  installDir: string,
  timeoutMs: number,
): Promise<StackFileFact[] | null> {
  const paths = stackFilePaths(manifest.id).filter((rel) => !rel.includes(".env"));
  if (paths.length === 0) return null;
  const read = await Promise.all(
    paths.map(async (rel): Promise<StackFileFact | null> => {
      const file = `${installDir}/${rel}`;
      try {
        if (!(await fs.exists(file))) return null;
        if (rel === DISK_GUARD && (await gatherCronSchedules(runner, file, { timeoutMs })).length === 0) return null;
        return { path: rel, sha256: sha256Hex(await fs.readFile(file)) };
      } catch {
        return null;
      }
    }),
  );
  return read.filter((fact): fact is StackFileFact => fact !== null);
}

type McpFacts =
  | {
      registered: Record<string, string | null>;
      /** The `codefox` gateway at the address this box derives (url null without Admin here). */
      gateway: Pick<McpServer, "name" | "url">;
    }
  | {
      /** Seconds allowed, when it ran past them: distinct from null (could
       * not run) so the row does not silently vanish. */
      timedOut: number;
    };

interface EnrichmentProbeResult {
  envKey: string;
  status: "valid" | "low-credits" | "invalid" | "unreachable";
  credits: number | null;
}

export interface GatherOptions {
  runner: CommandRunner;
  fs: FsPort;
  manifest: Manifest;
  installDir: string;
  domain?: string;
  /** Defaults to global `fetch`; test seam, as in `commands/status.ts`. */
  fetchImpl?: typeof fetch;
  /** DNS resolver seam (A and TXT); no ambient I/O, as with fetchImpl. */
  dnsResolver?: DnsResolver;
  timeoutMs?: number;
  /** Test seam: `Date.now()` at gather time (R11's age arithmetic). */
  now?: () => number;
  /** This machine's runner (where `claude` is) and the opt-in for the `mcp`
   * fact: only `doctor` passes it; the other sharers of this gather (init
   * preflight, `services`, `support-bundle`) are not about Claude Code. */
  localRunner?: CommandRunner;
  /** The box-wide facts a previous gather on the SAME box already read, so a
   * multi-product sweep (doctor.ts) runs `uname`/`ldd` and the 15 s `claude
   * mcp list` once, not once per product. Everything product-bound is still
   * re-read. */
  reuse?: Pick<Facts, "hostFacts" | "mcp">;
  /** The `<host>/<org>` this run will pull from (init's `<X>_REGISTRY`); absent, the installed `.env`'s, else the
   * manifest's default. The egress check probes that registry, not always ghcr.io. */
  registry?: string;
}

function val<T>(result: PromiseSettledResult<T>, fallback: T): T {
  return result.status === "fulfilled" ? result.value : fallback;
}

async function readIsRoot(runner: CommandRunner, timeoutMs: number): Promise<boolean> {
  try {
    const res = await runner.run(["id", "-u"], { timeoutMs });
    return res.code === 0 && res.stdout.trim() === "0";
  } catch {
    return false;
  }
}

async function readHasAptGet(runner: CommandRunner, timeoutMs: number): Promise<boolean> {
  try {
    const res = await runner.run(["which", "apt-get"], { timeoutMs });
    return res.code === 0 && res.stdout.trim().length > 0;
  } catch {
    return false;
  }
}

/** The engine's version, and whether the probe even ran: a timeout or a refused ssh channel is not "not installed". */
async function readDockerVersion(runner: CommandRunner): Promise<{ version: string | null; couldNotRun: boolean }> {
  try {
    return await probeDockerVersion(runner);
  } catch {
    return { version: null, couldNotRun: true };
  }
}

/** The compose PLUGIN's version: `docker --version` is the engine only, so
 * two calls. Null when the plugin answered nothing, which is itself the finding; undefined when the probe did not run
 * (a throw, or ssh's own 255), which is no finding at all. */
async function readComposeVersion(runner: CommandRunner, timeoutMs: number): Promise<string | null | undefined> {
  try {
    const res = await runner.run(["docker", "compose", "version", "--short"], { timeoutMs });
    const out = res.stdout.trim();
    if (res.code === 255) return undefined;
    return res.code === 0 && out.length > 0 ? out : null;
  } catch {
    return undefined;
  }
}

async function readComposeContainerNames(runner: CommandRunner): Promise<string[]> {
  try {
    return await psNames(runner);
  } catch {
    return [];
  }
}

/** Mirrors install.sh's own preflight filter (`ss -tln '( sport = :80 or
 * sport = :443 )'`), generalised to whichever ports the manifest names. */
async function readListeningPorts(runner: CommandRunner, manifest: Manifest, timeoutMs: number): Promise<number[]> {
  const filter = `( ${manifest.ports.map((p) => `sport = :${p}`).join(" or ")} )`;
  try {
    const res = await runner.run(["ss", "-tln", filter], { timeoutMs });
    if (res.code !== 0) return [];
    const listenLines = res.stdout.split("\n").filter((line) => line.includes("LISTEN"));
    return manifest.ports.filter((port) =>
      listenLines.some((line) => line.includes(`:${port} `) || line.trimEnd().endsWith(`:${port}`)),
    );
  } catch {
    return [];
  }
}

// The probes and their parsing are box-resources.ts'; doctor adds only the
// local fallbacks (os/statfs) for a darwin dev run, when a probe reads unknown.

async function readNproc(runner: CommandRunner, timeoutMs: number): Promise<number | null> {
  const n = await probeNproc(runner, { timeoutMs });
  if (n !== null) return n;
  const local = cpus().length;
  return local > 0 ? local : null;
}

async function readRamBytes(runner: CommandRunner, timeoutMs: number): Promise<number | null> {
  const total = await probeRamBytes(runner, { timeoutMs });
  if (total !== null) return total;
  const local = totalmem();
  return local > 0 ? local : null;
}

async function readDiskAvailBytes(
  runner: CommandRunner,
  installDirParent: string,
  timeoutMs: number,
): Promise<number | null> {
  const avail = await probeDiskAvailBytes(runner, installDirParent, { timeoutMs });
  if (avail !== null) return avail;
  try {
    const stats = statfsSync(installDirParent);
    return stats.bavail * stats.bsize;
  } catch {
    return null;
  }
}

interface EnvFileFacts {
  exists: boolean;
  mode: number | null;
  mtimeMs?: number | null;
  values: Record<string, string>;
}

/** `parseEnv`, deliberately not `readEnvValues`: these values stay RAW. A check
 * that wants Compose's reading (trailing comment stripped, quotes unwrapped)
 * calls `effectiveValue` on the one key it is judging; the mode, secret and
 * handover facts report the bytes the file holds, which an effective read
 * would quietly rewrite. */
/** The host an installed product serves: its public origin's host (`https://crm.example.com` → `crm.example.com`);
 * null when the manifest has no origin row or the .env leaves it blank. */
function installedHost(manifest: Manifest, values: Readonly<Record<string, string>>): string | null {
  const key = publicOriginKey(manifest);
  const origin = key === null ? "" : (values[key] ?? "").trim();
  const host = origin.replace(/^https?:\/\//i, "").replace(/[/:].*$/, "").toLowerCase();
  return host.includes(".") ? host : null;
}

async function readEnvFile(fs: FsPort, installDir: string): Promise<EnvFileFacts> {
  const envPath = `${installDir}/.env`;
  const exists = await fs.exists(envPath);
  if (!exists) return { exists: false, mode: null, values: {} };

  const [stat, content] = await Promise.all([fs.stat(envPath), fs.readFile(envPath)]);
  const values: Record<string, string> = {};
  for (const line of parseEnv(content)) {
    if (line.kind === "kv") values[line.key] = line.value;
  }
  return { exists: true, mode: stat.mode, mtimeMs: stat.mtimeMs, values };
}

/** Every schedule running this backup script, from everywhere a Debian box
 * holds one. The needle is the ABSOLUTE path: every product's cron line names
 * the same relative `deploy/backup.sh`. */
async function readBackupCronSchedules(
  runner: CommandRunner,
  manifest: Manifest,
  timeoutMs: number,
): Promise<CronSchedule[]> {
  try {
    return await gatherCronSchedules(runner, `${manifest.installDir}/${manifest.backup.script}`, { timeoutMs });
  } catch {
    return [];
  }
}

/** Newest `<prefix>*` artifact under `<installDir>/backups`, through
 * backup.ts's listing (one `ls -l --time-style=+%s`, busybox fallback);
 * null when absent, unreadable or empty. */
async function readNewestArtifactMtime(
  runner: CommandRunner,
  fs: FsPort,
  manifest: Manifest,
  installDir: string,
  timeoutMs: number,
): Promise<number | null> {
  const dir = `${installDir}/backups`;
  try {
    if (!(await fs.exists(dir))) return null;
    const artifacts = await listBackupArtifacts(runner, fs, dir, artifactPrefixOf(manifest), { timeoutMs });
    return newestOf(artifacts ?? [])?.mtimeMs ?? null;
  } catch {
    return null;
  }
}

/** Does `BACKUP_PASSPHRASE_FILE`'s file exist? null when the key is unset:
 * nothing to check, not a passing check. */
async function readPassphraseFileExists(
  fs: FsPort,
  envValues: Record<string, string>,
): Promise<boolean | null> {
  const p = envValues.BACKUP_PASSPHRASE_FILE?.trim();
  if (!p) return null;
  try {
    return await fs.exists(p);
  } catch {
    return false;
  }
}

/** HTTPS HEAD to ghcr.io/v2/: the question is egress, not authorization, so any
 * HTTP response counts; only a transport failure means unreachable. */
export async function readEgressGhcr(fetchImpl: typeof fetch, timeoutMs: number, host?: string): Promise<boolean> {
  return (await readEgressHttps(fetchImpl, timeoutMs, host)) === "reachable";
}

/** R11: the last-auth file's mtime as age in days; `{ageDays:null,missing:true}`
 * when absent, so the check tells "unauthenticated" from "no such product". */
async function readBotAuthAge(
  fs: FsPort,
  manifest: Manifest,
  now: number,
): Promise<{ ageDays: number | null; missing: boolean }> {
  if (!manifest.botIdentity) return { ageDays: null, missing: false };
  const p = manifest.botIdentity.sessionAgeCheckPath;
  try {
    if (!(await fs.exists(p))) return { ageDays: null, missing: true };
    const stat = await fs.stat(p);
    const ageMs = Math.max(0, now - stat.mtimeMs);
    return { ageDays: ageMs / (24 * 60 * 60 * 1000), missing: false };
  } catch {
    return { ageDays: null, missing: true };
  }
}

/** R13: probe the enrichment provider. Lusha's `/account/usage`, the path Fennec's own extension verifies a key with
 *: gives `{ usage: { credits: { remaining } } }` on 200, 401/403 on a bad key; `remaining < 50` is a soft warn.
 * (This probed `/v2/credits` earlier, a path Lusha answers 404: every Fennec box read "unreachable".) */
async function readEnrichmentProbe(
  fetchImpl: typeof fetch,
  envKey: string,
  apiKey: string,
  timeoutMs: number,
): Promise<EnrichmentProbeResult> {
  try {
    const res = await fetchImpl("https://api.lusha.com/account/usage", {
      headers: { api_key: apiKey },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 401 || res.status === 403) {
      return { envKey, status: "invalid", credits: null };
    }
    if (!res.ok) return { envKey, status: "unreachable", credits: null };
    const body = (await res.json()) as { usage?: { credits?: { remaining?: unknown } }; credits?: unknown };
    const remaining = body.usage?.credits?.remaining ?? body.credits;
    const credits = typeof remaining === "number" ? remaining : null;
    if (credits !== null && credits < 50) return { envKey, status: "low-credits", credits };
    return { envKey, status: "valid", credits };
  } catch {
    return { envKey, status: "unreachable", credits: null };
  }
}

/** The env key an `enrichment` service declares (first operatorSupplied key). */
function enrichmentEnvKey(manifest: Manifest): string | null {
  const svc = manifest.services?.find((s) => s.id === "enrichment");
  const keys = svc?.sovereignty.operatorSupplied?.envKeys;
  return keys && keys.length > 0 ? keys[0]! : null;
}

/** null when the URL gave no JSON object: "unreachable", not "unhealthy". */
export async function readHealth(fetchImpl: typeof fetch, manifest: Manifest, timeoutMs: number): Promise<HealthResult | null> {
  const answer = await probeHealth(fetchImpl, manifest.health.url, timeoutMs, manifest.health.versionField);
  if (!answer.ok || answer.body === null) return null;
  return { ok: bodyHealthy(answer.body), db: answer.body.db, version: answer.version };
}

/** The domain from a bare domain, `local@domain`, or an RFC 5322 display line.
 * Liberal on purpose: a broken value means "no domain to check", not an error. */
function extractSendingDomain(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const angle = /<([^>]+)>/.exec(trimmed);
  const candidate = angle ? angle[1]!.trim() : trimmed;
  const at = candidate.lastIndexOf("@");
  if (at >= 0) {
    const domain = candidate.slice(at + 1).trim();
    return domain.length > 0 && domain.includes(".") ? domain.toLowerCase() : null;
  }
  return candidate.includes(".") && !/\s/.test(candidate) ? candidate.toLowerCase() : null;
}

/** R12's SPF/DKIM/DMARC domain: parsed `sendingDomainEnv`, else --domain;
 * `null` skips with a warn. */
/**
 * Whether this box sends mail for the product, so the email checks apply: its Resend key is set, or it sends another way
 * (`SMTP_URL`, or its backend switch says `smtp`). Mail is off on every new install until somebody sets it up, and an
 * off product has no sending domain to get wrong. Facts and checks read the same rule, so DNS is never queried for a
 * domain the checks would then skip.
 */
export function emailInScope(manifest: Manifest, envValues: Record<string, string>): boolean {
  const email = manifest.email;
  if (!email?.used) return false;
  const set = (key: string | undefined): boolean => key !== undefined && effectiveValue(envValues[key] ?? "").trim() !== "";
  if (email.resendApiKeyEnv === undefined || set(email.resendApiKeyEnv) || set("SMTP_URL")) return true;
  return email.backendEnv !== undefined && effectiveValue(envValues[email.backendEnv] ?? "").trim() === "smtp";
}

export function resolveSendingDomain(
  manifest: Manifest,
  envValues: Record<string, string>,
  wizardDomain: string | null,
): string | null {
  const key = manifest.email?.sendingDomainEnv;
  if (key) {
    const extracted = extractSendingDomain(envValues[key]);
    if (extracted !== null) return extracted;
  }
  return wizardDomain ? wizardDomain.toLowerCase() : null;
}

async function readEmailWebhooks(
  fetchImpl: typeof fetch,
  manifest: Manifest,
  envValues: Record<string, string>,
  timeoutMs: number,
): Promise<ResendResult | null> {
  const email = manifest.email;
  if (!email?.used || !email.resendApiKeyEnv || !email.webhookCallbackPath) return null;
  const key = envValues[email.resendApiKeyEnv]?.trim();
  if (!key) return null;
  return listWebhooks(fetchImpl, key, timeoutMs);
}

/** `claude mcp list` here, beside the gateway's address. null when `claude` would
 * not run at all (omits the check); a timeout is reported as one. */
async function readMcpFacts(localRunner: CommandRunner, fs: FsPort): Promise<McpFacts | null> {
  try {
    const registered = await readRegistered(localRunner, MCP_LIST_TIMEOUT_MS);
    const { name, url } = await gatewayServer(fs);
    return { registered: Object.fromEntries(registered), gateway: { name, url } };
  } catch (err) {
    if (err instanceof RunnerError && err.kind === "timeout") return { timedOut: MCP_LIST_TIMEOUT_MS / 1000 };
    return null;
  }
}

/** The box's suite record, effective values; null when there is none (or it cannot be read: doctor says nothing then). */
async function readSuiteEnvFact(fs: FsPort): Promise<Record<string, string> | null> {
  try {
    if (!(await fs.exists(SUITE_ENV_PATH))) return null;
    return Object.fromEntries([...readEnvValues(await fs.readFile(SUITE_ENV_PATH))].map(([k, v]) => [k, effectiveValue(v)]));
  } catch {
    return null;
  }
}

/** The product's programs in the suite container, or null: asked only for a product the suite runs, never throws. */
async function readSuiteContainerFact(runner: CommandRunner, product: string): Promise<{ container: string; programs: SuiteProgram[] } | null> {
  if (SUITE_PROGRAMS[product] === undefined) return null;
  const suite = await suiteProduct(runner, product);
  return suite === null || suite.programs.length === 0 ? null : { container: suite.container, programs: suite.programs };
}

export async function gatherFacts(opts: GatherOptions): Promise<Facts> {
  const { runner, fs, manifest, installDir, domain } = opts;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now;
  const dnsResolver = opts.dnsResolver ?? defaultDnsResolver;
  const installDirParent = path.dirname(installDir);

  // The name to check: --domain, else the host the installed product serves, read back from its own .env, so a bare
  // `doctor` (and `checkup`, which runs it) checks the A record of the address people actually use.
  const envP = readEnvFile(fs, installDir);
  const registryHostP = (opts.registry ? Promise.resolve(opts.registry) : envP.then((e) => effectiveValue(e.values[manifest.images.registryEnv] ?? "").trim()).catch(() => ""))
    .then((r) => (r || manifest.images.default).split("/")[0]!);
  const hostP: Promise<string | null> = domain ? Promise.resolve(domain) : envP.then((e) => installedHost(manifest, e.values)).catch(() => null);

  // Started before the batch below, awaited after it: neither depends on
  // anything in that tuple, and running them after it cost a whole extra wave
  // of round-trips: with `claude mcp list`'s 15 s ceiling in front of
  // everything that follows.
  const hostFactsP = opts.reuse
    ? Promise.resolve(opts.reuse.hostFacts)
    : gatherHostFacts({ runner, fs, timeoutMs, fetchImpl, probeEgress: false }).catch(() => null);
  const mcpP = opts.reuse
    ? Promise.resolve(opts.reuse.mcp)
    : opts.localRunner
      ? readMcpFacts(opts.localRunner, fs)
      : Promise.resolve(undefined);

  const [
    isRootR,
    hasAptGetR,
    dockerVersionR,
    composeVersionR,
    composeContainerNamesR,
    listeningPortsR,
    nprocR,
    ramBytesR,
    diskAvailBytesR,
    envFileR,
    dnsAR,
    interfaceAddrsR,
    egressGhcrReachableR,
    healthResultR,
    backupSchedulesR,
    backupArtifactMtimeR,
    botAuthR,
  ] = await Promise.allSettled([
    readIsRoot(runner, timeoutMs),
    readHasAptGet(runner, timeoutMs),
    readDockerVersion(runner),
    readComposeVersion(runner, timeoutMs),
    readComposeContainerNames(runner),
    readListeningPorts(runner, manifest, timeoutMs),
    readNproc(runner, timeoutMs),
    readRamBytes(runner, timeoutMs),
    readDiskAvailBytes(runner, installDirParent, timeoutMs),
    envP,
    hostP.then((host) => (host ? dnsResolver.resolveA(host, timeoutMs) : null)),
    interfaceAddrs(runner),
    registryHostP.then((host) => readEgressGhcr(fetchImpl, timeoutMs, host)),
    readHealth(fetchImpl, manifest, timeoutMs),
    readBackupCronSchedules(runner, manifest, timeoutMs),
    readNewestArtifactMtime(runner, fs, manifest, installDir, timeoutMs),
    readBotAuthAge(fs, manifest, now()),
  ]);
  // Kept out of the allSettled tuple so its shape stays stable; both are
  // independently error-trapped (gatherHostFacts is allSettled internally, so
  // its `.catch` is only a last line of defence).
  const hostFacts = await hostFactsP;
  const diskUse = await readDiskUse(runner, installDirParent, { timeoutMs }).catch(() => null);
  const mcp = await mcpP;

  const composeContainerNames = val(composeContainerNamesR, [] as string[]);
  const envFile = val(envFileR, { exists: false, mode: null, values: {} } as EnvFileFacts);
  // Depends on composeContainerNames, and no-ops when that list is empty.
  const composeProjectLabel = await composeProjectOf(runner, composeContainerNames, installDir).catch(() => null);
  const botAuth = val(botAuthR, { ageDays: null, missing: false });
  const backupCronSchedules = val(backupSchedulesR, [] as CronSchedule[]);

  // R13: only with a service declared AND a key set: never phone home for a
  // key nobody supplied.
  const eKey = enrichmentEnvKey(manifest);
  const eVal = eKey ? envFile.values[eKey]?.trim() : "";
  const enrichmentProbe =
    eKey && eVal
      ? await readEnrichmentProbe(fetchImpl, eKey, eVal, timeoutMs).catch(
          () => ({ envKey: eKey, status: "unreachable" as const, credits: null }),
        )
      : null;

  // Second concurrent batch, keyed on the domain just resolved; short-circuits
  // when the manifest opts out or the domain is unknown.
  const emailActive = emailInScope(manifest, envFile.values);
  const emailSendingDomain = emailActive
    ? resolveSendingDomain(manifest, envFile.values, domain ?? null)
    : null;
  const selectors = manifest.email?.dkimSelectors ?? [];
  const [emailSpfR, emailDmarcR, emailDkimR, emailWebhooksR] = await Promise.allSettled([
    emailActive && emailSendingDomain
      ? dnsResolver.resolveTxt(emailSendingDomain, timeoutMs)
      : Promise.resolve(null),
    emailActive && emailSendingDomain
      ? dnsResolver.resolveTxt(`_dmarc.${emailSendingDomain}`, timeoutMs)
      : Promise.resolve(null),
    emailActive && emailSendingDomain
      ? Promise.all(
          selectors.map(async (sel) => [sel, await dnsResolver.resolveTxt(`${sel}._domainkey.${emailSendingDomain}`, timeoutMs)] as const),
        ).then((entries) => Object.fromEntries(entries) as Record<string, string[] | null>)
      : Promise.resolve({} as Record<string, string[] | null>),
    readEmailWebhooks(fetchImpl, manifest, envFile.values, timeoutMs),
  ]);

  return {
    isRoot: val(isRootR, false),
    hasAptGet: val(hasAptGetR, false),
    dockerVersion: val(dockerVersionR, { version: null, couldNotRun: true }).version,
    dockerProbeFailed: val(dockerVersionR, { version: null, couldNotRun: true }).couldNotRun,
    composeVersion: val(composeVersionR, undefined),
    listeningPorts: val(listeningPortsR, []),
    composeContainerNames,
    composeProjectLabel,
    nproc: val(nprocR, null),
    ramBytes: val(ramBytesR, null),
    diskAvailBytes: val(diskAvailBytesR, null),
    diskTotalBytes: diskUse?.totalBytes ?? null,
    envFileExists: envFile.exists,
    envFileMode: envFile.mode,
    envFileMtimeMs: envFile.mtimeMs ?? null,
    envValues: envFile.values,
    suiteEnv: await readSuiteEnvFact(fs),
    suiteContainer: await readSuiteContainerFact(runner, manifest.id),
    domain: await hostP,
    dnsA: val(dnsAR, null),
    interfaceAddrs: val(interfaceAddrsR, []),
    publicIp: null,
    lookupPerformed: false,
    egressGhcrReachable: val(egressGhcrReachableR, false),
    egressRegistry: await registryHostP,
    healthResult: val(healthResultR, null),
    cronContainsBackup: backupCronSchedules.length > 0,
    backupCronSchedules,
    backupArtifactMtimeMs: val(backupArtifactMtimeR, null),
    backupPassphraseFileExists: await readPassphraseFileExists(fs, envFile.values).catch(() => null),
    nowMs: now(),
    hostFacts,
    botAuthAgeDays: botAuth.ageDays,
    botAuthFileMissing: botAuth.missing,
    enrichmentProbe,
    emailSendingDomain,
    emailSpfTxt: val(emailSpfR, null),
    emailDkimTxt: val(emailDkimR, {} as Record<string, string[] | null>),
    emailDmarcTxt: val(emailDmarcR, null),
    emailResendWebhooks: val(emailWebhooksR, null),
    ...(mcp !== undefined ? { mcp } : {}),
    stackFiles: await readStackFiles(runner, fs, manifest, installDir, timeoutMs).catch(() => null),
    ...(manifest.updater ? { updater: await readUpdaterFacts(runner, manifest, envFile.values).catch(() => null) } : {}),
    // Only for an installed Admin, like the db fact: a fresh box has no control service to read, and
    // init's dry-run preflight asks a box that holds nothing for nothing.
    ...(manifest.id === ADMIN_ID && envFile.exists ? { control: await readControlFacts(runner, fs, manifest, timeoutMs).catch(() => null) } : {}),
    // Only for an install: a fresh box has no database to read, and init's first run asks docker nothing more.
    ...(envFile.exists ? { db: await readDbFacts(runner, fs, manifest, installDir, timeoutMs).catch(() => null) } : {}),
  };
}
