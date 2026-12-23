/** Every `foxden status --full` check as a pure function over `facts.ts`'s `Facts` (plus the manifest): no runner, fs or
 * network, which is what makes every branch testable from a synthetic `Facts`. Every fail (and most warns) names the
 * check, what was observed, and the next command: §4.7 "errors are instructions". */
import type { Manifest } from "../../manifest/schema.ts";
import { loadManifest } from "../../manifest/load.ts";
import { classifyCopy } from "../../stack/shipped.ts";
import { emailInScope, type Facts } from "./facts.ts";
import type { CronSchedule } from "../backup.ts";
import { publicOriginKey, retiredKeysOf } from "../../manifest/keys.ts";
import { renamedTargets, type RetiredKey } from "@codefox/shared/env/retired.ts";
import { adminConnectionGaps } from "@codefox/shared/ai/mode.ts";
import { originOf } from "../mcp.ts";
import { CERTIFIED_OS, registryUrl, WARN_OS, type HostFacts } from "../../adapters/host-facts.ts";
import { BYTES_PER_GB, RAM_RESERVE_ALLOWANCE } from "../../sizing/engine.ts";
import type { resendShape } from "@codefox/shared/env/index.ts";
import { effectiveValue } from "../../env/parse.ts";
import { ARCTIC_APP_ID, shortTag } from "../../updater/client.ts";
import { AUTO_UPDATE_KEY } from "../update-auto.ts";
import { displayWord, RETIRED_MCP_SERVERS } from "../../catalog.ts";
import { upgradeCommands } from "../../stack/postgres.ts";
import { ago } from "../../term/format.ts";
import { SUITE_ENV_PATH, conflictSentence, contractKeys, heldFacts, planSuite } from "../../suite-record.ts";
import { CONTROL_SOCKET_PATH, CONTROL_UNIT } from "../../control/contract.ts";
import { ADMIN_ID } from "../console.ts";
import { programHealth, programWords, type SuiteProgram } from "../../stack/suite-container.ts";

type CheckStatus = "pass" | "warn" | "fail";

export interface CheckResult {
  id: string;
  status: CheckStatus;
  observed: string;
  /** Prose for the operator. It quotes the box, so it is never parsed into a command (plan §5). */
  fix?: string;
  /** What the fix-it loop may run: a literal argv written in the check, never derived from `fix`, and only on
   * checks a human listed as safe to run twice (plan §10 D-E). */
  fixCommand?: { argv: readonly string[]; idempotent: true };
  /** The manifest id this row is about: set by doctor's whole-box sweep on
   * every product-bound row, absent on box-wide rows and on a single-product
   * run, where the product is the document's. */
  product?: string;
  /** A warning that nothing is wrong without (an optional extra, a reminder). Listed apart under "Good to know" and
   * never counted as a thing to fix or to look at; the console reads this flag rather than guessing from the words. */
  advisory?: true;
}

function result(id: string, status: CheckStatus, observed: string, fix?: string): CheckResult {
  return fix !== undefined ? { id, status, observed, fix } : { id, status, observed };
}
const pass = (id: string, observed: string, fix?: string): CheckResult => result(id, "pass", observed, fix);
const warn = (id: string, observed: string, fix?: string): CheckResult => result(id, "warn", observed, fix);
const fail = (id: string, observed: string, fix?: string): CheckResult => result(id, "fail", observed, fix);
const advise = (id: string, observed: string, fix?: string): CheckResult => ({ ...result(id, "warn", observed, fix), advisory: true });
/** `row` with the command that puts it right, for `foxden status` to offer: safe to run twice, and its words are literals. */
const fixedBy = (row: CheckResult, ...argv: string[]): CheckResult => ({ ...row, fixCommand: { argv, idempotent: true } });

// Host portability checks, pure over `HostFacts`. `runChecks` degrades them to one
// "host-facts unavailable" warning when the gather failed.

function checkOsSupported(host: HostFacts): CheckResult {
  const pretty = host.os.prettyName ?? host.os.id;
  if ((CERTIFIED_OS as readonly string[]).includes(host.os.id)) {
    return pass("os-supported", `${pretty}: in the certified set (Debian family)`);
  }
  if ((WARN_OS as readonly string[]).includes(host.os.id)) {
    return warn(
      "os-supported",
      `${pretty}: not yet certified but expected to work`,
      "foxden's init/self-update paths are tested on Debian/Ubuntu; file an issue if you hit a portability bug on this OS",
    );
  }
  return fail(
    "os-supported",
    `could not identify this host's OS (id="${host.os.id}")`,
    "foxden targets Linux servers: Debian/Ubuntu (certified) and RHEL/Rocky/Alma/Fedora/Alpine/Amazon (warn-only)",
  );
}

function checkPkgManagerKnown(host: HostFacts): CheckResult {
  if (host.packageManager === "apt") return pass("pkg-manager-known", "apt-get present (Debian family)");
  if (host.packageManager === "none") {
    return fail(
      "pkg-manager-known",
      "no supported package manager found (apt/dnf/yum/apk/pacman)",
      "install one of the above, or bring the host onto a supported distribution",
    );
  }
  return warn(
    "pkg-manager-known",
    `${host.packageManager} present: foxden install has an apt recipe; other managers must install docker + compose by hand first`,
    `install docker CE and the compose plugin via ${host.packageManager} before \`foxden install\`, then re-run doctor`,
  );
}

function checkInitSupported(host: HostFacts): CheckResult {
  if (host.initSystem === "systemd") return pass("init-supported", "systemd, the certified init");
  if (host.initSystem === "openrc" || host.initSystem === "sysvinit") {
    return warn(
      "init-supported",
      `${host.initSystem}: foxden's cron/backup schedule falls back to crontab on non-systemd hosts`,
      "no action needed; pass --cron-kind=crontab to `foxden install` to make the fallback explicit",
    );
  }
  return warn(
    "init-supported",
    "could not identify PID 1",
    "foxden expects systemd; crontab fallback is used on other inits",
  );
}

function checkArchSupported(host: HostFacts): CheckResult {
  if (host.arch === "x86_64" || host.arch === "aarch64") {
    return pass("arch-supported", `${host.arch}: a release asset is published for this arch`);
  }
  if (host.arch === "armv7l") {
    return fail(
      "arch-supported",
      "armv7l: foxden publishes x86_64 and aarch64 only",
      "run foxden from an x86_64 or aarch64 server (self-update would fail with an exec-format error)",
    );
  }
  return fail(
    "arch-supported",
    `could not read this server's CPU arch (uname -m)`,
    "foxden ships linux and darwin, x64 and arm64; an unknown arch has no matching release asset",
  );
}

function checkLibcKnown(host: HostFacts): CheckResult {
  if (host.libc === "glibc") return pass("libc-known", "glibc, the certified libc");
  if (host.libc === "musl") {
    return warn(
      "libc-known",
      "musl: foxden's released binaries are glibc-linked (Alpine is warn-only)",
      "run foxden from a glibc host, or install a musl-compatible build by hand",
    );
  }
  return warn("libc-known", "could not identify this host's libc (`ldd --version` failed)");
}

function checkContainerRuntime(host: HostFacts): CheckResult {
  const rt = host.containerRuntime;
  if (rt.engine === "docker" && rt.version) {
    return pass("container-runtime-present", `docker present (${rt.version})`);
  }
  if (rt.engine === "podman" && rt.version) {
    return warn(
      "container-runtime-present",
      `podman present (${rt.version}); foxden's install and update paths are exercised on docker`,
      "no action; report portability issues if you hit any",
    );
  }
  return fail(
    "container-runtime-present",
    "no container runtime found (docker or podman)",
    "run `foxden install` on a supported OS, or install Docker CE + compose per https://docs.docker.com/engine/install/",
  );
}

function checkComposePresent(host: HostFacts): CheckResult {
  const c = host.containerRuntime.compose;
  if (c.present) return pass("container-compose-present", `compose present (${c.kind})`);
  if (host.containerRuntime.engine === "none") {
    return fail(
      "container-compose-present",
      "no container runtime, so no compose either",
      "see container-runtime-present",
    );
  }
  return fail(
    "container-compose-present",
    `${host.containerRuntime.engine} present but no compose (plugin, standalone or podman-compose)`,
    host.containerRuntime.engine === "docker"
      ? "install the docker compose plugin (`apt-get install docker-compose-plugin`) or the standalone `docker-compose` binary"
      : "install `podman-compose` (`pip install podman-compose`) or the podman compose plugin",
  );
}

function checkCgroupsV2(host: HostFacts): CheckResult {
  if (host.kernel.cgroupsVersion === "v2") return pass("cgroups-v2", "cgroups v2 (unified hierarchy)");
  if (host.kernel.cgroupsVersion === "v1") {
    return warn(
      "cgroups-v2",
      "cgroups v1: foxden's stacks run on v1, but the container ecosystem is standardising on v2",
      "consider migrating this host to unified cgroups when you can",
    );
  }
  return warn("cgroups-v2", "could not read /proc/mounts to detect the cgroups version");
}

function checkNetworkStack(host: HostFacts): CheckResult {
  const { ipv4, ipv6 } = host.network;
  if (ipv4 && ipv6) return pass("ipv4-or-ipv6", "dual-stack (IPv4 + IPv6 interfaces present)");
  if (ipv4) return pass("ipv4-or-ipv6", "IPv4 interface present");
  if (ipv6) return pass("ipv4-or-ipv6", "IPv6-only host: foxden's outbound paths all resolve AAAA");
  return fail(
    "ipv4-or-ipv6",
    "no IPv4 or IPv6 interface with an address was found",
    "bring up a network interface; every foxden command that touches a registry, DNS, or a health URL needs one",
  );
}

function checkVirtHint(host: HostFacts): CheckResult {
  if (host.virtualization) return pass("virt-hint", `running on ${host.virtualization} (informational)`);
  return pass("virt-hint", "bare metal / detection unavailable (informational)");
}

export function checkRoot(facts: Facts): CheckResult {
  if (facts.isRoot) return pass("root", "running as root");
  // init, update and doctor all run this check: the fix names no one command, so it is right for each.
  // foxden asks for root itself (src/elevate.ts): on a terminal it prompts for the sudo password when a step needs it,
  // so the only runs that end here had no one to ask, or a user sudo refused.
  return fail(
    "root",
    "not running as root, and root could not be had for this run",
    "run it in a terminal (foxden asks for your sudo password when a step needs root), or give this user passwordless sudo",
  );
}

export function checkDockerPresent(facts: Facts): CheckResult {
  if (facts.dockerVersion !== null) return pass("docker-present", `docker present (${facts.dockerVersion})`);
  if (facts.dockerProbeFailed) {
    return warn(
      "docker-present",
      "could not check whether docker is installed: the probe did not run (timeout or a refused ssh channel)",
      "re-run doctor; if it repeats, run `docker --version` on the server",
    );
  }
  return fail(
    "docker-present",
    "docker is not installed",
    "run `foxden install`, or install Docker CE + the compose plugin per https://docs.docker.com/engine/install/",
  );
}

/** The floors are not taste: compose reads `COMPOSE_PROFILES` from `.env` only from 2.20 (install.sh:322-325, and
 * `update.ts` depends on it), and rollback needs `up --pull never`. Ubuntu 22.04's `docker.io` + `docker-compose` v1
 * passed preflight green then failed at the first profile-gated service (audit 16 LOW 15). */
const MIN_DOCKER_ENGINE = [24, 0, 0] as const;
const MIN_COMPOSE = [2, 20, 0] as const;

/** First `<major>.<minor>[.<patch>]` in a string, as a numeric triple. */
export function parseVersionTriple(text: string): [number, number, number] | null {
  const m = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(text);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
}

function below(found: [number, number, number], floor: readonly [number, number, number]): boolean {
  for (let i = 0; i < 3; i++) {
    if (found[i]! !== floor[i]!) return found[i]! < floor[i]!;
  }
  return false;
}

const fmt = (v: readonly number[]): string => v.join(".");

export function checkDockerVersion(facts: Facts): CheckResult {
  if (facts.dockerVersion === null && facts.dockerProbeFailed) {
    return warn(
      "docker-version",
      "could not check docker's version: the probe did not run (timeout or a refused ssh channel)",
      "re-run doctor; if it repeats, run `docker --version` on the server",
    );
  }
  if (facts.dockerVersion === null) {
    return fail(
      "docker-version",
      "cannot determine docker's version: docker is not installed",
      "install Docker CE first (see the docker-present check)",
    );
  }
  const text = facts.dockerVersion;
  const engine = parseVersionTriple(text);
  if (engine === null) {
    return warn(
      "docker-version",
      `${text}: could not read a version number out of it`,
      `foxden needs docker engine >= ${fmt(MIN_DOCKER_ENGINE)} and compose >= ${fmt(MIN_COMPOSE)}; check \`docker version\` by hand`,
    );
  }
  if (below(engine, MIN_DOCKER_ENGINE)) {
    return fail(
      "docker-version",
      `${text}: engine ${fmt(engine)} is below the ${fmt(MIN_DOCKER_ENGINE)} floor`,
      "install Docker CE from https://docs.docker.com/engine/install/ (the distro's docker.io package is too old to ship a compose plugin that reads COMPOSE_PROFILES from .env)",
    );
  }

  // `undefined` means the caller predates this fact; assert the engine only rather than invent a finding.
  if (facts.composeVersion === undefined) return pass("docker-version", text);
  if (facts.composeVersion === null) {
    return fail(
      "docker-version",
      `${text}, but \`docker compose version\` answered nothing: the compose v2 plugin is missing`,
      "install docker-compose-plugin (`apt-get install docker-compose-plugin`). Standalone `docker-compose` v1 is not a substitute: the stack's profiles come from .env, which v1 does not read",
    );
  }
  const compose = parseVersionTriple(facts.composeVersion);
  if (compose !== null && below(compose, MIN_COMPOSE)) {
    return fail(
      "docker-version",
      `${text}, compose ${facts.composeVersion}: below the ${fmt(MIN_COMPOSE)} floor`,
      `upgrade the docker compose plugin to >= ${fmt(MIN_COMPOSE)}: below it COMPOSE_PROFILES in .env is ignored and the stack starts the wrong set of services`,
    );
  }
  return pass("docker-version", `${text}, compose ${facts.composeVersion}`);
}

/** Whether an INSTALLED stack runs without `profile`: its .env names COMPOSE_PROFILES and leaves it out. A box with
 * no .env yet is judged as `init` would write it, and an .env silent on the key is not read as a decision, so
 * neither is ever excused. */
function profileOff(facts: Facts, profile: string | undefined): boolean {
  const set = facts.envValues.COMPOSE_PROFILES;
  if (profile === undefined || !facts.envFileExists || set === undefined) return false;
  return !set.split(",").map((p) => p.trim()).includes(profile);
}

/** install.sh's own-Caddy exception (research §1): a listener on 80/443 fails only when it is not this install's Caddy. */
export function checkPorts(facts: Facts, manifest: Manifest): CheckResult {
  if (profileOff(facts, manifest.portsProfile)) {
    return pass(
      "ports-80-443",
      `${manifest.title} runs without its "${manifest.portsProfile}" profile: the server's own web server fronts it, so ${manifest.ports.join(", ")} are not its to hold`,
    );
  }
  // Shared-ingress products publish nothing on the host, so there is no port to be free.
  if (manifest.ports.length === 0) {
    return pass(
      "ports-80-443",
      `${manifest.title} publishes no host port of its own: it sits behind the server's shared ingress`,
    );
  }

  const conflicting = manifest.ports.filter((port) => facts.listeningPorts.includes(port));
  if (conflicting.length === 0) {
    return pass("ports-80-443", `port(s) ${manifest.ports.join(", ")} free`);
  }

  const caddyPrefix = `${manifest.stack.name}-caddy`;
  const ownCaddyRunning = facts.composeContainerNames.some((name) => name.startsWith(caddyPrefix));
  if (ownCaddyRunning) {
    return pass(
      "ports-80-443",
      `port(s) ${conflicting.join(", ")} held by this install's own Caddy (${caddyPrefix}*); re-run is fine`,
    );
  }

  return fail(
    "ports-80-443",
    `port(s) ${conflicting.join(", ")} already have a listener that is not this install's Caddy`,
    "stop and disable the existing web server on those ports",
  );
}


/** What the updater needs free before it applies an update: `UPDATER_MIN_FREE_GB`'s default in each product's row (`updater.minFreeGb`, 4). */
const UPDATE_FREE_GB = 4;

/** How full the disk may be before doctor warns, and before it says the disk is nearly full: the two levels Admin's
 * Home uses (`resourceTone` in products/admin/apps/auth/src/lib/server-resources.ts, read by `lib/overview.ts`). The
 * CLI does not import Admin, so the numbers are kept the same here: change both together. */
const DISK_WARN_PERCENT = 80;
const DISK_DANGER_PERCENT = 90;

/** How full the server's disk is, as a whole percent (Admin's rounding), or null when unread. */
function diskUsedPercent(facts: Facts): number | null {
  const total = facts.diskTotalBytes ?? null;
  const avail = facts.diskAvailBytes;
  if (total === null || avail === null || total <= 0) return null;
  return Math.min(100, Math.round(((total - Math.min(avail, total)) / total) * 100));
}

/** The server's disk, judged once for the box (`disk`, a box-wide row): Admin's two levels, and the free space an
 * update needs. Null when nothing is wrong with it, or when it could not be read. */
function diskFinding(facts: Facts): CheckResult | null {
  const freeGb = bytesToGb(facts.diskAvailBytes);
  const percent = diskUsedPercent(facts);
  const free = freeGb === null ? "" : `, ${freeGb.toFixed(1)} GB free`;
  const room = "free space up (old backups in each app's backups folder, `docker system prune`) or grow the disk";
  // An update refuses with less than the updater's floor free (soft-launch test: at 3 GB free doctor
  // passed while every update refused, and Admin's Home showed the danger).
  if (freeGb !== null && freeGb < UPDATE_FREE_GB) {
    return warn(
      "disk",
      `the server's disk${percent === null ? "" : ` is ${percent}% full`}${free}, under the ${UPDATE_FREE_GB} GB an update needs`,
      `updates refuse until ${UPDATE_FREE_GB} GB is free: ${room}`,
    );
  }
  if (percent !== null && percent >= DISK_DANGER_PERCENT) {
    return warn("disk", `the server's disk is ${percent}% full${free}: backups and updates are about to run out of room`, room);
  }
  if (percent !== null && percent >= DISK_WARN_PERCENT) {
    return warn("disk", `the server's disk is ${percent}% full${free}`, `backups and updates need free space: ${room}`);
  }
  return null;
}

/** `disk`: once for the whole server, however many products are on it. */
export function checkDisk(facts: Facts): CheckResult {
  const finding = diskFinding(facts);
  if (finding !== null) return finding;
  const percent = diskUsedPercent(facts);
  const freeGb = bytesToGb(facts.diskAvailBytes);
  if (percent === null && freeGb === null) return pass("disk", "could not read how full the server's disk is (df)");
  return pass("disk", `the server's disk${percent === null ? "" : ` is ${percent}% full`}${freeGb === null ? "" : `, ${freeGb.toFixed(1)} GB free`}`);
}

function bytesToGb(bytes: number | null): number | null {
  return bytes === null ? null : bytes / BYTES_PER_GB;
}

/** vCPU/RAM/disk vs the manifest's sizing tiers: refuse below every floor, warn within `headroomGb`, else pass. */
export function checkSizing(facts: Facts, manifest: Manifest): CheckResult {
  const { tiers, headroomGb } = manifest.sizing;
  const floor = [...tiers].sort((a, b) => a.vcpu - b.vcpu)[0]!;

  const vcpu = facts.nproc;
  const ramGb = bytesToGb(facts.ramBytes);
  const diskGb = bytesToGb(facts.diskAvailBytes);

  if (vcpu === null || ramGb === null || diskGb === null) {
    return warn(
      "sizing",
      "could not read this server's CPU/RAM/disk (nproc/free/df failed)",
      "re-run over ssh as root, or confirm nproc/free/df are installed",
    );
  }

  const fmt = (v: number) => v.toFixed(1);
  const describe = `${vcpu} vCPU / ${fmt(ramGb)} GB RAM / ${fmt(diskGb)} GB disk`;

  // Disk is the one dimension whose question changes once the product is here.
  // `df` reports what is *free*, while the tier's diskGb is what a fresh
  // install has to fit: images, volumes, backups and all. So the floor is the
  // right gate before an install and wrong forever after it: once the images
  // are pulled, a correctly sized box reports far less free than diskGb, and
  // doctor fails on every run (the Zed Meet AWS box: 50 GB disk, 40 GB floor).
  // Installed, the question is whether the box still has the tier's operating
  // headroom free: fail below it, warn within one more headroom of it.
  //
  // The same reasoning does NOT extend to RAM or vCPU: `free -b` total and
  // `nproc` report what the box *has*, not what is unused, so they do not
  // shrink when the stack starts and the tier floor stays the right gate
  // either way (the kernel-reservation allowance above is a separate matter).
  const installed = facts.envFileExists;
  const diskFloorGb = installed ? headroomGb : floor.diskGb;
  const diskRule = installed
    ? `installed: ${fmt(diskGb)} GB free, headroom ${headroomGb} GB`
    : `fresh install: ${fmt(diskGb)} GB free, ${floor.id} tier floor ${floor.diskGb} GB`;

  // Name the dimension that is actually short. "10 vCPU / 16 GB / 11 GB:
  // below the floor" reads as though all three failed, and sends someone to
  // resize a box whose only problem is disk.
  // RAM is judged against the tier floor less a kernel-reservation allowance.
  // `free` reports what the kernel has after its own reservations, and every
  // nominal 4 GB box: a Hetzner CX22, an AWS t3.medium, reports 3.7–3.8 GB,
  // so an exact comparison refuses the very box the baseline tier describes.
  const short: string[] = [];
  if (vcpu < floor.vcpu) short.push(`vCPU ${vcpu} < ${floor.vcpu}`);
  if (ramGb < floor.ramGb * (1 - RAM_RESERVE_ALLOWANCE)) short.push(`RAM ${fmt(ramGb)} GB < ${floor.ramGb} GB`);
  if (diskGb < diskFloorGb)
    short.push(
      installed ? `disk ${fmt(diskGb)} GB free < ${headroomGb} GB headroom` : `disk ${fmt(diskGb)} GB < ${floor.diskGb} GB`,
    );

  if (short.length > 0) {
    const diskOnly = short.length === 1 && diskGb < diskFloorGb;
    return fail(
      "sizing",
      `${describe}: ${short.join(", ")}, below the ${floor.id} tier floor (${diskRule})`,
      diskOnly
        ? (installed
            ? `${manifest.title} is installed and has less than its ${headroomGb} GB of operating headroom left; `
            : `${manifest.title} needs at least ${floor.vcpu} vCPU / ${floor.ramGb} GB RAM / ${floor.diskGb} GB disk; `) +
          "free space up (old backups, `docker system prune`) or grow the volume before continuing"
        : `${manifest.title} needs at least ${floor.vcpu} vCPU / ${floor.ramGb} GB RAM / ${floor.diskGb} GB disk; ` +
          `${short.length === 1 ? "that one dimension is" : "those are"} what to raise before continuing`,
    );
  }

  // Installed, free disk says nothing about which tier the box is: the images
  // already ate the difference: so the tier comes off vCPU/RAM alone.
  const metTiers = tiers.filter(
    (t) => vcpu >= t.vcpu && ramGb >= t.ramGb * (1 - RAM_RESERVE_ALLOWANCE) && (installed || diskGb >= t.diskGb),
  );
  const best = [...metTiers].sort((a, b) => b.vcpu - a.vcpu)[0] ?? floor;
  // Headroom is disk's (the manifest's `headroomGb`, as the sizing engine reads it). RAM and vCPU either meet the tier
  // or failed above: a nominal 4 GB server reporting 3.7 GB meets a 4 GB tier, and judging it against the bare 4 GB
  // warned on every healthy 4 GB server (launch test).
  const margin = installed ? diskGb - headroomGb : diskGb - best.diskGb;

  // An installed product's margin is disk alone, and the disk is the server's: when the box-wide `disk` row already
  // warns, saying it again here was one identical line per product (launch test: seven on a full suite).
  if (installed && diskFinding(facts) !== null) {
    return pass("sizing", `${describe}: fits the ${best.id} tier; the disk row says how full the disk is`);
  }

  if (margin < headroomGb) {
    return warn(
      "sizing",
      `${describe}: within ${headroomGb} GB headroom of the ${best.id} tier floor (${diskRule})`,
      `fits the ${best.id} tier (${best.vcpu} vCPU / ${best.ramGb} GB / ${best.diskGb} GB) with little margin; ` +
        (installed ? "free space up, or move to the next tier up" : "consider the next tier up"),
    );
  }

  return pass("sizing", `${describe}: fits the ${best.id} tier (${diskRule})`);
}

/** True when an A record matches one of this box's own addresses: the local-first comparison, before any third-party lookup. */
export function dnsMatches(aRecords: readonly string[], addrs: readonly string[]): boolean {
  return aRecords.some((a) => addrs.includes(a));
}

export interface DnsCheckOptions {
  domain?: string;
  noIpLookup: boolean;
}

export function checkDns(facts: Facts, opts: DnsCheckOptions): CheckResult {
  const domain = opts.domain ?? facts.domain ?? undefined;
  if (!domain) {
    return warn("dns", "no domain to check; pass --domain <domain>", "pass --domain <domain> to verify its A record");
  }
  if (facts.dnsA === null) {
    return warn(
      "dns",
      `could not resolve an A record for ${domain}`,
      "check the domain is registered and the machine running foxden can reach a DNS resolver",
    );
  }
  if (facts.dnsA.length === 0) {
    return fail("dns", `${domain} does not exist yet, so nobody can open it`, `at whoever sells you the domain, add a record: type A, name ${domain}, value this server's address`)
  }

  if (dnsMatches(facts.dnsA, facts.interfaceAddrs)) {
    return pass("dns", `${domain} → ${facts.dnsA.join(", ")}: matches this server's own interface address`);
  }

  if (facts.lookupPerformed) {
    if (facts.publicIp && facts.dnsA.includes(facts.publicIp)) {
      return pass(
        "dns",
        `${domain} → ${facts.dnsA.join(", ")}: matches this server's public IP (${facts.publicIp}, via checkip.amazonaws.com); server is behind NAT`,
      );
    }
    return fail(
      "dns",
      `${domain} → ${facts.dnsA.join(", ")}: matches neither this server's interfaces nor its public IP${
        facts.publicIp ? ` (${facts.publicIp})` : " (lookup failed)"
      }`,
      `point ${domain}'s A record at this server's public IP, or fix the NAT/interface mismatch`,
    );
  }

  if (opts.noIpLookup) {
    return warn(
      "dns",
      `${domain} → ${facts.dnsA.join(", ")}: no interface on this server matches, and --no-ip-lookup skipped the public-IP fallback`,
      "re-run without --no-ip-lookup to check this server's public IP (via checkip.amazonaws.com), or verify manually",
    );
  }

  return warn(
    "dns",
    `${domain} → ${facts.dnsA.join(", ")}: no interface on this server matches (could be NAT)`,
    "re-run to let doctor check this server's public IP via checkip.amazonaws.com, or verify manually",
  );
}

/** Egress to the registry this install pulls from: ghcr.io, or the `<X>_REGISTRY` mirror it names. The id stays. */
export function checkEgressGhcr(facts: Facts, manifest: Manifest): CheckResult {
  const url = `${registryUrl(facts.egressRegistry ?? "ghcr.io")}/v2/`;
  if (facts.egressGhcrReachable) return pass("egress-ghcr", `${url} reachable`);
  return fail(
    "egress-ghcr",
    `could not reach ${url}`,
    `check outbound egress to it; ${manifest.title}'s images are pulled from there and init/update cannot proceed without it`,
  );
}

// The backup keys an install leaves to the operator. Only manifest-`unmanaged` rows are asked about. The MONITOR_* keys
// are not among them: the script that reads them (`deploy/monitor.sh`) is not part of an install.
const BACKUP_WARN_ENV_KEYS = ["BACKUP_PASSPHRASE_FILE", "BACKUP_RCLONE_REMOTE", "BACKUP_ALERT_CMD"];

/** The `.env` keys an install cannot run without. Derived and pinned rows are foxden's own bookkeeping, absent on a
 * hand-deployed stack, so they warn rather than read as a broken install. The first-run setup token
 * (`setupLink.tokenKey`) is neither: it opens `/setup` only while the product has no admin, so a box set up long ago
 * (or deployed by workflow) runs fine without it and it is never listed. */
export function requiredEnvKeys(
  manifest: Manifest,
  off: (profile: string | undefined) => boolean = () => false,
): { hard: string[]; soft: string[] } {
  const hard: string[] = [];
  const soft: string[] = [];
  for (const row of manifest.env) {
    if (row.key === manifest.setupLink?.tokenKey) continue;
    if ((row.kind === "generated" || row.kind === "prompted" || row.kind === "derived") && off(row.profile)) continue;
    if (row.kind === "generated") hard.push(row.key);
    else if (row.kind === "prompted" && !row.optional) hard.push(row.key);
    // A first-boot address (`initialOnly`) is read only until the product has its admin, and may be removed after.
    else if (row.kind === "derived" && row.initialOnly) continue;
    // A row pinned to blank (COMPOSE_PROFILES, for a product with no profile) is met by a file that does not carry it.
    else if (row.kind === "fixed" && row.value === "") continue;
    else if (row.kind === "derived" || row.kind === "fixed" || row.kind === "immutable") soft.push(row.key);
  }
  return { hard, soft };
}

/** Secrets init generates that nothing can regenerate: every `hex32` row (a bcrypt hash is re-derivable). */
function escrowKeys(manifest: Manifest): string[] {
  return manifest.env
    .filter((row) => row.kind === "generated" && (row.gen === "hex32" || row.secret === true))
    .map((row) => row.key);
}

export function checkEnvFile(facts: Facts, manifest: Manifest, ledger?: readonly RetiredKey[]): CheckResult {
  if (!facts.envFileExists && facts.suiteContainer) {
    // In the suite container the product's env lives inside it, beside the product's own user (packages/suite).
    return pass("env-file", `${manifest.title} runs in the suite container ${facts.suiteContainer.container}, with its env file inside it`);
  }
  if (!facts.envFileExists) {
    return warn("env-file", `${manifest.title} is not installed here yet (no .env)`, "run `foxden install` to install it");
  }

  const { hard, soft } = requiredEnvKeys(manifest, (profile) => profileOff(facts, profile));
  const isSet = (key: string): boolean => !!facts.envValues[key]?.trim();
  // A renamed key's old line is still honoured by the product (an old BETTER_AUTH_SECRET read as APP_SECRET), so a
  // box still on the old name is not missing the secret.
  const heldUnderOldName = (key: string): boolean =>
    [...retiredKeysOf(manifest, ledger).values()].some((row) => typeof row.fate !== "string" && renamedTargets(row.fate).includes(key) && isSet(row.key));
  const missing = hard.filter((key) => !isSet(key) && !heldUnderOldName(key));
  if (missing.length > 0) {
    return fail(
      "env-file",
      `${manifest.title}'s settings lack ${missing.join(", ")}, which it needs`,
      `foxden install ${manifest.word} writes what is missing and keeps everything else`,
    );
  }

  const modeOk = facts.envFileMode === null || (facts.envFileMode & 0o777) === 0o600;
  if (!modeOk) {
    return warn(
      "env-file",
      `.env has every required key but its mode is ${((facts.envFileMode ?? 0) & 0o777).toString(8)}, not 0600`,
      "chmod 600 .env",
    );
  }

  const missingSoft = soft.filter((key) => !facts.envValues[key]?.trim());
  if (missingSoft.length > 0) {
    return advise(
      "env-file",
      `.env has every secret and answer, but not the value(s) foxden pins: ${missingSoft.join(", ")}`,
      "this install predates foxden (deployed by hand): `foxden install` on it would add them; nothing is broken",
    );
  }

  const unmanaged = new Set(manifest.unmanaged);
  const missingWarn = BACKUP_WARN_ENV_KEYS.filter((key) => unmanaged.has(key) && !facts.envValues[key]?.trim());
  if (missingWarn.length > 0) {
    return advise(
      "env-file",
      `.env is complete but missing backup var(s): ${missingWarn.join(", ")}`,
      `set ${missingWarn.join(", ")} to enable off-site backups and alerting (optional)`,
    );
  }

  return pass("env-file", ".env present, mode 0600, all required keys set");
}

/** The STACK_NAME three-way check (decision C): manifest constant vs the install's `.env` vs the running compose
 * project. Disagreement is a fail, never a fix: the CLI only reports it. */
export function checkStackName(facts: Facts, manifest: Manifest): CheckResult {
  const manifestName = manifest.stack.name;

  // Nothing installed, so there is no third name. This failed on bare boxes, quoting an unrelated compose project
  // and advising alignment of a non-existent .env.
  if (!facts.envFileExists) {
    return pass("stack-name", `nothing installed here yet; the manifest's "${manifestName}" is the only name in play`);
  }
  const envName = facts.envValues.STACK_NAME?.trim() || null;
  const runningName = facts.composeProjectLabel;

  const seen = [manifestName, envName, runningName].filter((n): n is string => n !== null);
  if (new Set(seen).size <= 1) {
    return pass("stack-name", `manifest, .env and the running compose project agree: "${manifestName}"`);
  }

  return fail(
    "stack-name",
    `manifest="${manifestName}", .env STACK_NAME="${envName ?? "(unset)"}", running compose project="${
      runningName ?? "(nothing running)"
    }": disagreement`,
    "a mismatched STACK_NAME orphans the data volume on the next deploy; inspect with `docker volume ls` and align .env's STACK_NAME to the running project before redeploying",
  );
}

export function checkHealth(facts: Facts, manifest: Manifest): CheckResult {
  if (facts.healthResult === null) {
    if (!facts.envFileExists) {
      return warn(
        "health",
        `${manifest.title} is not installed here yet, so there is nothing to ask at ${manifest.health.url}`,
        `foxden install ${manifest.word}`,
      );
    }
    return fixedBy(
      fail("health", `${manifest.title} does not answer (${manifest.health.url})`, `foxden restart ${manifest.word}, and if that does not help: foxden logs ${manifest.word} --errors`),
      "restart", manifest.word,
    );
  }
  const { ok, db, version } = facts.healthResult;
  const versionText = version ?? "(none)";
  // Only Arctic's health route reports its database; "db=undefined" on a Fennec box read as a finding it was not.
  const dbText = db === undefined ? "" : `db=${String(db)}, `;
  if (!ok) {
    return fixedBy(
      fail("health", `${manifest.title} answers, but says it is not well (${dbText}version=${versionText})`, `foxden logs ${manifest.word} --errors says why; foxden restart ${manifest.word} starts it again`),
      "restart", manifest.word,
    );
  }
  return pass("health", `ok, ${dbText}version=${versionText}`);
}

/** How many schedules run this product's backup, across every place a Debian box can hold one. Two is worse than none:
 * CRM's backup ran twice nightly and corrupted itself from schedules in BOTH `/etc/cron.d/codefox-crm-backup` and the
 * crontab, while `crontab -l` alone called the box unscheduled and sent the operator to `init --resume` (audit 13 F3). */
export function checkBackupCron(facts: Facts, manifest: Manifest): CheckResult {
  // Older callers carry only the boolean; fall back rather than report an unscheduled box.
  const schedules = facts.backupCronSchedules ?? (facts.cronContainsBackup ? [{ source: "crontab -l", line: manifest.backup.script }] : []);
  // A duplicate is the same run scheduled twice. The script run in another mode (Cape's `--recordings` every 15
  // minutes beside its hourly database backup) is a different job, and was failing this row as a duplicate.
  const runs = new Map<string, CronSchedule[]>();
  for (const schedule of schedules) {
    const key = backupInvocation(schedule.line, manifest.backup.script);
    runs.set(key, [...(runs.get(key) ?? []), schedule]);
  }
  const twice = [...runs.entries()].find(([, found]) => found.length > 1);
  if (twice) {
    const [run, found] = twice;
    return fail(
      "backup-cron",
      `${run} is scheduled ${found.length} times: ${found.map((sc) => sc.source).join(", ")}`,
      "delete all but one. Two schedules mean two concurrent runs of the same backup script, which corrupt each other's artifact. This exact duplicate is what broke CRM's nightly backup",
    );
  }
  if (schedules.length === 1) {
    return pass("backup-cron", `${schedules[0]!.source} runs ${manifest.backup.script}`);
  }
  if (schedules.length > 1) {
    return pass("backup-cron", `${[...new Set(schedules.map((sc) => sc.source))].join(", ")} runs ${schedules.length} different jobs: ${[...runs.keys()].join(", ")}`);
  }
  return warn(
    "backup-cron",
    "its nightly backup is not scheduled",
    `foxden install ${manifest.word} --reapply   schedules it again, and keeps everything else`,
  );
}

/** The run a cron line starts: the script and its arguments, without the schedule fields or the output redirect. */
function backupInvocation(line: string, script: string): string {
  const at = line.indexOf(script);
  if (at < 0) return script;
  const from = line.slice(at);
  const end = from.search(/\s*(?:\d?>|\||&&|;)/);
  return (end < 0 ? from : from.slice(0, end)).trim().replace(/\s+/g, " ");
}

/** A schedule that exists proves nothing ran; `backup --schedule` already computed artifact age (audit 16 HIGH 7). */
export function checkBackupFresh(facts: Facts, manifest: Manifest): CheckResult {
  const intervalHours = cronIntervalHours(manifest.backup.cron);
  const newest = facts.backupArtifactMtimeMs ?? null;
  if (newest === null) {
    // Nothing to be stale before an install; `env-file`/`health` say that.
    if (!facts.envFileExists) return pass("backup-fresh", `${manifest.title} is not installed here yet; no artifact to age`);
    // Day one: an install younger than its first scheduled run has nothing to back up yet, which is not a finding
    // (launch test). The `.env` is written by the install; once a run is overdue, the warning below.
    // Only with a schedule to run it: without one, `backup-cron` says so and nothing runs tonight.
    const since = facts.envFileMtimeMs ?? null;
    const scheduled = (facts.backupCronSchedules?.length ?? 1) > 0;
    if (scheduled && since !== null && (facts.nowMs ?? Date.now()) - since <= intervalHours * 1.5 * 3_600_000) {
      return advise("backup-fresh", `no backup yet in ${manifest.installDir}/backups: the first runs tonight at ${cronClock(manifest.backup.cron)}`);
    }
    return fixedBy(
      warn("backup-fresh", `${manifest.title} has never been backed up, though it should be every night`, `foxden backup now ${manifest.word} makes one and says what goes wrong`),
      "backup", "now", manifest.word,
    );
  }
  const ageHours = Math.max(0, ((facts.nowMs ?? Date.now()) - newest) / 3_600_000);
  const age = ago(ageHours * 3_600_000);
  if (ageHours <= intervalHours * 1.5) return pass("backup-fresh", `last backed up ${age} (cron: ${manifest.backup.cron})`);
  const late = ageHours <= intervalHours * 3 ? warn : fail;
  return fixedBy(
    late("backup-fresh", `${manifest.title} was last backed up ${age}, though it should be every night`, `foxden backup now ${manifest.word} makes one and says what goes wrong`),
    "backup", "now", manifest.word,
  );
}

/** A daily cron's time of day, `35 1 * * *` as "01:35"; any other line as written. */
export function cronClock(cron: string): string {
  const m = cron.match(/^(\d{1,2}) (\d{1,2}) \* \* \*$/);
  if (!m) return cron;
  return `${m[2]!.padStart(2, "0")}:${m[1]!.padStart(2, "0")}`;
}

/** `*` in day-of-month and day-of-week => daily; anything else is called weekly rather than parsing cron fully. */
export function cronIntervalHours(cron: string): number {
  const fields = cron.trim().split(/\s+/);
  if (fields.length < 5) return 24;
  const [, , dom, , dow] = fields;
  return dom === "*" && dow === "*" ? 24 : 24 * 7;
}

/** A backup nobody can decrypt: the `.env`-named passphrase file is the only thing that opens every existing
 * artifact. `backup --now` refuses without it; doctor tells the operator before the night they need it. */
export function checkBackupPassphrase(facts: Facts, manifest: Manifest): CheckResult {
  const named = facts.envValues.BACKUP_PASSPHRASE_FILE?.trim() ?? "";
  if (!facts.envFileExists) return pass("backup-passphrase", `${manifest.title} is not installed here yet; init generates the passphrase file`);
  if (named === "") {
    return fail(
      "backup-passphrase",
      "BACKUP_PASSPHRASE_FILE is unset: backups would be written UNENCRYPTED",
      "set BACKUP_PASSPHRASE_FILE to a root-only 0600 file holding the passphrase (`foxden install` generates one), then re-run `foxden backup now`",
    );
  }
  if (facts.backupPassphraseFileExists === false) {
    return fail(
      "backup-passphrase",
      `BACKUP_PASSPHRASE_FILE=${named} does not exist on this server`,
      "restore that file from your escrow: every existing artifact is encrypted with it. A new passphrase will NOT open the old artifacts",
    );
  }
  return pass("backup-passphrase", `encrypted with ${named}`);
}

/** Secrets generated on this box are unrecoverable if it is lost: a warning while foxden has no escrow story (§16).
 * Which secrets is the manifest's business: naming AUTH_SECRET to a Fennec operator was wrong. */
export function checkEscrowWarning(facts: Facts, manifest: Manifest): CheckResult {
  const keys = escrowKeys(manifest);
  if (keys.length === 0) {
    return pass("escrow-warning", `${manifest.title} generates no local-only secret`);
  }
  if (!facts.envFileExists) {
    return pass(
      "escrow-warning",
      `nothing generated yet: init will create ${keys.join(", ")} on this server; copy them into your secret manager once it has`,
    );
  }
  return advise(
    "escrow-warning",
    `${keys.join(", ")} are generated locally and unrecoverable if this server's .env is lost`,
    "copy them out of .env into your own secret manager: the database backup does not contain them, and nothing can regenerate them",
  );
}

/** Every host-* row, or one warn saying why the block is empty. docker-present/docker-version keep running against
 * the legacy `facts.dockerVersion` string other checks rely on. */
function hostChecks(host: HostFacts | null): CheckResult[] {
  if (!host) {
    return [
      warn(
        "host-facts",
        "could not gather host facts (uname/ldd/os-release all failed)",
        "re-run over ssh as root, or confirm this really is a Linux server",
      ),
    ];
  }
  return [
    checkOsSupported(host),
    checkPkgManagerKnown(host),
    checkInitSupported(host),
    checkArchSupported(host),
    checkLibcKnown(host),
    checkContainerRuntime(host),
    checkComposePresent(host),
    checkCgroupsV2(host),
    checkNetworkStack(host),
    checkVirtHint(host),
  ];
}

/** R11: bot-identity session age. Warn 4 days before the wall (day 10 of 14), fail on/past it. The file's mtime is the
 * last confirmed live Google session (bot-service `lastAuth.ts`): a Connect sign-in writes it, and so does every
 * session-keeper pass that finds the session live or signs it back in, so a healthy bot reads young. A missing file
 * warns with the same self-heal fix: a fresh install has no auth file until handover. */
function checkBotSessionAge(facts: Facts, manifest: Manifest): CheckResult {
  const cfg = manifest.botIdentity;
  if (!cfg) return pass("bot-session-age", `${manifest.title} declares no bot identity`);
  const fix = `re-authenticate the bot's Google account from the app's Connect page`;
  if (facts.botAuthFileMissing) {
    // Only a confirmed Google session writes the record (bot-service lastAuth.ts): a Zoom one
    // says nothing about Google's wall, and no session at all is a guest join.
    return warn(
      "bot-session-age",
      `no confirmed Google session recorded at ${cfg.sessionAgeCheckPath}; until there is one the bot joins Meet as a guest`,
      fix,
    );
  }
  if (facts.botAuthAgeDays === null) {
    return warn(
      "bot-session-age",
      `${manifest.title} not installed here yet (nothing at ${cfg.sessionAgeCheckPath})`,
      "run `foxden install` and complete the bot-identity handover",
    );
  }
  const age = facts.botAuthAgeDays;
  const ageText = `${age.toFixed(1)}d`;
  if (age >= cfg.maxAgeDays) {
    return fail(
      "bot-session-age",
      `bot session was last confirmed ${ageText} ago, past the ${cfg.maxAgeDays}-day wall`,
      fix,
    );
  }
  const warnAt = cfg.maxAgeDays - 4;
  if (age >= warnAt) {
    return warn(
      "bot-session-age",
      `bot session was last confirmed ${ageText} ago, ${(cfg.maxAgeDays - age).toFixed(1)}d until the ${cfg.maxAgeDays}-day wall`,
      fix,
    );
  }
  return pass("bot-session-age", `bot session last confirmed ${ageText} ago (wall at ${cfg.maxAgeDays}d)`);
}

/** R13: enrichment provider probe. An unset key passes with a note, the product hides its enrich button. */
function checkEnrichmentProvider(facts: Facts, manifest: Manifest): CheckResult {
  const svc = manifest.services?.find((s) => s.id === "enrichment");
  if (!svc) return pass("enrichment-provider", `${manifest.title} declares no enrichment service`);
  const envKey = svc.sovereignty.operatorSupplied?.envKeys?.[0];
  if (!envKey) return pass("enrichment-provider", `${manifest.title} enrichment is codefox- or none-only`);
  if (!facts.envFileExists) {
    return warn(
      "enrichment-provider",
      `${manifest.title} is not installed here yet`,
      "run `foxden install`",
    );
  }
  const probe = facts.enrichmentProbe;
  if (!probe) {
    return pass(
      "enrichment-provider",
      `${envKey} unset: enrichment hidden in the app UI (${svc.sovereignty.none?.degrade ?? "no-op"})`,
    );
  }
  const fix = `check ${envKey}; see ${svc.label} sovereignty in \`foxden install --list ${manifest.word}\``;
  switch (probe.status) {
    case "valid":
      return pass(
        "enrichment-provider",
        `${envKey} probed OK${probe.credits === null ? "" : ` (${probe.credits} credits)`}`,
      );
    case "low-credits":
      return warn(
        "enrichment-provider",
        `${envKey} valid but only ${probe.credits ?? 0} credits left; top up before running enrichment at scale`,
        `top up the ${svc.label} account`,
      );
    case "invalid":
      return warn("enrichment-provider", `${envKey} rejected by the provider (401/403)`, fix);
    case "unreachable":
      return warn(
        "enrichment-provider",
        `could not reach the ${svc.label} API (network or provider outage)`,
        "check outbound HTTPS, or retry later",
      );
  }
}

/** Every check `services[].doctorChecks` may name, by id. */
const SERVICE_CHECKS: Record<string, (facts: Facts, manifest: Manifest) => CheckResult> = {
  "bot-session-age": checkBotSessionAge,
  "enrichment-provider": checkEnrichmentProvider,
};

// R12: email deliverability: SPF/DKIM/DMARC + Resend webhook registration. All four skip silently when the manifest
// opts out (`email.used !== true`), or when mail is optional for the product and its key is unset: a box that
// sends nothing has no domain to get wrong. Every other branch carries an actionable fix (§4.7), not a URL to google.

/** Why the email checks do not apply to this box, or null when they do. */
function emailSkipReason(facts: Facts, manifest: Manifest): string | null {
  const email = manifest.email;
  if (!email?.used) return `${manifest.title} sends no outbound mail; check skipped`;
  if (!emailInScope(manifest, facts.envValues)) {
    return `${manifest.title}'s outbound mail is off (${email.resendApiKeyEnv} unset); check skipped`;
  }
  return null;
}

/** True on `v=spf1 ...` (RFC 7208 §4.5). Case-insensitive. */
function isSpfRecord(record: string): boolean {
  return /^v=spf1(\s|$)/i.test(record.trim());
}

function checkEmailSpf(facts: Facts, manifest: Manifest): CheckResult {
  const skip = emailSkipReason(facts, manifest);
  if (skip !== null) return pass("email-spf", skip);
  const domain = facts.emailSendingDomain;
  if (!domain) {
    return warn(
      "email-spf",
      "no sending domain known; set the email.sendingDomainEnv value in .env, or pass --domain",
      "fill the manifest's sendingDomainEnv value (or --domain), then re-run",
    );
  }
  if (facts.emailSpfTxt === null) {
    return warn(
      "email-spf",
      `could not resolve TXT records for ${domain}`,
      "check the machine running foxden can reach a DNS resolver and the domain is registered",
    );
  }
  const spf = facts.emailSpfTxt.filter(isSpfRecord);
  if (spf.length === 0) {
    return fail(
      "email-spf",
      `no SPF (v=spf1) TXT record on ${domain}; mail from ${manifest.title} will be marked as spoofed`,
      `publish a TXT record on ${domain}, e.g. "v=spf1 include:resend.com -all"`,
    );
  }
  if (spf.length > 1) {
    // RFC 7208 §3.2: multiple SPF records is invalid; evaluators MUST return PermError, so mail hard-fails.
    return fail(
      "email-spf",
      `${spf.length} SPF records on ${domain}: RFC 7208 requires exactly one; evaluators return PermError`,
      "merge the SPF records into a single TXT record",
    );
  }
  const record = spf[0]!;
  // `+all` (or bare `all`) lets any host send as this domain: it defeats SPF entirely.
  if (/(?:^|\s)\+?all(?:\s|$)/i.test(record) && !/(?:^|\s)[-~?]all(?:\s|$)/i.test(record)) {
    return fail(
      "email-spf",
      `SPF on ${domain} ends in "+all" (permissive): any host may spoof as ${domain}`,
      'change the final mechanism to "-all" (strict) or "~all" (soft-fail)',
    );
  }
  return pass("email-spf", `SPF on ${domain}: ${record}`);
}

function checkEmailDkim(facts: Facts, manifest: Manifest): CheckResult {
  const skip = emailSkipReason(facts, manifest);
  if (skip !== null) return pass("email-dkim", skip);
  const selectors = manifest.email?.dkimSelectors ?? [];
  if (selectors.length === 0) {
    return pass("email-dkim", `${manifest.title}'s manifest declares no DKIM selector; check skipped`);
  }
  const domain = facts.emailSendingDomain;
  if (!domain) {
    return warn(
      "email-dkim",
      "no sending domain known; cannot resolve <selector>._domainkey.<domain>",
      "fill the manifest's sendingDomainEnv value (or --domain), then re-run",
    );
  }
  const missing: string[] = [];
  const empty: string[] = [];
  const present: string[] = [];
  const unresolved: string[] = [];
  for (const sel of selectors) {
    const rec = facts.emailDkimTxt[sel];
    if (rec === undefined || rec === null) {
      // The lookup never answered: that is "could not check", not "no record".
      unresolved.push(sel);
    } else if (rec.length === 0) {
      missing.push(sel);
    } else if (!rec.some((r) => /(?:^|;\s*)p=/.test(r))) {
      // No `p=` tag is a stub; MTAs read the key as revoked (RFC 6376 §3.6.1).
      empty.push(sel);
    } else {
      present.push(sel);
    }
  }
  if (present.length === selectors.length) {
    return pass("email-dkim", `DKIM ${selectors.map((s) => `${s}._domainkey.${domain}`).join(", ")} present`);
  }
  if (empty.length > 0) {
    return fail(
      "email-dkim",
      `DKIM selector(s) ${empty.join(", ")} on ${domain} have no p= tag; MTAs treat this as a revoked key`,
      "re-publish the DKIM record with the public key your provider issued",
    );
  }
  if (missing.length === 0) {
    return warn(
      "email-dkim",
      `could not resolve ${unresolved.map((s) => `${s}._domainkey.${domain}`).join(", ")}`,
      "check the machine running foxden can reach a DNS resolver and the domain is registered",
    );
  }
  return fail(
    "email-dkim",
    `no DKIM record at ${missing.map((s) => `${s}._domainkey.${domain}`).join(", ")}`,
    `publish the DKIM record your email provider issued for ${manifest.title}`,
  );
}

function checkEmailDmarc(facts: Facts, manifest: Manifest): CheckResult {
  const skip = emailSkipReason(facts, manifest);
  if (skip !== null) return pass("email-dmarc", skip);
  const domain = facts.emailSendingDomain;
  if (!domain) {
    return warn(
      "email-dmarc",
      "no sending domain known; cannot resolve _dmarc.<domain>",
      "fill the manifest's sendingDomainEnv value (or --domain), then re-run",
    );
  }
  if (facts.emailDmarcTxt === null) {
    return warn(
      "email-dmarc",
      `could not resolve _dmarc.${domain}`,
      "check the machine running foxden can reach a DNS resolver and the domain is registered",
    );
  }
  const dmarc = facts.emailDmarcTxt.filter((r) => /^v=dmarc1(\s|;|$)/i.test(r.trim()));
  if (dmarc.length === 0) {
    return fail(
      "email-dmarc",
      `no DMARC (v=DMARC1) record at _dmarc.${domain}`,
      `publish "v=DMARC1; p=quarantine; rua=mailto:dmarc@${domain}" as TXT on _dmarc.${domain}`,
    );
  }
  const record = dmarc[0]!;
  const p = /(?:^|;\s*)p=(none|quarantine|reject)\b/i.exec(record)?.[1]?.toLowerCase();
  if (p === "none") {
    return warn(
      "email-dmarc",
      `DMARC on ${domain} is monitor-only (p=none): receivers report but do not enforce`,
      "move to p=quarantine once your Resend/SMTP reports are clean",
    );
  }
  return pass("email-dmarc", `DMARC on ${domain}: p=${p ?? "(unset)"}`);
}

function checkEmailWebhookRegistered(facts: Facts, manifest: Manifest): CheckResult {
  const skip = emailSkipReason(facts, manifest);
  const email = manifest.email;
  if (skip !== null || !email) return pass("email-webhook-registered", skip ?? `${manifest.title} sends no outbound mail; check skipped`);
  if (!email.resendApiKeyEnv || !email.webhookCallbackPath) {
    return pass(
      "email-webhook-registered",
      `${manifest.title} does not consume Resend delivery events; check skipped`,
    );
  }
  if (facts.emailResendWebhooks === null) {
    // No key in .env, or SMTP is the backend. R12: the SMTP path silently loses delivery/bounce evidence, so warn.
    return advise(
      "email-webhook-registered",
      `RESEND_API_KEY is not set; bounce/delivery evidence is not captured (SMTP path or no email backend)`,
      `set ${email.resendApiKeyEnv} in .env, register a webhook in the Resend dashboard, set RESEND_WEBHOOK_SECRET to its signing secret, then \`foxden restart\``,
    );
  }
  if (!facts.emailResendWebhooks.ok) {
    if (facts.emailResendWebhooks.kind === "http") {
      return warn(
        "email-webhook-registered",
        `Resend API answered ${facts.emailResendWebhooks.status} to list webhooks: bad key or scope`,
        `verify ${email.resendApiKeyEnv} in .env and its permissions in the Resend dashboard`,
      );
    }
    return warn(
      "email-webhook-registered",
      `could not reach Resend to list webhooks: ${facts.emailResendWebhooks.error}`,
      "check outbound HTTPS to api.resend.com and re-run",
    );
  }
  // foxden only LISTS webhooks (adapters/resend.ts); registering one is the operator's, in Resend's dashboard.
  // The route is served on the product's own host, not the sending domain the DNS checks read (Fennec mails as
  // ops@acme.io and answers at crm.acme.io): the `.env` origin `foxden assistant` builds on, through the same gate.
  const originKey = publicOriginKey(manifest);
  const origin = originKey ? originOf(facts.envValues[originKey]) : null;
  const expected = origin ? `${origin}${email.webhookCallbackPath}` : null;
  const registered = facts.emailResendWebhooks.webhooks;
  // A warning, not a failure: mail is sent without it, and only bounce and delivery evidence is missing. As a
  // failure it made a healthy install read as broken once email was set up in Admin (soft-launch test).
  if (registered.length === 0) {
    return warn(
      "email-webhook-registered",
      `no webhooks registered on this Resend key; bounce/delivery evidence will not reach ${manifest.title}`,
      `register a webhook pointing at ${expected ?? `<${originKey ?? "origin"}>${email.webhookCallbackPath}`} in the Resend dashboard, then set RESEND_WEBHOOK_SECRET to its signing secret and \`foxden restart\``,
    );
  }
  if (expected && !registered.some((w) => w.endpoint === expected)) {
    return warn(
      "email-webhook-registered",
      `Resend has webhooks (${registered.map((w) => w.endpoint).join(", ")}) but none point at ${expected}`,
      `register a webhook at ${expected} in the Resend dashboard, then set RESEND_WEBHOOK_SECRET to its signing secret and \`foxden restart\``,
    );
  }
  const match = expected ? registered.find((w) => w.endpoint === expected) : registered[0]!;
  const hook = `webhook ${match!.id} → ${match!.endpoint}`;
  // Both products verify every event against this secret and refuse all of them while it is unset (Corsac answers 501,
  // Fennec 503), so a registered webhook alone captures nothing. Presence only: the value never reaches a row.
  const secretEnv = "RESEND_WEBHOOK_SECRET" satisfies keyof typeof resendShape;
  if (!facts.envValues[secretEnv]?.trim()) {
    return warn(
      "email-webhook-registered",
      `${hook}, but ${secretEnv} is not set: ${manifest.title} refuses every delivery event Resend posts`,
      `copy the webhook's signing secret from the Resend dashboard into ${secretEnv} in .env, then \`foxden restart\``,
    );
  }
  return pass("email-webhook-registered", `${hook}; ${secretEnv} set`);
}

/** `mcp-connected`: is Claude Code on this machine pointed at the `codefox` gateway at this box's address? Null when
 * `claude` could not be run, so a non-user is not warned. Never a fail: an unwired session is a convenience missing. */
export function checkMcpConnected(facts: Facts): CheckResult | null {
  const mcp = facts.mcp;
  if (!mcp) return null;
  const where = "read from this machine's Claude Code, not the server";
  // `claude mcp list` ran past its budget: a fixed row, not a vanished one; a report that loses rows when the laptop is slow is a different report.
  if ("timedOut" in mcp) {
    return warn("mcp-connected", `could not read Claude Code in time: \`claude mcp list\` did not answer within ${mcp.timedOut}s (${where})`, "foxden assistant status");
  }
  const { gateway } = mcp;
  const held = gateway.name in mcp.registered;
  // Retired per-product entries no longer answer a client; named so the person can let them go, never a failure.
  const retired = RETIRED_MCP_SERVERS.map((s) => s.name).filter((name) => name in mcp.registered);
  const retiredNote = retired.length > 0 ? `; retired per-app entries still held: ${retired.join(", ")} (foxden assistant remove --all, then foxden assistant add)` : "";
  // No Admin on this box, so no gateway address to compare: one Claude holds is taken as it is.
  if (gateway.url === null) {
    if (held) return pass("mcp-connected", `${gateway.name} gateway registered${retiredNote} (${where})`);
    return pass("mcp-connected", `no Admin on this server to point Claude at; foxden assistant add --origin https://<admin host> connects ${gateway.name}${retiredNote} (${where})`);
  }
  // The one fix the loop may run today (plan §10 D-E): local-only, no operator value, idempotent. A literal, not the prose split.
  const fixCommand = { argv: ["assistant", "add"], idempotent: true } as const;
  if (!held) return { ...advise("mcp-connected", `the ${gateway.name} gateway is not in Claude Code${retiredNote} (${where})`, "foxden assistant add"), fixCommand };
  const holds = mcp.registered[gateway.name];
  if (holds !== null && holds !== gateway.url) {
    return { ...warn("mcp-connected", `${gateway.name} points at ${holds}, this server says ${gateway.url}${retiredNote} (${where})`, "foxden assistant add"), fixCommand };
  }
  return pass("mcp-connected", `${gateway.name} gateway registered at this server's address${retiredNote} (${where})`);
}

/** `stack-files`: which copies of the staged stack files this box runs (`stack/shipped.ts`). Warns only for a copy an
 * earlier release carried: the box missed a fix this binary has (Arctic's pre-#896 disk guard pruned rollback images
 * daemon-wide). A copy no release carried passes: re-staging would overwrite an edit or roll a deploy back. No row when
 * nothing staged is on the box. */
export function checkStackFiles(facts: Facts, manifest: Manifest): CheckResult | null {
  const files = facts.stackFiles;
  if (!files || files.length === 0) return null;
  const older: string[] = [];
  const unknown: string[] = [];
  for (const file of files) {
    const copy = classifyCopy(manifest.id, file.path, file.sha256);
    if (copy.state === "older") older.push(`${file.path} (as releases up to ${copy.release} staged it)`);
    else if (copy.state === "unknown") unknown.push(file.path);
  }
  const leftAlone =
    unknown.length === 0
      ? ""
      : `; ${unknown.join(", ")} ${unknown.length === 1 ? "matches" : "match"} no copy foxden shipped (edited on the server, or newer than this binary), left alone`;
  if (older.length === 0) {
    return pass("stack-files", `${files.length - unknown.length} of ${files.length} staged files match this binary's copies${leftAlone}`);
  }
  const installDir = manifest.installDir === loadManifest(manifest.id).installDir ? "" : ` --install-dir ${manifest.installDir}`;
  return warn(
    "stack-files",
    `${older.length === 1 ? "a staged file is" : `${older.length} staged files are`} older than this binary's copies: ${older.join(", ")}${leftAlone}`,
    `re-stage them: \`foxden install ${manifest.word}${installDir}\` rewrites every staged file, edits included; \`foxden update foxden\` first if a newer foxden exists`,
  );
}

/** ` --install-dir <dir>` when the install is not where the manifest puts it, so a printed command runs as written. */
function installDirFlag(manifest: Manifest): string {
  return manifest.installDir === loadManifest(manifest.id).installDir ? "" : ` --install-dir ${manifest.installDir}`;
}

/** How a product's data reaches `want`: the upgrade commands where this release has a script for it, else the honest
 * absence of one. The same words in doctor, `foxden db status` and `foxden install`'s refusal. */
export function pgUpgradeFix(manifest: Manifest, data: number, want: number): string {
  if (data > want) {
    return `the compose file went back below the data's major; deploy (or \`foxden update --tag\`) a build whose compose file runs Postgres ${data}: a server never reads a newer major's data`;
  }
  const cmds = upgradeCommands(displayWord(manifest.id), manifest.id);
  if (cmds === null) {
    return `no upgrade script in this release covers ${manifest.title}: keep its compose file on Postgres ${data}, or restore a backup into a fresh Postgres ${want} install (\`foxden backup restore\`)`;
  }
  const dir = installDirFlag(manifest);
  return `move the data to Postgres ${want}: \`${cmds.dryRun}${dir}\` (dry run: preconditions and plan), then \`${cmds.apply}${dir}\` (${manifest.title} is down for the dump, copy and restore)`;
}

/**
 * `db-major`: does the data directory hold the major the box's compose file runs? A mismatch is a fail: the next `up
 * -d` (a restart, an update, an automatic update) recreates `db` on an image that refuses the data, and the updater's
 * rollback runs inside that same `db`. No row without a database to read.
 */
export function checkDbMajor(facts: Facts, manifest: Manifest): CheckResult | null {
  const db = facts.db;
  // On the box's server the compose file's own `db` image is not what runs; `box-postgres` judges that server.
  if (!db || db.box) return null;
  const id = "db-major";
  if (db.dataMajor === null) {
    if (!db.container) return pass(id, `no ${manifest.title} database yet: it starts on the compose file's ${db.composeMajor === null ? "image" : `Postgres ${db.composeMajor}`}`);
    return warn(id, `could not read PG_VERSION in ${manifest.title}'s data directory${db.volume ? ` (volume ${db.volume})` : ""}`, "`foxden db status` says what it could read; `foxden logs db` whether the database starts");
  }
  if (db.composeMajor === null) {
    return warn(
      id,
      `${manifest.title}'s data is Postgres ${db.dataMajor}, and which major ${db.composeImage} (${db.composeFile}) runs is unknown here: it is not pulled and foxden does not know the digest`,
      `\`docker pull ${db.composeImage}\` on the server, then \`foxden status --full\` again`,
    );
  }
  if (db.dataMajor === db.composeMajor) {
    return pass(id, `${manifest.title}'s data and ${db.composeFile} are both Postgres ${db.dataMajor}`);
  }
  return fail(
    id,
    `${manifest.title}'s data is Postgres ${db.dataMajor}, and ${db.composeFile} runs Postgres ${db.composeMajor}: the next \`up -d\` (restart, update, automatic update) recreates db on an image that cannot read it, and the updater cannot roll that back`,
    pgUpgradeFix(manifest, db.dataMajor, db.composeMajor),
  );
}

/**
 * `box-postgres`: for a product whose `.env` names BOX_POSTGRES, is the box's one Postgres there, running and healthy?
 * Every product on it stops with it, and none has a `db` of its own to fall back on while the overlay is in
 * COMPOSE_FILE. A missing or stopped server fails; one still starting or reporting unhealthy warns. No row for a
 * product that keeps its own `db`.
 */
export function checkBoxPostgres(facts: Facts, manifest: Manifest): CheckResult | null {
  const db = facts.db;
  if (!db || !db.box) return null;
  const id = "box-postgres";
  const word = displayWord(manifest.id);
  if (!db.container) {
    return fail(
      id,
      `${manifest.title}'s .env names ${db.box} as its database server, and no container of that name is on this server: ${manifest.title} cannot reach its database`,
      `start the server's Postgres with \`bash /opt/foxden-postgres/src/box-postgres.sh up\` (\`foxden install ${word}\` writes that script again); or, to give ${manifest.title} its own db back, \`box-postgres.sh release ${manifest.stack.boxPostgres?.tenant ?? word}\``,
    );
  }
  if (!db.running) {
    return fail(id, `${db.box} is stopped: ${manifest.title}'s database is on it, and so is every other app on this server that uses it`, `docker start ${db.box}`);
  }
  const major = db.serverVersion !== null ? ` (Postgres ${db.serverVersion})` : db.dataMajor !== null ? ` (Postgres ${db.dataMajor})` : "";
  if (db.boxHealth === "unhealthy") {
    return fail(id, `${db.box} is running but its healthcheck fails${major}`, `docker logs ${db.box}`);
  }
  if (db.boxHealth === "starting") {
    return warn(id, `${db.box} is still starting${major}`, "run `foxden status --full` again in a minute");
  }
  return pass(id, `${db.box} is running and healthy${major}; ${manifest.title}'s database is ${db.boxDatabase ?? manifest.stack.boxPostgres?.database ?? "there"}`);
}

/**
 * `db-major-staged`: `foxden install`'s guard, never a doctor row. Restaging an install writes this binary's compose file
 * and then runs `up -d`; when the data is on a different major than that file's image, init refuses before it writes
 * anything, with the upgrade command. Null on a fresh box and wherever either major is unknown.
 */
export function checkDbMajorStaged(facts: Facts, manifest: Manifest): CheckResult | null {
  const db = facts.db;
  if (!db || db.box || db.dataMajor === null || db.staged === null || db.staged.major === null) return null;
  const id = "db-major-staged";
  if (db.dataMajor === db.staged.major) {
    return pass(id, `${manifest.title}'s data is Postgres ${db.dataMajor}, as the compose file this foxden stages runs`);
  }
  return fail(
    id,
    `${manifest.title}'s data is Postgres ${db.dataMajor}, and the compose file this foxden would stage runs Postgres ${db.staged.major}: its \`up -d\` would recreate db on an image that cannot read the data`,
    `${pgUpgradeFix(manifest, db.dataMajor, db.staged.major)}; then run \`foxden install\` again`,
  );
}

/**
 * `db-app-superuser`: does the app log in as a superuser? Every product but Cape still does (its login is the database
 * owner the image made) until its runtime-role change lands (`packages/shared/src/db/roles.mjs`), so this warns and
 * names the product rather than failing a box that runs as designed today. No row when the login could not be read.
 */
export function checkDbAppSuperuser(facts: Facts, manifest: Manifest): CheckResult | null {
  const db = facts.db;
  if (!db || db.appLogin === null || db.appSuperuser === null) return null;
  const id = "db-app-superuser";
  if (!db.appSuperuser) return pass(id, `${manifest.title}'s app connects as ${db.appLogin}, not a superuser`);
  const owner = db.appLogin === db.owner ? ", the database owner" : "";
  return warn(
    id,
    `${manifest.title}'s app connects as ${db.appLogin}${owner}, a superuser: ${manifest.title} is not on a runtime role yet`,
    `nothing to run on the server: the release that moves ${manifest.title} onto its own runtime login (packages/shared/src/db/roles.mjs, as Cape's cape_app) clears this on deploy`,
  );
}

/**
 * `db-drill-image`: does the weekly restore drill start the image the compose file runs (M0a.4)? A drill that falls
 * back to a fixed `postgres:<N>` cannot read a newer major's dump, so it fails every week after an upgrade (or proves
 * an image production does not run). Judged from the script's text; no row when no drill is staged (the backup rows
 * say so).
 */
export function checkDbDrillImage(facts: Facts, manifest: Manifest): CheckResult | null {
  const db = facts.db;
  if (!db || db.drill.state === "absent") return null;
  const id = "db-drill-image";
  const restage = `re-stage the drill: \`foxden install ${manifest.word}${installDirFlag(manifest)}\` (or deploy ${manifest.title})`;
  switch (db.drill.state) {
    case "follows-compose":
      return pass(id, `the restore drill starts the compose file's db image (${db.composeImage})`);
    case "unknown":
      return warn(id, "could not tell which image deploy/restore-verify.sh starts", restage);
    case "hard-coded":
      if (db.composeMajor !== null && db.drill.major !== db.composeMajor) {
        return fail(
          id,
          `the restore drill falls back to postgres:${db.drill.major}, and ${db.composeFile} runs Postgres ${db.composeMajor}: every drill fails, or proves an image production does not run`,
          restage,
        );
      }
      return warn(id, `the restore drill falls back to a fixed postgres:${db.drill.major}; it stops matching at the next major`, restage);
  }
}

/**
 * Retired keys (`@codefox/shared/env/retired.ts`) this `.env` still sets. A warning, never a fail: the product boots
 * on an old file by design, and a rename's old line is still honoured. The row names keys and fates only: a value
 * never reaches the report. For a rename whose new name is unset, removing the old line would take the value with it,
 * so the fix says to move it first.
 */
function checkRetiredKeys(facts: Facts, manifest: Manifest, ledger?: readonly RetiredKey[]): CheckResult | null {
  if (!facts.envFileExists) return null;
  const isSet = (key: string): boolean => (facts.envValues[key]?.trim() ?? "") !== "";
  const still = [...retiredKeysOf(manifest, ledger).values()].filter((row) => isSet(row.key));
  if (still.length === 0) return pass("retired-keys", ".env sets no key the suite has retired");

  const unmoved: string[] = [];
  const named = still.map((row) => {
    if (typeof row.fate === "string") return `${row.key} (${row.fate})`;
    const targets = renamedTargets(row.fate);
    const next = targets.join(" and ");
    const missing = targets.filter((target) => !isSet(target));
    if (missing.length === 0) return `${row.key} (renamed to ${next}, ${targets.length === 1 ? "which is" : "all"} set)`;
    for (const target of missing) unmoved.push(`${target} ← ${row.key}`);
    const notSet = targets.length === 1 ? "which is NOT set" : `${missing.join(" and ")} NOT set`;
    return `${row.key} (renamed to ${next}, ${notSet}; ${manifest.title} still runs on the old line)`;
  });
  const unset = still.map((row) => `foxden settings unset ${row.key}`).join("; ");
  const fix =
    unmoved.length === 0
      ? `remove the line(s): ${unset}`
      : `move the value to its new name first (${unmoved.join(", ")}: \`foxden settings get OLD --reveal | foxden settings set NEW --stdin\`), then ${unset}`;
  return advise("retired-keys", `.env still sets ${still.length} retired key(s): ${named.join(", ")}`, fix);
}

/**
 * `updater-auto`: is the automatic-update loop doing what `.env` says. Warns on a switch that is on while the box
 * updater never armed it, and on a rollback that itself failed (the one outcome the loop stops on). No row for a
 * product without an updater, and for Arctic only the rollback warning: its switch is in the app.
 */
export function checkUpdaterAuto(facts: Facts, manifest: Manifest): CheckResult | null {
  const updater = manifest.updater;
  if (!updater || !facts.envFileExists || facts.updater === undefined) return null;
  const id = "updater-auto";
  const journal = facts.updater?.journal ?? null;
  if (journal?.state === "rollback-failed") {
    return warn(
      id,
      `the last update${journal.tag ? ` (to ${shortTag(journal.tag)})` : ""} failed and so did its rollback: ${manifest.title} may be on neither build, and automatic updates stop until an operator acts`,
      `\`foxden logs updater\` says where it stopped; \`foxden backup restore\` puts a backup back if the database is damaged; a manual \`foxden update\` starts over`,
    );
  }
  if (updater.appId === ARCTIC_APP_ID) return null;
  // A rolled-back or failed update is recorded and nothing else: the loop does not retry that build, and no alert
  // leaves the box, so this row is where an operator who was not watching finds out.
  if (journal?.state === "failed" && journal.changed === false) {
    // Refused before anything changed (no room, the registry, a meeting): the build is not at fault, and no hold is
    // kept (the updater's update.sh), so the next run takes it once the cause is dealt with.
    const to = journal.tag ? ` to ${shortTag(journal.tag)}` : "";
    return warn(
      id,
      `the last ${journal.source === "auto" ? "automatic " : ""}update${to} did not start, and nothing changed${journal.error ? ` (${journal.error})` : ""}`,
      `deal with what it names, then \`foxden update\` runs it again${effectiveValue(facts.envValues[AUTO_UPDATE_KEY] ?? "") === "1" ? "; the hourly check also tries it again on its own" : ""}`,
    );
  }
  if (journal?.state === "rolled-back" || journal?.state === "failed") {
    const to = journal.tag ? ` to ${shortTag(journal.tag)}` : "";
    const back = journal.state === "rolled-back" && journal.prevTag ? `; it is back on ${shortTag(journal.prevTag)}` : "";
    return warn(
      id,
      `the last ${journal.source === "auto" ? "automatic " : ""}update${to} did not go through${back}${journal.error ? ` (${journal.error})` : ""}`,
      `\`foxden logs updater\` says why; \`foxden update\` tries again once a fixed build is out`,
    );
  }
  if (effectiveValue(facts.envValues[AUTO_UPDATE_KEY] ?? "") !== "1") {
    return pass(id, `automatic updates are off (${AUTO_UPDATE_KEY} is not 1)`, "`foxden update --auto on` has the updater apply each new build, snapshot first");
  }
  if (journal === null) {
    return warn(
      id,
      `${AUTO_UPDATE_KEY}=1, but the updater did not answer; nothing is checking for new builds`,
      // Not running, or no row for this product in it: `foxden update` writes the row and starts it.
      `\`foxden update ${manifest.word}\` writes this app's row and starts the updater; \`foxden logs updater\` says why it is down`,
    );
  }
  const auto = journal.auto;
  if (!auto) {
    return warn(id, `${AUTO_UPDATE_KEY}=1, but this updater predates automatic updates; nothing is checking for new builds`, "`foxden update` moves the updater to the current build");
  }
  if (!auto.on) {
    return warn(
      id,
      `${AUTO_UPDATE_KEY}=1, but the updater has not armed its loop${auto.reason ? ` (${auto.reason})` : ""}`,
      `\`foxden update --auto on\` re-arms it and says why not`,
    );
  }
  return pass(id, `automatic updates are on and armed${auto.checkedAt ? `, last checked ${auto.checkedAt}` : ""}`);
}

/**
 * `admin-control`: can Admin's console still change this server's settings. The control service is always on
 * wherever Admin is installed (the ruling), so an Admin that runs without it has a console that shows
 * server settings and changes none: the operator finds that out here, not at the button. Off is one line
 * (`FOXDEN_CONTROL=off`) and passes, named. No row for a product that is not Admin, or when nothing was gathered.
 */
export function checkAdminControl(facts: Facts, manifest: Manifest): CheckResult | null {
  const id = "admin-control";
  if (manifest.id !== ADMIN_ID || !facts.envFileExists || facts.control === undefined) return null;
  if (effectiveValue(facts.envValues["FOXDEN_CONTROL"] ?? "") === "off") {
    return pass(
      id,
      "the console's control service is off (FOXDEN_CONTROL=off in .env); server settings change with the CLI only",
      "take the line out and `foxden restart admin`, and the console can change them again",
    );
  }
  const control = facts.control ?? null;
  if (control === null) {
    return warn(id, "the control service's state could not be read; whether the console can change server settings is unknown", "`foxden settings remote` says which mode the server is in");
  }
  if (control.socket && (control.containerRunning || control.unitActive)) {
    return pass(
      id,
      `the console's control service is listening at ${CONTROL_SOCKET_PATH} (${control.containerRunning ? "Admin's control container" : `unit ${CONTROL_UNIT}`}), so server actions from Admin are on`,
    );
  }
  if (control.socket) {
    return fixedBy(
      warn(id, "Admin cannot change this server's settings: the service that does it for Admin has stopped", "foxden restart admin starts it again"),
      "restart", "admin",
    );
  }
  const where = control.containerRunning || control.unitActive ? "does not answer" : "is not running";
  return warn(id, `Admin can show this server's settings and change none: the service that does it for Admin ${where}`, "foxden update admin brings it, or foxden restart admin where it is already there");
}

/**
 * `people-managed-by`: `PEOPLE_MANAGED_BY=admin` in a product whose manifest has the row hands people to Codefox Admin, and the product refuses to
 * boot without Admin connected: issuer, Admin's origin (or the apex it resolves from), the feed secret, and
 * `ACCESS_ENFORCEMENT=enforce`. Warns naming what is missing. No row for a product without the key, or with it not
 * set to `admin`.
 */
export function checkPeopleManagedBy(facts: Facts, manifest: Manifest): CheckResult | null {
  const key = "PEOPLE_MANAGED_BY";
  if (!facts.envFileExists || !manifest.env.some((row) => row.key === key)) return null;
  if (effectiveValue(facts.envValues[key] ?? "") !== "admin") return null;
  const id = "people-managed-by";
  const effective = Object.fromEntries(Object.entries(facts.envValues).map(([k, v]) => [k, effectiveValue(v)]));
  const missing = [
    ...adminConnectionGaps(effective, ["CODEFOX_AUTH_ISSUER", "CODEFOX_AUTH_FEED_SECRET"]),
    ...(effective.ACCESS_ENFORCEMENT !== "enforce" ? ["ACCESS_ENFORCEMENT=enforce"] : []),
  ];
  if (missing.length === 0) return pass(id, `${key}=admin: Codefox Admin manages ${manifest.title}'s people, and it is connected`);
  return warn(
    id,
    `${key}=admin without ${missing.join(", ")}: ${manifest.title} refuses to start until Codefox Admin is connected and enforcing`,
    `\`foxden install ${manifest.word},admin\` pairs it with Admin; or keep ${manifest.title}'s own People page: \`foxden settings set ${key} ${manifest.id} ${manifest.word}\``,
  );
}

/**
 * `suite-env`: this product against the box's suite record. Silent with no record (nothing was promised). A shared
 * fact the record holds and this product lacks is a note (`foxden settings sync` fills it); one this product holds
 * differently is a warning in plain words: which value wins (the product's own) and how to settle it.
 */
function checkSuiteEnv(facts: Facts, manifest: Manifest): CheckResult | null {
  const id = "suite-env";
  const record = facts.suiteEnv;
  if (!record || !facts.envFileExists || heldFacts(record).length === 0) return null;
  const plan = planSuite(record, [
    { id: manifest.id, name: manifest.name, contract: contractKeys(manifest), env: facts.envValues },
  ]);
  const [conflict] = plan.conflicts;
  if (conflict) {
    const keys = plan.conflicts.map((c) => c.key).join(", ");
    return warn(id, `${manifest.title}'s ${keys} differ${plan.conflicts.length === 1 ? "s" : ""} from ${SUITE_ENV_PATH}`, conflictSentence(conflict));
  }
  const missing = plan.rows.filter((r) => r.state === "fills").map((r) => r.key);
  if (missing.length > 0) {
    return fixedBy(warn(id, `${manifest.title} lacks ${missing.join(", ")}, which the apps here share`, "foxden settings sync gives it to it, and restarts it once"), "settings", "sync");
  }
  return pass(id, `${manifest.title} agrees with ${SUITE_ENV_PATH}`);
}

/** `suite-programs`: this product's programs in the suite container, as its supervisor reports them. Silent on a box
 * that runs the product in its own containers. */
export function checkSuitePrograms(facts: Facts, manifest: Manifest): CheckResult | null {
  const id = "suite-programs";
  const suite = facts.suiteContainer;
  if (!suite) return null;
  const down = suite.programs.filter((p) => programHealth(p) === "fail");
  const coming = suite.programs.filter((p) => programHealth(p) === "warn");
  const names = (ps: SuiteProgram[]) => ps.map((p) => `${p.name} (${programWords(p)})`).join(", ");
  if (down.length > 0) {
    return fixedBy(fail(id, `${manifest.title} is not running: ${names(down)}`, `foxden logs ${manifest.word} says why; foxden restart ${manifest.word} starts it again`), "restart", manifest.word);
  }
  if (coming.length > 0) return warn(id, `${manifest.title} is still coming up in ${suite.container}: ${names(coming)}`, "give it a minute, then run `foxden status --full` again");
  return pass(id, `${manifest.title} is up in ${suite.container}: ${names(suite.programs)}`);
}

export function runChecks(facts: Facts, manifest: Manifest, opts: DnsCheckOptions): CheckResult[] {
  const results = [
    // Host portability rows first.
    ...hostChecks(facts.hostFacts),
    checkRoot(facts),
    checkDockerPresent(facts),
    checkDockerVersion(facts),
    checkPorts(facts, manifest),
    checkSizing(facts, manifest),
    checkDisk(facts),
    checkDns(facts, opts),
    checkEgressGhcr(facts, manifest),
    checkEnvFile(facts, manifest),
    checkRetiredKeys(facts, manifest),
    checkStackName(facts, manifest),
    checkHealth(facts, manifest),
    checkBackupCron(facts, manifest),
    checkBackupFresh(facts, manifest),
    checkBackupPassphrase(facts, manifest),
    checkEscrowWarning(facts, manifest),
    checkEmailSpf(facts, manifest),
    checkEmailDkim(facts, manifest),
    checkEmailDmarc(facts, manifest),
    checkEmailWebhookRegistered(facts, manifest),
    checkStackFiles(facts, manifest),
    checkDbMajor(facts, manifest),
    checkBoxPostgres(facts, manifest),
    checkDbAppSuperuser(facts, manifest),
    checkDbDrillImage(facts, manifest),
    checkUpdaterAuto(facts, manifest),
    checkAdminControl(facts, manifest),
    checkPeopleManagedBy(facts, manifest),
    checkSuiteEnv(facts, manifest),
    checkSuitePrograms(facts, manifest),
    checkMcpConnected(facts),
  ].filter((r): r is CheckResult => r !== null);
  // R11/R13: dispatch every manifest-declared service.doctorChecks. An unknown id fails: a typo would silently skip
  // a service the operator was promised coverage for.
  const seen = new Set<string>();
  for (const svc of manifest.services ?? []) {
    for (const id of svc.doctorChecks) {
      if (seen.has(id)) continue;
      seen.add(id);
      const check = SERVICE_CHECKS[id];
      results.push(check ? check(facts, manifest) : fail(id, `manifest names an unknown doctor check "${id}"`, "update the manifest or add the check"));
    }
  }
  return results;
}

