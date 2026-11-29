/**
 * `foxden init` end to end in process: FakeRunner + FakeFs + fake fetch, no
 * Docker, VPS or network. Headline test is the GOLDEN PARITY diff against
 * tests/fixtures/install-sh-transcript.json. One artificiality: a FakeRunner
 * cannot write into a FakeFs, so every fixture box seeds `.env.prod.example`
 * (and `.env` on a re-run) as if `curl` landed.
 */
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, test } from "bun:test";
import { run } from "../../src/commands/init/apply.ts";
import { run as runConfig } from "../../src/commands/config.ts";
import { FakeFs, FakeRunner, type ScriptEntry } from "../support/fake-runner.ts";
import { RunnerError, type CommandRunner } from "../../src/ports/runner.ts";
import { stackFile } from "../../src/stack/files.ts";
import { SshFs } from "../../src/adapters/ssh-fs.ts";
import { INSTALL_RECORD_PATH } from "../../src/install-record.ts";
import { ok } from "../support/ops-box.ts";
import { dbEntries, pampasCompose, PG16 } from "../support/db-box.ts";
import { interruptCleanups } from "../../src/term/cursor.ts";
import { RESUME_AFTER_STOP } from "../../src/commands/init/dns-gate.ts";

const INSTALL_DIR = "/opt/recall";
const DOMAIN = "meet.example.com";
const REGISTRY_USERNAME = "codefox-bot";
const REGISTRY_TOKEN = "ghp_super_secret_token";
const BASIC_AUTH_PASS = "correct-horse-battery";
const ANTHROPIC_KEY = "sk-ant-secret-key";
const PASSPHRASE_FILE = "/etc/foxden/arctic-backup.pass";
// A bcrypt hash's `$` alphabet is the whole point of the compose-dollar rule.
const BCRYPT = "$2a$14$" + "a".repeat(53);
const UBUNTU_OS_RELEASE = [
  'PRETTY_NAME="Ubuntu 24.04.1 LTS"',
  "NAME=Ubuntu",
  'VERSION_ID="24.04"',
  "ID=ubuntu",
  "ID_LIKE=debian",
  "VERSION_CODENAME=noble",
  "UBUNTU_CODENAME=noble",
  "",
].join("\n");
const DEBIAN_OS_RELEASE = [
  'PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"',
  "NAME=\"Debian GNU/Linux\"",
  'VERSION_ID="12"',
  "ID=debian",
  "VERSION_CODENAME=bookworm",
  "",
].join("\n");

const TRANSCRIPT = JSON.parse(
  readFileSync(path.join(import.meta.dir, "../fixtures/install-sh-transcript.json"), "utf8"),
) as {
  exec: Array<{ step: string; argv: string[] }>;
  writes: Array<{ step: string; path: string }>;
};

const EXAMPLE_ENV = readFileSync(path.join(import.meta.dir, "../fixtures/env/env.prod.example"), "utf8");

const ARGS_BASE = [
  "--non-interactive",
  "--install-dir",
  INSTALL_DIR,
  "--domain",
  DOMAIN,
  "--admin-email",
  "ops@example.com",
  "--registry-username",
  REGISTRY_USERNAME,
  "--registry-token-file",
  "/run/secrets/token",
  "--basic-auth-user",
  "arctic",
  "--basic-auth-pass-file",
  "/run/secrets/pass",
];

interface BoxOptions {
  /** false = a fresh box (docker absent, nothing staged, no .env). */
  installed?: boolean;
  /** `/etc/os-release` — Ubuntu 24.04 unless a test says otherwise. */
  osRelease?: string;
  /** vCPU/RAM/disk — a fleet-tier box by default. */
  vcpu?: string;
  ramBytes?: string;
  diskBytes?: string;
  crontab?: string;
  /** `id -u` — defaults to "0"; a non-root value fails the `root` preflight. */
  idUid?: string;
  /** `sshd -T` — no sshd on the fixture box by default. */
  sshdConfig?: string;
  /** `ps -q caddy` reports a container (shared ingress up). */
  caddyRunning?: boolean;
  /** Force a specific step to fail, for the resume test. */
  fail?: (argv: string[]) => boolean;
}

function makeFs(opts: BoxOptions & { env?: string }): FakeFs {
  const fs = new FakeFs();
  // Docker step picks repo and codename from here; a silent box used to be
  // read as Ubuntu (20.F1).
  fs.seed("/etc/os-release", opts.osRelease ?? UBUNTU_OS_RELEASE, 0o644);
  // Staged by `curl` in the real world (see the file header).
  fs.seed(`${INSTALL_DIR}/.env.prod.example`, EXAMPLE_ENV, 0o644);
  fs.seed("/run/secrets/token", `${REGISTRY_TOKEN}\n`, 0o600);
  fs.seed("/run/secrets/pass", `${BASIC_AUTH_PASS}\n`, 0o600);
  fs.seed("/run/secrets/anthropic", `${ANTHROPIC_KEY}\n`, 0o600);
  if (opts.env !== undefined) fs.seed(`${INSTALL_DIR}/.env`, opts.env, 0o600);
  if (opts.installed) {
    fs.seed("/etc/docker/daemon.json", "{}\n", 0o644);
    fs.seed("/etc/systemd/journald.conf.d/00-size-cap.conf", "[Journal]\nSystemMaxUse=200M\n", 0o644);
    fs.seed(PASSPHRASE_FILE, "already-escrowed\n", 0o600);
  }
  return fs;
}

function makeRunner(opts: BoxOptions = {}): FakeRunner {
  const installed = opts.installed ?? false;
  const entries: ScriptEntry[] = [];
  const on = (match: (argv: string[]) => boolean, result: { code: number; stdout: string; stderr: string }) => {
    entries.push({
      match: (argv) => match(argv) && !(opts.fail?.(argv) ?? false),
      result,
    });
  };
  if (opts.fail) {
    entries.push({ match: (argv) => opts.fail!(argv), result: { code: 1, stdout: "", stderr: "boom" } });
  }

  // --- doctor's fact gathering
  on((a) => a[0] === "id", ok(`${opts.idUid ?? "0"}\n`));
  on((a) => a[0] === "which", ok("/usr/bin/apt-get\n"));
  on(
    (a) => a[0] === "docker" && a[1] === "--version",
    installed ? ok("Docker version 27.0.0, build abc123\n") : { code: 1, stdout: "", stderr: "not found" },
  );
  on(
    (a) => a[0] === "docker" && a[1] === "ps" && a[3] === "{{.Names}}",
    installed ? ok("codefox-recall-app-1\ncodefox-recall-caddy-1\n") : { code: 1, stdout: "", stderr: "not found" },
  );
  on(
    (a) => a[0] === "docker" && a[1] === "ps",
    installed ? ok("codefox-recall-app-1\tcodefox-recall\n") : { code: 1, stdout: "", stderr: "not found" },
  );
  on(
    (a) => a[0] === "ss",
    installed
      ? ok("State Recv-Q Send-Q Local Address:Port\nLISTEN 0 511 0.0.0.0:80 0.0.0.0:*\nLISTEN 0 511 0.0.0.0:443 0.0.0.0:*\n")
      : ok("State Recv-Q Send-Q Local Address:Port\n"),
  );
  on((a) => a[0] === "nproc", ok(`${opts.vcpu ?? "8"}\n`));
  on((a) => a[0] === "free", ok(`Mem: ${opts.ramBytes ?? "10737418240"} 1000000000 9000000000\n`));
  on((a) => a[0] === "df", ok(`Avail\n${opts.diskBytes ?? "69793218560"}\n`));
  on((a) => a[0] === "ip", ok("[]"));
  on((a) => a[0] === "crontab" && a[1] === "-l", opts.crontab ? ok(opts.crontab) : { code: 1, stdout: "", stderr: "no crontab" });

  // --- mutations
  on((a) => a[0] === "apt-get", ok());
  on((a) => a[0] === "install", ok());
  on((a) => a[0] === "curl" && !a.includes("-o"), ok("-----BEGIN PGP PUBLIC KEY BLOCK-----\n"));
  on((a) => a[0] === "curl", ok());
  on((a) => a[0] === "gpg", ok());
  on((a) => a[0] === "chmod", ok());
  // Must answer `uname -m`: a null arch fails `arch-supported` (16-LOW 15 —
  // arm64 died at `compose pull`, after ufw was reset).
  on((a) => a[0] === "uname" && a[1] === "-m", ok("x86_64\n"));
  on((a) => a[0] === "dpkg", ok("amd64\n"));
  on((a) => a[0] === "lsb_release", ok("noble\n"));
  // No sshd: the firewall step asks it which port to keep open (20.F5); with
  // no SSH_* either, ufw's OpenSSH profile alone.
  on((a) => a[0] === "sshd", opts.sshdConfig !== undefined ? ok(opts.sshdConfig) : { code: 1, stdout: "", stderr: "sshd: not found" });
  on((a) => a[0] === "systemctl", ok());
  on((a) => a[0] === "ufw", ok());
  on((a) => a[0] === "rm", ok());
  on((a) => a[0] === "crontab" && a[1] === "-", ok());
  on((a) => a[0] === "docker" && a[1] === "run", ok(`${BCRYPT}\n`));
  // The internal CA's root, read out of the shared Caddy for the apps to trust (`ingress:trust`).
  on((a) => a[0] === "docker" && a.includes("exec") && a.includes("caddy") && a.includes("cat"), ok("-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n"));
  on((a) => a[0] === "docker" && a[1] === "login", ok());
  on(
    (a) => a[0] === "docker" && a[1] === "compose" && a.includes("ps") && a.includes("caddy"),
    opts.caddyRunning ? ok("cid123\n") : ok(""),
  );
  on((a) => a[0] === "docker" && a[1] === "compose", ok());

  return new FakeRunner(entries);
}

function fakeFetch(): typeof fetch {
  return (async (url: string | URL) => {
    const href = url.toString();
    if (href.includes("ghcr.io")) return { ok: true, status: 200 } as unknown as Response;
    return { ok: true, json: async () => ({ ok: true, db: true, version: "abc1234" }) } as unknown as Response;
  }) as unknown as typeof fetch;
}

interface Capture {
  /** stdout: the one `--json` document, and nothing else. */
  out: string[];
  err: string[];
  log: string[];
  /** The human half — `console.log` and stderr in write order — which is what
   * a test's `output` reads. stdout is deliberately NOT folded in: the JSON
   * tests assert on it alone. */
  lines: string[];
  restore: () => void;
}

/** All three channels apart: the working-state pulse and every refusal go to
 * stderr, the prose to `console.log`, the `--json` document to stdout. Always
 * restored in a `finally` — a throw with the writes still swapped hides every
 * later test's output, including the reporter's. */
function capture(): Capture {
  const out: string[] = [];
  const err: string[] = [];
  const log: string[] = [];
  const lines: string[] = [];
  const realLog = console.log;
  const realOut = process.stdout.write.bind(process.stdout);
  const realErr = process.stderr.write.bind(process.stderr);
  console.log = ((...args: unknown[]) => {
    const line = args.map(String).join(" ");
    log.push(line);
    lines.push(line);
  }) as typeof console.log;
  process.stdout.write = ((chunk: string) => (out.push(String(chunk)), true)) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string) => (err.push(String(chunk)), lines.push(String(chunk)), true)) as typeof process.stderr.write;
  return {
    out,
    err,
    log,
    lines,
    restore: () => {
      console.log = realLog;
      process.stdout.write = realOut;
      process.stderr.write = realErr;
    },
  };
}

interface RunDeps {
  runner: CommandRunner;
  fs: FakeFs;
  localFs?: FakeFs;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  readStdin?: () => Promise<string>;
}

/** `run` with every channel captured. `env` defaults EMPTY: the firewall step
 * reads it for the port `ufw enable` must leave open (20.F5), and the
 * developer's own SSH session on 2222 would otherwise leak into the
 * transcript. A test meaning an SSH session says so. */
async function runCaptured(args: string[], deps: RunDeps): Promise<{ code: number; cap: Capture }> {
  const cap = capture();
  try {
    const code = await run(args, {
      runner: deps.runner,
      fs: deps.fs,
      ...(deps.localFs ? { localFs: deps.localFs } : {}),
      ...(deps.readStdin ? { readStdin: deps.readStdin } : {}),
      fetchImpl: deps.fetchImpl ?? fakeFetch(),
      sleep: async () => undefined,
      env: deps.env ?? {},
    });
    return { code, cap };
  } finally {
    cap.restore();
  }
}

/** The same run, read as a human would: the exit code and everything said. */
async function runInit(args: string[], deps: RunDeps) {
  const { code, cap } = await runCaptured(args, deps);
  return { code, output: cap.lines.join("\n") };
}

/** A fresh fixture box, `init` run against it, and both halves back. `box`
 * describes the box to `makeFs` AND `makeRunner`; a test whose filesystem and
 * runner must disagree — an installed box whose FakeFs is still bare — builds
 * the two itself. */
async function initFresh(
  args: string[] = ARGS_BASE,
  opts: { box?: BoxOptions & { env?: string }; env?: Record<string, string | undefined>; localFs?: FakeFs } = {},
) {
  const fs = makeFs(opts.box ?? {});
  const runner = makeRunner(opts.box ?? {});
  const result = await runInit(args, {
    runner,
    fs,
    ...(opts.localFs ? { localFs: opts.localFs } : {}),
    ...(opts.env ? { env: opts.env } : {}),
  });
  return { fs, runner, ...result };
}

/** The mutating argv the plan issued, run-specific values swapped back to the
 * fixture's placeholders. */
function normalize(argv: readonly string[]): string[] {
  return argv.map((part) =>
    part
      .split(INSTALL_DIR)
      .join("<INSTALL_DIR>")
      .split(REGISTRY_USERNAME)
      .join("<REGISTRY_USERNAME>"),
  );
}

/** Read-only `sh -c` programs, matched on the WHOLE argv: host-facts' musl
 * probe only. Every other `sh -c` — above all SshFs's WRITE_PROGRAM and
 * ATOMIC_PROGRAM — is a mutation and belongs in the transcript. */
const SH_PROBES: ReadonlyArray<(argv: string[]) => boolean> = [
  (argv) => argv[1] === "-c" && (argv[2] ?? "").startsWith("ls /lib/ld-musl-"),
];

/** The mutations: recorded calls minus the read-only probes around them
 * (doctor's facts + the cron reads). */
function mutations(runner: FakeRunner): string[][] {
  const PROBES = new Set([
    "id",
    "which",
    "ss",
    "nproc",
    "free",
    "df",
    "ip",
    "dpkg",
    "lsb_release",
    // Read-only host-facts probes added by adapters/host-facts.ts.
    "cat",
    "uname",
    "ldd",
    "command",
    "podman",
    "podman-compose",
    "docker-compose",
    "systemd-detect-virt",
    // Read-only: `sshd -T` answers the firewall step's port question.
    "sshd",
    // Read-only: doctor's widened cron gather (13 F3) greps /etc/cron.d.
    "grep",
  ]);
  return runner.calls
    .map((c) => c.argv)
    .filter((argv) => {
      const head = argv[0] ?? "";
      if (PROBES.has(head)) return false;
      // `sh` must NOT be in PROBES: dropping by head filtered SshFs's write of
      // a customer's `.env` out of the parity contract (07, 7.12).
      if (head === "sh" && !SH_PROBES.some((probe) => probe(argv))) return true;
      if (head === "sh") return false;
      if (head === "crontab" && argv[1] === "-l") return false;
      if (head === "docker" && (argv[1] === "--version" || argv[1] === "ps")) return false;
      // `systemctl is-active` is doctor's read of the console's control unit
      // (admin-control); every other systemctl call is a mutation.
      if (head === "systemctl" && argv[1] === "is-active") return false;
      // `ufw version` is the firewall step's "is ufw here at all" probe; every other ufw call is a mutation.
      if (head === "ufw" && argv[1] === "version" && argv.length === 2) return false;
      // Preflight reads: `ls`/`version` and `ps -q caddy` (own-caddy exception
      // of the 80/443 check, 16-HIGH 5).
      if (head === "docker" && argv[1] === "compose" && (argv[2] === "ls" || argv[2] === "version")) return false;
      if (head === "docker" && argv[1] === "compose" && argv.includes("ps")) return false;
      // `systemctl --version` is host-facts' init probe; every other systemctl
      // is a mutation and must reach the transcript.
      if (head === "systemctl" && argv[1] === "--version") return false;
      if (head === "rm" && argv.includes(`${INSTALL_DIR}/.foxden-init-state.json`)) return false;
      return true;
    })
    .map((argv) => normalize(argv));
}

/** §4.5: no secret value in any argv of any call, ever. */
function assertNoSecretsInArgv(runner: FakeRunner): void {
  const flat = runner.calls.map((c) => c.argv.join(" ")).join("\n");
  for (const secret of [REGISTRY_TOKEN, BASIC_AUTH_PASS, ANTHROPIC_KEY, BCRYPT, "re_fixture_1234567890123456"]) {
    expect(flat).not.toContain(secret);
  }
}

function envOf(fs: FakeFs): Promise<string> {
  return fs.readFile(`${INSTALL_DIR}/.env`);
}

function valueOf(env: string, key: string): string | undefined {
  return env.split("\n").find((l) => l.startsWith(`${key}=`))?.slice(key.length + 1);
}

describe("07-7.12 — mutations() drops probes by shape, not by command head", () => {
  test("an SshFs write reaches the transcript instead of being filtered out as `sh`", async () => {
    // A bare "sh" in PROBES dropped SshFs.writeFileAtomic — the call putting a
    // customer's `.env` on their box — out of the contract.
    const runner = new FakeRunner([{ match: (a) => a[0] === "sh", result: ok() }]);
    await new SshFs(runner).writeFileAtomic(`${INSTALL_DIR}/.env`, "K=v\n", 0o600);

    const seen = mutations(runner);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.slice(0, 2)).toEqual(["sh", "-c"]);
    expect(seen[0]!).toContain("<INSTALL_DIR>/.env");
  });

  test("the one read-only `sh -c` probe is still dropped, and by its whole argv", async () => {
    const runner = new FakeRunner([{ match: (a) => a[0] === "sh", result: ok() }]);
    await runner.run(["sh", "-c", "ls /lib/ld-musl-* 2>/dev/null"]);
    expect(mutations(runner)).toEqual([]);

    // …and a DIFFERENT `sh -c` is not waved through by the same head.
    const other = new FakeRunner([{ match: (a) => a[0] === "sh", result: ok() }]);
    await other.run(["sh", "-c", "rm -rf /var/lib/docker"]);
    expect(mutations(other)).toHaveLength(1);
  });
});

describe("foxden init on the box itself, where a missing program cannot be spawned", () => {
  test("a box with no ufw gets it installed at the firewall step instead of stopping there", async () => {
    // Over SSH `ufw version` exits 127; the local runner throws. Init on a fresh Ubuntu box stopped at
    // "failed to spawn: ufw version".
    const inner = makeRunner({});
    let ufw = false;
    const runner: CommandRunner = {
      run(argv, opts) {
        if (argv[0] === "apt-get" && argv.includes("ufw")) ufw = true;
        if (argv[0] === "ufw" && !ufw) return Promise.reject(new RunnerError(`failed to spawn: ${argv.join(" ")}`, argv, "spawn"));
        return inner.run(argv, opts);
      },
    };
    // Two products: the box-wide firewall runs first, before any product has installed its OS packages.
    const { code } = await runInit(MULTI_ARGS, { runner, fs: makeMultiFs() });
    expect(code).toBe(0);
    inner.expectCall((a) => a[0] === "apt-get" && a.includes("ufw"));
    inner.expectCall((a) => a[0] === "ufw" && a[1] === "--force" && a[2] === "enable");
  });
});

describe("foxden init — golden parity with install.sh", () => {
  test("fresh fleet-tier box emits install.sh's mutation sequence, in order", async () => {
    const { runner, code } = await initFresh();

    expect(code).toBe(0);
    expect(mutations(runner)).toEqual(TRANSCRIPT.exec.map((e) => e.argv));
  });

  test("and writes exactly the files install.sh writes, in order", async () => {
    const { fs } = await initFresh();

    const written = fs.atomicWrites
      // foxden's own bookkeeping, outside the plan and outside install.sh's
      // remit: the resume state, and the record of where this install landed.
      .filter((p) => !p.endsWith(".foxden-init-state.json") && p !== INSTALL_RECORD_PATH)
      .map((p) => p.split(INSTALL_DIR).join("<INSTALL_DIR>").split(PASSPHRASE_FILE).join("<PASSPHRASE_FILE>"));
    expect(written).toEqual(TRANSCRIPT.writes.map((w) => w.path));
  });

  test("no secret ever reaches an argv; they travel on stdin", async () => {
    const { runner } = await initFresh();

    assertNoSecretsInArgv(runner);
    expect(runner.expectCall((a) => a[1] === "run" && a.includes("hash-password")).stdin).toBe(`${BASIC_AUTH_PASS}\n`);
    expect(runner.expectCall((a) => a[1] === "login").stdin).toBe(REGISTRY_TOKEN);
  });

  test("the .env it writes is 0600, carries the generated secrets, and $$-escapes the hash", async () => {
    const { fs } = await initFresh();

    const env = await envOf(fs);
    expect(fs.modeOf(`${INSTALL_DIR}/.env`)).toBe(0o600);
    for (const key of ["AUTH_SECRET", "BOT_SERVICE_SECRET", "ARCTIC_UPDATER_SECRET", "CRON_SECRET"]) {
      expect(valueOf(env, key), key).toMatch(/^[0-9a-f]{64}$/);
    }
    // install.sh:256-257 — every `$` doubled or Compose truncates the hash.
    expect(valueOf(env, "ARCTIC_BASIC_AUTH_HASH")).toBe(BCRYPT.split("$").join("$$"));
    expect(valueOf(env, "APP_URL")).toBe(`https://${DOMAIN}`);
    expect(valueOf(env, "ARCTIC_DOMAIN")).toBe(DOMAIN);
    expect(valueOf(env, "COMPOSE_PROFILES")).toBe("tls,updater");
    expect(valueOf(env, "STACK_NAME")).toBe("codefox-recall");
    expect(valueOf(env, "BACKUP_PASSPHRASE_FILE")).toBe(PASSPHRASE_FILE);
    // Fleet tier: no overlay, so no overlay marker either.
    expect(env).not.toContain("FOXDEN_OVERLAYS");
  });
});

/** install.sh's own text, read at test time — the parity contract's second
 * source beside the transcript fixture. */
function installSh(): string {
  return readFileSync(path.join(import.meta.dir, "../../../../products/arctic/scripts/install.sh"), "utf8");
}

/** The body of `cat > <path> <<'EOF' … EOF` in install.sh, verbatim. */
function heredocFor(target: string): string {
  const lines = installSh().split("\n");
  const start = lines.findIndex((l) => l.includes(`cat > ${target} <<`));
  expect(start, `install.sh has no heredoc writing ${target}`).toBeGreaterThan(-1);
  const end = lines.findIndex((l, i) => i > start && l.trim() === "EOF");
  expect(end, `install.sh's ${target} heredoc is unterminated`).toBeGreaterThan(start);
  return `${lines.slice(start + 1, end).join("\n")}\n`;
}

describe("07-7.13 — the heredocs install.sh writes are compared by CONTENT, not by path", () => {
  // Paths alone let an empty daemon.json, or a 10 GB cap where 10 MB was meant,
  // pass the diff — hiding the full root disk both files prevent.
  test("/etc/docker/daemon.json is byte-identical to install.sh's heredoc", async () => {
    const { fs } = await initFresh();

    const written = await fs.readFile("/etc/docker/daemon.json");
    expect(written).toBe(heredocFor("/etc/docker/daemon.json"));
    // Named separately: re-indentation keeps the two equal, a lost cap doesn't.
    expect(JSON.parse(written)).toEqual({
      "log-driver": "json-file",
      "log-opts": { "max-size": "10m", "max-file": "3" },
    });
  });

  test("00-size-cap.conf is byte-identical to what install.sh printf's", async () => {
    const { fs } = await initFresh();

    // install.sh:187 — `printf '[Journal]\nSystemMaxUse=200M\n' > …`.
    const format = /printf '([^']*)' > \/etc\/systemd\/journald\.conf\.d\/00-size-cap\.conf/.exec(installSh())?.[1];
    expect(format, "install.sh no longer printf's the journald cap — re-read this test").toBeDefined();
    const expected = format!.split("\\n").join("\n");

    expect(await fs.readFile("/etc/systemd/journald.conf.d/00-size-cap.conf")).toBe(expected);
    expect(expected).toContain("SystemMaxUse=200M");
  });
});

/** Every `seed_kv KEY` install.sh calls, read AT TEST TIME: `.env` is a write
 * PATH only, so a key install.sh seeds and foxden does not was invisible to the
 * parity diff (07, 7.11). */
function installShSeedKeys(): string[] {
  const script = installSh();
  const keys = [...script.matchAll(/^\s*(?:.*\|\|\s*)?seed_kv\s+([A-Za-z_][A-Za-z0-9_]*)\s/gm)].map((m) => m[1]!);
  return [...new Set(keys)];
}

describe("07-7.11 — the .env foxden writes carries every key install.sh seeds", () => {
  test("install.sh's seed_kv list is non-trivial and read from the script, not pinned here", () => {
    // A regexp matching nothing makes every assertion below vacuously true.
    const keys = installShSeedKeys();
    expect(keys.length).toBeGreaterThan(12);
    expect(keys).toContain("ARCTIC_BASIC_AUTH_HASH");
    expect(keys).toContain("RECALL_REGISTRY_TOKEN");
  });

  test("every seed_kv key install.sh writes is present in foxden's .env, none of them blank", async () => {
    const { fs } = await initFresh();
    const env = await envOf(fs);

    // An older install.sh asked for an Anthropic key; foxden never writes one (a product's AI runs only
    // through Codefox Admin's gateway), so that line is no part of the parity.
    const seeded = installShSeedKeys().filter((key) => key !== "ANTHROPIC_API_KEY");
    const missing = seeded.filter((key) => (valueOf(env, key) ?? "") === "");
    expect(missing).toEqual([]);
  });

  test("the derived values are derived the way install.sh derives them", async () => {
    const { fs } = await initFresh();
    const env = await envOf(fs);

    // install.sh:279 / 310 — the public origin. AUTH_URL is aliased to it in
    // docker-compose.yml, so it is no longer a line foxden writes.
    expect(valueOf(env, "APP_URL")).toBe(`https://${DOMAIN}`);
    expect(valueOf(env, "AUTH_URL")).toBeUndefined();
    // install.sh:281 / 315 — admin email is both app admin list and ACME account.
    expect(valueOf(env, "ADMIN_EMAILS")).toBe("ops@example.com");
    expect(valueOf(env, "ARCTIC_ACME_EMAIL")).toBe("ops@example.com");
    expect(valueOf(env, "ARCTIC_DOMAIN")).toBe(DOMAIN);
    expect(valueOf(env, "ARCTIC_BASIC_AUTH_USER")).toBe("arctic");
    expect(valueOf(env, "RECALL_REGISTRY_USERNAME")).toBe(REGISTRY_USERNAME);
    expect(valueOf(env, "RECALL_REGISTRY_TOKEN")).toBe(REGISTRY_TOKEN);
    // A product's AI runs only through Codefox Admin's gateway: no AI key or model is ever written here.
    for (const key of ["AI_API_KEY", "AI_MODEL_FAST", "AI_MODEL_BEST", "ANTHROPIC_API_KEY"]) expect(valueOf(env, key)).toBeUndefined();
    // The updater sidecar URL is pinned in docker-compose.yml (2026-09-08).
    expect(valueOf(env, "ARCTIC_UPDATER_URL")).toBeUndefined();
  });
});

/** What an install.sh-installed Arctic box's root crontab already holds: the
 * disk guard, the nightly backup, and — with its own absolute marker, which a
 * no-op re-run must see (16-HIGH 7.1) — the weekly restore drill. */
const INSTALLED_CRONTAB = [
  `17 4 * * * ${INSTALL_DIR}/scripts/disk-guard.sh`,
  `35 1 * * * ${INSTALL_DIR}/deploy/backup.sh >> /var/log/codefox-recall-backup.log 2>&1`,
  `35 3 * * 0 ${INSTALL_DIR}/deploy/restore-verify.sh >> /var/log/codefox-recall-restore-verify.log 2>&1`,
  `* * * * * curl -K ${INSTALL_DIR}/.foxden-calendar-sync.conf >> /var/log/cron-calendar.log 2>&1`,
  "",
].join("\n");

describe("foxden init — re-run on an install.sh-installed box", () => {
  async function firstRun() {
    return envOf((await initFresh()).fs);
  }

  test("mutates no secret, leaves STACK_NAME alone, and says what it did not need to do", async () => {
    const existingEnv = await firstRun();
    const fs = makeFs({ installed: true, env: existingEnv });
    const runner = makeRunner({
      installed: true,
      crontab: INSTALLED_CRONTAB,
    });

    const { code, output } = await runInit(ARGS_BASE, { runner, fs });

    expect(code).toBe(0);
    expect(await envOf(fs)).toBe(existingEnv);
    expect(valueOf(await envOf(fs), "STACK_NAME")).toBe("codefox-recall");
    expect(fs.atomicWrites.filter((p) => p === `${INSTALL_DIR}/.env`)).toHaveLength(0);
    expect(runner.calls.filter((c) => c.argv[0] === "crontab" && c.argv[1] === "-")).toHaveLength(0);
    expect(runner.calls.some((c) => c.argv.includes("docker-ce"))).toBe(false);
    expect(output).toContain("docker already installed");
    expect(output).toContain("nothing rewritten");
    expect(output).toContain("cron already installed");
    assertNoSecretsInArgv(runner);
  });

  test("the backup cron is appended exactly once across two runs", async () => {
    const fs1 = makeFs({});
    const runner1 = makeRunner({});
    await runInit(ARGS_BASE, { runner: runner1, fs: fs1 });

    const backupWrite = runner1.calls.find(
      (c) => c.argv[0] === "crontab" && c.argv[1] === "-" && (c.stdin ?? "").includes("deploy/backup.sh"),
    );
    const occurrences = (backupWrite?.stdin ?? "").split(`${INSTALL_DIR}/deploy/backup.sh`).length - 1;
    expect(occurrences).toBe(1);
    // `COMPOSE_DIR` on the line (audit D F1/F7): cron's environment is bare.
    expect(backupWrite?.stdin).toContain(`35 1 * * * COMPOSE_DIR=${INSTALL_DIR} ${INSTALL_DIR}/deploy/backup.sh`);

    const fs2 = makeFs({ installed: true, env: await envOf(fs1) });
    const runner2 = makeRunner({
      installed: true,
      crontab: INSTALLED_CRONTAB,
    });
    await runInit(ARGS_BASE, { runner: runner2, fs: fs2 });

    expect(runner2.calls.filter((c) => c.argv[0] === "crontab" && c.argv[1] === "-")).toHaveLength(0);
  });
});

describe("foxden init --dry-run", () => {
  test("applies nothing and exits 0", async () => {
    const { fs, runner, code, output } = await initFresh([...ARGS_BASE, "--dry-run"]);

    expect(code).toBe(0);
    expect(mutations(runner)).toEqual([]);
    expect(fs.atomicWrites).toEqual([]);
    expect(output).toContain("Nothing has been written yet.");
    expect(output).toContain("--dry-run: nothing was applied.");
  });

  test("the review says the product files come from the binary, not the network", async () => {
    const { code, output } = await initFresh([...ARGS_BASE, "--dry-run"]);

    expect(code).toBe(0);
    // An unstamped test build is not a signed release, and does not claim to be.
    expect(output).toContain("Product files come from: this foxden binary (a local build, not a signed release)");
    // The load-bearing half of that sentence: nothing is downloaded to be run.
    expect(output).toContain("nothing is downloaded");
  });

  test("--json prints one document describing the plan and applies nothing", async () => {
    const fs = makeFs({});
    const runner = makeRunner({});
    const { code, cap } = await runCaptured([...ARGS_BASE, "--dry-run", "--json"], { runner, fs });

    expect(code).toBe(0);
    expect(cap.out).toHaveLength(1);
    const doc = JSON.parse(cap.out[0] ?? "") as { dryRun: boolean; plan: Array<{ id: string }>; overlay: string | null };
    expect(doc.dryRun).toBe(true);
    expect(doc.overlay).toBeNull();
    expect(doc.plan.map((s) => s.id)).toContain("compose-up");
    expect(mutations(runner)).toEqual([]);
  });
});

describe("foxden init — the T9 gap fixes install.sh never made", () => {
  test("a baseline-tier box gets the single-bot overlay in every compose argv, and a marker in .env", async () => {
    const fs = makeFs({});
    // 2 vCPU / 4 GB / 40 GB — Arctic's baseline tier.
    const runner = makeRunner({ vcpu: "2", ramBytes: "4294967296", diskBytes: "42949672960" });

    const { code, output } = await runInit(ARGS_BASE, { runner, fs });

    expect(code).toBe(0);
    for (const verb of ["pull", "up"]) {
      const call = runner.expectCall((a) => a[1] === "compose" && a.includes(verb));
      expect(call.argv).toContain("-f");
      expect(call.argv).toContain(`${INSTALL_DIR}/docker-compose.single-bot.yml`);
    }
    // Staged from the binary, byte for byte — not just referenced.
    expect(await fs.readFile(`${INSTALL_DIR}/docker-compose.single-bot.yml`)).toBe(
      stackFile("recall", "docker-compose.single-bot.yml"),
    );
    expect(valueOf(await envOf(fs), "FOXDEN_OVERLAYS")).toBe("single-bot");
    expect(output).toContain("single-bot");
  });

  test("an 8 GB ARM box uses the two-bot preset despite kernel-reserved RAM", async () => {
    const { fs, runner, code } = await initFresh(ARGS_BASE, { box: { vcpu: "4", ramBytes: String(7729 * 1024 * 1024), diskBytes: String(71 * 1024 ** 3) } });
    expect(code).toBe(0);
    const calls = runner.calls.filter(c => c.argv[0] === "docker" && c.argv[1] === "compose" && c.argv.includes("-f"));
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(call.argv).toContain(`${INSTALL_DIR}/docker-compose.two-bot.yml`);
    expect(valueOf(await envOf(fs), "FOXDEN_OVERLAYS")).toBe("two-bot");
    expect(await fs.readFile(`${INSTALL_DIR}/docker-compose.two-bot.yml`)).toBe(stackFile("recall", "docker-compose.two-bot.yml"));
  });

  test("a fleet-tier box gets no overlay", async () => {
    const { runner } = await initFresh();

    const pull = runner.expectCall((a) => a[1] === "compose" && a.includes("pull"));
    expect(pull.argv.filter((p) => p === "-f")).toHaveLength(1);
    expect(pull.argv.join(" ")).not.toContain("single-bot");
  });

  test("a fresh large box keeps four bots unless eight is requested", async () => {
    const fs = makeFs({});
    const runner = makeRunner({ vcpu: "16", ramBytes: String(32 * 2 ** 30), diskBytes: String(200 * 2 ** 30) });
    const { code } = await runInit(ARGS_BASE, { runner, fs });
    expect(code).toBe(0);
    const up = runner.expectCall((a) => a[1] === "compose" && a.includes("up"));
    expect(up.argv.filter((a) => a === "-f")).toHaveLength(1);
    expect(valueOf(await envOf(fs), "FOXDEN_OVERLAYS")).not.toBe("fleet-8");
  });

  test("explicit personal capacity on a large box installs two bots", async () => {
    const { code, runner, fs } = await initFresh([...ARGS_BASE, "--tier", "personal"]);
    expect(code).toBe(0);
    const up = runner.expectCall((a) => a[1] === "compose" && a.includes("up"));
    expect(up.argv).toContain(`${INSTALL_DIR}/docker-compose.two-bot.yml`);
    expect(valueOf(await envOf(fs), "FOXDEN_OVERLAYS")).toBe("two-bot");
  });

  test("explicit fleet-8 on a large box gets the eight-bot overlay in every compose argv, and a marker in .env", async () => {
    const fs = makeFs({});
    // 16 vCPU / 32 GiB / 200 GB: past the fleet-8 floor (12 / 12 / 80).
    const runner = makeRunner({ vcpu: "16", ramBytes: String(32 * 2 ** 30), diskBytes: String(200 * 2 ** 30) });

    const { code, output } = await runInit([...ARGS_BASE, "--tier", "fleet-8"], { runner, fs });

    expect(code).toBe(0);
    for (const verb of ["pull", "up"]) {
      const call = runner.expectCall((a) => a[1] === "compose" && a.includes(verb));
      expect(call.argv).toContain(`${INSTALL_DIR}/docker-compose.fleet-8.yml`);
      expect(call.argv.join(" ")).not.toContain("single-bot");
    }
    expect(await fs.readFile(`${INSTALL_DIR}/docker-compose.fleet-8.yml`)).toBe(
      stackFile("recall", "docker-compose.fleet-8.yml"),
    );
    expect(valueOf(await envOf(fs), "FOXDEN_OVERLAYS")).toBe("fleet-8");
    expect(valueOf(await envOf(fs), "COMPOSE_FILE")).toBe("docker-compose.yml:docker-compose.fleet-8.yml");
    expect(output).toContain("fleet-8");
  });

  test("backups: both scripts staged, cron installed, passphrase generated 0600", async () => {
    const { fs } = await initFresh();

    // Written from the binary at 0700 root-only — never fetched, never 0755.
    for (const script of ["deploy/backup.sh", "deploy/restore-verify.sh"]) {
      expect(await fs.readFile(`${INSTALL_DIR}/${script}`)).toBe(stackFile("recall", script));
      expect(fs.modeOf(`${INSTALL_DIR}/${script}`)).toBe(0o700);
    }
    expect(fs.modeOf(PASSPHRASE_FILE)).toBe(0o600);
    expect((await fs.readFile(PASSPHRASE_FILE)).trim()).toMatch(/^[0-9a-f]{64}$/);
  });

  test("CRON_SECRET is generated and the calendar cron carries it in a 0600 curl config, not in argv", async () => {
    const { fs, runner } = await initFresh();

    const secret = valueOf(await envOf(fs), "CRON_SECRET");
    expect(secret).toMatch(/^[0-9a-f]{64}$/);

    const conf = `${INSTALL_DIR}/.foxden-calendar-sync.conf`;
    expect(fs.modeOf(conf)).toBe(0o600);
    expect(await fs.readFile(conf)).toContain(`X-Cron-Secret: ${secret}`);

    const cronWrite = runner.calls.find(
      (c) => c.argv[0] === "crontab" && c.argv[1] === "-" && (c.stdin ?? "").includes("calendar-sync"),
    );
    expect(cronWrite?.stdin).toContain(`curl -K ${conf}`);
    expect(cronWrite?.stdin).not.toContain(secret!);
  });

  test("a standalone Arctic's calendar cron calls the app on loopback, never the public address behind the password gate", async () => {
    const { fs } = await initFresh();
    const conf = await fs.readFile(`${INSTALL_DIR}/.foxden-calendar-sync.conf`);
    // The public address sits behind Caddy's Basic Auth, which answered this tick 401 every minute: auto-join was dead.
    expect(conf).toContain('url = "http://127.0.0.1:3000/api/cron/calendar-sync"');
    expect(conf).not.toContain(DOMAIN);
  });

  test("a standalone Arctic with no sign-in provider prints the setup link its first screen asks for, from the .env's token", async () => {
    const { fs, runner, output, code } = await initFresh();
    expect(code).toBe(0);
    const token = valueOf(await envOf(fs), "ARCTIC_SETUP_TOKEN");
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(output).toContain(`Setup link: https://${DOMAIN}/signin?setup=${token}`);
    expect(output).toContain("foxden console link prints it again");
    expect(output).toContain("1. Open the setup link above");
    for (const call of runner.calls) expect(call.argv.join(" ")).not.toContain(token!);
    const jsonFs = makeFs({});
    const json = await runCaptured([...ARGS_BASE, "--json"], { runner: makeRunner({}), fs: jsonFs });
    const doc = JSON.parse(json.cap.out[0] ?? "") as { handover: { setupUrl: string | null } };
    expect(doc.handover.setupUrl).toBe(`https://${DOMAIN}/signin?setup=${valueOf(await envOf(jsonFs), "ARCTIC_SETUP_TOKEN")}`);
  });

  test("with a Google client the provider is the door, so no setup link is printed", async () => {
    const fs = makeFs({});
    fs.seed("/run/secrets/google", "GOCSPX-test-secret\n", 0o600);
    const { code, output: out } = await runInit(
      [...ARGS_BASE, "--google-client-id", "123-abc.apps.googleusercontent.com", "--google-client-secret-file", "/run/secrets/google"],
      { runner: makeRunner({}), fs },
    );
    expect(code).toBe(0);
    expect(out).toContain("is up ==");
    expect(out).not.toContain("Setup link:");
    expect(out).not.toContain("/signin?setup=");
  });
});

describe("foxden init — a blocking preflight failure stops the run (§4.4)", () => {
  test("a non-root box fails the blocking root check: nothing is mutated, exit 1", async () => {
    const { fs, runner, code, output } = await initFresh(ARGS_BASE, { box: { idUid: "1000" } });

    expect(code).toBe(1);
    // 12-copy-errors #18: refusal leads with "nothing was written" and names
    // the observation, not the internal check-id tuple.
    expect(output).toContain("foxden init: nothing has been written; 1 check failed before install could start.");
    expect(output).toContain("Arctic: not running as root");
    expect(output).toContain("→ foxden init");
    // Preflight is before the review and before any mutation.
    expect(mutations(runner)).toEqual([]);
    expect(fs.atomicWrites).toEqual([]);
    expect(output).not.toContain("Review what");
  });
});

describe("foxden init — failure, state and --resume", () => {
  test("a mid-run failure leaves a resumable state file with no secret in it", async () => {
    const { fs, code, output } = await initFresh(
      ARGS_BASE,
      { box: { fail: (argv) => argv[1] === "compose" && argv.includes("pull") } },
    );

    expect(code).toBe(1);
    expect(output).toContain("foxden init --resume");

    const raw = await fs.readFile(`${INSTALL_DIR}/.foxden-init-state.json`);
    const state = JSON.parse(raw) as { completedStepIds: string[]; answers: Record<string, string> };
    expect(state.completedStepIds).toContain("firewall");
    expect(state.completedStepIds).not.toContain("compose-pull");
    expect(state.answers.domain).toBe(DOMAIN);
    expect(Object.keys(state.answers)).not.toContain("registryToken");
    expect(Object.keys(state.answers)).not.toContain("basicAuthPass");
    expect(Object.keys(state.answers)).not.toContain("aiApiKey");
    for (const secret of [REGISTRY_TOKEN, BASIC_AUTH_PASS, ANTHROPIC_KEY]) {
      expect(raw).not.toContain(secret);
    }
  });

  test("--resume skips the steps that already completed", async () => {
    const fs = makeFs({});
    const failing = makeRunner({ fail: (argv) => argv[1] === "compose" && argv.includes("pull") });
    await runInit(ARGS_BASE, { runner: failing, fs });

    const resumeRunner = makeRunner({ installed: true });
    const { code, output } = await runInit([...ARGS_BASE, "--resume"], { runner: resumeRunner, fs });

    expect(code).toBe(0);
    expect(output).toContain("already done");
    // The firewall completed on the first run; the second run must not touch it.
    expect(resumeRunner.calls.some((c) => c.argv[0] === "ufw")).toBe(false);
    resumeRunner.expectCall((a) => a[1] === "compose" && a.includes("pull"));
    resumeRunner.expectCall((a) => a[0] === "rm" && a.includes(`${INSTALL_DIR}/.foxden-init-state.json`));
  });

  test("SB1.4: the earlier answers a diverging --resume quotes are the state file's bytes, filtered", async () => {
    const fs = makeFs({});
    const failing = makeRunner({ fail: (argv) => argv[1] === "compose" && argv.includes("pull") });
    await runInit(ARGS_BASE, { runner: failing, fs });

    // An OSC 52 in a file whoever can write <installDir> chose reached the
    // operator's clipboard through the "answers differently" note.
    const statePath = `${INSTALL_DIR}/.foxden-init-state.json`;
    const state = JSON.parse(await fs.readFile(statePath)) as { answers: Record<string, string> };
    state.answers.domain = "was\x1b]52;c;cm0gLXJmIC8=\x07planted.example.com";
    await fs.writeFile(statePath, JSON.stringify(state), 0o600);

    const { code, output } = await runInit([...ARGS_BASE, "--resume"], { runner: makeRunner({ installed: true }), fs });
    expect(code).toBe(2);
    expect(output).toContain("answers differently");
    expect(output).toContain("wasplanted.example.com");
    expect(output).not.toContain("\x1b]52");
  });
});

// Phase 2 — multi-product init (shared-ingress products; Arctic untouched)

const CRM_EXAMPLE = readFileSync(path.join(import.meta.dir, "../../../../products/crm/.env.example"), "utf8");
const AUTH_EXAMPLE = readFileSync(
  path.join(import.meta.dir, "../../../../products/admin/apps/auth/.env.example"),
  "utf8",
);

const GOOGLE_CLIENT_ID = "1234567890-abc.apps.googleusercontent.com";

const MULTI_ARGS = [
  "--non-interactive",
  "--products",
  "crm,admin",
  "--domain",
  "example.com",
  "--admin-email",
  "ops@example.com",
  "--registry-username",
  REGISTRY_USERNAME,
  "--registry-token-file",
  "/run/secrets/token",
  // Fennec signs people in with Google only — its manifest asks for the pair.
  "--google-client-id",
  GOOGLE_CLIENT_ID,
  "--google-client-secret-file",
  "/run/secrets/google",
  // Pampas names the organisation; harmless on a selection without it.
  "--org-name",
  "Example Ltd",
  "--resend-from-email", "signin@example.com",
  "--resend-api-key-file", "/run/secrets/resend",
];

const GOOGLE_CLIENT_SECRET = "GOCSPX-test-secret";

function makeMultiFs(): FakeFs {
  const fs = new FakeFs();
  fs.seed("/opt/codefox-crm/.env.example", CRM_EXAMPLE, 0o644);
  fs.seed("/opt/codefox-auth/.env.example", AUTH_EXAMPLE, 0o644);
  fs.seed("/run/secrets/token", `${REGISTRY_TOKEN}\n`, 0o600);
  fs.seed("/run/secrets/resend", "re_fixture_1234567890123456\n", 0o600);
  fs.seed("/run/secrets/google", `${GOOGLE_CLIENT_SECRET}\n`, 0o600);
  return fs;
}

describe("foxden init — multi-product (Phase 2)", () => {
  /** The suite on the two answers a person gives: no mail, no Google client, no Entra app, no organisation name. */
  const BARE_ARGS = ["--non-interactive", "--products", "crm,admin", "--domain", "example.com", "--admin-email", "ops@example.com"];

  test("a fresh install with no mail, Google or Microsoft goes ahead: the setup link is the way in, and the hand-over prints it first", async () => {
    const fs = makeMultiFs();
    const runner = makeRunner({});
    const { code, output } = await runInit(BARE_ARGS, { runner, fs });
    expect(code).toBe(0);

    const authEnv = await fs.readFile("/opt/codefox-auth/.env");
    const token = valueOf(authEnv, "ADMIN_SETUP_TOKEN");
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    const link = `https://admin.example.com/welcome?token=${token}`;
    expect(output).toContain("Open this link to finish setting up:");
    expect(output).toContain(link);
    expect(output).toContain("it signs you in as ops@example.com, the owner");
    expect(output).toContain("foxden console link   prints it again");
    // First: before any product's address, and said once.
    expect(output.indexOf("Open this link to finish setting up:")).toBeLessThan(output.indexOf("https://crm.example.com"));
    expect(output.split(link)).toHaveLength(2);
    expect(output).toContain("the setup link above, as ops@example.com");
    // The token is a secret like the others: named, generated, and in no command line.
    for (const call of runner.calls) expect(call.argv.join(" ")).not.toContain(token!);

    // Nothing was needed first, and nothing was invented: no mail, no Google, no Entra.
    for (const key of ["RESEND_API_KEY", "RESEND_FROM_EMAIL", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "ENTRA_CLIENT_ID"]) {
      expect(valueOf(authEnv, key) ?? "").toBe("");
    }
    const crmEnv = await fs.readFile("/opt/codefox-crm/.env");
    expect(valueOf(crmEnv, "GOOGLE_CLIENT_ID") ?? "").toBe("");
    // Fennec starts on this: the fixed row keeps `mock` off the box, and with no client Google is simply off.
    expect(valueOf(crmEnv, "GOOGLE_PROVIDER")).toBe("google");
    // The organisation's name was not asked: it is the email's domain until Admin's Home sets the real one.
    expect(valueOf(crmEnv, "SEED_ORG_NAME")).toBe("example.com");
  });

  test("a re-run keeps the setup token it made, and an Admin from before setup links gains one", async () => {
    const fs = makeMultiFs();
    expect((await runInit(BARE_ARGS, { runner: makeRunner({}), fs })).code).toBe(0);
    const first = valueOf(await fs.readFile("/opt/codefox-auth/.env"), "ADMIN_SETUP_TOKEN");
    expect((await runInit(BARE_ARGS, { runner: makeRunner({ installed: true, caddyRunning: true }), fs })).code).toBe(0);
    expect(valueOf(await fs.readFile("/opt/codefox-auth/.env"), "ADMIN_SETUP_TOKEN")).toBe(first);

    // The line taken out, as on a box installed before this: the next run makes it.
    const without = (await fs.readFile("/opt/codefox-auth/.env")).split("\n").filter((l) => !l.startsWith("ADMIN_SETUP_TOKEN=")).join("\n");
    fs.seed("/opt/codefox-auth/.env", without, 0o600);
    const again = await runInit(BARE_ARGS, { runner: makeRunner({ installed: true, caddyRunning: true }), fs });
    expect(again.code).toBe(0);
    const made = valueOf(await fs.readFile("/opt/codefox-auth/.env"), "ADMIN_SETUP_TOKEN");
    expect(made).toMatch(/^[0-9a-f]{64}$/);
    expect(made).not.toBe(first);
    expect(again.output).toContain(`https://admin.example.com/welcome?token=${made}`);
  });

  test("the missing-answer report still lists what a script must give: the owner's email, and nothing about sign-in", async () => {
    const fs = makeMultiFs();
    const runner = makeRunner({});
    const { code, cap } = await runCaptured(["--non-interactive", "--dry-run", "--json", "--products", "crm,admin", "--domain", "example.com"], { runner, fs });
    expect(code).toBe(2);
    const doc = JSON.parse(cap.out.join("")) as { ok: boolean; missing: Array<{ id: string; flag: string; envVar: string }> };
    expect(doc.ok).toBe(false);
    expect(doc.missing).toEqual([{ id: "adminEmail", flag: "--admin-email", envVar: "FOXDEN_ADMIN_EMAIL" }]);
    expect(mutations(runner)).toEqual([]);
    expect(fs.atomicWrites).toEqual([]);
  });

  test("a script that names the email link as the way in is still refused for missing Resend details, before any mutation", async () => {
    const fs = makeMultiFs();
    const runner = makeRunner({});
    const { code, output } = await runInit([...BARE_ARGS, "--sign-in-method", "email"], { runner, fs });
    expect(code).toBe(2);
    expect(output).toContain("--resend-api-key-file");
    expect(output).toContain("--resend-from-email");
    expect(mutations(runner)).toEqual([]);
    expect(fs.atomicWrites).toEqual([]);
  });

  test("crm+admin: both stacks planned in order, migrations between pull and up, one ingress", async () => {
    const fs = makeMultiFs();
    const runner = makeRunner({});

    const { code, output } = await runInit(MULTI_ARGS, { runner, fs });

    expect(code).toBe(0);

    // Sequential plans: every crm compose call precedes every auth one.
    const composeCalls = runner.calls
      .map((c) => c.argv)
      .filter((a) => a[0] === "docker" && a[1] === "compose")
      .map((a) => a.join(" "));
    const crmCalls = composeCalls.filter((c) => c.includes("/opt/codefox-crm"));
    const authCalls = composeCalls.filter((c) => c.includes("/opt/codefox-auth"));
    expect(crmCalls.length).toBeGreaterThan(0);
    expect(authCalls.length).toBeGreaterThan(0);
    expect(composeCalls.indexOf(crmCalls.at(-1)!)).toBeLessThan(composeCalls.indexOf(authCalls[0]!));

    // db up → migrate one-shot → app up, per product.
    for (const dir of ["/opt/codefox-crm", "/opt/codefox-auth"]) {
      const mine = composeCalls.filter((c) => c.includes(dir));
      const migrateIdx = mine.findIndex((c) => c.includes("run --rm migrate"));
      const pullIdx = mine.findIndex((c) => c.endsWith("pull"));
      const upIdx = mine.findIndex((c) => c.includes("up -d --remove-orphans"));
      expect(pullIdx).toBeLessThan(migrateIdx);
      expect(migrateIdx).toBeLessThan(upIdx);
    }

    // Ingress epilogue runs once, after both products. Match on `up -d`:
    // preflight's read-only `ps -q caddy` names the same dir.
    const ingressUp = composeCalls.find((c) => c.includes("/opt/foxden/ingress") && c.includes("up -d"));
    expect(ingressUp).toBeDefined();
    expect(composeCalls.indexOf(ingressUp!)).toBeGreaterThan(composeCalls.indexOf(authCalls.at(-1)!));
    expect(await fs.readFile("/opt/foxden/ingress/docker-compose.yml")).toContain("network_mode: host");
    const caddyfile = await fs.readFile("/opt/foxden/ingress/Caddyfile");
    expect(caddyfile).toContain("crm.example.com {");
    expect(caddyfile).toContain("reverse_proxy 127.0.0.1:3010");
    expect(caddyfile).toContain("admin.example.com {");
    expect(caddyfile).toContain("reverse_proxy 127.0.0.1:3020");
    expect(caddyfile).toContain("email ops@example.com");
    // Fennec's MCP route is handled by path prefix ahead of the app default.
    expect(caddyfile.indexOf("handle /mcp* {")).toBeGreaterThan(-1);
    expect(caddyfile).toContain("reverse_proxy 127.0.0.1:3011");
    expect(caddyfile.indexOf("handle /mcp* {")).toBeLessThan(caddyfile.indexOf("reverse_proxy 127.0.0.1:3010"));
    runner.expectCall((a) => a[0] === "ufw" && a[2] === "80/tcp");
    runner.expectCall((a) => a[0] === "ufw" && a[2] === "443/tcp");

    // ONE firewall pass, BEFORE any product's steps: never close 80/443 while
    // products install.
    const argvs = runner.calls.map((c) => c.argv);
    // No reset at all: existing rules survive (--reset-firewall opts in).
    expect(argvs.filter((a) => a[0] === "ufw" && a[1] === "--force" && a[2] === "reset")).toHaveLength(0);
    // One enable for the whole box, not one per product.
    expect(argvs.filter((a) => a[0] === "ufw" && a[2] === "enable")).toHaveLength(1);
    const first443 = argvs.findIndex((a) => a[0] === "ufw" && a[2] === "443/tcp");
    // Preflight READS: `compose ls`, and `ps -q caddy` — the own-caddy
    // exception of the 80/443 check (16-HIGH 5), which runs first.
    const firstCompose = argvs.findIndex(
      (a) =>
        a[0] === "docker" &&
        a[1] === "compose" &&
        a[2] !== "ls" &&
        a[2] !== "version" &&
        !a.includes("ps"),
    );
    expect(first443).toBeGreaterThan(-1);
    expect(first443).toBeLessThan(firstCompose);

    expect(output).toContain("https://crm.example.com");
    expect(output).toContain("https://admin.example.com");
    // The §9.9 hand-over: the MCP line names where to run it, the computer the agent runs on, and Admin's address,
    // which `foxden mcp` cannot read from a .env there.
    expect(output).toContain("foxden mcp install --origin https://admin.example.com --client claude-code");
    expect(output).toContain("on the computer you use Claude on");
    // No Arctic prose on a non-Arctic install.
    expect(output).not.toContain("Basic-Auth");
    expect(output).not.toContain("bot account");
  });

  test("each product's .env is seeded on its own subdomain host with its own secrets", async () => {
    const fs = makeMultiFs();
    const runner = makeRunner({});

    const { code } = await runInit(MULTI_ARGS, { runner, fs });
    expect(code).toBe(0);

    const crmEnv = await fs.readFile("/opt/codefox-crm/.env");
    expect(fs.modeOf("/opt/codefox-crm/.env")).toBe(0o600);
    expect(valueOf(crmEnv, "APP_ORIGIN")).toBe("https://crm.example.com");
    expect(valueOf(crmEnv, "SEED_OWNER_EMAIL")).toBe("ops@example.com");
    const crmPg = valueOf(crmEnv, "POSTGRES_PASSWORD");
    expect(crmPg).toMatch(/^[0-9a-f]{64}$/);
    expect(valueOf(crmEnv, "DATABASE_URL")).toBe(`postgres://crm:${crmPg}@db:5432/codefox_crm`);
    // The example's shipped placeholders never survive a fresh install.
    expect(valueOf(crmEnv, "APP_SECRET")).toMatch(/^[0-9a-f]{64}$/);
    expect(valueOf(crmEnv, "GOOGLE_PROVIDER")).toBe("google");
    // Suite backups are encrypted: per-product passphrase file, seeded key.
    expect(valueOf(crmEnv, "BACKUP_PASSPHRASE_FILE")).toBe("/etc/foxden/fennec-backup.pass");
    expect(fs.modeOf("/etc/foxden/fennec-backup.pass")).toBe(0o600);
    expect((await fs.readFile("/etc/foxden/fennec-backup.pass")).trim()).toMatch(/^[0-9a-f]{64}$/);

    const authEnv = await fs.readFile("/opt/codefox-auth/.env");
    expect(valueOf(authEnv, "RESEND_API_KEY")).toBe("re_fixture_1234567890123456");
    expect(valueOf(authEnv, "RESEND_FROM_EMAIL")).toBe("signin@example.com");
    assertNoSecretsInArgv(runner);
    expect(valueOf(authEnv, "APP_ORIGIN")).toBe("https://admin.example.com");
    expect(valueOf(authEnv, "BOOTSTRAP_ADMIN_EMAIL")).toBe("ops@example.com");
    // The operator's identity plane, not Codefox's.
    expect(valueOf(authEnv, "HOME_ORG_ID")).toBe("org_example_com");
    expect(valueOf(authEnv, "SIGNIN_ALLOWED_DOMAINS")).toBe("example.com");
    expect(valueOf(authEnv, "APP_SECRET")).toMatch(/^[0-9a-f]{64}$/);
    expect(valueOf(authEnv, "BACKUP_PASSPHRASE_FILE")).toBe("/etc/foxden/management-backup.pass");
    const authPg = valueOf(authEnv, "POSTGRES_PASSWORD");
    expect(authPg).toMatch(/^[0-9a-f]{64}$/);
    expect(authPg).not.toBe(crmPg);
    expect(valueOf(authEnv, "DATABASE_URL")).toBe(`postgres://auth:${authPg}@db:5432/codefox_auth`);
    // An optional key nobody answered reaches the container UNSET, not empty:
    // Compose passes `KEY=` through as "" and a product's own default never
    // applies (a blank ARCTIC_ACME_CA stopped Caddy dead).
    expect(valueOf(authEnv, "ANTHROPIC_API_KEY")).toBeUndefined();
    expect(authEnv).toContain("# ANTHROPIC_API_KEY=");

    // §4.5 still holds across the whole run.
    const flat = runner.calls.map((c) => c.argv.join(" ")).join("\n");
    expect(flat).not.toContain(REGISTRY_TOKEN);
    expect(flat).not.toContain(crmPg!);
    expect(runner.expectCall((a) => a[1] === "login").stdin).toBe(REGISTRY_TOKEN);
  });

  test("the sign-in allow-list is the admin's domain, and Admin's origin is written where it pairs", async () => {
    const fs = makeMultiFs();
    const { code } = await runInit(MULTI_ARGS, { runner: makeRunner({}), fs });
    expect(code).toBe(0);

    const crmEnv = await fs.readFile("/opt/codefox-crm/.env");
    // The example's codefox.ai admitted Codefox's accounts and refused the customer's.
    expect(valueOf(crmEnv, "ALLOWED_EMAIL_DOMAINS")).toBe("example.com");
    expect(valueOf(crmEnv, "CODEFOX_AUTH_ORIGIN")).toBe("https://admin.example.com");
    expect(valueOf(await fs.readFile("/opt/codefox-auth/.env"), "FENNEC_ORIGIN")).toBe("https://crm.example.com");
  });

  test("bootstrap retirement survives a normal combined-install rerun", async () => {
    const fs = makeMultiFs();
    expect((await runInit(MULTI_ARGS, { runner: makeRunner({}), fs })).code).toBe(0);
    const envPath = "/opt/codefox-auth/.env";
    expect(valueOf(await fs.readFile(envPath), "BOOTSTRAP_ADMIN_EMAIL")).toBe("ops@example.com");
    const cap = capture();
    try {
      expect(await runConfig(["unset", "BOOTSTRAP_ADMIN_EMAIL", "--product", "management", "--json"], {
        fs, interactive: false, platform: "linux", env: { FOXDEN_LOCAL: "1" },
      })).toBe(0);
    } finally { cap.restore(); }
    expect(await fs.readFile(envPath)).toContain("# BOOTSTRAP_ADMIN_EMAIL=");
    expect((await runInit(MULTI_ARGS, { runner: makeRunner({}), fs })).code).toBe(0);
    expect(valueOf(await fs.readFile(envPath), "BOOTSTRAP_ADMIN_EMAIL")).toBeUndefined();
    expect(valueOf(await fs.readFile(envPath), "HOME_ORG_ID")).toBe("org_example_com");
  });

  test("a re-run with another admin email keeps HOME_ORG_ID and an operator's widened allow-list", async () => {
    const fs = makeMultiFs();
    expect((await runInit(MULTI_ARGS, { runner: makeRunner({}), fs })).code).toBe(0);
    const crmPath = "/opt/codefox-crm/.env";
    const widened = (await fs.readFile(crmPath)).replace(
      /^ALLOWED_EMAIL_DOMAINS=.*$/m,
      "ALLOWED_EMAIL_DOMAINS=example.com,partner.io",
    );
    fs.seed(crmPath, widened, 0o600);

    const rerun = MULTI_ARGS.map((a) => (a === "ops@example.com" ? "boss@other.org" : a));
    expect((await runInit(rerun, { runner: makeRunner({}), fs })).code).toBe(0);

    const crmEnv = await fs.readFile(crmPath);
    expect(valueOf(crmEnv, "ALLOWED_EMAIL_DOMAINS")).toBe("example.com,partner.io");
    // A single address is not a list: it follows this run's answer, which is
    // the only way back for an operator who mistyped it at install — `config
    // set` refuses it and sends them here. The lists above stay theirs.
    expect(valueOf(crmEnv, "SEED_OWNER_EMAIL")).toBe("boss@other.org");
    const authEnv = await fs.readFile("/opt/codefox-auth/.env");
    // Moving it would strand every row already filed under the first org.
    expect(valueOf(authEnv, "HOME_ORG_ID")).toBe("org_example_com");
    expect(valueOf(authEnv, "SIGNIN_ALLOWED_DOMAINS")).toBe("example.com");
  });

  test("combined installation refuses insufficient capacity before writes", async () => {
    const fs = makeMultiFs();
    const runner = makeRunner({ vcpu: "2", ramBytes: String(4 * 2 ** 30) });
    const { code, output } = await runInit(["--products", "recall,crm", ...MULTI_ARGS.slice(3)], { runner, fs });
    expect(code).toBe(1);
    expect(output).toContain("this box is too small for all 3 products");
    expect(fs.atomicWrites).toEqual([]);
  });

  test("LAN certificate mode is explicit, retained on rerun and refuses an implicit migration", async () => {
    const fs = makeMultiFs();
    const resources = { vcpu: "8", ramBytes: String(16 * 2 ** 30), diskBytes: String(200 * 2 ** 30) };
    const first = await runInit([...MULTI_ARGS, "--tls-mode", "internal"], { runner: makeRunner(resources), fs });
    expect(first.code).toBe(0);
    const path = "/opt/foxden/ingress/Caddyfile";
    expect(await fs.readFile(path)).toContain("local_certs");
    // Each app trusts the internal root without a hand-written override: Admin's control service and Fennec's workers.
    expect(await fs.readFile("/etc/foxden/internal-root.crt")).toContain("BEGIN CERTIFICATE");
    const crm = await fs.readFile("/opt/codefox-crm/compose.override.yaml");
    for (const service of ["app:", "worker:", "mcp:", "acquisition-worker:"]) expect(crm).toContain(`  ${service}`);
    expect(crm).not.toContain("  db:");
    expect(crm).toContain("NODE_EXTRA_CA_CERTS: /etc/foxden/internal-root.crt");
    expect(crm).toContain('"admin.example.com:host-gateway"');
    expect(await fs.readFile("/opt/codefox-auth/compose.override.yaml")).toContain("  control:");
    const again = await runInit(MULTI_ARGS, { runner: makeRunner(resources), fs });
    expect(again.code).toBe(0);
    expect(await fs.readFile(path)).toContain("local_certs");
    const before = fs.atomicWrites.length;
    const conflict = await runInit([...MULTI_ARGS, "--tls-mode", "public"], { runner: makeRunner(resources), fs });
    expect(conflict.code).not.toBe(0);
    expect(conflict.output).toContain("certificate migration");
    expect(fs.atomicWrites.length).toBe(before);
  });

  test("normal combined command applies one proxy and preserves credentials on rerun", async () => {
    const fs = makeMultiFs();
    fs.seed("/run/secrets/pass", "disposable-test-password\n", 0o600);
    const resources = { vcpu: "8", ramBytes: String(16 * 2 ** 30), diskBytes: String(200 * 2 ** 30) };
    const args = ["--products", "recall,crm", ...MULTI_ARGS.slice(3), "--basic-auth-user", "arctic", "--basic-auth-pass-file", "/run/secrets/pass"];
    const first = await runInit(args, { runner: makeRunner(resources), fs });
    expect(first.code).toBe(0);
    const env = await fs.readFile("/opt/recall/.env");
    expect(valueOf(env, "FOXDEN_INGRESS")).toBe("shared");
    expect(valueOf(env, "COMPOSE_PROFILES")).toBe("updater");
    expect(valueOf(env, "COMPOSE_FILE")).toContain("docker-compose.two-bot.yml");
    const auth = await fs.readFile("/opt/codefox-auth/.env");
    expect(valueOf(auth, "FEED_SECRET_RECALL")).toBe(valueOf(env, "CODEFOX_AUTH_FEED_SECRET"));
    const edge = await fs.readFile("/opt/foxden/ingress/Caddyfile");
    for (const host of ["meet", "crm", "admin"]) expect(edge).toContain(`${host}.example.com {`);
    const rerun = await runInit(args, { runner: makeRunner({ ...resources, installed: true, caddyRunning: true }), fs });
    expect(rerun.code).toBe(0);
    expect(valueOf(await fs.readFile("/opt/recall/.env"), "AUTH_SECRET")).toBe(valueOf(env, "AUTH_SECRET"));
    expect(await fs.readFile("/opt/foxden/ingress/Caddyfile")).toBe(edge);
  });

  test("combined Arctic dry-run plans real hosts and capacity without any writes", async () => {
    const fs = makeMultiFs();
    fs.seed("/run/secrets/pass", "disposable-test-password\n", 0o600);
    const runner = makeRunner({ vcpu: "8", ramBytes: String(16 * 2 ** 30), diskBytes: String(200 * 2 ** 30) });
    const args = ["--products", "recall,crm", ...MULTI_ARGS.slice(3), "--dry-run", "--json",
      "--basic-auth-user", "arctic", "--basic-auth-pass-file", "/run/secrets/pass"];
    const { code, cap } = await runCaptured(args, { runner, fs });
    const output = cap.out.join("");
    expect(code).toBe(0);
    expect(output).toContain('"dryRun":true');
    expect(output).toContain("https://meet.example.com");
    expect(output).toContain("docker-compose.two-bot.yml");
    expect(output).toContain("protected assistant console");
    expect(output).not.toContain("disposable-test-password");
    expect(fs.atomicWrites).toEqual([]);
    expect(mutations(runner)).toEqual([]);
  });

  test("adding forms to a live crm+admin box: Caddyfile keeps every site, caddy is restarted", async () => {
    const PAMPAS_EXAMPLE = readFileSync(path.join(import.meta.dir, "../../../../products/pampas/.env.example"), "utf8");
    const fs = new FakeFs();
    fs.seed("/opt/pampas/.env.example", PAMPAS_EXAMPLE, 0o644);
    fs.seed("/run/secrets/token", `${REGISTRY_TOKEN}\n`, 0o600);
    // crm + admin already installed, with the ingress serving them.
    fs.seed("/opt/codefox-crm/.env", "APP_ORIGIN=https://crm.example.com\n", 0o600);
    fs.seed("/opt/codefox-auth/.env", "APP_ORIGIN=https://admin.example.com\n", 0o600);
    fs.seed("/opt/foxden/ingress/docker-compose.yml", "stale-compose\n", 0o644);
    fs.seed(
      "/opt/foxden/ingress/Caddyfile",
      "{\n\temail ops@example.com\n}\n\ncrm.example.com {\n\treverse_proxy 127.0.0.1:3010\n}\n",
      0o644,
    );
    // NOT `installed: true` — that mocks Arctic's containers and trips the
    // stack-name preflight; only the ingress caddy runs here.
    const runner = makeRunner({ caddyRunning: true, ramBytes: String(16 * 2 ** 30) });

    const { code } = await runInit(["--products", "forms", ...MULTI_ARGS.slice(3)], { runner, fs });
    expect(code).toBe(0);

    const caddyfile = await fs.readFile("/opt/foxden/ingress/Caddyfile");
    for (const host of ["forms.example.com", "crm.example.com", "admin.example.com"]) {
      expect(caddyfile).toContain(`${host} {`);
    }
    // The running caddy is restarted to load it — `up -d` alone is a no-op.
    runner.expectCall((a) => a[0] === "docker" && a[1] === "compose" && a.includes("restart") && a.includes("caddy"));
    // 80/443 stay in the single firewall pass though pampas publishes no ports.
    const argvs = runner.calls.map((c) => c.argv);
    expect(argvs.filter((a) => a[0] === "ufw" && a[2] === "80/tcp")).toHaveLength(1);
    expect(argvs.filter((a) => a[0] === "ufw" && a[1] === "--force" && a[2] === "reset")).toHaveLength(0);
    // Pampas's own install seeded a real password into both keys.
    const env = await fs.readFile("/opt/pampas/.env");
    const pg = valueOf(env, "POSTGRES_PASSWORD");
    expect(pg).toMatch(/^[0-9a-f]{64}$/);
    expect(valueOf(env, "DATABASE_URL")).toBe(`postgres://pampas:${pg}@db:5432/pampas`);
    // The upgrade script is staged beside the backup scripts, root-only.
    expect(await fs.readFile("/opt/pampas/deploy/pg-major-upgrade.sh")).toBe(stackFile("pampas", "deploy/pg-major-upgrade.sh"));
    expect(fs.modeOf("/opt/pampas/deploy/pg-major-upgrade.sh")).toBe(0o700);
  });

  /** Pampas installed with its data on `data`, the box's compose file on 16, crm and admin beside it. */
  async function restagePampas(data: number) {
    const PAMPAS_EXAMPLE = readFileSync(path.join(import.meta.dir, "../../../../products/pampas/.env.example"), "utf8");
    const fs = new FakeFs();
    fs.seed("/opt/pampas/.env.example", PAMPAS_EXAMPLE, 0o644);
    fs.seed("/opt/pampas/.env", "POSTGRES_PASSWORD=abc\nBASE_URL=https://forms.example.com\n", 0o600);
    fs.seed("/opt/pampas/docker-compose.deploy.yml", pampasCompose(PG16), 0o644);
    fs.seed("/run/secrets/token", `${REGISTRY_TOKEN}\n`, 0o600);
    const base = makeRunner({ ramBytes: String(16 * 2 ** 30) });
    const db = new FakeRunner(dbEntries({ data }));
    // The db reads answer first; the box answers everything else.
    const runner = {
      get calls() {
        return [...db.calls, ...base.calls];
      },
      run: (argv: string[], opts?: Parameters<FakeRunner["run"]>[1]) =>
        dbEntries({ data }).some((e) => (e.match as (a: string[]) => boolean)(argv)) ? db.run(argv, opts) : base.run(argv, opts),
    } as unknown as FakeRunner;
    const result = await runInit(["--products", "forms", ...MULTI_ARGS.slice(3)], { runner, fs });
    return { ...result, fs, base };
  }

  test("restaging Pampas over Postgres 16 data refuses before writing anything, naming the upgrade", async () => {
    const { code, output, fs, base } = await restagePampas(16);
    expect(code).not.toBe(0);
    expect(output).toContain("db-major-staged");
    expect(output).toContain("Pampas's data is Postgres 16, and the compose file this foxden would stage runs Postgres 17");
    expect(output).toContain("`foxden db upgrade --product pampas --apply`");
    expect(output).toContain("nothing has been written");
    // The 16 compose file is still the box's, and no compose command ran.
    expect(await fs.readFile("/opt/pampas/docker-compose.deploy.yml")).toBe(pampasCompose(PG16));
    expect(fs.atomicWrites).toEqual([]);
    expect(mutations(base)).toEqual([]);
  });

  test("the same box with its data already on 17 restages", async () => {
    const { code, fs } = await restagePampas(17);
    expect(code).toBe(0);
    expect(await fs.readFile("/opt/pampas/docker-compose.deploy.yml")).toBe(stackFile("pampas", "docker-compose.deploy.yml"));
  });

  test("a mid-run failure leaves a namespaced resumable state at /opt/foxden, and --resume finishes", async () => {
    const fs = makeMultiFs();
    const failing = makeRunner({
      fail: (argv) => argv.join(" ").includes("/opt/codefox-auth") && argv.includes("pull"),
    });

    const first = await runInit(MULTI_ARGS, { runner: failing, fs });
    expect(first.code).toBe(1);
    expect(first.output).toContain("foxden init --resume");

    const raw = await fs.readFile("/opt/foxden/.foxden-init-state.json");
    const state = JSON.parse(raw) as { completedStepIds: string[]; answers: Record<string, string> };
    expect(state.completedStepIds).toContain("fennec:compose-up");
    expect(state.completedStepIds).toContain("management:registry-login");
    expect(state.completedStepIds).not.toContain("management:compose-pull");
    expect(raw).not.toContain(REGISTRY_TOKEN);

    const resumeRunner = makeRunner({});
    const second = await runInit([...MULTI_ARGS, "--resume"], { runner: resumeRunner, fs });
    expect(second.code).toBe(0);
    expect(second.output).toContain("already done");
    resumeRunner.expectCall((a) => a.join(" ").includes("/opt/codefox-auth") && a.includes("pull"));
  });

  test("--resume keeps the stopped run's products and answers: only the secrets are given again", async () => {
    const fs = makeMultiFs();
    const failing = makeRunner({ fail: (argv) => argv.join(" ").includes("/opt/codefox-auth") && argv.includes("pull") });
    expect((await runInit(MULTI_ARGS, { runner: failing, fs })).code).toBe(1);
    const state = JSON.parse(await fs.readFile("/opt/foxden/.foxden-init-state.json")) as { products?: string[] };
    expect(state.products).toEqual(expect.arrayContaining(["fennec", "management"]));

    const resumeRunner = makeRunner({});
    const secretsOnly = [
      "--non-interactive", "--resume",
      "--registry-token-file", "/run/secrets/token",
      "--google-client-secret-file", "/run/secrets/google",
    ];
    const second = await runInit(secretsOnly, { runner: resumeRunner, fs });
    expect(second.output).toContain("continuing the install of");
    expect(second.code).toBe(0);
    resumeRunner.expectCall((a) => a.join(" ").includes("/opt/codefox-auth") && a.includes("pull"));
  });

  test("a resumed first install hands over as a first install, not as products that joined an earlier Admin", async () => {
    const fs = makeMultiFs();
    fs.seed("/opt/pampas/.env.example", readFileSync(path.join(import.meta.dir, "../../../../products/pampas/.env.example"), "utf8"), 0o644);
    const args = ["--products", "crm,admin,forms", ...MULTI_ARGS.slice(3)];
    // Stopped at Admin's pull: Admin's .env is written, Pampas's is not yet.
    const big = { ramBytes: String(16 * 2 ** 30), diskBytes: String(200 * 2 ** 30) };
    const failing = makeRunner({ ...big, fail: (argv) => argv.join(" ").includes("/opt/codefox-auth") && argv.includes("pull") });
    expect((await runInit(args, { runner: failing, fs })).code).toBe(1);
    expect(await fs.exists("/opt/codefox-auth/.env")).toBe(true);
    expect(await fs.exists("/opt/pampas/.env")).toBe(false);
    const state = JSON.parse(await fs.readFile("/opt/foxden/.foxden-init-state.json")) as { existedBefore?: string[] };
    expect(state.existedBefore).toEqual([]);

    const second = await runInit([...args, "--resume"], { runner: makeRunner(big), fs });
    expect(second.code).toBe(0);
    expect(second.output).not.toContain("joined an Admin installed before them");
  });

  test("^C during the install steps says the finished steps are kept and how to carry on", async () => {
    const fs = makeMultiFs();
    const base = makeRunner({});
    let said = "";
    // A ^C arriving during Admin's pull: run what the signal handler would run, with stderr caught.
    const runner = {
      get calls() {
        return base.calls;
      },
      run: (argv: string[], opts?: Parameters<FakeRunner["run"]>[1]) => {
        if (argv.join(" ").includes("/opt/codefox-auth") && argv.includes("pull") && said === "") {
          const write = process.stderr.write;
          process.stderr.write = ((s: string) => ((said += s), true)) as typeof process.stderr.write;
          try {
            for (const stop of interruptCleanups()) stop();
          } finally {
            process.stderr.write = write;
          }
        }
        return base.run(argv, opts);
      },
    } as unknown as FakeRunner;
    expect((await runInit(MULTI_ARGS, { runner, fs })).code).toBe(0);
    expect(said).toContain(RESUME_AFTER_STOP);
    expect(said).toContain("foxden init --resume");
    // Once the run is over, a ^C has nothing to say about it.
    expect(interruptCleanups()).toHaveLength(0);
  });
});

// --env-file: every answer from one file, or an env dump on stdin

const ENV_FILE = "/home/op/install.env";
const ENV_FILE_TEXT = [
  "# the whole Arctic install, one line per answer",
  `FOXDEN_DOMAIN=${DOMAIN}`,
  "FOXDEN_ADMIN_EMAIL=ops@example.com",
  `FOXDEN_REGISTRY_USERNAME=${REGISTRY_USERNAME}`,
  `export FOXDEN_REGISTRY_TOKEN="${REGISTRY_TOKEN}"`,
  "FOXDEN_BASIC_AUTH_USER=arctic",
  `FOXDEN_BASIC_AUTH_PASS='${BASIC_AUTH_PASS}'`,
  "",
].join("\n");
const ENV_FILE_ARGS = ["--non-interactive", "--install-dir", INSTALL_DIR, "--env-file", ENV_FILE];

/** The control service adds a product to a box that already has Admin by running exactly this (`control/ops.ts`,
 * `product-add` and the `installable` read): init for the product and Admin, the box's own domain and administrator
 * address as an env file on stdin, everything else from what the box already holds. Driven through the real init, so
 * the form the service runs is one init accepts, and what it refuses for is what the console is told. */
describe("foxden init: one more product on a box that already has Admin, the way the control service runs it", () => {
  const ADD_STDIN = "FOXDEN_DOMAIN=example.com\nFOXDEN_ADMIN_EMAIL=ops@example.com\n";
  const ADMIN_ONLY = MULTI_ARGS.map((a) => (a === "crm,admin" ? "admin" : a));

  /** A box where Admin was installed on its own, with a sign-in link by mail as its way in. */
  async function boxWithAdmin(): Promise<FakeFs> {
    const fs = makeMultiFs();
    fs.seed("/opt/pampas/.env.example", readFileSync(path.join(import.meta.dir, "../../../../products/pampas/.env.example"), "utf8"), 0o644);
    const first = await runInit(ADMIN_ONLY, { runner: makeRunner({}), fs });
    expect(first.code).toBe(0);
    expect(await fs.exists("/opt/codefox-auth/.env")).toBe(true);
    return fs;
  }

  /** What a run changed on the box. Admin is installed here, so preflight also reads its updater (a status call
   * and an image inspect): two reads the shared `mutations` filter does not know by shape. */
  const changes = (runner: FakeRunner): string[][] =>
    mutations(runner).filter((a) => !(a[0] === "docker" && (a[1] === "inspect" || (a[1] === "exec" && a.at(-1)!.includes("/cgi-bin/status")))));

  /** The service's read: `--agent` (json, non-interactive, quiet), a dry run, nothing that reaches the network. */
  const dryAdd = (fs: FakeFs, id: string, box: BoxOptions = {}) => {
    const runner = makeRunner(box);
    return runCaptured(["--json", "--non-interactive", "--quiet", "--products", `${id},management`, "--dry-run", "--offline", "--no-ip-lookup", "--env-file", "-"], {
      runner,
      fs,
      readStdin: async () => ADD_STDIN,
    }).then(({ code, cap }) => ({ code, doc: JSON.parse(cap.out.join("")) as Record<string, unknown>, runner }));
  };

  test("with only the box's own two answers, a product the box can answer for is planned beside Admin and nothing is written", async () => {
    const fs = await boxWithAdmin();
    const before = await fs.readFile("/opt/codefox-auth/.env");
    const writes = fs.atomicWrites.length;
    // The Google client was given when Admin was installed, so the suite record answers Fennec's question.
    const { code, doc, runner } = await dryAdd(fs, "fennec");
    expect(code).toBe(0);
    expect(doc).toMatchObject({ ok: true, dryRun: true });
    expect((doc.products as Array<{ id: string; url: string }>).map((p) => [p.id, p.url])).toEqual([
      ["fennec", "https://crm.example.com"],
      ["management", "https://admin.example.com"],
    ]);
    expect(changes(runner)).toEqual([]);
    expect(fs.atomicWrites.length).toBe(writes);
    expect(await fs.readFile("/opt/codefox-auth/.env")).toBe(before);
  });

  test("an answer the box does not hold is named; the company's name is not one, beside Admin", async () => {
    const fs = await boxWithAdmin();
    // Arctic's gate password is made for a person at a terminal and never for a script, so the service has to give it.
    const refused = await dryAdd(fs, "recall");
    expect(refused.code).toBe(2);
    expect(refused.doc).toMatchObject({ ok: false, missing: [{ id: "basicAuthPass", flag: "--basic-auth-pass-file", envVar: "FOXDEN_BASIC_AUTH_PASS" }] });
    expect(changes(refused.runner)).toEqual([]);
    // The company's name is not asked beside Admin: Admin asks for it on its Home, and what Pampas
    // needs to start is the owner's email domain until then. So a box that records no name still plans the product.
    const unnamed = await dryAdd(fs, "pampas");
    expect(unnamed.code).toBe(0);
    expect(unnamed.doc).toMatchObject({ ok: true, dryRun: true });
    expect(changes(unnamed.runner)).toEqual([]);
    // The company's name is a shared fact (`foxden suite set ORG_NAME`, or the console's suite-set): once the box
    // records it, that is the name the product is given.
    fs.seed("/etc/foxden/suite.env", `${await fs.readFile("/etc/foxden/suite.env")}ORG_NAME=Example Ltd\n`, 0o600);
    const planned = await dryAdd(fs, "pampas");
    expect(planned.code).toBe(0);
    expect(planned.doc).toMatchObject({ ok: true, dryRun: true });
    expect(changes(planned.runner)).toEqual([]);
  });

  test("a box with no room refuses in the sizing phase, with the sentence in the document, before anything is written", async () => {
    const fs = await boxWithAdmin();
    const writes = fs.atomicWrites.length;
    const { code, doc, runner } = await dryAdd(fs, "fennec", { vcpu: "1", ramBytes: "1073741824", diskBytes: "2147483648" });
    expect(code).toBe(1);
    expect(doc).toMatchObject({ ok: false, phase: "sizing" });
    expect(String(doc.error)).toContain("foxden init: this box is too small");
    expect(String(doc.error)).toContain("Nothing has been written.");
    expect(changes(runner)).toEqual([]);
    expect(fs.atomicWrites.length).toBe(writes);
  });
});

describe("foxden init --env-file — the flags' twin, in a file", () => {
  test("does exactly what the same answers as flags do: same mutations, same .env, no secret in argv", async () => {
    const byFlags = { fs: makeFs({}), runner: makeRunner({}) };
    expect((await runInit(ARGS_BASE, byFlags)).code).toBe(0);

    const byFile = { fs: makeFs({}), runner: makeRunner({}) };
    byFile.fs.seed(ENV_FILE, ENV_FILE_TEXT, 0o600);
    const { code, output } = await runInit(ENV_FILE_ARGS, byFile);

    expect(code).toBe(0);
    expect(mutations(byFile.runner)).toEqual(mutations(byFlags.runner));
    assertNoSecretsInArgv(byFile.runner);
    const env = await envOf(byFile.fs);
    expect(valueOf(env, "ARCTIC_DOMAIN")).toBe(DOMAIN);
    // A 0600 file with secrets in it draws no remark.
    expect(output).not.toContain("chmod 600");
  });

  test("the review names the file; a file others can read is told to chmod 600 (a secret is in it), and nothing else changes", async () => {
    const fs = makeFs({});
    fs.seed(ENV_FILE, ENV_FILE_TEXT, 0o644);
    const runner = makeRunner({});

    const { code, output } = await runInit([...ENV_FILE_ARGS, "--dry-run"], { runner, fs });

    expect(code).toBe(0);
    expect(output).toContain(`Env file: ${ENV_FILE}`);
    expect(output).toContain(`${ENV_FILE} carries a secret and other users can read it; fix it with \`chmod 600 ${ENV_FILE}\``);
    expect(mutations(runner)).toEqual([]);
    expect(fs.atomicWrites).toEqual([]);
  });

  test("a misspelled FOXDEN_* name stops the run before it touches the box — exit 2, and a --json document", async () => {
    const fs = makeFs({});
    fs.seed(ENV_FILE, ENV_FILE_TEXT.replace("FOXDEN_DOMAIN=", "FOXDEN_DOMIAN="), 0o600);
    const runner = makeRunner({});
    const { code, cap } = await runCaptured([...ENV_FILE_ARGS, "--json"], { runner, fs });

    expect(code).toBe(2);
    expect(cap.lines.join("\n")).toContain("FOXDEN_DOMIAN, which nothing reads. Did you mean FOXDEN_DOMAIN?");
    expect(JSON.parse(cap.out.join(""))).toMatchObject({ ok: false, error: expect.stringContaining("FOXDEN_DOMIAN") });
    expect(runner.calls).toEqual([]);
    expect(fs.atomicWrites).toEqual([]);
  });

  test("a file another user can write is refused outright (the foxden.yaml rule)", async () => {
    const fs = makeFs({});
    fs.seed(ENV_FILE, ENV_FILE_TEXT, 0o666);
    const runner = makeRunner({});

    const { code, output } = await runInit(ENV_FILE_ARGS, { runner, fs });

    expect(code).toBe(2);
    expect(output).toContain("group- or world-writable (mode 666)");
    expect(runner.calls).toEqual([]);
  });

  test("`--env-file -` is an env dump on stdin", async () => {
    const fs = makeFs({});
    const runner = makeRunner({});
    const { code, cap } = await runCaptured(
      ["--non-interactive", "--install-dir", INSTALL_DIR, "--env-file", "-", "--dry-run", "--json"],
      { runner, fs, readStdin: async () => ENV_FILE_TEXT },
    );

    expect(code).toBe(0);
    expect(JSON.parse(cap.out.join(""))).toMatchObject({ ok: true, dryRun: true });
    expect(mutations(runner)).toEqual([]);
  });

  test("FOXDEN_PRODUCTS in the file selects the products too — one file is the whole suite install", async () => {
    const fs = makeMultiFs();
    fs.seed(
      "/home/op/suite.env",
      [
        "FOXDEN_PRODUCTS=crm,admin",
        "FOXDEN_RESEND_FROM_EMAIL=signin@example.com",
        "FOXDEN_RESEND_API_KEY=re_fixture_1234567890123456",
        "FOXDEN_DOMAIN=example.com",
        "FOXDEN_ADMIN_EMAIL=ops@example.com",
        `FOXDEN_REGISTRY_USERNAME=${REGISTRY_USERNAME}`,
        `FOXDEN_REGISTRY_TOKEN=${REGISTRY_TOKEN}`,
        `FOXDEN_GOOGLE_CLIENT_ID=${GOOGLE_CLIENT_ID}`,
        `FOXDEN_GOOGLE_CLIENT_SECRET=${GOOGLE_CLIENT_SECRET}`,
        "",
      ].join("\n"),
      0o600,
    );
    const runner = makeRunner({});

    const { code, output } = await runInit(["--non-interactive", "--dry-run", "--env-file", "/home/op/suite.env"], { runner, fs });

    expect(code).toBe(0);
    expect(output).toContain("(/opt/codefox-crm)");
    expect(output).toContain("(/opt/codefox-auth)");
    expect(output).toContain("Env file: /home/op/suite.env");
    expect(mutations(runner)).toEqual([]);
  });
});

/** 20.F13b: Debian minimal ships no cron daemon, so `backup-install` wrote a
 * crontab nothing read while `status` called the schedule installed. Eighth
 * documented deviation from install.sh's argv (fixture header). */
describe("foxden init — the box gets a cron daemon to install the backup into", () => {
  test("`apt-get install` carries cron, so the crontab it writes is not addressed to nobody", async () => {
    const { runner, code } = await initFresh();
    expect(code).toBe(0);

    const apt = runner.calls.find((c) => c.argv[0] === "apt-get" && c.argv[1] === "install");
    expect(apt).toBeDefined();
    expect(apt!.argv).toContain("cron");
    // The crontab IS written in the same run — what makes a missing daemon
    // silent rather than harmless.
    expect(runner.calls.some((c) => c.argv.join(" ").includes("crontab"))).toBe(true);
  });
});

describe("foxden init — the docker apt repo follows the OS, not install.sh's Ubuntu", () => {
  test("on Debian the keyring and the repo come from download.docker.com/linux/debian", async () => {
    const { fs, runner, code } = await initFresh(ARGS_BASE, { box: { osRelease: DEBIAN_OS_RELEASE } });

    expect(code).toBe(0);
    // Both said `ubuntu` on every box, so a certified Debian 404ed at
    // `apt-get update` halfway through the install.
    runner.expectCall((a) => a[0] === "curl" && a.includes("https://download.docker.com/linux/debian/gpg"));
    const repo = await fs.readFile("/etc/apt/sources.list.d/docker.list");
    expect(repo).toContain("https://download.docker.com/linux/debian bookworm stable");
    expect(repo).not.toContain("ubuntu");
  });

  test("the codename comes from /etc/os-release, so a box with no lsb_release still installs", async () => {
    const fs = makeFs({ osRelease: DEBIAN_OS_RELEASE });
    // Minimal Debian ships no `lsb-release`; the plan must not depend on the
    // apt step installing it.
    const runner = makeRunner({});

    await runInit(ARGS_BASE, { runner, fs });

    expect(runner.calls.some((c) => c.argv[0] === "lsb_release")).toBe(false);
    expect(await fs.readFile("/etc/apt/sources.list.d/docker.list")).toContain("bookworm");
  });

  test("an Ubuntu box is unchanged — the parity transcript's repo is still linux/ubuntu", async () => {
    const { fs, runner } = await initFresh();

    runner.expectCall((a) => a[0] === "curl" && a.includes("https://download.docker.com/linux/ubuntu/gpg"));
    expect(await fs.readFile("/etc/apt/sources.list.d/docker.list")).toContain(
      "https://download.docker.com/linux/ubuntu noble stable",
    );
  });
});

describe("foxden init: the registry pull pair is optional", () => {
  test("no username or token: the install runs, makes no docker login, and pulls", async () => {
    const args = ARGS_BASE.filter((a, i, all) => !["--registry-username", "--registry-token-file"].includes(a) && !["--registry-username", "--registry-token-file"].includes(all[i - 1] ?? ""));
    expect(args).not.toContain("--registry-token-file");
    const { runner, code } = await initFresh(args);
    expect(code).toBe(0);
    expect(runner.calls.some((c) => c.argv[0] === "docker" && c.argv[1] === "login")).toBe(false);
    expect(runner.calls.some((c) => c.argv.includes("pull"))).toBe(true);
  });
});

describe("foxden init — a mutating step that fails stops the run (audit 20.F2)", () => {
  test("a failed `apt-get install` is not a tick: the firewall never runs behind it", async () => {
    const { runner, code, output } = await initFresh(
      ARGS_BASE,
      { box: { fail: (argv) => argv[0] === "apt-get" && argv[1] === "install" } },
    );

    // Before: exit 0, every step ticked, on a box missing the packages.
    expect(code).toBe(1);
    expect(output).toContain("apt-get install");
    expect(output).toContain("foxden init --resume");
    expect(runner.calls.some((c) => c.argv[0] === "ufw")).toBe(false);
    expect(runner.calls.some((c) => c.argv[0] === "docker" && c.argv[1] === "login")).toBe(false);
  });

  test("a refused `ufw allow` stops the run before `ufw --force enable` shuts the box", async () => {
    const { runner, code } = await initFresh(
      ARGS_BASE,
      { box: { fail: (argv) => argv[0] === "ufw" && argv[1] === "allow" } },
    );

    expect(code).toBe(1);
    expect(runner.calls.some((c) => c.argv[0] === "ufw" && c.argv.includes("enable"))).toBe(false);
  });

  test("the failure is framed and attributed, not a raw stderr dump (audit 12.5)", async () => {
    const { output } = await initFresh(
      ARGS_BASE,
      { box: { fail: (argv) => argv[1] === "compose" && argv.includes("pull") } },
    );

    expect(output).toContain("docker could not pull this stack's images");
    expect(output).toContain("docker said:");
    expect(output).toContain("    boom");
    expect(output).toContain("→ foxden doctor");
  });
});

describe("foxden init — the firewall keeps this session's own SSH port (audit 20.F5)", () => {
  test("sshd on 2222 is allowed explicitly; ufw's OpenSSH profile only covers 22", async () => {
    const { runner, code } = await initFresh(ARGS_BASE, { env: { SSH_CONNECTION: "198.51.100.9 51234 203.0.113.7 2222" } });
    expect(code).toBe(0);

    const ufw = runner.calls.filter((c) => c.argv[0] === "ufw").map((c) => c.argv.join(" "));
    expect(ufw).toContain("ufw allow 2222/tcp");
    // …and the allow lands BEFORE the enable that would otherwise close it.
    expect(ufw.indexOf("ufw allow 2222/tcp")).toBeLessThan(ufw.indexOf("ufw --force enable"));
  });

  test("SB1.5: over --host the LAPTOP's SSH_CONNECTION is not the box's port — the box's sshd wins", async () => {
    const fs = makeFs({});
    // Box's sshd is on 2200; the laptop is an SSH session on 2222 — the port the
    // plan used to open, on the wrong machine.
    const runner = makeRunner({ sshdConfig: "port 2200\n" });
    const { code } = await runInit(["--host", "deploy@203.0.113.7", ...ARGS_BASE], {
      runner,
      fs,
      env: { SSH_CONNECTION: "198.51.100.9 51234 203.0.113.7 2222" },
    });
    expect(code).toBe(0);
    const ufw = runner.calls.filter((c) => c.argv[0] === "ufw").map((c) => c.argv.join(" "));
    expect(ufw).toContain("ufw allow 2200/tcp");
    expect(ufw).not.toContain("ufw allow 2222/tcp");
    expect(ufw.indexOf("ufw allow 2200/tcp")).toBeLessThan(ufw.indexOf("ufw --force enable"));
  });

  test("SB1.5: `--host <alias>` keeps the Port the operator's ssh config dials", async () => {
    const fs = makeFs({});
    fs.seed("/home/op/.ssh/config", "Host prod-box\n  HostName 203.0.113.7\n  Port 2222\n");
    const runner = makeRunner({});
    const { code } = await runInit(["--host", "prod-box", ...ARGS_BASE], { runner, fs, env: { HOME: "/home/op" } });
    expect(code).toBe(0);
    const ufw = runner.calls.filter((c) => c.argv[0] === "ufw").map((c) => c.argv.join(" "));
    expect(ufw).toContain("ufw allow 2222/tcp");
    // The alias's port is trusted outright; the box was not even asked.
    expect(runner.calls.some((c) => c.argv[0] === "sshd")).toBe(false);
  });

  test("an SSH session whose port nothing can name refuses the step rather than locking the operator out", async () => {
    const fs = makeFs({});
    const runner = makeRunner({});
    // Over SSH with no SSH_CONNECTION and no sshd to ask, foxden cannot know
    // whether `ufw enable` closes this door.
    const { code, output } = await runInit(ARGS_BASE, { runner, fs, env: { SSH_TTY: "/dev/pts/0" } });
    expect(code).toBe(1);
    expect(output).toContain("refusing to enable the firewall");
    expect(runner.calls.some((c) => c.argv[0] === "ufw")).toBe(false);

  });
});

describe("non-interactive refusals under --json — the call the reference sells to agents", () => {
  /** stdout as the one document, stderr silenced. */
  async function jsonRun(args: string[], deps: RunDeps) {
    const { code, cap } = await runCaptured(args, deps);
    const lines = cap.out.join("").trim().split("\n").filter(Boolean);
    expect(lines).toHaveLength(1);
    return { code, doc: JSON.parse(lines[0]!) as Record<string, unknown>, stderr: cap.lines.join("\n") };
  }

  test("missing answers: exit 2, ONE document carrying the report as `error` and the steps as `missing` — stdout used to be empty", async () => {
    const { code, doc, stderr } = await jsonRun(["--non-interactive", "--dry-run", "--json", "--install-dir", INSTALL_DIR], {
      runner: makeRunner({}),
      fs: makeFs({}),
    });
    expect(code).toBe(2);
    expect(doc).toMatchObject({ v: 1, ok: false });
    expect(String(doc.error)).toContain("--non-interactive, but 3 required answers are missing:");
    expect(stderr).toContain("3 required answers are missing");
    // The report as data: an agent reads which flag or FOXDEN_* name to supply.
    expect(doc.missing).toEqual([
      { id: "domain", flag: "--domain", envVar: "FOXDEN_DOMAIN" },
      { id: "adminEmail", flag: "--admin-email", envVar: "FOXDEN_ADMIN_EMAIL" },
      { id: "basicAuthPass", flag: "--basic-auth-pass-file", envVar: "FOXDEN_BASIC_AUTH_PASS" },
    ]);
  });

  test("a product selection that names nothing known: exit 2 and a document, with the batch report as `error`", async () => {
    const { code, doc } = await jsonRun(["--non-interactive", "--dry-run", "--json", "--products", "nonsense"], {
      runner: makeRunner({}),
      fs: makeFs({}),
    });
    expect(code).toBe(2);
    expect(doc.ok).toBe(false);
    expect(String(doc.error)).toContain('unknown product "nonsense"');
    expect(doc.missing).toBeUndefined();
  });

  test("a word that is not a flag is a usage error, not a product", async () => {
    const { code, doc } = await jsonRun(["--non-interactive", "--json", "arctic"], { runner: makeRunner({}), fs: makeFs({}) });
    expect(code).toBe(2);
    expect(String(doc.error)).toContain('unexpected extra argument "arctic"');
  });
});

describe("init resolves TAG before the plan, with the wizard's registry answers", () => {
  const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
  const DIGEST = "sha256:" + "d".repeat(64);
  /** The GHCR walk `resolveInstallTag` makes (token → tags → manifests), plus
   * health and egress answers. */
  function registryFetch(tags: string[]): { impl: typeof fetch; calls: string[] } {
    const calls: string[] = [];
    const impl = (async (url: string | URL) => {
      const u = String(url);
      calls.push(u);
      if (u.includes("/token")) return new Response(JSON.stringify({ token: "t" }), { status: 200 });
      if (u.includes("/tags/list")) return new Response(JSON.stringify({ tags }), { status: 200 });
      const ref = /\/manifests\/(.+)$/.exec(u)?.[1];
      if (ref !== undefined) {
        return tags.includes(ref) ? new Response(null, { status: 200, headers: { "docker-content-digest": DIGEST } }) : new Response(null, { status: 404 });
      }
      if (u.includes("ghcr.io")) return new Response("", { status: 200 });
      return { ok: true, json: async () => ({ ok: true, db: true, version: "abc1234" }) } as unknown as Response;
    }) as typeof fetch;
    return { impl, calls };
  }

  test("a registry that resolves :latest to a commit → .env gets TAG=<sha>, and no unpinned warning", async () => {
    const fs = makeFs({});
    const runner = makeRunner({});
    const { impl, calls } = registryFetch(["latest", SHA]);
    const { code, cap } = await runCaptured(ARGS_BASE, { runner, fs, fetchImpl: impl });
    expect(code).toBe(0);
    expect(valueOf(await envOf(fs), "TAG")).toBe(SHA);
    expect(calls.some((u) => u.includes("/tags/list"))).toBe(true);
    expect(cap.lines.join("\n")).not.toContain("the registry was not asked");
  });

  test("a rebuilt :latest (no commit tag shares its digest) → .env still gets a commit, not TAG=latest", async () => {
    const older = "b".repeat(40);
    const calls: string[] = [];
    // Same walk, but :latest's digest matches nothing — the Zed Meet case.
    const impl = (async (url: string | URL) => {
      const u = String(url);
      calls.push(u);
      if (u.includes("/token")) return new Response(JSON.stringify({ token: "t" }), { status: 200 });
      if (u.includes("/tags/list")) return new Response(JSON.stringify({ tags: ["latest", older, SHA] }), { status: 200 });
      if (u.includes("/blobs/")) {
        const created = u.endsWith(`cfg${SHA.slice(0, 8)}`) ? "2026-09-06T09:00:00Z" : "2026-07-01T09:00:00Z";
        return new Response(JSON.stringify({ created }), { status: 200 });
      }
      const ref = /\/manifests\/(.+)$/.exec(u)?.[1];
      if (ref !== undefined) {
        return new Response(JSON.stringify({ config: { digest: `sha256:cfg${ref.slice(0, 8)}` } }), {
          status: 200,
          headers: { "docker-content-digest": ref === "latest" ? DIGEST : "sha256:" + "e".repeat(64) },
        });
      }
      if (u.includes("ghcr.io")) return new Response("", { status: 200 });
      return { ok: true, json: async () => ({ ok: true, db: true, version: "abc1234" }) } as unknown as Response;
    }) as typeof fetch;

    const fs = makeFs({});
    const runner = makeRunner({});
    const { code, cap } = await runCaptured(ARGS_BASE, { runner, fs, fetchImpl: impl });
    expect(code).toBe(0);
    expect(valueOf(await envOf(fs), "TAG")).toBe(SHA);
    const out = cap.lines.join("\n");
    expect(out).toContain("no commit tag");
    expect(out).not.toContain("is unpinned (TAG=latest)");
  });

  test("--offline never asks the registry: TAG=latest, and the warn says why", async () => {
    const fs = makeFs({});
    const runner = makeRunner({});
    const { impl, calls } = registryFetch(["latest", SHA]);
    const { code, cap } = await runCaptured([...ARGS_BASE, "--offline"], { runner, fs, fetchImpl: impl });
    expect(code).toBe(0);
    expect(valueOf(await envOf(fs), "TAG")).toBe("latest");
    expect(calls.some((u) => u.includes("/tags/list"))).toBe(false);
    expect(cap.lines.join("\n")).toContain("--offline: the registry was not asked");
  });
});

// Over `--host` the wizard runs HERE and the install lands THERE, so a path
// answer has two possible meanings. A real Arctic install (`foxden init --host
// zed-meet-aws`) was answered with the operator's Mac path: init wrote
// `BACKUP_PASSPHRASE_FILE=/Users/…` into the box's .env and then generated a
// fresh passphrase ON THE BOX under `/Users/…` — a path meaning nothing there,
// holding a key that was not the one the operator had escrowed.
describe("foxden init — a path answer names a file on the box", () => {
  const LOCAL_PASS = "/Users/mo/keys/backup-passphrase";
  const ESCROWED = "the-escrowed-passphrase\n";

  /** The operator's own machine: the `--*-file` answers, and their passphrase. */
  function makeLaptopFs(withPassphrase = true): FakeFs {
    const fs = new FakeFs();
    fs.seed("/run/secrets/token", `${REGISTRY_TOKEN}\n`, 0o600);
    fs.seed("/run/secrets/pass", `${BASIC_AUTH_PASS}\n`, 0o600);
    fs.seed("/run/secrets/anthropic", `${ANTHROPIC_KEY}\n`, 0o600);
    if (withPassphrase) fs.seed(LOCAL_PASS, ESCROWED, 0o600);
    return fs;
  }

  test("a path that exists HERE is copied to the box's default path, and .env names that", async () => {
    const fs = makeFs({});
    const localFs = makeLaptopFs();
    const runner = makeRunner({});
    const { code, output } = await runInit(
      ["--host", "deploy@203.0.113.7", ...ARGS_BASE, "--backup-passphrase-file", LOCAL_PASS],
      { runner, fs, localFs },
    );
    expect(code).toBe(0);

    // The box's .env names the BOX path, never the laptop's.
    const env = await envOf(fs);
    expect(valueOf(env, "BACKUP_PASSPHRASE_FILE")).toBe(PASSPHRASE_FILE);
    expect(env).not.toContain("/Users/mo");
    // …and what landed there is the operator's escrowed passphrase, not a new one.
    expect(await fs.readFile(PASSPHRASE_FILE)).toBe(ESCROWED);
    expect(fs.modeOf(PASSPHRASE_FILE)).toBe(0o600);
    // Nothing was created on the box under the laptop's path.
    expect(await fs.exists(LOCAL_PASS)).toBe(false);
    expect(output).toContain("is a file on this machine, not on the box");
  });

  test("a path on neither machine is refused, saying which sides were checked", async () => {
    const fs = makeFs({});
    const localFs = makeLaptopFs(false);
    const runner = makeRunner({});
    const { code, output } = await runInit(
      ["--host", "deploy@203.0.113.7", ...ARGS_BASE, "--backup-passphrase-file", LOCAL_PASS],
      { runner, fs, localFs },
    );
    expect(code).toBe(2);
    expect(output).toContain(LOCAL_PASS);
    expect(output).toContain("exists on neither machine");
    expect(output).toContain("not on this one");
    // Refused before the box was touched.
    expect(runner.calls.some((c) => c.argv[0] === "apt-get")).toBe(false);
  });

  test("the default path is still generated on the box — it exists on neither side by design", async () => {
    const fs = makeFs({});
    const localFs = makeLaptopFs(false);
    const runner = makeRunner({});
    const { code } = await runInit(["--host", "deploy@203.0.113.7", ...ARGS_BASE], { runner, fs, localFs });
    expect(code).toBe(0);
    expect(valueOf(await envOf(fs), "BACKUP_PASSPHRASE_FILE")).toBe(PASSPHRASE_FILE);
    expect((await fs.readFile(PASSPHRASE_FILE)).trim()).toMatch(/^[0-9a-f]{64}$/);
  });

  test("a path already on the box is a box path, and is used as it stands", async () => {
    const fs = makeFs({});
    fs.seed("/srv/keys/arctic.pass", "on-the-box\n", 0o600);
    const localFs = makeLaptopFs(false);
    const runner = makeRunner({});
    const { code } = await runInit(
      ["--host", "deploy@203.0.113.7", ...ARGS_BASE, "--backup-passphrase-file", "/srv/keys/arctic.pass"],
      { runner, fs, localFs },
    );
    expect(code).toBe(0);
    expect(valueOf(await envOf(fs), "BACKUP_PASSPHRASE_FILE")).toBe("/srv/keys/arctic.pass");
    expect(await fs.readFile("/srv/keys/arctic.pass")).toBe("on-the-box\n");
  });

  test("a LOCAL install is one machine: an unknown path is written and generated, as before", async () => {
    const { fs, code } = await initFresh([...ARGS_BASE, "--backup-passphrase-file", "/srv/keys/new.pass"]);
    expect(code).toBe(0);
    expect(valueOf(await envOf(fs), "BACKUP_PASSPHRASE_FILE")).toBe("/srv/keys/new.pass");
    expect((await fs.readFile("/srv/keys/new.pass")).trim()).toMatch(/^[0-9a-f]{64}$/);
  });
});

// A blank optional key is not an unset one: Compose passes `KEY=` through as
// the empty string, and Arctic's `acme_ca {$ARCTIC_ACME_CA:https://…}` took ""
// as the ACME directory URL — Caddy refused to start on a box whose .env said
// only what the shipped example says.
describe("foxden init — an optional key left blank reaches the container unset", () => {
  test("ARCTIC_ACME_CA is commented out, not written blank", async () => {
    const { fs, code } = await initFresh();
    expect(code).toBe(0);
    const env = await envOf(fs);
    expect(env).not.toMatch(/^ARCTIC_ACME_CA=/m);
    expect(env).toMatch(/^# ARCTIC_ACME_CA=/m);
    expect(valueOf(env, "ARCTIC_ACME_CA")).toBeUndefined();
  });

  test("a required key keeps its line, and an answered optional one stays live", async () => {
    const { fs, code } = await initFresh();
    expect(code).toBe(0);
    const env = await envOf(fs);
    // Optional, but answered: the value is what makes the line live, not the kind.
    expect(valueOf(env, "RECALL_REGISTRY_TOKEN")).toBe(REGISTRY_TOKEN);
    // Required rows are untouched by the pass, whatever their kind.
    expect(valueOf(env, "COMPOSE_PROFILES")).toBe("tls,updater");
    expect(valueOf(env, "STACK_NAME")).toBe("codefox-recall");
    expect(valueOf(env, "AUTH_SECRET")).toMatch(/^[0-9a-f]{64}$/);
  });

  test("a re-run that finally answers one revives the commented line in place", async () => {
    const fs = makeFs({});
    fs.seed("/run/secrets/token", "\n", 0o600); // no registry token this time
    expect((await runInit(ARGS_BASE, { runner: makeRunner({}), fs })).code).toBe(0);
    expect(valueOf(await envOf(fs), "RECALL_REGISTRY_TOKEN")).toBeUndefined();

    // Second run, this time with a token: one live line, no orphan beside it.
    fs.seed("/run/secrets/token", "ghp_later\n", 0o600);
    const again = await runInit(ARGS_BASE, { runner: makeRunner({ installed: true }), fs });
    expect(again.code).toBe(0);
    expect((await envOf(fs)).split("\n").filter((l) => /^#?\s?RECALL_REGISTRY_TOKEN=/.test(l))).toEqual([
      "RECALL_REGISTRY_TOKEN=ghp_later",
    ]);
  });
});
