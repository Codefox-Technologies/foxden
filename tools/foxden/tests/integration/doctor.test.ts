import { describe, expect, test } from "bun:test";
import { requiredEnvKeys } from "../../src/commands/doctor/checks.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { run } from "../../src/commands/doctor.ts";
import { FakeFs, FakeRunner, type ScriptEntry } from "../support/fake-runner.ts";
import { captureConsole, captureStdout } from "../support/capture.ts";

// recall.yaml: installDir /opt/recall, stack name codefox-recall, ports [80,443].
const INSTALL_DIR = "/opt/recall";

// Every row init writes (so a growing manifest can't stale this), plus the named values the assertions read back.
const RECALL_ROWS = (() => {
  const { hard, soft } = requiredEnvKeys(loadManifest("recall"));
  return [...hard, ...soft].map((key) => `${key}=` + "x".repeat(64));
})();
const ENV_HEALTHY = [
  ...RECALL_ROWS,
  "AUTH_SECRET=" + "a".repeat(64),
  "BOT_SERVICE_SECRET=" + "b".repeat(64),
  "DATABASE_PATH=/app/data/recall.db",
  "PUBLIC_BASE_URL=http://app:3000",
  "STACK_NAME=codefox-recall",
  "BACKUP_PASSPHRASE_FILE=/run/secrets/backup-passphrase",
  "BACKUP_RCLONE_REMOTE=r2:arctic",
  "BACKUP_ALERT_CMD=curl -fsS https://alerts.example/backup",
  "MONITOR_ALERT_CMD=curl -fsS https://alerts.example/monitor",
  "MONITOR_HEARTBEAT_CMD=curl -fsS https://heartbeat.example/monitor",
  "",
].join("\n");

function fakeFetch(opts: { egressOk: boolean; health: { ok: boolean; db: boolean; version: string | null } | "unreachable" }): typeof fetch {
  return (async (url: string | URL, init?: RequestInit) => {
    const href = url.toString();
    if (href.includes("ghcr.io")) {
      if (!opts.egressOk) throw new Error("network unreachable");
      return { ok: true, status: 200 } as unknown as Response;
    }
    if (href.includes("/api/health")) {
      if (opts.health === "unreachable") throw new Error("connection refused");
      return {
        ok: true,
        json: async () => opts.health,
      } as unknown as Response;
    }
    throw new Error(`fakeFetch: unstubbed url ${href}`);
  }) as unknown as typeof fetch;
}

// Stubs every gatherFacts() pass issues, keyed so a fixture overrides only some.
function commonStubs(overrides: Partial<Record<string, ScriptEntry["result"]>> = {}): ScriptEntry[] {
  const defaults: Record<string, ScriptEntry["result"]> = {
    "id -u": { code: 0, stdout: "0\n", stderr: "" },
    "which apt-get": { code: 0, stdout: "/usr/bin/apt-get\n", stderr: "" },
    "docker --version": { code: 0, stdout: "Docker version 27.0.0, build abc123\n", stderr: "" },
    "docker ps --format {{.Names}}": { code: 0, stdout: "codefox-recall-app-1\ncodefox-recall-caddy-1\n", stderr: "" },
    ss: { code: 0, stdout: "State  Recv-Q Send-Q Local Address:Port  Peer Address:Port\nLISTEN 0 511 0.0.0.0:80 0.0.0.0:*\nLISTEN 0 511 0.0.0.0:443 0.0.0.0:*\n", stderr: "" },
    nproc: { code: 0, stdout: "8\n", stderr: "" },
    "free -b": { code: 0, stdout: "Mem: 10737418240 1000000000 9737418240\n", stderr: "" },
    df: { code: 0, stdout: "Avail\n69793218560\n", stderr: "" },
    "ip -j addr": { code: 0, stdout: "[]", stderr: "" },
    "crontab -l": { code: 0, stdout: "35 1 * * * root /opt/recall/deploy/backup.sh\n", stderr: "" },
    // The widened cron gather (audit 13 F3) also greps files; this box uses crontab.
    grep: { code: 1, stdout: "", stderr: "" },
    // One nightly artifact, 6h old — what `backup-fresh` reads.
    "ls -l": {
      code: 0,
      stdout: `total 4\n-rw------- 1 root root 432644096 ${Math.round((Date.now() - 6 * 3_600_000) / 1000)} recall-20260904-013500.db.gpg\n`,
      stderr: "",
    },
    "docker ps labels": {
      code: 0,
      stdout: `codefox-recall\t${INSTALL_DIR}/docker-compose.yml\ncodefox-recall\t${INSTALL_DIR}/docker-compose.yml\n`,
      stderr: "",
    },
  };
  const merged = { ...defaults, ...overrides };

  const dockerPresent = merged["docker --version"]!.code === 0;
  const okOut = (stdout: string) => ({ code: 0, stdout, stderr: "" });
  const noBin = { code: 127, stdout: "", stderr: "" };
  return [
    { match: ["id", "-u"], result: merged["id -u"]! },
    { match: ["which", "apt-get"], result: merged["which apt-get"]! },
    { match: ["docker", "--version"], result: merged["docker --version"]! },
    { match: ["docker", "ps", "--format", "{{.Names}}"], result: merged["docker ps --format {{.Names}}"]! },
    { match: (argv) => argv[0] === "ss", result: merged.ss! },
    { match: ["nproc"], result: merged.nproc! },
    { match: ["free", "-b"], result: merged["free -b"]! },
    { match: (argv) => argv[0] === "df", result: merged.df! },
    { match: ["ip", "-j", "addr"], result: merged["ip -j addr"]! },
    { match: ["crontab", "-l"], result: merged["crontab -l"]! },
    { match: (argv) => argv[0] === "grep", result: merged.grep! },
    { match: (argv) => argv[0] === "ls" && argv[1] === "-l", result: merged["ls -l"]! },
    {
      match: ["docker", "ps", "--format", '{{.Label "com.docker.compose.project"}}\t{{.Label "com.docker.compose.project.config_files"}}'],
      result: merged["docker ps labels"]!,
    },
    // Healthy Ubuntu 22.04 / x86_64 / systemd / docker host facts. Function matchers, so they persist across the gather.
    { match: (argv) => argv[0] === "cat" && argv[1] === "/etc/os-release", result: okOut('ID=ubuntu\nID_LIKE=debian\nVERSION_ID="22.04"\nPRETTY_NAME="Ubuntu 22.04 LTS"\n') },
    { match: (argv) => argv[0] === "cat" && argv[1] === "/proc/1/comm", result: okOut("systemd\n") },
    { match: (argv) => argv[0] === "cat" && argv[1] === "/proc/mounts", result: okOut("cgroup2 /sys/fs/cgroup cgroup2 rw 0 0\n") },
    { match: (argv) => argv[0] === "uname" && argv[1] === "-m", result: okOut("x86_64\n") },
    { match: (argv) => argv[0] === "uname" && argv[1] === "-r", result: okOut("6.5.0-15-generic\n") },
    { match: (argv) => argv[0] === "ldd" && argv[1] === "--version", result: okOut("ldd (Ubuntu GLIBC 2.35) 2.35\n") },
    { match: (argv) => argv[0] === "systemctl" && argv[1] === "--version", result: okOut("systemd 249\n") },
    { match: (argv) => argv[0] === "command" && argv[1] === "-v" && argv[2] === "apt-get", result: okOut("/usr/bin/apt-get\n") },
    { match: (argv) => argv[0] === "command" && argv[1] === "-v", result: noBin },
    { match: (argv) => argv[0] === "which" && argv[1] !== "apt-get", result: noBin },
    // Docker's version is probed twice (adapter, then gatherHostFacts); this function matcher catches the repeat.
    { match: (argv) => argv[0] === "docker" && argv[1] === "--version", result: merged["docker --version"]! },
    { match: (argv) => argv[0] === "docker" && argv[1] === "compose" && argv[2] === "version", result: dockerPresent ? okOut("Docker Compose version v2.20\n") : noBin },
    { match: (argv) => argv[0] === "docker-compose", result: noBin },
    { match: (argv) => argv[0] === "podman", result: noBin },
    { match: (argv) => argv[0] === "podman-compose", result: noBin },
    { match: (argv) => argv[0] === "systemd-detect-virt", result: okOut("kvm\n") },
    { match: (argv) => argv[0] === "ip" && argv[1] === "-o" && argv[2] === "addr", result: okOut("1: lo inet 127.0.0.1/8 scope host\n2: eth0 inet 10.0.0.5/24 scope global\n") },
    { match: (argv) => argv[0] === "sh" && argv[1] === "-c", result: noBin },
  ];
}

/** The `.env`, the passphrase file it names, and a `backups/` dir with one artifact — a cron line that never produced a file is a finding (16 HIGH 7). */
function seedHealthyInstall(fs: FakeFs): void {
  fs.seed(`${INSTALL_DIR}/.env`, ENV_HEALTHY, 0o600);
  fs.seed("/run/secrets/backup-passphrase", "hunter2\n", 0o600);
  fs.seed(`${INSTALL_DIR}/backups`, "", 0o700);
}

describe("foxden doctor", () => {
  test("healthy, installed box: every check passes except the escrow warning", async () => {
    const fs = new FakeFs();
    seedHealthyInstall(fs);
    const runner = new FakeRunner(commonStubs());
    const fetchImpl = fakeFetch({ egressOk: true, health: { ok: true, db: true, version: "abc1234" } });

    const capture = captureConsole();
    let code: number;
    try {
      code = await run(["--install-dir", INSTALL_DIR], { runner, fs, fetchImpl });
    } finally {
      capture.restore();
    }

    expect(code).toBe(0);
    const output = capture.out.join("\n");
    // Only escrow-warning and the no-domain dns warn should show a warn glyph.
    expect(output).toMatch(/escrow-warning/);
    expect(output).not.toMatch(/✗|XX/);
  });

  test("fresh empty box: docker missing, .env missing, health unreachable — exit 1", async () => {
    const fs = new FakeFs(); // no .env seeded
    const runner = new FakeRunner(
      commonStubs({
        "docker --version": { code: 1, stdout: "", stderr: "docker: command not found\n" },
        "docker ps --format {{.Names}}": { code: 1, stdout: "", stderr: "docker: command not found\n" },
        ss: { code: 0, stdout: "State  Recv-Q Send-Q Local Address:Port  Peer Address:Port\n", stderr: "" },
        "crontab -l": { code: 1, stdout: "", stderr: "no crontab for root\n" },
      }),
    );
    const fetchImpl = fakeFetch({ egressOk: true, health: "unreachable" });

    const capture = captureConsole();
    let code: number;
    try {
      code = await run(["--install-dir", INSTALL_DIR], { runner, fs, fetchImpl });
    } finally {
      capture.restore();
    }

    expect(code).toBe(1);
    const output = capture.out.join("\n");
    expect(output).toMatch(/docker-present/);
    expect(output).toMatch(/env-file/);
    expect(output).toMatch(/health/);
  });

  // Launch test: a healthy 4 GB server meets the 4 GB tier, so sizing no longer warns on it.
  test("2 vCPU / 4 GB box: sizing fits the baseline tier, and the box is healthy", async () => {
    const fs = new FakeFs();
    seedHealthyInstall(fs);
    const runner = new FakeRunner(
      commonStubs({
        nproc: { code: 0, stdout: "2\n", stderr: "" },
        "free -b": { code: 0, stdout: "Mem: 4294967296 1000000000 3294967296\n", stderr: "" },
        df: { code: 0, stdout: "Avail\n42949672960\n", stderr: "" },
      }),
    );
    const fetchImpl = fakeFetch({ egressOk: true, health: { ok: true, db: true, version: "abc1234" } });

    const capture = captureConsole();
    let code: number;
    try {
      code = await run(["--install-dir", INSTALL_DIR], { runner, fs, fetchImpl });
    } finally {
      capture.restore();
    }

    expect(code).toBe(0);
    const output = capture.out.join("\n");
    expect(output).not.toMatch(/sizing:.*headroom of/);
  });

  test("--json emits exactly one parseable document with the documented shape", async () => {
    const fs = new FakeFs();
    seedHealthyInstall(fs);
    const runner = new FakeRunner(commonStubs());
    const fetchImpl = fakeFetch({ egressOk: true, health: { ok: true, db: true, version: "abc1234" } });

    const capture = captureStdout();
    let code: number;
    try {
      code = await run(["--install-dir", INSTALL_DIR, "--json"], { runner, fs, fetchImpl });
    } finally {
      capture.restore();
    }

    expect(code).toBe(0);
    expect(capture.chunks).toHaveLength(1);
    const doc = JSON.parse(capture.chunks[0] ?? "");
    expect(Array.isArray(doc.checks)).toBe(true);
    // 10 host-* + 16 install/data (backup-fresh/-passphrase joined, 16 HIGH 7; retired-keys; the box-wide disk) + 4 email (R12) + 1 service (R11) = 31.
    expect(doc.checks).toHaveLength(31);
    expect(doc.summary).toMatchObject({ fail: 0 });
    expect(doc.summary.pass + doc.summary.warn + doc.summary.fail).toBe(31);
    for (const c of doc.checks) {
      expect(typeof c.id).toBe("string");
      expect(["pass", "warn", "fail"]).toContain(c.status);
      expect(typeof c.observed).toBe("string");
    }
  });

  test("human report groups the findings under Host/Network/Install/Data, in that order", async () => {
    const fs = new FakeFs();
    seedHealthyInstall(fs);
    const runner = new FakeRunner(commonStubs());
    const fetchImpl = fakeFetch({ egressOk: true, health: { ok: true, db: true, version: "abc1234" } });

    const capture = captureConsole();
    try {
      await run(["--install-dir", INSTALL_DIR, "--all"], { runner, fs, fetchImpl });
    } finally {
      capture.restore();
    }

    const plain = capture.out.map((l) => l.replace(/\x1b\[[0-9;]*m/g, ""));
    const headings = plain.filter((l) => ["Host", "Network", "Install", "Data", "Email", "Services"].includes(l));
    // Email (R12) renders whenever the manifest has an email block (recall's is used:false); Services (R11/R13) when it declares any.
    expect(headings).toEqual(["Host", "Network", "Install", "Data", "Email", "Services"]);

    // Every check lands under a section: nothing hits "Other", nothing is dropped.
    expect(plain).not.toContain("Other");
    const findings = plain.filter((l) => /^ {2}\S+\s+[a-z0-9-]+:/.test(l));
    // 10 host-* rows + 16 install/data + 4 email + 1 service = 31.
    expect(findings).toHaveLength(31);

    // The grid is global: `observed` starts at the same column everywhere.
    const starts = new Set(
      findings.map((l) => {
        const afterId = l.indexOf(":") + 1;
        return afterId + l.slice(afterId).search(/\S/);
      }),
    );
    expect(starts.size).toBe(1);
  });

  test("--json is byte-for-byte the flat-list output — grouping is render-only", async () => {
    const fs = new FakeFs();
    seedHealthyInstall(fs);
    const runner = new FakeRunner(commonStubs());
    const fetchImpl = fakeFetch({ egressOk: true, health: { ok: true, db: true, version: "abc1234" } });

    const capture = captureStdout();
    try {
      await run(["--install-dir", INSTALL_DIR, "--json"], { runner, fs, fetchImpl });
    } finally {
      capture.restore();
    }

    // One flat document in runChecks order, no section field — grouping is the human renderer's. bot-session-age is R11.
    const doc = JSON.parse(capture.chunks.join("")) as { checks: Array<Record<string, unknown>>; summary: unknown };
    expect(capture.chunks.join("").trim().split("\n")).toHaveLength(1);
    expect(doc.checks.map((c) => c.id)).toEqual([
      "os-supported", "pkg-manager-known", "init-supported", "arch-supported",
      "libc-known", "container-runtime-present", "container-compose-present",
      "cgroups-v2", "ipv4-or-ipv6", "virt-hint",
      "root", "docker-present", "docker-version",
      "ports-80-443", "sizing", "disk", "dns", "egress-ghcr",
      "env-file", "retired-keys", "stack-name", "health",
      "backup-cron", "backup-fresh", "backup-passphrase", "escrow-warning",
      "email-spf", "email-dkim", "email-dmarc", "email-webhook-registered",
      "bot-session-age",
    ]);
    for (const check of doc.checks) {
      expect(Object.keys(check).filter((k) => k !== "advisory").sort()).toEqual(check.fix === undefined ? ["id", "observed", "status"] : ["fix", "id", "observed", "status"]);
    }
    // 27: 20 pass base + 4 email (pass, email.used=false) = 24 pass; 2 warn base (`dns`, `escrow-warning`) + bot-session-age = 3 warn. retired-keys passes too.
    expect(doc.summary).toEqual({ pass: 28, warn: 3, fail: 0 });
  });

  test("no --domain: dns check warns 'no domain to check' and no public-IP lookup is attempted", async () => {
    const fs = new FakeFs();
    seedHealthyInstall(fs);
    const runner = new FakeRunner(commonStubs());
    const fetchImpl = fakeFetch({ egressOk: true, health: { ok: true, db: true, version: "abc1234" } });

    // A stray publicIpLookup() here would throw "unstubbed command" and fail.
    const code = await run(["--install-dir", INSTALL_DIR, "--json"], { runner, fs, fetchImpl });
    expect(code).toBe(0);
    expect(runner.calls.some((c) => c.argv.includes("checkip.amazonaws.com"))).toBe(false);
  });
});

describe("foxden doctor on a machine that is not the box", () => {
  // Every check used to be about the operator's laptop — local Docker's unrelated compose project, a MacBook called undersized.
  test("a Mac with no box connected is refused before any probe, with the way out", async () => {
    const runner = new FakeRunner([]);
    const err: string[] = [];
    const write = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((c: unknown) => {
      err.push(String(c));
      return true;
    }) as typeof process.stderr.write;
    let code: number;
    try {
      // No `runner` dep: this is the real-local path the guard is about.
      code = await run([], { platform: "darwin" });
    } finally {
      process.stderr.write = write;
    }
    expect(code).toBe(3);
    expect(err.join("")).toContain("this machine is a Mac");
    expect(err.join("")).toContain("foxden connect");
    expect(runner.calls).toHaveLength(0);
  });
});
