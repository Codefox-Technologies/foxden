import { describe, expect, test } from "bun:test";
import { makeRedactor, run, type SupportBundleDeps } from "../../src/commands/support-bundle.ts";
import { FakeFs, FakeRunner } from "../support/fake-runner.ts";
import { captured, INSTALL_DIR, installedFs, ok } from "../support/ops-box.ts";

const SECRET = "s3cr3t-openssl-rand-value-goes-here";

/** The redactor is this command's whole safety argument, so it is tested alone first:
 * if it is wrong, everything downstream leaks however the bundle is assembled. */
describe("makeRedactor", () => {
  test("substitutes an .env value out of arbitrary text, naming the key", () => {
    const redact = makeRedactor({ AUTH_SECRET: SECRET }, ["AUTH_SECRET"]);
    expect(redact(`starting with AUTH_SECRET=${SECRET} ok`)).toBe(
      "starting with AUTH_SECRET=«redacted:AUTH_SECRET» ok",
    );
  });

  test("redacts every occurrence, not just the first", () => {
    const redact = makeRedactor({ K: SECRET }, ["K"]);
    const out = redact(`${SECRET} ... ${SECRET}`);
    expect(out).not.toContain(SECRET);
    expect(out.match(/«redacted:K»/g)).toHaveLength(2);
  });

  test("longest value first, so a password inside a URL leaves no fragment", () => {
    const password = "hunter2-hunter2-hunter2";
    const url = `postgres://app:${password}@db:5432/app`;
    const redact = makeRedactor({ POSTGRES_PASSWORD: password, DATABASE_URL: url }, [
      "POSTGRES_PASSWORD",
      "DATABASE_URL",
    ]);
    const out = redact(`connecting to ${url}`);
    expect(out).not.toContain(password);
    expect(out).toBe("connecting to «redacted:DATABASE_URL»");
  });

  test("leaves ordinary configuration readable — that is the diagnostic value", () => {
    // None of these is manifest-secret, named secret, or long enough to be generated;
    // blanking them leaves logs that no longer name the environment or the box.
    const redact = makeRedactor({ PORT: "80", NODE_ENV: "production", STACK_NAME: "codefox-recall" });
    expect(redact("recall codefox-recall on 80 in production")).toBe(
      "recall codefox-recall on 80 in production",
    );
  });

  test("redacts a key the manifest types as secret, however short its value", () => {
    const redact = makeRedactor({ ADMIN_PASS: "short1" }, ["ADMIN_PASS"]);
    expect(redact("pass=short1")).toBe("pass=«redacted:ADMIN_PASS»");
  });

  test("redacts a hand-added key the manifest never heard of, by its name", () => {
    const redact = makeRedactor({ CUSTOM_API_TOKEN: "abcdefghijkl" });
    expect(redact("using abcdefghijkl")).toBe("using «redacted:CUSTOM_API_TOKEN»");
  });

  test("redacts any value long enough to be a generated secret, whatever the key", () => {
    const generated = "a".repeat(64);
    const redact = makeRedactor({ MYSTERY: generated });
    expect(redact(`x ${generated} y`)).toBe("x «redacted:MYSTERY» y");
  });

  test("catches token shapes that never came from this box's .env", () => {
    const redact = makeRedactor({});
    expect(redact("token ghp_abcdefghijklmnopqrstuvwxyz0123")).toContain("«redacted:github-token»");
    expect(redact("key sk-abcdefghijklmnopqrstuvwxyz")).toContain("«redacted:api-key»");
    expect(redact("auth eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N")).toContain(
      "«redacted:jwt»",
    );
  });

  test("does not eat commit shas or image digests — the thing a version bug looks like", () => {
    const redact = makeRedactor({});
    const line = "running sha 8f14e45fceea167a5a36dedd4bea2543b3f8f8f8";
    expect(redact(line)).toBe(line);
  });
});

const ENV_TEXT = `TAG=abc123\nSTACK_NAME=codefox-recall\nAUTH_SECRET=${SECRET}\n`;
const OUT = "/tmp/b.json";
/** The usual run: this install, the bundle to OUT. */
const AT = ["--install-dir", INSTALL_DIR, "--out", OUT];

/** Predicate matchers, not sequences: the command fans out with Promise.all, so call
 * ORDER is not part of the contract. Anything unmatched still throws, so a forgotten
 * stub cannot become an empty section. */
function boxRunner(logs: string): FakeRunner {
  return new FakeRunner([
    { match: (argv) => argv[0] === "docker" && argv.includes("logs"), result: ok(logs) },
    { match: (argv) => argv[0] === "docker" && argv.includes("ps"), result: ok() },
    { match: (argv) => argv[0] === "docker", result: ok("Docker version 27.0.0, build abc123") },
    // Everything else gatherFacts probes; non-zero means "absent".
    { match: () => true, result: { code: 1, stdout: "", stderr: "" } },
  ]);
}

/** No network: egress and health fail at once rather than wait out a timeout. */
const offline = (async () => {
  throw new Error("offline");
}) as unknown as typeof fetch;

/** One run, both streams captured, on an installed recall box by default; `bundle` is what landed at OUT. */
async function bundleRun(argv: string[], deps: Partial<SupportBundleDeps> = {}) {
  const fs = (deps.fs ?? installedFs(ENV_TEXT)) as FakeFs;
  const runner = (deps.runner ?? boxRunner("")) as FakeRunner;
  const { value: code, out, err } = await captured(() =>
    run(argv, { env: {}, fetchImpl: offline, now: () => new Date("2026-09-02T10:00:00Z"), ...deps, fs, runner }),
  );
  const written = (deps.localFs ?? fs) as FakeFs;
  const text = written.atomicWrites.includes(OUT) ? await written.readFile(OUT) : "";
  return { code, out, err, fs, runner, text, bundle: text ? JSON.parse(text) : undefined };
}

test("support collection uses the installed profiles and single-bot overlay", async () => {
  const fs = installedFs(`${ENV_TEXT}COMPOSE_PROFILES=updater\nCOMPOSE_FILE=docker-compose.yml:docker-compose.single-bot.yml\n`);
  fs.seed(`${INSTALL_DIR}/docker-compose.single-bot.yml`, "services: {}\n");
  const runner = boxRunner("app-1 | ready\n");
  const { code } = await bundleRun(AT, { fs, runner });
  expect(code).toBe(0);
  const calls = runner.calls.filter((c) => c.argv[0] === "docker" && c.argv[1] === "compose" && (c.argv.includes("ps") || c.argv.includes("logs")));
  expect(calls.length).toBeGreaterThanOrEqual(2);
  for (const call of calls) {
    expect(call.argv).toContain(`${INSTALL_DIR}/docker-compose.single-bot.yml`);
    expect(call.env).toEqual({ COMPOSE_PROFILES: "updater" });
  }
});

describe("foxden support-bundle", () => {
  test("writes one 0600 file naming the product, and reports the path", async () => {
    const { code, fs, bundle } = await bundleRun([...AT, "--lines", "0"]);
    expect(code).toBe(0);
    expect(fs.modeOf(OUT)).toBe(0o600);
    expect(bundle.product.id).toBe("recall");
    expect(bundle.generatedAt).toBe("2026-09-02T10:00:00.000Z");
    expect(Array.isArray(bundle.checks)).toBe(true);
  });

  test("env contributes key NAMES only: no value, not even a masked one", async () => {
    const { text, bundle } = await bundleRun([...AT, "--lines", "0"]);
    expect(text).not.toContain(SECRET);
    expect(bundle.env.keys).toContainEqual({ key: "AUTH_SECRET", set: true });
    expect(bundle.env.mode).toBe("600");
  });

  test("a container that logs its own config still does not leak it", async () => {
    const { text, bundle } = await bundleRun(AT, { runner: boxRunner(`app-1  | starting with AUTH_SECRET=${SECRET}\napp-1  | ready\n`) });
    expect(text).not.toContain(SECRET);
    expect(bundle.logs["app-1"]).toEqual(["starting with AUTH_SECRET=«redacted:AUTH_SECRET»", "ready"]);
  });

  test("--lines 0 collects no logs at all", async () => {
    const { bundle } = await bundleRun([...AT, "--lines", "0"], { runner: boxRunner("app-1  | anything\n") });
    expect(bundle.logs).toEqual({});
  });

  test("--out - writes the document to stdout and no file", async () => {
    const { code, out, fs } = await bundleRun(["--install-dir", INSTALL_DIR, "--lines", "0", "--out", "-"]);
    expect(code).toBe(0);
    expect(JSON.parse(out).product.id).toBe("recall");
    expect(fs.atomicWrites).toHaveLength(0);
  });

  test("includes a network profile and, when --offline is passed, records it", async () => {
    const { bundle } = await bundleRun([...AT, "--lines", "0", "--offline"], {
      env: { HTTPS_PROXY: "http://corp:3128", NO_PROXY: "localhost", HOME: "/home/mo" },
    });
    expect(bundle.network.offline).toBe(true);
    expect(bundle.network.proxies.map((p: { name: string }) => p.name)).toEqual(["HTTPS_PROXY", "NO_PROXY"]);
    // The proxy URL is not a secret: "why can't the box reach GHCR" needs it.
    expect(bundle.network.proxies[0].value).toBe("http://corp:3128");
  });

  test.each([
    ["an unknown flag", ["--nope"]],
    // A bundle missing its window is no bundle.
    ["--since with no duration", ["--install-dir", INSTALL_DIR, "--since"]],
    ["an unknown flag next to the tolerated globals of --host", ["--host", "deploy@203.0.113.7", "--no-anim", "--nope"]],
  ])("refuses %s rather than writing a partial bundle", async (_case, argv) => {
    const { code, fs } = await bundleRun(argv);
    expect(code).toBe(2);
    expect(fs.atomicWrites).toHaveLength(0);
  });
});

/** 16.12. The bundle stopped at checks/health/services/logs, so every hard ticket cost
 * a second round trip for the same four: which image is really running (`:latest` on two
 * boxes is two builds), what the updater last did, whether a backup and its passphrase
 * exist, and where the disk went. */

const PROJECT = "codefox-recall";
const UPDATER = `${PROJECT}-updater-1`;
const ARTIFACT = "recall-2026-09-02T01-35-00.db.gpg";

interface BoxState {
  logs?: string;
  psRows?: string;
  inspectRows?: string;
  updaterLog?: string;
  systemDf?: string;
  backupListing?: string;
  /** What `ls -1` answers: the busybox fallback's plain listing. Unset = unstubbed. */
  plainListing?: string;
  broken?: Array<"ps" | "inspect" | "updater" | "df" | "backup">;
}

/** Original stubs plus the four new probes. Matchers are checked in order, so specific
 * ones must precede `boxRunner`'s broad `docker … ps` / `logs` entries. */
function fullBoxRunner(state: BoxState = {}): FakeRunner {
  const broken = new Set(state.broken ?? []);
  const answer = (which: "ps" | "inspect" | "updater" | "df" | "backup", stdout: string) =>
    broken.has(which) ? { code: 1, stdout: "", stderr: "" } : ok(stdout);
  const plain = state.plainListing;
  return new FakeRunner([
    {
      match: (argv) => argv[0] === "docker" && argv[1] === "ps" && argv.includes("--filter"),
      result: answer("ps", state.psRows ?? `${PROJECT}-app-1\tghcr.io/codefox-technologies/foxden-suite/recall:latest\tsha256:aaa\n`),
    },
    {
      match: (argv) => argv[0] === "docker" && argv[1] === "image" && argv[2] === "inspect",
      result: answer("inspect", state.inspectRows ?? "sha256:aaa\tghcr.io/codefox-technologies/foxden-suite/recall@sha256:deadbeef\n"),
    },
    {
      match: (argv) => argv[0] === "docker" && argv[1] === "logs",
      result: answer("updater", state.updaterLog ?? "2026-09-02T01:00:00Z state=succeeded tag=abc\n"),
    },
    {
      match: (argv) => argv[0] === "docker" && argv[1] === "system" && argv[2] === "df",
      result: answer("df", state.systemDf ?? "TYPE\tTOTAL\tACTIVE\tSIZE\nImages\t4\t3\t9.2GB\n"),
    },
    {
      match: (argv) => argv[0] === "ls" && argv.includes("--time-style=+%s"),
      result: answer("backup", state.backupListing ?? `total 4\n-rw------- 1 root root 432644096 1788312900 ${ARTIFACT}\n`),
    },
    ...(plain === undefined ? [] : [{ match: (argv: string[]) => argv[0] === "ls" && argv[1] === "-1", result: ok(plain) }]),
    { match: (argv) => argv[0] === "docker" && argv.includes("logs"), result: ok(state.logs ?? "") },
    { match: (argv) => argv[0] === "docker" && argv.includes("ps"), result: ok() },
    { match: (argv) => argv[0] === "docker", result: ok("Docker version 27.0.0, build abc123") },
    { match: () => true, result: { code: 1, stdout: "", stderr: "" } },
  ]);
}

/** installedFs plus backups/, so `collectBackupState` clears its `fs.exists` guard; `env` is appended to the .env. */
async function boxWithBackups(env = ""): Promise<FakeFs> {
  const fs = installedFs(ENV_TEXT + env);
  await fs.mkdir(`${INSTALL_DIR}/backups`);
  return fs;
}

async function bundleOf(fs: FakeFs, runner: FakeRunner, extra: string[] = []): Promise<Record<string, any>> {
  const r = await bundleRun([...AT, "--lines", "50", ...extra], { fs, runner });
  expect(r.code).toBe(0);
  return r.bundle;
}

describe("16.12: the four fields every second round trip asked for", () => {
  test("running images carry the DIGEST, not just the tag", async () => {
    const runner = fullBoxRunner();
    const bundle = await bundleOf(await boxWithBackups(), runner);
    expect(bundle.images.project).toBe(PROJECT);
    expect(bundle.images.containers).toEqual([
      {
        container: `${PROJECT}-app-1`,
        image: "ghcr.io/codefox-technologies/foxden-suite/recall:latest",
        imageId: "sha256:aaa",
        digests: ["ghcr.io/codefox-technologies/foxden-suite/recall@sha256:deadbeef"],
      },
    ]);
    expect(bundle.images.note).toBeNull();
    runner.expectCall((argv) => argv.includes(`label=com.docker.compose.project=${PROJECT}`));
    runner.expectCall((argv) => argv.includes("--no-trunc"));
  });

  test("the updater sidecar's journal is in the bundle, stderr included", async () => {
    const bundle = await bundleOf(await boxWithBackups(), fullBoxRunner({ updaterLog: "01:00 pulling\n01:02 applying\n" }));
    expect(bundle.updater).toEqual({ container: UPDATER, lines: ["01:00 pulling", "01:02 applying"], note: null });
  });

  test("backup state: newest artifact, its age, its size, and the passphrase file", async () => {
    const fs = await boxWithBackups("BACKUP_PASSPHRASE_FILE=/root/.recall-backup.key\n");
    fs.seed("/root/.recall-backup.key", "x", 0o600);
    const bundle = await bundleOf(fs, fullBoxRunner());
    expect(bundle.backup.newest).toMatchObject({ name: ARTIFACT, bytes: 432644096, size: "412.6 MB", ageHours: 8.4 });
    expect(bundle.backup.passphraseFile).toEqual({ path: "/root/.recall-backup.key", present: true });
    expect(bundle.backup.note).toBeNull();
  });

  test("a passphrase file named in .env but gone from the box reads as absent, not as fine", async () => {
    const bundle = await bundleOf(await boxWithBackups("BACKUP_PASSPHRASE_FILE=/root/.gone.key\n"), fullBoxRunner());
    expect(bundle.backup.passphraseFile).toEqual({ path: "/root/.gone.key", present: false });
  });

  test("docker's own disk breakdown is in the bundle: disk is the pressured resource", async () => {
    const bundle = await bundleOf(await boxWithBackups(), fullBoxRunner());
    expect(bundle.dockerDiskUsage).toEqual({ lines: ["TYPE\tTOTAL\tACTIVE\tSIZE", "Images\t4\t3\t9.2GB"], note: null });
  });

  /** A field appended AFTER `redact(JSON.stringify(bundle))` ships the secret the
   * header promises is gone; all four carry the .env value here. */
  test("all four new fields go through the one redaction pass", async () => {
    const fs = await boxWithBackups();
    const runner = fullBoxRunner({
      psRows: `${PROJECT}-app-1\tghcr.io/x/recall:${SECRET}\tsha256:aaa\n`,
      inspectRows: `sha256:aaa\tghcr.io/x/recall@sha256:${SECRET}\n`,
      updaterLog: `01:00 applying with AUTH_SECRET=${SECRET}\n`,
      systemDf: `Images 4 3 9.2GB ${SECRET}\n`,
      backupListing: `-rw------- 1 root root 100 1788312900 recall-${SECRET}.db.gpg\n`,
    });
    const bundle = await bundleOf(fs, runner);
    expect(await fs.readFile(OUT)).not.toContain(SECRET);
    for (const field of [
      bundle.images.containers[0].image,
      bundle.images.containers[0].digests[0],
      bundle.updater.lines[0],
      bundle.dockerDiskUsage.lines[0],
      bundle.backup.newest.name,
    ]) {
      expect(field).toContain("«redacted:AUTH_SECRET»");
    }
  });

  test("the backup block reads the listing through backup.ts's shared parse: same directory rows, same spaced names, same newest", async () => {
    // Written out three times (backup.ts, doctor/facts.ts, here) with nothing making
    // them agree, so a fix to one had backup and the bundle name different artifacts.
    const backupListing =
      [
        "total 12",
        "drwx------ 2 root root 4096 1788400000 recall-archive", // newest row, but a directory
        "-rw------- 1 root root    0 1788399000 recall-empty.db.gpg", // zero bytes is still a size
        "-rw------- 1 root root  100 1788399300 recall-2026 09 02.db.gpg", // spaces in the name
        "-rw------- 1 root root  100 1788399900 pampas-2026-09-02.db.gpg", // another product's
      ].join("\n") + "\n";
    const bundle = await bundleOf(await boxWithBackups(), fullBoxRunner({ backupListing }));
    expect(bundle.backup.newest.name).toBe("recall-2026 09 02.db.gpg");
    expect(bundle.backup.newest.bytes).toBe(100);
    expect(bundle.backup.note).toBeNull();
  });

  test("--offline still fills all four: none of them is an outbound call", async () => {
    const bundle = await bundleOf(await boxWithBackups(), fullBoxRunner(), ["--offline"]);
    expect(bundle.network.offline).toBe(true);
    expect(bundle.images.containers).toHaveLength(1);
    expect(bundle.updater.lines).toHaveLength(1);
    expect(bundle.backup.newest.name).toBe(ARTIFACT);
    expect(bundle.dockerDiskUsage.lines).toHaveLength(2);
  });

  test("a busybox `ls` takes backup.ts's fallback: the bundle names the newest artifact instead of `no recall-* artifact` (OPEN §3.3)", async () => {
    const fs = await boxWithBackups();
    fs.seed(`${INSTALL_DIR}/backups/${ARTIFACT}`, "snapshot", 0o600);
    const runner = fullBoxRunner({
      // busybox ignores --time-style and prints a date, which the shared parse refuses.
      backupListing: `-rw-------    1 root     root        100 Sep  2 01:35 ${ARTIFACT}\n`,
      plainListing: `${ARTIFACT}\n`,
    });
    const bundle = await bundleOf(fs, runner);
    expect(bundle.backup.newest.name).toBe(ARTIFACT);
    expect(bundle.backup.newest.bytes).toBeNull();
    expect(bundle.backup.note).toBeNull();
    // The GNU listing was tried first, and the plain one only after it: for the bundle and the doctor facts it embeds.
    const ls = runner.calls.filter((c) => c.argv[0] === "ls").map((c) => c.argv[1]);
    expect(ls[0]).toBe("-l");
    expect(ls).toContain("-1");
  });

  test("a box that answers none of the four still writes a bundle, with the absence noted", async () => {
    const fs = await boxWithBackups();
    const bundle = await bundleOf(fs, fullBoxRunner({ broken: ["ps", "inspect", "updater", "df", "backup"] }));
    expect(bundle.images.containers).toEqual([]);
    expect(bundle.images.note).toContain("docker ps did not answer");
    expect(bundle.updater.lines).toEqual([]);
    expect(bundle.updater.note).toContain(UPDATER);
    expect(bundle.backup.newest).toBeNull();
    expect(bundle.backup.note).toContain("could not list");
    expect(bundle.dockerDiskUsage.note).toContain("docker system df did not answer");
    // A bundle is still written: a crash here is a support thread that never starts.
    expect(fs.atomicWrites).toContain(OUT);
  });

  test("another product's sidecar is collected under that stack's own container name", async () => {
    // Every product ships the sidecar now; Fennec's is codefox-crm-updater-1, not Arctic's.
    const fs = new FakeFs();
    fs.seed("/opt/crm/.env", ENV_TEXT, 0o600);
    await fs.mkdir("/opt/crm/backups");
    const { bundle } = await bundleRun(["--product", "fennec", "--install-dir", "/opt/crm", "--lines", "50", "--out", OUT], { fs, runner: fullBoxRunner() });
    expect(bundle.updater.container).toBe("codefox-crm-updater-1");
  });

  test("--lines 0 collects no updater journal either", async () => {
    const { bundle } = await bundleRun([...AT, "--lines", "0"], { fs: await boxWithBackups(), runner: fullBoxRunner() });
    expect(bundle.updater).toEqual({ container: UPDATER, lines: [], note: "--lines 0" });
    expect(bundle.images.containers).toHaveLength(1);
    expect(bundle.dockerDiskUsage.lines).toHaveLength(2);
  });
});
