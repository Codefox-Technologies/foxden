/** Every parser in `adapters/host-facts.ts` is pure text→struct, so this runs the
 * corpus (`tests/fixtures/hosts/*`): a new host is three files, not an edit here. */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";
import { gatherHostFacts, hostProfileLine, parseArch, parseLibc, parseOsRelease, type OsId } from "../../src/adapters/host-facts.ts";
import { FakeFs, FakeRunner } from "../support/fake-runner.ts";

const FIXTURE_DIR = new URL("../fixtures/hosts/", import.meta.url).pathname;

interface HostFixture {
  name: string;
  osRelease: string;
  unameM: string;
  ldd: string;
}

function loadFixtures(): HostFixture[] {
  return readdirSync(FIXTURE_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => ({
      name: d.name,
      osRelease: readFileSync(`${FIXTURE_DIR}${d.name}/os-release`, "utf8"),
      unameM: readFileSync(`${FIXTURE_DIR}${d.name}/uname-m`, "utf8"),
      ldd: readFileSync(`${FIXTURE_DIR}${d.name}/ldd-version`, "utf8"),
    }));
}

// What each fixture should normalize to, kept here rather than in the corpus so a
// mistranscribed fixture fails loudly instead of being self-affirming.
const EXPECTED: Record<string, { os: OsId; versionIdPrefix: string; arch: string; libc: string }> = {
  "ubuntu-22.04": { os: "ubuntu", versionIdPrefix: "22.04", arch: "x86_64", libc: "glibc" },
  "ubuntu-20.04": { os: "ubuntu", versionIdPrefix: "20.04", arch: "x86_64", libc: "glibc" },
  "ubuntu-24.04": { os: "ubuntu", versionIdPrefix: "24.04", arch: "aarch64", libc: "glibc" },
  "debian-11": { os: "debian", versionIdPrefix: "11", arch: "x86_64", libc: "glibc" },
  "debian-12": { os: "debian", versionIdPrefix: "12", arch: "aarch64", libc: "glibc" },
  "rhel-8": { os: "rhel", versionIdPrefix: "8", arch: "x86_64", libc: "glibc" },
  "rhel-9": { os: "rhel", versionIdPrefix: "9", arch: "x86_64", libc: "glibc" },
  "rocky-9": { os: "rocky", versionIdPrefix: "9", arch: "aarch64", libc: "glibc" },
  // `ID=almalinux` is not a normalized id; ID_LIKE falls it back to rhel, as intended.
  "alma-9": { os: "rhel", versionIdPrefix: "9", arch: "x86_64", libc: "glibc" },
  "fedora-39": { os: "fedora", versionIdPrefix: "39", arch: "x86_64", libc: "glibc" },
  "alpine-3.19": { os: "alpine", versionIdPrefix: "3.19", arch: "x86_64", libc: "musl" },
  "amzn-2": { os: "amzn", versionIdPrefix: "2", arch: "x86_64", libc: "glibc" },
  "amzn-2023": { os: "amzn", versionIdPrefix: "2023", arch: "aarch64", libc: "glibc" },
};

describe("parseOsRelease / parseArch / parseLibc against the fixture corpus", () => {
  for (const fx of loadFixtures()) {
    test(fx.name, () => {
      const expected = EXPECTED[fx.name];
      expect(expected, `missing EXPECTED entry for ${fx.name}`).toBeDefined();
      const os = parseOsRelease(fx.osRelease);
      expect(os.id).toBe(expected!.os);
      expect(os.versionId ?? "").toContain(expected!.versionIdPrefix);
      expect(parseArch(fx.unameM)).toBe(expected!.arch as never);
      expect(parseLibc(fx.ldd)).toBe(expected!.libc as never);
    });
  }
});

describe("gatherHostFacts — a full pass on a fake Ubuntu 22.04 box", () => {
  test("every reader degrades individually; egress is off by default", async () => {
    const fs = new FakeFs();
    fs.seed("/etc/os-release", readFileSync(`${FIXTURE_DIR}ubuntu-22.04/os-release`, "utf8"));
    fs.seed("/proc/1/comm", "systemd\n");
    fs.seed("/proc/mounts", "cgroup2 /sys/fs/cgroup cgroup2 rw 0 0\n");
    const runner = new FakeRunner([
      { match: (a) => a[0] === "uname" && a[1] === "-m", result: { code: 0, stdout: "x86_64\n", stderr: "" } },
      { match: (a) => a[0] === "uname" && a[1] === "-r", result: { code: 0, stdout: "6.5.0-15-generic\n", stderr: "" } },
      { match: (a) => a[0] === "ldd", result: { code: 0, stdout: "ldd (Ubuntu GLIBC 2.35) 2.35\n", stderr: "" } },
      { match: (a) => a[0] === "systemctl", result: { code: 0, stdout: "systemd 249\n", stderr: "" } },
      // package manager probes — apt found via `command -v`, others miss
      {
        match: (a) => a[0] === "command" && a[1] === "-v" && a[2] === "apt-get",
        result: { code: 0, stdout: "/usr/bin/apt-get\n", stderr: "" },
      },
      { match: (a) => a[0] === "command" && a[1] === "-v", result: { code: 1, stdout: "", stderr: "" } },
      { match: (a) => a[0] === "which", result: { code: 1, stdout: "", stderr: "" } },
      // container runtime — docker + compose plugin
      { match: (a) => a[0] === "docker" && a[1] === "--version", result: { code: 0, stdout: "Docker version 27.0.0\n", stderr: "" } },
      { match: (a) => a[0] === "docker" && a[1] === "compose" && a[2] === "version", result: { code: 0, stdout: "Docker Compose version v2.20\n", stderr: "" } },
      { match: (a) => a[0] === "podman", result: { code: 127, stdout: "", stderr: "" } },
      // virt + interfaces
      { match: (a) => a[0] === "systemd-detect-virt", result: { code: 0, stdout: "kvm\n", stderr: "" } },
      { match: (a) => a[0] === "ip", result: { code: 0, stdout: "1: lo inet 127.0.0.1/8\n2: eth0 inet 10.0.0.5/24\n", stderr: "" } },
    ]);

    const facts = await gatherHostFacts({ runner, fs });
    expect(facts.os.id).toBe("ubuntu");
    expect(facts.arch).toBe("x86_64");
    expect(facts.libc).toBe("glibc");
    expect(facts.initSystem).toBe("systemd");
    expect(facts.packageManager).toBe("apt");
    expect(facts.containerRuntime.engine).toBe("docker");
    expect(facts.containerRuntime.compose.kind).toBe("plugin");
    expect(facts.kernel.cgroupsVersion).toBe("v2");
    expect(facts.virtualization).toBe("kvm");
    expect(facts.network.ipv4).toBe(true);
    expect(facts.network.egressHttps).toBe("unknown"); // not probed by default
    expect(hostProfileLine(facts)).toMatch(/Ubuntu 22\.04.*systemd.*docker\+compose.*x86_64\/glibc.*cgroups v2/);
  });
});
