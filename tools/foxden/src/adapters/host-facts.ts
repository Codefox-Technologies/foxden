/**
 * A single typed view of what a target box IS: OS, package manager, init,
 * arch, libc, container runtime, kernel, virt, network: instead of the old
 * hard-assumed "Debian + apt + systemd + docker + x86_64/glibc".
 * Everything crosses CommandRunner as an argv array, and every reader degrades
 * alone to `"unknown"`/`"none"`/`false` rather than throwing, so one flaky
 * probe never crashes the caller. The parsers are exported and pure: where
 * `tests/unit/host-facts.test.ts` runs the fixture corpus.
 * Egress is opt-in (§4.9 "nothing phones home"); `--no-network` skips it.
 */
import type { CommandRunner, RunResult } from "../ports/runner.ts";
import type { FsPort } from "../ports/fs.ts";

const DEFAULT_TIMEOUT_MS = 5000;

export type OsId =
  | "ubuntu"
  | "debian"
  | "rhel"
  | "centos"
  | "rocky"
  | "alma"
  | "fedora"
  | "alpine"
  | "amzn"
  | "unknown";

export type PackageManager = "apt" | "dnf" | "yum" | "apk" | "pacman" | "none";
export type InitSystem = "systemd" | "openrc" | "sysvinit" | "unknown";
export type Arch = "x86_64" | "aarch64" | "armv7l" | "unknown";
export type Libc = "glibc" | "musl" | "unknown";
export type ContainerEngine = "docker" | "podman" | "none";
export type ComposeKind = "plugin" | "standalone" | "podman-compose" | "none";
export type CgroupsVersion = "v1" | "v2" | "unknown";
export type EgressState = "reachable" | "blocked" | "unknown";

export interface OsInfo {
  id: OsId;
  versionId: string | null;
  prettyName: string | null;
}

export interface ContainerRuntime {
  engine: ContainerEngine;
  version: string | null;
  compose: { present: boolean; kind: ComposeKind };
}

export interface KernelInfo {
  release: string | null;
  cgroupsVersion: CgroupsVersion;
}

export interface NetworkInfo {
  ipv4: boolean;
  ipv6: boolean;
  egressHttps: EgressState;
}

export interface HostFacts {
  os: OsInfo;
  packageManager: PackageManager;
  initSystem: InitSystem;
  arch: Arch;
  libc: Libc;
  containerRuntime: ContainerRuntime;
  kernel: KernelInfo;
  virtualization: string | null;
  network: NetworkInfo;
}

/** The set doctor treats as certified today: apt paths are the tested ones. */
export const CERTIFIED_OS: readonly OsId[] = ["ubuntu", "debian"];
/** The set doctor treats as warn-only "not yet certified but should work". */
export const WARN_OS: readonly OsId[] = ["rhel", "centos", "rocky", "alma", "fedora", "alpine", "amzn"];

// Pure parsers (fixture-tested)

/** `/etc/os-release` shell-syntax → OsInfo. Empty is `unknown`; unquoted and
 * both quote styles are accepted (the file is `sh`-sourceable in practice). */
export function parseOsRelease(text: string): OsInfo {
  const map = new Map<string, string>();
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    map.set(key, value);
  }
  const rawId = (map.get("ID") ?? "").toLowerCase();
  const idLike = (map.get("ID_LIKE") ?? "").toLowerCase();
  const versionId = map.get("VERSION_ID") ?? null;
  const prettyName = map.get("PRETTY_NAME") ?? map.get("NAME") ?? null;

  const known: readonly OsId[] = ["ubuntu", "debian", "rhel", "centos", "rocky", "alma", "fedora", "alpine", "amzn"];
  const id: OsId = (known as readonly string[]).includes(rawId)
    ? (rawId as OsId)
    : idLike.includes("debian")
    ? "debian"
    : idLike.includes("rhel") || idLike.includes("fedora")
    ? "rhel"
    : "unknown";
  return { id, versionId, prettyName };
}

/** Normalize `uname -m` output to a supported CPU family. */
export function parseArch(unameM: string): Arch {
  const v = unameM.trim().toLowerCase();
  if (v === "x86_64" || v === "amd64") return "x86_64";
  if (v === "aarch64" || v === "arm64") return "aarch64";
  if (v === "armv7l" || v === "armv7" || v === "armhf") return "armv7l";
  return "unknown";
}

/** ldd's own first line names its implementation: GNU (glibc) vs musl. */
export function parseLibc(lddVersionOutput: string): Libc {
  const t = lddVersionOutput.toLowerCase();
  if (t.includes("musl")) return "musl";
  if (t.includes("glibc") || t.includes("gnu libc") || t.includes("gnu-libc") || t.includes("ldd (gnu")) return "glibc";
  return "unknown";
}

/** `/proc/1/comm` names PID 1, which is what actually runs the init. */
export function parseInitSystem(procComm: string, systemctlPresent: boolean): InitSystem {
  const t = procComm.trim().toLowerCase();
  if (t === "systemd" || systemctlPresent) return "systemd";
  if (t === "openrc-init" || t === "openrc") return "openrc";
  if (t === "init") return "sysvinit";
  return "unknown";
}

/** Which package manager is on PATH, in family-discriminating order. */
export function pickPackageManager(present: {
  apt: boolean;
  dnf: boolean;
  yum: boolean;
  apk: boolean;
  pacman: boolean;
}): PackageManager {
  if (present.apt) return "apt";
  if (present.dnf) return "dnf";
  if (present.yum) return "yum";
  if (present.apk) return "apk";
  if (present.pacman) return "pacman";
  return "none";
}

/** v2 = `/sys/fs/cgroup` is a `cgroup2fs` mount; v1 has the classic subdirs. */
export function parseCgroupsVersion(mountsText: string): CgroupsVersion {
  const lines = mountsText.split("\n");
  const cgroup2 = lines.some((l) => / \/sys\/fs\/cgroup /.test(l) && / cgroup2 /.test(l));
  if (cgroup2) return "v2";
  const cgroup1 = lines.some((l) => / cgroup /.test(l) && / \/sys\/fs\/cgroup/.test(l));
  if (cgroup1) return "v1";
  return "unknown";
}

// Readers (runner-backed; each degrades to an "absent" value on failure)

/** One probe; a runner that throws is an answer of "absent", never an error. */
async function tryRun(runner: CommandRunner, argv: string[], timeoutMs: number): Promise<RunResult | null> {
  try {
    return await runner.run(argv, { timeoutMs });
  } catch {
    return null;
  }
}

/** The trimmed stdout of a probe that exited 0 and said something, else null. */
async function said(runner: CommandRunner, argv: string[], timeoutMs: number): Promise<string | null> {
  const res = await tryRun(runner, argv, timeoutMs);
  return res?.code === 0 && res.stdout.trim() ? res.stdout.trim() : null;
}

/** A file through `fs` (works remotely via SshFs) when it exists and `good` takes it, else through `cat`;
 * minimal containers may ship neither. */
async function readText(
  runner: CommandRunner,
  fs: FsPort,
  path: string,
  timeoutMs: number,
  good: (text: string) => boolean = () => true,
): Promise<string | null> {
  try {
    if (await fs.exists(path)) {
      const text = await fs.readFile(path);
      if (good(text)) return text;
    }
  } catch {
    /* fall through */
  }
  const res = await tryRun(runner, ["cat", path], timeoutMs);
  return res?.code === 0 ? res.stdout : null;
}

async function which(runner: CommandRunner, bin: string, timeoutMs: number): Promise<boolean> {
  if ((await said(runner, ["command", "-v", bin], timeoutMs)) !== null) return true;
  return (await said(runner, ["which", bin], timeoutMs)) !== null;
}

async function readOs(runner: CommandRunner, fs: FsPort, timeoutMs: number): Promise<OsInfo> {
  const text = await readText(runner, fs, "/etc/os-release", timeoutMs);
  return text === null ? { id: "unknown", versionId: null, prettyName: null } : parseOsRelease(text);
}

async function readArch(runner: CommandRunner, timeoutMs: number): Promise<Arch> {
  const res = await tryRun(runner, ["uname", "-m"], timeoutMs);
  return res?.code === 0 ? parseArch(res.stdout) : "unknown";
}

async function readLibc(runner: CommandRunner, timeoutMs: number): Promise<Libc> {
  // `ldd --version`: stdout on glibc, stderr on musl, read both.
  const ldd = await tryRun(runner, ["ldd", "--version"], timeoutMs);
  const out = ldd ? `${ldd.stdout}\n${ldd.stderr}` : "";
  if (out.trim()) return parseLibc(out);
  // Alpine may have no `ldd` alias but a musl-named loader.
  return (await said(runner, ["sh", "-c", "ls /lib/ld-musl-* 2>/dev/null"], timeoutMs)) !== null ? "musl" : "unknown";
}

async function readInitSystem(runner: CommandRunner, fs: FsPort, timeoutMs: number): Promise<InitSystem> {
  const comm = (await readText(runner, fs, "/proc/1/comm", timeoutMs, (c) => c !== "")) ?? "";
  const systemctl = (await tryRun(runner, ["systemctl", "--version"], timeoutMs))?.code === 0;
  return parseInitSystem(comm, systemctl);
}

async function readPackageManager(runner: CommandRunner, timeoutMs: number): Promise<PackageManager> {
  const [apt, dnf, yum, apk, pacman] = await Promise.all(
    ["apt-get", "dnf", "yum", "apk", "pacman"].map((bin) => which(runner, bin, timeoutMs)),
  );
  return pickPackageManager({ apt: apt!, dnf: dnf!, yum: yum!, apk: apk!, pacman: pacman! });
}

async function readContainerRuntime(runner: CommandRunner, timeoutMs: number): Promise<ContainerRuntime> {
  // Docker wins when both are present: what install.sh asks for.
  const docker = await said(runner, ["docker", "--version"], timeoutMs);
  const podman = docker === null ? await said(runner, ["podman", "--version"], timeoutMs) : null;
  const engine: ContainerEngine = docker !== null ? "docker" : podman !== null ? "podman" : "none";

  // Compose flavour by engine: the plugin also works under a docker→podman alias.
  const exits0 = async (argv: string[]) => (await tryRun(runner, argv, timeoutMs))?.code === 0;
  let kind: ComposeKind = "none";
  if (engine !== "none") {
    const [standalone, standaloneKind]: [string, ComposeKind] =
      engine === "docker" ? ["docker-compose", "standalone"] : ["podman-compose", "podman-compose"];
    if (await exits0([engine, "compose", "version"])) kind = "plugin";
    else if (await exits0([standalone, "--version"])) kind = standaloneKind;
  }
  return { engine, version: docker ?? podman, compose: { present: kind !== "none", kind } };
}

async function readKernel(runner: CommandRunner, fs: FsPort, timeoutMs: number): Promise<KernelInfo> {
  const release = await said(runner, ["uname", "-r"], timeoutMs);
  const mounts = await readText(runner, fs, "/proc/mounts", timeoutMs, (m) => parseCgroupsVersion(m) !== "unknown");
  return { release, cgroupsVersion: mounts === null ? "unknown" : parseCgroupsVersion(mounts) };
}

async function readVirtualization(runner: CommandRunner, timeoutMs: number): Promise<string | null> {
  const res = await tryRun(runner, ["systemd-detect-virt"], timeoutMs);
  // exit 1 + stdout "none" is systemd-detect-virt saying "bare metal".
  return (res && (res.code === 0 || res.code === 1) && res.stdout.trim()) || null;
}

async function readInterfaces(runner: CommandRunner, timeoutMs: number): Promise<{ ipv4: boolean; ipv6: boolean }> {
  const res = await tryRun(runner, ["ip", "-o", "addr"], timeoutMs);
  if (res?.code !== 0) return { ipv4: false, ipv6: false };
  return { ipv4: /inet\s+\d+\.\d+\.\d+\.\d+/.test(res.stdout), ipv6: /inet6\s+[0-9a-f:]+/i.test(res.stdout) };
}

/** HEAD to `<registry host>/v2/` (ghcr.io unless the install pulls from a mirror): the question is egress, not
 * authorization, so any HTTP response is "reachable"; only a transport failure or timeout is "blocked". A mirror on
 * this machine (localhost, 127.x) is plain HTTP, as Docker itself treats it. Doctor's `readEgressGhcr` is this probe
 * read as a boolean. */
export async function readEgressHttps(fetchImpl: typeof fetch, timeoutMs: number, host = "ghcr.io"): Promise<EgressState> {
  try {
    await fetchImpl(`${registryUrl(host)}/v2/`, { method: "HEAD", signal: AbortSignal.timeout(timeoutMs) });
    return "reachable";
  } catch {
    return "blocked";
  }
}

/** `https://<host>`, or `http://` for a registry on this machine (Docker's implicit insecure registries). */
export function registryUrl(host: string): string {
  return `${/^(localhost|127\.\d+\.\d+\.\d+)(:\d+)?$/.test(host) ? "http" : "https"}://${host}`;
}

export interface GatherOptions {
  runner: CommandRunner;
  fs: FsPort;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Off by default so a unit test never touches the network; doctor announces it. */
  probeEgress?: boolean;
}

/** One shot: run every probe concurrently, degrade individually, never throw. */
export async function gatherHostFacts(opts: GatherOptions): Promise<HostFacts> {
  const { runner, fs } = opts;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl = opts.fetchImpl ?? fetch;

  const [os, arch, libc, initSystem, packageManager, containerRuntime, kernel, virtualization, ifaces, egress] =
    await Promise.all([
      readOs(runner, fs, timeoutMs),
      readArch(runner, timeoutMs),
      readLibc(runner, timeoutMs),
      readInitSystem(runner, fs, timeoutMs),
      readPackageManager(runner, timeoutMs),
      readContainerRuntime(runner, timeoutMs),
      readKernel(runner, fs, timeoutMs),
      readVirtualization(runner, timeoutMs),
      readInterfaces(runner, timeoutMs),
      opts.probeEgress ? readEgressHttps(fetchImpl, timeoutMs) : Promise.resolve<EgressState>("unknown"),
    ]);

  return {
    os,
    arch,
    libc,
    initSystem,
    packageManager,
    containerRuntime,
    kernel,
    virtualization,
    network: { ipv4: ifaces.ipv4, ipv6: ifaces.ipv6, egressHttps: egress },
  };
}

/** The one-line host profile atop `doctor` and after `connect`: a header, not a check. */
export function hostProfileLine(facts: HostFacts): string {
  const os = facts.os.prettyName ?? (facts.os.id === "unknown" ? "unknown OS" : facts.os.id);
  const compose =
    facts.containerRuntime.engine === "none"
      ? "no container runtime"
      : `${facts.containerRuntime.engine}${
          facts.containerRuntime.compose.present ? `+compose (${facts.containerRuntime.compose.kind})` : " (no compose)"
        }`;
  const init = facts.initSystem === "unknown" ? "unknown init" : facts.initSystem;
  const cg = facts.kernel.cgroupsVersion === "unknown" ? "cgroups ?" : `cgroups ${facts.kernel.cgroupsVersion}`;
  return `${os} · ${init} · ${compose} · ${facts.arch}/${facts.libc} · ${cg}`;
}
