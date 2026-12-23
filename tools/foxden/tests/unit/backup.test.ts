import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { newestBackupSet, newestOf, parseArtifactListing, run, type BackupDeps } from "../../src/commands/backup.ts";
import { run as backupPage } from "../../src/commands/backups.ts";
import { scriptedAsk } from "../../src/term/ask.ts";
import { resolveCapabilities } from "../../src/term/capabilities.ts";
import { FakeFs, FakeRunner, type ScriptEntry } from "../support/fake-runner.ts";
import { captured, INSTALL_DIR, ok } from "../support/ops-box.ts";

// recall.yaml: installDir /opt/recall, backup.script deploy/backup.sh, cron "35 1 * * *".
const SCRIPT = `${INSTALL_DIR}/deploy/backup.sh`;
const VERIFY = `${INSTALL_DIR}/deploy/restore-verify.sh`;
const PASSPHRASE = "/etc/foxden/arctic-backup.pass";
const CRON_LINE = `35 1 * * * ${SCRIPT} >> /var/log/codefox-recall-backup.log 2>&1`;

const ENV_OK = [`BACKUP_PASSPHRASE_FILE=${PASSPHRASE}`, "BACKUP_RCLONE_REMOTE=r2:arctic-backups", ""].join("\n");

type Listed = { name: string; ageHours: number; bytes?: number };

interface BoxOptions {
  env?: string;
  scripts?: boolean;
  verifyScript?: boolean;
  passphrase?: boolean;
  artifacts?: Listed[];
}

/** FakeFs stamps seeded mtimes with `Date.now()` and is shared support code, so
 * back-date the entry directly. */
function backdate(fs: FakeFs, target: string, ageHours: number): void {
  const files = (fs as unknown as { files: Map<string, { mtimeMs: number }> }).files;
  files.get(target)!.mtimeMs = Date.now() - ageHours * 3_600_000;
}

/** Seeds an install at `dir`: the backup script, the env file, its passphrase and, given any, artifacts. */
function seedBox(fs: FakeFs, dir: string, env: string, passphrase: string | null, artifacts?: Listed[]): FakeFs {
  fs.seed(`${dir}/.env`, env, 0o600);
  if (passphrase) fs.seed(passphrase, "hunter2\n", 0o600);
  if (artifacts) {
    fs.seed(`${dir}/backups`, "", 0o700); // FakeFs: exists() covers files
    for (const a of artifacts) {
      const target = `${dir}/backups/${a.name}`;
      fs.seed(target, "snapshot", 0o600);
      backdate(fs, target, a.ageHours);
    }
  }
  return fs;
}

function makeFs(opts: BoxOptions = {}): FakeFs {
  const fs = new FakeFs();
  if (opts.scripts !== false) fs.seed(SCRIPT, "#!/usr/bin/env bash\n", 0o755);
  if (opts.scripts !== false && opts.verifyScript !== false) fs.seed(VERIFY, "#!/usr/bin/env bash\n", 0o755);
  return seedBox(fs, INSTALL_DIR, opts.env ?? ENV_OK, opts.passphrase === false ? null : PASSPHRASE, opts.artifacts);
}

/** A GNU `ls -l --time-style=+%s` listing: `listArtifacts`' one call, replacing
 * `ls -1` + a stat per file (13 F11). Order is kept, so "newest by mtime, not by
 * ls order" still has something to prove. */
function lsLong(entries: Listed[]): string {
  const now = Date.now();
  const rows = entries.map((e) => {
    const epoch = Math.round((now - e.ageHours * 3_600_000) / 1000);
    return `-rw------- 1 root root ${e.bytes ?? 4096} ${epoch} ${e.name}`;
  });
  return [`total ${entries.length * 4}`, ...rows].join("\n") + "\n";
}

/** Free bytes for `df -B1 --output=avail`: 40 GB, above every floor here. */
const DF_ROOMY = ok(`Avail\n${40 * 1024 ** 3}\n`);
const DF_ENTRY: ScriptEntry = { match: (argv) => argv[0] === "df", result: DF_ROOMY };
/** grep's exit 1 with no output (nothing matched) is the widened gather's default. */
const GREP_NONE: ScriptEntry = { match: (argv) => argv[0] === "grep", result: { code: 1, stdout: "", stderr: "" } };

function makeRunner(opts: { crontab?: string; cronFiles?: string; listing?: Listed[] } = {}): FakeRunner {
  return new FakeRunner([
    {
      match: (argv) => argv[0] === "crontab",
      result: opts.crontab !== undefined ? ok(opts.crontab) : { code: 1, stdout: "", stderr: "no crontab for root" },
    },
    opts.cronFiles !== undefined ? { match: GREP_NONE.match, result: ok(opts.cronFiles) } : GREP_NONE,
    { match: (argv) => argv[0] === "ls" && argv[1] === "-l", result: ok(lsLong(opts.listing ?? [])) },
    DF_ENTRY,
  ]);
}

/** One run with both streams captured (`output` is what the operator saw, both streams in one).
 * `--install-dir` is appended unless `dir: false`; the default spawn records its argv and exits 0;
 * `clock` is the sequence the run's clock reads. */
async function backup(
  argv: string[],
  opts: { fs?: FakeFs; runner?: FakeRunner; dir?: boolean; clock?: number[] } & Partial<BackupDeps> = {},
) {
  const { fs = makeFs(), runner = makeRunner(), dir = true, clock, ...deps } = opts;
  const spawned: string[][] = [];
  let ticks = 0;
  const { value: code, out, err } = await captured(() =>
    run(dir ? [...argv, "--install-dir", INSTALL_DIR] : argv, {
      fs,
      runner,
      spawnInherit: async (a) => (spawned.push(a), 0),
      ...(clock ? { now: () => clock[Math.min(ticks++, clock.length - 1)]! } : {}),
      ...deps,
    }),
  );
  const docs = argv.includes("--json") ? out.split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { code, out, err, output: out + err, docs, doc: docs[0], spawned, runner };
}

describe("foxden backup: refusals name the exact fix", () => {
  test("no backup.sh: refuses and names `foxden install`", async () => {
    const { code, output } = await backup(["--now"], { fs: makeFs({ scripts: false }) });
    expect(code).toBe(3);
    expect(output).toContain(`${SCRIPT} is not installed`);
    expect(output).toContain("foxden install");
    expect(output).toContain("--reapply");
  });

  test("BACKUP_PASSPHRASE_FILE unset: refuses rather than take an unencrypted backup", async () => {
    const { code, output, spawned } = await backup(["--now"], { fs: makeFs({ env: "BACKUP_PASSPHRASE_FILE=\n" }) });
    expect(code).toBe(3);
    expect(output).toContain("BACKUP_PASSPHRASE_FILE is not set");
    expect(output).toContain("unencrypted");
    expect(spawned).toEqual([]);
  });

  test("BACKUP_PASSPHRASE_FILE names a file that is gone: refuses and names the file", async () => {
    const { code, output, spawned } = await backup(["--verify"], { fs: makeFs({ passphrase: false }) });
    expect(code).toBe(3);
    expect(output).toContain(`BACKUP_PASSPHRASE_FILE=${PASSPHRASE}`);
    expect(output).toContain("does not exist");
    expect(spawned).toEqual([]);
  });

  test("--verify with backup.sh but no restore-verify.sh: refuses and names the way to put it back", async () => {
    const { code, output } = await backup(["--verify"], { fs: makeFs({ verifyScript: false }) });
    expect(code).toBe(3);
    expect(output).toContain("restore-verify.sh is not installed");
  });

  test("a --schedule report still works without a passphrase: reporting beats refusing", async () => {
    const { code, output } = await backup([], { fs: makeFs({ env: "BACKUP_PASSPHRASE_FILE=\n" }), runner: makeRunner({ crontab: `${CRON_LINE}\n` }) });
    expect(code).toBe(0);
    expect(output).toContain("not encrypted");
  });
});

describe("foxden backup: the scripts are told which install this is (audit D F1/F7)", () => {
  // Both scripts default COMPOSE_DIR to their own directory: spawned bare, an
  // install at another path backed up the wrong place.
  test.each([
    ["--now", SCRIPT],
    ["--verify", VERIFY],
  ])("%s: runs exactly the staged script, with COMPOSE_DIR=<installDir> in its env", async (flag, script) => {
    const spawns: Array<{ argv: string[]; env: Record<string, string> | undefined }> = [];
    const { code } = await backup([flag], {
      interactive: false,
      env: {},
      spawnInherit: async (argv, opts) => (spawns.push({ argv, env: opts?.env }), 0),
    });
    expect(code).toBe(0);
    expect(spawns).toEqual([{ argv: [script], env: { COMPOSE_DIR: INSTALL_DIR } }]);
  });

  test("the platform is caps.platform: a Mac through caps is refused before any script is looked for", async () => {
    const caps = resolveCapabilities({ argv: [], env: {}, isTTY: false, platform: "darwin" });
    // No injected runner: an injected one would skip the laptop refusal.
    const { value: code, err } = await captured(() => run(["--schedule"], { fs: makeFs(), interactive: false, env: {}, caps }));
    expect(code).toBe(3);
    expect(err).toContain("this computer is not one");
  });

  test("--now waits out an update in flight: exit 1, nothing spawned, → foxden status", async () => {
    const runner = new FakeRunner([
      { match: (argv) => argv[0] === "docker" && argv[1] === "exec", result: ok(JSON.stringify({ state: "applying", tag: "c".repeat(40) })) },
    ]);
    const { code, output, spawned } = await backup(["--now"], { fs: makeFs({ env: `${ENV_OK}ARCTIC_UPDATER_SECRET=s3cret\n` }), runner });
    expect(code).toBe(1);
    expect(output).toContain("is running right now (applying)");
    expect(output).toContain("foxden status");
    expect(spawned).toEqual([]);
  });
});

describe("foxden backup --now: the receipt after the script exits", () => {
  const NEW_ARTIFACT = "recall-20260901-134501.db.gpg";
  const PREVIOUS = "recall-20260831-013500.db.gpg";
  const LS_LONG_ARGV = ["ls", "-l", "--time-style=+%s", `${INSTALL_DIR}/backups`];
  /** The receipt's size, read out of the listing, not a separate `ls -l` trip. */
  const NEW_BYTES = 432_644_096;
  const PREV_ROW = { name: PREVIOUS, ageHours: 36, bytes: NEW_BYTES };
  const NEW_ROW = { name: NEW_ARTIFACT, ageHours: 0, bytes: NEW_BYTES };

  /** FIFO matchers pinning the call sequence: pre-run listing, then post-run;
   * `df` is the disk preflight (13 F4) between. */
  const receiptRunner = (before: Listed[], after: Listed[]) =>
    new FakeRunner([
      { match: LS_LONG_ARGV, result: ok(lsLong(before)) },
      { match: LS_LONG_ARGV, result: ok(lsLong(after)) },
      DF_ENTRY,
    ]);

  /** backup.sh writes its artifact only after the child ran: what makes the
   * post-run listing meaningful. */
  const writesArtifact = (fs: FakeFs, exit = 0) => async () => {
    const target = `${INSTALL_DIR}/backups/${NEW_ARTIFACT}`;
    fs.seed(target, "snapshot", 0o600);
    backdate(fs, target, 0);
    return exit;
  };
  const withPrevious = () => makeFs({ artifacts: [{ name: PREVIOUS, ageHours: 36 }] });

  test("names the artifact, its size, the elapsed time and the previous run's gap", async () => {
    const fs = withPrevious();
    const { code, output } = await backup(["--now", "--verbose"], {
      fs,
      runner: receiptRunner([PREV_ROW], [PREV_ROW, NEW_ROW]),
      spawnInherit: writesArtifact(fs),
      clock: [0, 192_000],
    });
    expect(code).toBe(0);
    expect(output).toContain(`Backed up ${NEW_ARTIFACT}, 412.6 MB, in 3m12s`);
    expect(output).toContain(`${INSTALL_DIR}/backups/${NEW_ARTIFACT}`);
    expect(output).toContain(`previous: ${PREVIOUS}, 36.0h before this one`);
    expect(output).toContain("→ foxden backup check");
  });

  test("no off-site remote: says so; with one configured, it does not", async () => {
    const first = async (env?: string) => {
      const fs = makeFs({ env, artifacts: [] });
      return (await backup(["--now", "--verbose"], { fs, runner: receiptRunner([], [NEW_ROW]), spawnInherit: writesArtifact(fs), clock: [0, 1000] })).output;
    };
    const bare = await first(`BACKUP_PASSPHRASE_FILE=${PASSPHRASE}\n`);
    expect(bare).toContain("kept on this server only (no off-site copy)");
    expect(bare).toContain(`first artifact in ${INSTALL_DIR}/backups`);
    expect(await first()).not.toContain("BACKUP_RCLONE_REMOTE unset");
  });

  test("a failed run that wrote nothing says nothing was written, and suggests no next step", async () => {
    const { code, output } = await backup(["--now"], {
      fs: withPrevious(),
      runner: receiptRunner([PREV_ROW], [PREV_ROW]),
      spawnInherit: async () => 3,
      clock: [0, 4000],
    });
    expect(code).toBe(3);
    expect(output).toContain(`no new artifact in ${INSTALL_DIR}/backups; nothing was written`);
    expect(output).not.toContain("Next:");
  });

  test("a failed run that wrote a file anyway flags it as unproven", async () => {
    const fs = withPrevious();
    const { code, output } = await backup(["--now"], {
      fs,
      runner: receiptRunner([PREV_ROW], [PREV_ROW, NEW_ROW]),
      spawnInherit: writesArtifact(fs, 3),
      clock: [0, 4000],
    });
    expect(code).toBe(3);
    expect(output).toContain(`backup.sh exited 3 but wrote ${NEW_ARTIFACT}; treat it as unproven`);
    expect(output).not.toContain("Next:");
  });

  // `backup --now --json` emitted NO document, and backup.sh's progress inherited
  // foxden's stdout, so `| jq .` read its prose (03 §6).
  test("--json --now prints one document naming the artifact, and no receipt prose", async () => {
    const fs = withPrevious();
    const runner = receiptRunner([PREV_ROW], [PREV_ROW, NEW_ROW]);
    const { code, docs, doc, output } = await backup(["--json", "--now"], { fs, runner, spawnInherit: writesArtifact(fs) });
    expect(code).toBe(0);
    expect(docs).toHaveLength(1);
    expect(doc.v).toBe(1);
    expect(doc).toMatchObject({ ok: true, mode: "now", code: 0 });
    expect(doc.artifact.name).toBe(NEW_ARTIFACT);
    // The receipt is prose, and prose never goes to a --json stdout.
    expect(output).not.toContain("Next:");
    // Cost guard: over `--host` each call is an SSH round trip. `ls -1` + a stat
    // per artifact became one `ls -l --time-style=+%s` (13 F11); `df` is the disk
    // preflight (13 F4); the size lookup is gone.
    expect(runner.calls.map((c) => c.argv[0])).toEqual(["ls", "df", "ls"]);
    const lsCalls = runner.calls.filter((c) => c.argv[0] === "ls");
    expect(lsCalls.every((c) => c.argv[1] === "-l" && c.argv[2] === "--time-style=+%s")).toBe(true);
  });
});

/** The `ls -l --time-style=+%s` parse was written three times (here,
 * `doctor/facts.ts`, `support-bundle.ts`) with nothing making them agree, so the
 * three named different newest artifacts off one box. Asserted once now. */
describe("parseArtifactListing: the one parse foxden backup, doctor and support-bundle share", () => {
  const DIR = "/opt/recall/backups";
  const parse = (listing: string) => parseArtifactListing(listing, DIR, "recall-");

  test("a directory is not an artifact, however it is named", () => {
    const listing = [
      "total 8",
      "drwx------ 2 root root 4096 1788312900 recall-archive",
      "-rw------- 1 root root  100 1788312800 recall-2026-09-01.db.gpg",
    ].join("\n");
    expect(parse(listing)?.map((a) => a.name)).toEqual(["recall-2026-09-01.db.gpg"]);
  });

  test("the uploads archive written beside a dump is its companion, never the newest backup", () => {
    // Found on a foxden-installed Pampas: backup.sh writes the uploads tar after the dump, so
    // `backup --now` named a 175-byte archive as the backup and the shrink canary watched it.
    const listing = [
      "-rw------- 1 root root 90112 1788312800 pampas-20261109-143041.dump.gpg",
      "-rw------- 1 root root   175 1788312801 pampas-uploads-20261109-143041.tar.gpg",
    ].join("\n");
    const artifacts = parseArtifactListing(listing, "/opt/pampas/backups", "pampas-");
    expect(artifacts?.map((a) => a.name)).toEqual(["pampas-20261109-143041.dump.gpg"]);
    expect(newestOf(artifacts ?? [])?.bytes).toBe(90112);
  });

  test("a filename containing spaces survives whole: the name is every field from the seventh on", () => {
    expect(parse("-rw------- 1 root root 100 1788312900 recall-2026 09 01.db.gpg\n")).toEqual([
      { name: "recall-2026 09 01.db.gpg", path: `${DIR}/recall-2026 09 01.db.gpg`, mtimeMs: 1788312900000, bytes: 100 },
    ]);
  });

  test("a zero-byte artifact is still an artifact: 0 is a size, not a missing one", () => {
    const parsed = parse("-rw------- 1 root root 0 1788312900 recall-2026-09-01.db.gpg\n");
    expect(parsed).toHaveLength(1);
    expect(parsed?.[0]?.bytes).toBe(0);
  });

  test("rows parsed but none this product's is []: the box has backups, just not ours", () => {
    expect(parse("total 4\n-rw------- 1 root root 100 1788312900 pampas-2026-09-01.db.gpg\n")).toEqual([]);
  });

  test("an empty listing, or one in no known shape, is null, not []: that is what tells the caller to fall back", () => {
    // An empty `backups/` is indistinguishable from an ls this parse could not read, so both fall back.
    expect(parse("total 0\n")).toBeNull();
    expect(parse("")).toBeNull();
    // busybox `ls` ignores --time-style and prints a date, not an epoch.
    expect(parse("-rw-------    1 root     root        100 Sep  1 01:35 recall-2026-09-01.db.gpg\n")).toBeNull();
  });

  test("an `ls` that exits non-zero at both shapes reports no artifact: never a crash, never a guess", async () => {
    const runner = new FakeRunner([
      { match: (argv) => argv[0] === "crontab", result: ok(`${CRON_LINE}\n`) },
      GREP_NONE,
      { match: (argv) => argv[0] === "ls", result: { code: 2, stdout: "", stderr: "ls: cannot open directory" } },
      DF_ENTRY,
    ]);
    const { code, output } = await backup(["--schedule"], { fs: makeFs({ artifacts: [{ name: "recall-20260901-013500.db.gpg", ageHours: 2 }] }), runner });
    expect(code).toBe(0);
    expect(output).toContain(`no artifact yet in ${INSTALL_DIR}/backups`);
  });

  test("newestOf compares parsed epochs, never the listing's order", () => {
    const parsed = parse(
      [
        "-rw------- 1 root root 100 1788312900 recall-b.db.gpg",
        "-rw------- 1 root root 100 1788399300 recall-c.db.gpg",
        "-rw------- 1 root root 100 1788226500 recall-a.db.gpg",
      ].join("\n"),
    );
    expect(newestOf(parsed ?? [])?.name).toBe("recall-c.db.gpg");
    expect(newestOf([])).toBeNull();
  });
});

describe("foxden backup --schedule (the default)", () => {
  test("shows the cron line and the newest artifact by mtime, not by ls order", async () => {
    const fs = makeFs({
      artifacts: [
        { name: "recall-20260830-013500.db.gpg", ageHours: 48 },
        { name: "recall-20260901-013500.db.gpg", ageHours: 6 },
        { name: "recall-20260831-013500.db.gpg", ageHours: 24 },
      ],
    });
    // Listing order deliberately does NOT match age order.
    const runner = makeRunner({
      crontab: `17 4 * * * ${INSTALL_DIR}/scripts/disk-guard.sh\n${CRON_LINE}\n`,
      listing: [
        { name: "recall-20260830-013500.db.gpg", ageHours: 48 },
        { name: "recall-20260831-013500.db.gpg", ageHours: 24 },
        { name: "recall-20260901-013500.db.gpg", ageHours: 6 },
        { name: "notes.txt", ageHours: 1 },
      ],
    });
    const { code, output } = await backup(["--schedule"], { fs, runner });
    expect(code).toBe(0);
    for (const said of [CRON_LINE, "recall-20260901-013500.db.gpg", "6.0h ago", "r2:arctic-backups"]) expect(output).toContain(said);
  });

  test("no cron installed: warns, names the fix, and exits 1", async () => {
    const { code, output } = await backup([], { runner: makeRunner({ crontab: "17 4 * * * /opt/recall/scripts/disk-guard.sh\n" }) });
    expect(code).toBe(1);
    expect(output).toContain("not scheduled");
    expect(output).toContain("--reapply");
  });

  test("--json emits one document with the documented shape", async () => {
    const latest = { name: "recall-20260901-013500.db.gpg", ageHours: 2 };
    const { code, docs, doc } = await backup(["--json"], {
      fs: makeFs({ artifacts: [latest] }),
      runner: makeRunner({ crontab: `${CRON_LINE}\n`, listing: [latest] }),
    });
    expect(code).toBe(0);
    expect(docs).toHaveLength(1);
    expect(doc).toMatchObject({
      ok: true,
      installDir: INSTALL_DIR,
      script: SCRIPT,
      expectedCron: "35 1 * * *",
      scheduled: true,
      passphraseFile: PASSPHRASE,
      offsiteRemote: "r2:arctic-backups",
    });
    expect(doc.latest.name).toBe(latest.name);
    // The size the listing gave: what the console's backups page shows beside the age.
    expect(doc.latest.bytes).toBe(4096);
  });

  test("--json on an uninstalled box reports it instead of throwing", async () => {
    const { code, doc } = await backup(["--json"], { fs: makeFs({ scripts: false }) });
    expect(code).toBe(3);
    expect(doc).toMatchObject({ ok: false, installed: false });
  });
});

describe("foxden backup: per-product resolution and artifact prefix", () => {
  /** A box with only `dir` installed, its own passphrase, and `artifacts` both on disk and in the listing. */
  function productBox(dir: string, pass: string, cron: string, artifacts: Listed[]) {
    const fs = new FakeFs();
    fs.seed(`${dir}/deploy/backup.sh`, "#!/usr/bin/env bash\n", 0o755);
    seedBox(fs, dir, `BACKUP_PASSPHRASE_FILE=${pass}\n`, pass, artifacts);
    const runner = new FakeRunner([
      { match: (argv) => argv[0] === "crontab", result: ok(`${cron} ${dir}/deploy/backup.sh\n`) },
      GREP_NONE,
      { match: (argv) => argv[0] === "ls" && argv[1] === "-l", result: ok(lsLong(artifacts)) },
      DF_ENTRY,
    ]);
    return { fs, runner, dir: false };
  }

  test("--product pampas reads pampas's install dir and matches pampas-prefixed artifacts only", async () => {
    // pampas.yaml: installDir /opt/pampas, backup.script deploy/backup.sh.
    const box = productBox("/opt/pampas", "/etc/foxden/pampas.pass", "40 1 * * *", [
      { name: "pampas-20260901.tar.gz.gpg", ageHours: 2 },
      { name: "recall-stray.tar.gz.gpg", ageHours: 1 },
    ]);
    const { code, output } = await backup(["--product", "pampas"], box);
    expect(code).toBe(0);
    // recall-stray is newer but lacks pampas's prefix, which comes from the manifest.
    expect(output).toContain("pampas-20260901.tar.gz.gpg");
    expect(output).not.toContain("newest artifact: recall-stray");
  });

  test("--product fennec matches the manifest's artifactPrefix (codefox_crm-), not the `<id>-` default", async () => {
    // fennec.yaml pins artifactPrefix codefox_crm-; the `${manifest.id}-` default
    // ("fennec-") never matches what crm/deploy/backup.sh writes.
    const box = productBox("/opt/codefox-crm", "/etc/foxden/crm.pass", "15 1 * * *", [{ name: "codefox_crm-20260901-011500.dump.gpg", ageHours: 2 }]);
    const { code, output } = await backup(["--product", "fennec"], box);
    expect(code).toBe(0);
    expect(output).toContain("newest artifact: codefox_crm-20260901-011500.dump.gpg");
    expect(output).not.toContain("no artifact yet");
  });

  test("--product cape: recordings are not backed up until their disk, their remote and their copy's schedule are set", async () => {
    const dir = "/opt/cape", pass = "/etc/foxden/cape-backup.pass", script = `${dir}/deploy/backup.sh`;
    const nightly = `45 1 * * * COMPOSE_DIR=${dir} ${script} >> /var/log/cape-backup.log 2>&1`;
    const copy = `*/15 * * * * COMPOSE_DIR=${dir} ${script} --recordings >> /var/log/cape-recordings.log 2>&1`;
    const run1 = async (env: string, crontab: string) => {
      const fs = new FakeFs();
      fs.seed(script, "#!/usr/bin/env bash\n", 0o755);
      seedBox(fs, dir, `BACKUP_PASSPHRASE_FILE=${pass}\n${env}`, pass, []);
      const runner = new FakeRunner([{ match: (argv) => argv[0] === "crontab", result: ok(crontab) }, GREP_NONE,
        { match: (argv) => argv[0] === "ls" && argv[1] === "-l", result: ok(lsLong([])) }, DF_ENTRY]);
      return backup(["--schedule", "--product", "cape"], { fs, runner, dir: false });
    };
    const fresh = await run1("", `${nightly}\n`);
    expect(fresh.code).toBe(0);
    expect(fresh.output).toContain("recordings are not backed up: they stay only on this server");
    expect(fresh.output).toContain("foxden settings set CAPE_DATA_DIR <disk> --product cape");
    // The keys alone copy nothing: the --recordings schedule is what does, and it is not a second nightly.
    const keys = "CAPE_DATA_DIR=/mnt/cape-recordings\nCAPE_RECORDINGS_REMOTE=cape-recordings:\n";
    expect((await run1(keys, `${nightly}\n`)).output).toContain("recordings are not backed up");
    const done = await run1(keys, `${nightly}\n${copy}\n`);
    expect(done.code).toBe(0);
    expect(done.output).not.toContain("recordings are not backed up");
    expect(done.output).not.toContain("scheduled 2 times");
    // Another product's manifest leaves nothing out, so it says nothing of the kind.
    expect((await backup(["--schedule"])).output).not.toContain("not backed up");
  });

  test("--product library: uploaded files stay on the box until LIBRARY_FILES_REMOTE is set beside the off-site copy", async () => {
    const dir = "/opt/library", pass = "/etc/foxden/library-backup.pass", script = `${dir}/deploy/backup.sh`;
    const nightly = `55 1 * * * COMPOSE_DIR=${dir} ${script} >> /var/log/library-backup.log 2>&1`;
    const run1 = async (env: string) => {
      const fs = new FakeFs();
      fs.seed(script, "#!/usr/bin/env bash\n", 0o755);
      seedBox(fs, dir, `BACKUP_PASSPHRASE_FILE=${pass}\n${env}`, pass, []);
      const runner = new FakeRunner([{ match: (argv) => argv[0] === "crontab", result: ok(`${nightly}\n`) }, GREP_NONE,
        { match: (argv) => argv[0] === "ls" && argv[1] === "-l", result: ok(lsLong([])) }, DF_ENTRY]);
      return backup(["--schedule", "--product", "library"], { fs, runner, dir: false });
    };
    const remote = "BACKUP_RCLONE_REMOTE=foxden-offsite:foxden-offsite/box/library\n";
    const fresh = await run1(remote);
    expect(fresh.code).toBe(0);
    expect(fresh.output).toContain("uploaded files are not copied off this server");
    expect(fresh.output).toContain("foxden settings set LIBRARY_FILES_REMOTE <remote> --product library");
    // The nightly line copies them once both are set: no schedule of its own.
    expect((await run1(`${remote}LIBRARY_FILES_REMOTE=library-files:\n`)).output).not.toContain("uploaded files are not");
  });

  // Corsac and Fennec write two files a run: the dump, then an archive of the files its rows point at. The newest
  // FILE is the archive, so Admin's Backups page showed Corsac's backup as 173 B (F11).
  describe("the newest backup is the set of files one run wrote", () => {
    const DIR = "/opt/corsac";
    const REMOTE = "foxden-offsite:example-backups/corsac";
    const RUN = "20261113-012500";
    const DUMP = { name: `corsac-${RUN}.dump.gpg`, ageHours: 2, bytes: 23_600 };
    const DATA = { name: `corsac-data-${RUN}.tar.gpg`, ageHours: 1.99, bytes: 173 };
    const OLDER = [
      { name: "corsac-20261112-012500.dump.gpg", ageHours: 26, bytes: 22_000 },
      { name: "corsac-data-20261112-012500.tar.gpg", ageHours: 25.99, bytes: 170 },
    ];

    /** A Corsac box with an off-site destination, `files` in its backups directory, and what the script last said. */
    function corsacBox(files: Listed[], state?: string) {
      const fs = new FakeFs();
      fs.seed(`${DIR}/deploy/backup.sh`, "#!/usr/bin/env bash\n", 0o755);
      seedBox(fs, DIR, `BACKUP_PASSPHRASE_FILE=/etc/foxden/corsac.pass\nBACKUP_RCLONE_REMOTE=${REMOTE}\n`, "/etc/foxden/corsac.pass", files);
      if (state !== undefined) fs.seed(`${DIR}/backups/.offsite-copy`, state, 0o600);
      return fs;
    }
    const scheduleRunner = (files: Listed[]) =>
      new FakeRunner([
        { match: (argv) => argv[0] === "crontab", result: ok(`25 1 * * * ${DIR}/deploy/backup.sh\n`) },
        GREP_NONE,
        { match: (argv) => argv[0] === "ls" && argv[1] === "-l", result: ok(lsLong(files)) },
        DF_ENTRY,
      ]);

    test("--schedule --json names the dump, and sizes and dates the whole set", async () => {
      const files = [...OLDER, DUMP, DATA];
      const { code, doc } = await backup(["--product", "corsac", "--json"], { fs: corsacBox(files), runner: scheduleRunner(files), dir: false });
      expect(code).toBe(0);
      expect(doc.latest).toMatchObject({ name: DUMP.name, path: `${DIR}/backups/${DUMP.name}`, bytes: 23_773, files: 2, stamp: RUN });
      // The set's time is when the run finished: its last file.
      expect(Math.abs(doc.latest.mtimeMs - (Date.now() - 1.99 * 3_600_000))).toBeLessThan(5000);
      // Nothing said of a copy yet.
      expect(doc.offsiteCopy).toBeNull();
    });

    test("newestBackupSet: one file is a set of one, and a file with no stamp stands alone", () => {
      const at = (name: string, mtimeMs: number, bytes: number | null) => ({ name, path: `/b/${name}`, mtimeMs, bytes });
      expect(newestBackupSet([], "corsac-")).toBeNull();
      expect(newestBackupSet([at("codefox_auth-20261113-013000.dump.gpg", 5000, 900)], "codefox_auth-")).toEqual({
        stamp: "20261113-013000", name: "codefox_auth-20261113-013000.dump.gpg", path: "/b/codefox_auth-20261113-013000.dump.gpg", mtimeMs: 5000, bytes: 900, files: 1,
      });
      // The archive landed last and is listed first: the dump is still the set's name, and the sizes add up.
      const pair = [at("codefox_crm-uploads-20261113-011500.tar.gpg", 7000, 40), at("codefox_crm-20261113-011500.dump.gpg", 6000, 1000), at("codefox_crm-20261112-011500.dump.gpg", 100, 5000)];
      expect(newestBackupSet(pair, "codefox_crm-")).toMatchObject({ stamp: "20261113-011500", name: "codefox_crm-20261113-011500.dump.gpg", mtimeMs: 7000, bytes: 1040, files: 2 });
      expect(newestBackupSet([at("recall-nightly.db.gpg", 9, null), at("recall-20261101-013500.db.gpg", 3, 10)], "recall-")).toMatchObject({ stamp: null, name: "recall-nightly.db.gpg", bytes: null, files: 1 });
    });

    test("--schedule --json says what the script recorded of its last copy, as a reason and never rclone's own line", async () => {
      const files = [...OLDER, DUMP, DATA];
      const failed = `stamp=${RUN}\nat=2026-11-13T01:25:07+00:00\nresult=failed\ndetail=2026/11/13 01:25:07 ERROR : corsac-${RUN}.dump.gpg: Failed to copy: RequestError: send request failed caused by: Put "https://s3.203-0-113-7.sslip.io/example-backups/corsac/x": dial tcp 203.0.113.7:443: connect: connection refused\n`;
      const bad = await backup(["--product", "corsac", "--json"], { fs: corsacBox(files, failed), runner: scheduleRunner(files), dir: false });
      expect(bad.doc.offsiteCopy).toEqual({ stamp: RUN, at: "2026-11-13T01:25:07+00:00", ok: false, reason: "the storage did not answer" });
      expect(JSON.stringify(bad.doc.offsiteCopy)).not.toContain("sslip");
      const good = await backup(["--product", "corsac", "--json"], { fs: corsacBox(files, `stamp=${RUN}\nat=2026-11-13T01:25:07+00:00\nresult=ok\ndetail=\n`), runner: scheduleRunner(files), dir: false });
      expect(good.doc.offsiteCopy).toEqual({ stamp: RUN, at: "2026-11-13T01:25:07+00:00", ok: true, reason: null });
      // On a terminal the failed copy is said under the destination.
      const prose = await backup(["--product", "corsac"], { fs: corsacBox(files, failed), runner: scheduleRunner(files), dir: false });
      expect(prose.output).toContain(`newest artifact: ${DUMP.name}`);
      expect(prose.output).toContain("the newest backup is not there: its copy failed (the storage did not answer)");
    });

    test("--now --json: a backup whose off-site copy failed is still the new backup, and the document says why in a sentence", async () => {
      const fs = corsacBox(OLDER);
      // The listing before the run, then after it.
      const runner = new FakeRunner([
        { match: ["ls", "-l", "--time-style=+%s", `${DIR}/backups`], result: ok(lsLong(OLDER)) },
        { match: ["ls", "-l", "--time-style=+%s", `${DIR}/backups`], result: ok(lsLong([...OLDER, { ...DUMP, ageHours: 0 }])) },
        DF_ENTRY,
      ]);
      // The script as the box runs it: the dump is written and sealed, the copy is refused, it exits with rclone's code.
      const script = async () => {
        fs.seed(`${DIR}/backups/${DUMP.name}`, "sealed", 0o600);
        fs.seed(`${DIR}/backups/.offsite-copy`, `stamp=${RUN}\nat=2026-11-13T01:25:07+00:00\nresult=failed\ndetail=Failed to copy: dial tcp: lookup s3.example.com: no such host\n`, 0o600);
        return 1;
      };
      const { code, docs, doc } = await backup(["--product", "corsac", "--now", "--json"], { fs, runner, dir: false, spawnInherit: script });
      expect(code).toBe(1);
      expect(docs).toHaveLength(1);
      expect(doc).toMatchObject({
        ok: false,
        mode: "now",
        code: 1,
        artifact: { name: DUMP.name },
        copied: false,
        error: "The backup was made, but the copy to example-backups failed: the storage did not answer.",
      });
      for (const raw of ["→", "(exit", "foxden", "no such host"]) expect(doc.error).not.toContain(raw);
    });

    test("--now --json: a run that wrote nothing says so; one that copied says copied", async () => {
      const nothing = await backup(["--product", "corsac", "--now", "--json"], { fs: corsacBox(OLDER), runner: scheduleRunner(OLDER), dir: false, spawnInherit: async () => 1 });
      expect(nothing.doc).toMatchObject({ ok: false, artifact: null, copied: null, error: "No backup was made: the backup stopped before it wrote one." });
      const fs = corsacBox(OLDER);
      const runner = new FakeRunner([
        { match: ["ls", "-l", "--time-style=+%s", `${DIR}/backups`], result: ok(lsLong(OLDER)) },
        { match: ["ls", "-l", "--time-style=+%s", `${DIR}/backups`], result: ok(lsLong([...OLDER, { ...DUMP, ageHours: 0 }])) },
        DF_ENTRY,
      ]);
      const script = async () => {
        fs.seed(`${DIR}/backups/${DUMP.name}`, "sealed", 0o600);
        fs.seed(`${DIR}/backups/.offsite-copy`, `stamp=${RUN}\nat=2026-11-13T01:25:07+00:00\nresult=ok\ndetail=\n`, 0o600);
        return 0;
      };
      const done = await backup(["--product", "corsac", "--now", "--json"], { fs, runner, dir: false, spawnInherit: script });
      expect(done.doc).toMatchObject({ ok: true, artifact: { name: DUMP.name }, copied: true });
      expect(done.doc.error).toBeUndefined();
    });
  });

  test("an unknown --product refuses with exit 2 before touching the box", async () => {
    const runner = new FakeRunner([]);
    const { code } = await backup(["--product", "nosuch"], { fs: new FakeFs(), runner, dir: false });
    expect(code).toBe(2);
    expect(runner.calls).toHaveLength(0);
  });
});

describe("foxden backup: a box that accepts TCP and stalls (DoS)", () => {
  test("--schedule's reads all carry a 30 s timeout: crontab, grep, ls, df", async () => {
    const latest = { name: "recall-20260901-013500.db.gpg", ageHours: 6 };
    const { runner } = await backup(["--schedule"], { fs: makeFs({ artifacts: [latest] }), runner: makeRunner({ crontab: `${CRON_LINE}\n`, listing: [latest] }) });
    for (const first of ["crontab", "grep", "ls"]) {
      const call = runner.calls.find((c) => c.argv[0] === first)!;
      expect(call).toBeDefined();
      expect(call.timeoutMs).toBe(30_000);
    }
  });

  test("--now's free-space probe (df) carries the timeout too", async () => {
    const { runner } = await backup(["--now", "--yes"]);
    const df = runner.calls.find((c) => c.argv[0] === "df");
    expect(df).toBeDefined();
    expect(df!.timeoutMs).toBe(30_000);
  });
});

describe("foxden backup on a server with several products and none named", () => {
  function several(): FakeFs {
    const fs = makeFs();
    fs.seed("/opt/codefox-crm/deploy/backup.sh", "#!/usr/bin/env bash\n", 0o755);
    return seedBox(fs, "/opt/codefox-crm", ENV_OK, PASSPHRASE);
  }

  test("the schedule view shows each product in turn instead of refusing", async () => {
    const { code, output } = await backup([], { fs: several(), dir: false, interactive: false });
    // 1, not 2: neither has a nightly schedule on this fake box, which each one's view says.
    expect(code).toBe(1);
    expect(output).toMatch(/Meetings\n[\s\S]*\/opt\/recall\/backups[\s\S]*\nCustomers\n[\s\S]*\/opt\/codefox-crm\/backups/);
    expect(output).not.toContain("--product");
  });

  test("--json is one document holding each product's", async () => {
    const { docs } = await backup(["--json"], { fs: several(), dir: false, interactive: false });
    expect(docs).toHaveLength(1);
    expect((docs[0] as { products: unknown[] }).products).toHaveLength(2);
  });

  test("--now still names one product", async () => {
    const { code, spawned } = await backup(["--now"], { fs: several(), dir: false, interactive: false });
    expect(code).toBe(2);
    expect(spawned).toEqual([]);
  });
});

test("putting back one of the server's own: only what can be put back is offered, and nothing is said about moving servers", async () => {
  const artifacts = [
    { name: "recall-20261222-013500.pgdump.gpg", ageHours: 30 },
    { name: "recall-uploads-20261222-013500.tar.gpg", ageHours: 29 },
    { name: "recall.pre-restore-20261223-090000.pgdump.gpg", ageHours: 2 },
  ];
  const fs = makeFs({ artifacts });
  fs.seed(`${INSTALL_DIR}/deploy/restore.sh`, "#!/usr/bin/env bash\n", 0o755);
  const nightly = `${INSTALL_DIR}/backups/${artifacts[0]!.name}`;
  const spawned: string[][] = [];
  const page = (args: string[], answers: unknown[]) => {
    const ask = scriptedAsk(answers);
    const caps = { ...resolveCapabilities({ argv: [], env: {}, isTTY: true, platform: "linux" }), interactive: true };
    const deps = { fs, runner: makeRunner({ listing: artifacts }), env: {}, caps, ask, spawnInherit: async (a: string[]) => (spawned.push(a), 0), runDoctor: async () => 0, waitForHealth: async () => {} };
    return captured(() => backupPage(["restore", ...args], deps as never)).then((r) => ({ ...r, asked: ask.asked }));
  };
  const picked = await page([], [nightly, true]);
  expect(picked.value).toBe(0);
  expect(picked.asked[0]!.options).toEqual([`${INSTALL_DIR}/backups/${artifacts[2]!.name}`, nightly]);
  expect(spawned).toEqual([[VERIFY, nightly], [`${INSTALL_DIR}/deploy/restore.sh`, nightly]]);
  expect(picked.out + picked.err).not.toContain("another server");
  // Answered no: nothing runs. A name on its own is the file `backup list` printed.
  spawned.length = 0;
  expect((await page([], [nightly, false])).value).toBe(130);
  expect(spawned).toEqual([]);
  expect((await page([artifacts[0]!.name, "--yes"], [])).value).toBe(0);
  expect(spawned[0]).toEqual([VERIFY, nightly]);
});
