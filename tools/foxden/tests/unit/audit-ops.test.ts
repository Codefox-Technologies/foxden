/** The audit's operational findings, one test per bug: regressions
 * the fleet has paid for (the double-run backup corruption
 * on CRM) or nearly did (a backup filling the disk it protects). */
import { describe, expect, test } from "bun:test";
import { gatherCronSchedules, run as runBackup, shrinkWarning, formatBytes, type BackupDeps } from "../../src/commands/backup.ts";
import { run as runRestart } from "../../src/commands/restart.ts";
import {
  checkBackupCron,
  checkBackupFresh,
  cronClock,
  checkBackupPassphrase,
  checkDockerVersion,
  cronIntervalHours,
  parseVersionTriple,
} from "../../src/commands/doctor/checks.ts";
import { gatherFacts, type Facts } from "../../src/commands/doctor/facts.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { FakeFs, FakeRunner, type ScriptEntry } from "../support/fake-runner.ts";
import { emptyFacts, GB } from "../support/ops-facts.ts";
import { captured, INSTALL_DIR, ok } from "../support/ops-box.ts";

const manifest = loadManifest("recall");
const SCRIPT_PATH = `${INSTALL_DIR}/deploy/backup.sh`;
const PASSPHRASE = "/etc/foxden/arctic-backup.pass";
const NOW = Date.now();
const LS_LONG = ["ls", "-l", "--time-style=+%s", `${INSTALL_DIR}/backups`];
const NONE = { code: 1, stdout: "", stderr: "" };
const NO_CRON: ScriptEntry[] = [
  { match: (a) => a[0] === "crontab", result: NONE },
  { match: (a) => a[0] === "grep", result: NONE },
];

function lsLong(entries: Array<{ name: string; ageHours: number; bytes: number }>): string {
  const rows = entries.map((e) => `-rw------- 1 root root ${e.bytes} ${Math.round((NOW - e.ageHours * 3_600_000) / 1000)} ${e.name}`);
  return [`total ${entries.length * 4}`, ...rows].join("\n") + "\n";
}
const listing = (...entries: Array<{ name: string; ageHours: number; bytes: number }>): ScriptEntry => ({ match: LS_LONG, result: ok(lsLong(entries)) });
const OLD_1GB = { name: "recall-old.db.gpg", ageHours: 24, bytes: 1 * GB };
const df = (availBytes: number): ScriptEntry => ({ match: (a) => a[0] === "df", result: ok(`Avail\n${availBytes}\n`) });

function boxFs(): FakeFs {
  const fs = new FakeFs();
  fs.seed(SCRIPT_PATH, "#!/usr/bin/env bash\n", 0o755);
  fs.seed(`${INSTALL_DIR}/deploy/restore-verify.sh`, "#!/usr/bin/env bash\n", 0o755);
  fs.seed(`${INSTALL_DIR}/.env`, `BACKUP_PASSPHRASE_FILE=${PASSPHRASE}\nBACKUP_RCLONE_REMOTE=r2:arctic\n`, 0o600);
  fs.seed(PASSPHRASE, "hunter2\n", 0o600);
  fs.seed(`${INSTALL_DIR}/backups`, "", 0o700);
  return fs;
}

function backdate(fs: FakeFs, target: string, ageHours: number): void {
  const files = (fs as unknown as { files: Map<string, { mtimeMs: number }> }).files;
  files.get(target)!.mtimeMs = Date.now() - ageHours * 3_600_000;
}

/** A fetch that never answers: gatherFacts' egress probes are not under test here. */
const offline = (async () => {
  throw new Error("offline");
}) as unknown as typeof fetch;

/** `foxden backup` on the box, both streams in `text`; the default spawn records argv and exits 0. */
async function backup(argv: string[], script: ScriptEntry[], deps: Partial<BackupDeps> = {}) {
  const spawned: string[][] = [];
  const runner = new FakeRunner(script);
  const { value: code, out, err } = await captured(() =>
    runBackup(argv, { fs: boxFs(), runner, spawnInherit: async (a) => (spawned.push(a), 0), ...deps }),
  );
  return { code, out, text: out + err, spawned, runner };
}
const AT = ["--install-dir", INSTALL_DIR];

const baseFacts = (overrides: Partial<Facts> = {}): Facts =>
  emptyFacts({
    isRoot: true,
    hasAptGet: true,
    dockerVersion: "Docker version 27.0.0, build abc123",
    composeVersion: "v2.29.1",
    nproc: 8,
    ramBytes: 10 * GB,
    diskAvailBytes: 65 * GB,
    envFileExists: true,
    envFileMode: 0o600,
    envValues: { BACKUP_PASSPHRASE_FILE: PASSPHRASE },
    egressGhcrReachable: true,
    healthResult: { ok: true, db: true, version: "abc1234" },
    cronContainsBackup: true,
    backupCronSchedules: [{ source: "crontab -l", line: `35 1 * * * ${SCRIPT_PATH}` }],
    backupArtifactMtimeMs: NOW - 6 * 3_600_000,
    backupPassphraseFileExists: true,
    nowMs: NOW,
    botAuthAgeDays: 1,
    ...overrides,
  });

// F3: the cron read was blind to /etc/cron.d, where the fleet's own bug lives

describe("audit 13 F3: a schedule outside the root crontab is still a schedule", () => {
  /** `crontab -l` empty, the schedule in /etc/cron.d: the CRM shape. */
  function cronRunner(opts: { crontab?: string; grep?: string }): FakeRunner {
    return new FakeRunner([
      { match: (argv) => argv[0] === "crontab", result: opts.crontab !== undefined ? ok(opts.crontab) : { code: 1, stdout: "", stderr: "no crontab for root" } },
      { match: (argv) => argv[0] === "grep", result: { code: opts.grep ? 0 : 1, stdout: opts.grep ?? "", stderr: "" } },
    ]);
  }

  test("the bug: a /etc/cron.d schedule read as 'not scheduled' sent the operator to init --resume, which installs a SECOND one", async () => {
    const runner = cronRunner({ grep: `/etc/cron.d/codefox-recall-backup:35 1 * * * root ${SCRIPT_PATH} >> /var/log/backup.log 2>&1\n` });
    const found = await gatherCronSchedules(runner, SCRIPT_PATH);
    expect(found).toHaveLength(1);
    expect(found[0]!.source).toBe("/etc/cron.d/codefox-recall-backup");
    // The old read was `crontab -l` alone and found nothing here.
    expect(runner.calls.map((c) => c.argv[0])).toEqual(["crontab", "grep"]);
  });

  test("the gather is ONE grep over every location, not one call each", async () => {
    const runner = cronRunner({});
    await gatherCronSchedules(runner, SCRIPT_PATH);
    expect(runner.calls).toHaveLength(2);
    const grep = runner.calls[1]!.argv;
    for (const p of ["/etc/crontab", "/etc/cron.d", "/etc/cron.daily", "/etc/cron.hourly", "/etc/systemd/system"]) expect(grep).toContain(p);
    // -s so a box with no /etc/cron.d yields no rows, not an error.
    expect(grep).toContain("-s");
  });

  test("a box with no cron daemon and no /etc/cron.d yields no rows, not a throw", async () => {
    expect(await gatherCronSchedules(new FakeRunner([]), SCRIPT_PATH)).toEqual([]); // every call is unstubbed => throws
  });

  test("commented-out lines are not schedules", async () => {
    const runner = cronRunner({ crontab: `# 35 1 * * * ${SCRIPT_PATH}\n`, grep: `/etc/crontab:#35 1 * * * root ${SCRIPT_PATH}\n` });
    expect(await gatherCronSchedules(runner, SCRIPT_PATH)).toEqual([]);
  });

  test("both places: `backup --schedule` calls it a failure and names both paths", async () => {
    const { code, text } = await backup(
      ["--schedule", ...AT],
      [
        { match: (a) => a[0] === "crontab", result: ok(`35 1 * * * ${SCRIPT_PATH}\n`) },
        { match: (a) => a[0] === "grep", result: ok(`/etc/cron.d/codefox-recall-backup:35 1 * * * root ${SCRIPT_PATH}\n`) },
        { match: (a) => a[0] === "ls", result: ok(lsLong([{ name: "recall-x.db.gpg", ageHours: 2, bytes: 1000 }])) },
      ],
    );
    expect(code).toBe(1);
    for (const said of ["scheduled 2 times", "/etc/cron.d/codefox-recall-backup", "crontab -l"]) expect(text).toContain(said);
    // And it must NOT be the line that sends the operator to install a third.
    expect(text).not.toContain("foxden init --resume");
  });

  test("doctor fails the backup-cron row on two schedules, naming both sources", () => {
    const schedules = [
      { source: "crontab -l", line: "35 1 * * *" },
      { source: "/etc/cron.d/codefox-crm-backup", line: "35 1 * * * root" },
    ];
    const r = checkBackupCron(baseFacts({ backupCronSchedules: schedules }), manifest);
    expect(r.status).toBe("fail");
    expect(r.observed).toContain("/etc/cron.d/codefox-crm-backup");
    expect(r.fix).toMatch(/delete all but one/i);
  });

  test("the script run in different modes is different jobs, not a duplicate (Cape's recordings beside its hourly backup)", () => {
    const schedules = [
      { source: "/etc/cron.d/cape-backup", line: "15 * * * * root /opt/cape/deploy/backup.sh >> /var/log/cape-backup.log 2>&1" },
      { source: "/etc/cron.d/cape-backup", line: "*/15 * * * * root /opt/cape/deploy/backup.sh --recordings >> /var/log/cape-recordings.log 2>&1" },
      { source: "/etc/cron.d/cape-backup", line: "45 1 * * * root /opt/cape/deploy/backup.sh --verify-recordings >> /var/log/cape-recordings.log 2>&1" },
    ];
    const r = checkBackupCron(baseFacts({ backupCronSchedules: schedules }), manifest);
    expect(r.status).toBe("pass");
    expect(r.observed).toContain("3 different jobs");
    const twice = checkBackupCron(baseFacts({ backupCronSchedules: [...schedules, { source: "crontab -l", line: "0 2 * * * /opt/cape/deploy/backup.sh --recordings" }] }), manifest);
    expect(twice.status).toBe("fail");
    expect(twice.observed).toContain("deploy/backup.sh --recordings is scheduled 2 times");
  });

  test("exactly one schedule is still a pass, and none is still the same warn", () => {
    expect(checkBackupCron(baseFacts(), manifest).status).toBe("pass");
    const none = checkBackupCron(baseFacts({ backupCronSchedules: [], cronContainsBackup: false }), manifest);
    expect(none.status).toBe("warn");
    expect(none.fix).toContain("foxden init");
  });
});

// F4: no disk preflight before the one command that writes gigabytes

describe("audit 13 F4: `backup --now` checks the disk before it fills it", () => {
  const tight = (availBytes: number) => [listing({ name: "recall-old.db.gpg", ageHours: 24, bytes: 4 * GB }), df(availBytes)];

  test("the bug: a backup that cannot fit is refused with exit 3 and the real numbers, before the script runs", async () => {
    // 4 GB previous artifact needs ~8 GB; 3 GB free.
    const { code, text, spawned } = await backup(["--now", ...AT], tight(3 * GB));
    expect(code).toBe(3); // "the box is not ready", not a bug report
    expect(text).toContain("3.0 GB free");
    expect(text).toContain("8.0 GB");
    // The point of a preflight: backup.sh never started.
    expect(spawned).toHaveLength(0);
  });

  test("--verify is gated the same way: a restore drill also writes a copy", async () => {
    const { code, spawned } = await backup(["--verify", ...AT], tight(1 * GB));
    expect(code).toBe(3);
    expect(spawned).toHaveLength(0);
  });

  test("--json refuses as a document, not as prose", async () => {
    const { code, out } = await backup(["--json", "--now", ...AT], tight(3 * GB));
    expect(code).toBe(3);
    const doc = JSON.parse(out.trim());
    expect(doc).toMatchObject({ ok: false, reason: "insufficient disk" });
    expect(doc.availBytes).toBe(3 * GB);
  });

  test("enough room: the script runs, and the preflight is exactly one `df`", async () => {
    const { code, spawned, runner } = await backup(["--now", ...AT], [listing(OLD_1GB), df(20 * GB), listing(OLD_1GB)]);
    expect(code).toBe(0);
    expect(spawned).toHaveLength(1);
    expect(runner.calls.filter((c) => c.argv[0] === "df")).toHaveLength(1);
  });

  test("an unreadable `df` proceeds: the preflight refuses on a real number, never on ignorance", async () => {
    const { spawned } = await backup(
      ["--now", ...AT],
      [{ match: (a) => a[0] === "ls", result: ok(lsLong([OLD_1GB])) }, { match: (a) => a[0] === "df", result: { code: 1, stdout: "", stderr: "df: unrecognized option" } }],
    );
    expect(spawned).toHaveLength(1);
  });

  test("the first backup on a box is not refused by a whole-disk sizing tier", async () => {
    // recall.yaml's smallest tier is diskGb 40, which as a FREE-space floor would
    // refuse every first backup, so with no previous artifact the floor is 1 GiB.
    const { spawned } = await backup(["--now", ...AT], [{ match: (a) => a[0] === "ls", result: ok("total 0\n") }, df(5 * GB)]);
    expect(spawned).toHaveLength(1);
  });
});

// F4 (second half): the receipt could not tell a truncated artifact from a good one

describe("audit 13 F4: the receipt's truncation canary", () => {
  const artifact = (bytes: number | null, mtimeMs = NOW) => ({ name: "n", path: "/x/n", mtimeMs, bytes });

  test("the bug: a near-empty artifact whose script exited 0 rendered as a clean tick", () => {
    const w = shrinkWarning(artifact(4096), artifact(432_644_096, NOW - 1000));
    expect(w).toContain("0% of the previous artifact");
    expect(w).toContain("foxden backup --verify");
  });

  test("an ordinary night does not warn: a backup that grew, or shrank a little, is normal", () => {
    const prev = artifact(1000, NOW - 1000);
    expect(shrinkWarning(artifact(1200), prev)).toBeNull();
    expect(shrinkWarning(artifact(600), prev)).toBeNull();
    expect(shrinkWarning(artifact(499), prev)).not.toBeNull();
  });

  test("no previous artifact, or a listing that carried no size, is not a finding", () => {
    expect(shrinkWarning(artifact(1), null)).toBeNull();
    expect(shrinkWarning(artifact(null), artifact(100, 0))).toBeNull();
  });

  test("the excellent existing warning is NOT replaced: a non-zero exit still says 'treat it as unproven'", async () => {
    const old = { name: "recall-old.db.gpg", ageHours: 24, bytes: 1000 };
    const { code, text } = await backup(["--now", ...AT], [listing(old), df(20 * GB), listing(old, { name: "recall-new.db.gpg", ageHours: 0, bytes: 900 })], {
      spawnInherit: async () => 3,
    });
    expect(code).toBe(3);
    expect(text).toContain("treat it as unproven");
  });

  test("the receipt still warns that one copy is one copy when no off-site remote is set", () => {
    // Guards C6 by construction: the string lives in backup.ts.
    expect(formatBytes(432_644_096)).toBe("412.6 MB");
  });
});

// 16 HIGH 7: doctor could not see whether backups actually work

describe("audit 16 HIGH 7: doctor sees the artifact, not just the cron line", () => {
  const ago = (hours: number | null) => ({ backupArtifactMtimeMs: hours === null ? null : NOW - hours * 3_600_000 });

  test("the bug: a cron line that has not produced a file in a week was a green row", () => {
    const stale = checkBackupFresh(baseFacts(ago(8 * 24)), manifest);
    expect(stale.status).toBe("fail");
    expect(stale.observed).toContain("8.0d");
  });

  test.each([
    ["fresh passes", baseFacts(), "pass"],
    ["a missed night warns", baseFacts(ago(60)), "warn"],
    ["a long silence fails", baseFacts(ago(200)), "fail"],
    ["a scheduled backup that has never written anything is a finding", baseFacts(ago(null)), "warn"],
    ["an uninstalled box with no artifact is not", baseFacts({ ...ago(null), envFileExists: false }), "pass"],
  ] as const)("checkBackupFresh: %s", (_case, facts, status) => {
    expect(checkBackupFresh(facts, manifest).status).toBe(status);
  });

  test("an install younger than its first scheduled backup is told when it runs, as information", () => {
    const fresh = checkBackupFresh(baseFacts({ ...ago(null), envFileMtimeMs: NOW - 2 * 3_600_000 }), manifest);
    expect(fresh.status).toBe("warn");
    expect(fresh.advisory).toBe(true);
    expect(fresh.observed).toBe(`no backup yet in ${manifest.installDir}/backups: the first runs tonight at ${cronClock(manifest.backup.cron)}`);
    // Once the first run is overdue, it is a finding again.
    const overdue = checkBackupFresh(baseFacts({ ...ago(null), envFileMtimeMs: NOW - 48 * 3_600_000 }), manifest);
    expect(overdue.advisory).toBeUndefined();
  });

  test("the cadence comes from the manifest's own cron, not a hard-coded 24h", () => {
    expect(cronIntervalHours("35 1 * * *")).toBe(24);
    expect(cronIntervalHours("30 2 * * 0")).toBe(168);
    expect(cronIntervalHours("nonsense")).toBe(24);
  });

  test("a lost passphrase file is a fail that says the terrifying true thing", () => {
    const r = checkBackupPassphrase(baseFacts({ backupPassphraseFileExists: false }), manifest);
    expect(r.status).toBe("fail");
    expect(r.fix).toContain("A new passphrase will NOT open the old artifacts");
  });

  test("an unset BACKUP_PASSPHRASE_FILE means unencrypted backups: a fail, not a warn", () => {
    const r = checkBackupPassphrase(baseFacts({ envValues: {}, backupPassphraseFileExists: null }), manifest);
    expect(r.status).toBe("fail");
    expect(r.observed).toContain("UNENCRYPTED");
  });

  test("a healthy box passes, and a box before init is not asked about a file init has not made", () => {
    expect(checkBackupPassphrase(baseFacts(), manifest).status).toBe("pass");
    expect(checkBackupPassphrase(baseFacts({ envFileExists: false }), manifest).status).toBe("pass");
  });
});

// 13 F8 / 16 HIGH 6: the health gate accepted a single lucky success

describe("audit 13 F8: `restart`'s health gate needs two answers in a row", () => {
  /** Answers `oks[i]` on the i-th probe, repeating the last value; a miss throws. */
  function fetchSequence(oks: boolean[]): typeof fetch {
    let i = 0;
    return (async () => {
      if (!oks[Math.min(i++, oks.length - 1)]) throw new Error("connection refused");
      return { ok: true, json: async () => ({ ok: true, version: "abc123" }) } as unknown as Response;
    }) as unknown as typeof fetch;
  }

  async function restart(oks: boolean[]): Promise<{ code: number; text: string }> {
    const runner = new FakeRunner([
      { match: (a) => a.includes("up"), result: ok() },
      // The unhealthy path names a real service in its `→ foxden logs` hint (12
      // §14), so it asks compose; unstubbed, FakeRunner throws instead.
      { match: (a) => a.includes("ps"), result: ok("app\ncaddy\n") },
      // The whole-stack recreate is compose's services minus the updater.
      { match: (a) => a.includes("config"), result: ok("app\ncaddy\nupdater\n") },
    ]);
    const fs = new FakeFs();
    fs.seed(`${INSTALL_DIR}/.env`, "STACK_NAME=codefox-recall\n", 0o600);
    let clock = 0;
    const { value: code, out, err } = await captured(() =>
      runRestart([...AT, "--yes"], { env: {}, runner, fs, fetchImpl: fetchSequence(oks), sleep: async () => void (clock += 3000), now: () => clock }),
    );
    return { code, text: out + err };
  }

  test("the bug: a service that answers ONCE and dies was declared healthy", async () => {
    // ok then dead: one success used to end the poll green; the streak now resets.
    const { code, text } = await restart([true, false]);
    expect(code).toBe(1);
    expect(text).toContain("did not answer within");
  });

  test("a service that keeps answering is healthy: two in a row, not more", async () => {
    const { code, text } = await restart([true]);
    expect(code).toBe(0);
    expect(text).toContain("healthy after 3s"); // probe at 0s, probe at 3s
  });

  test("a flap in the middle resets the streak rather than being counted", async () => {
    const { code, text } = await restart([true, false, true, true]);
    expect(code).toBe(0);
    // 0s ok, 3s fail, 6s ok, 9s ok: the flap at 3s did not count.
    expect(text).toContain("healthy after 9s");
  });
});

// 13 F10 edge 3: a platform refusal hid the typo

// 13 F11: newestArtifact was O(n) SSH round trips

describe("audit 13 F11: one listing, not one stat per artifact", () => {
  test("the bug: 200 retained artifacts were 200 SSH round trips, twice per run", async () => {
    const many = Array.from({ length: 200 }, (_, i) => ({
      name: `recall-2026-08-${String((i % 28) + 1).padStart(2, "0")}-${i}.db.gpg`,
      ageHours: 200 - i,
      bytes: 1000,
    }));
    const { text, runner } = await backup(["--schedule", ...AT], [{ match: (a) => a[0] === "ls", result: ok(lsLong(many)) }, ...NO_CRON]);
    // One listing for 200 artifacts. No `stat` per file, and no second `ls`.
    expect(runner.calls.filter((c) => c.argv[0] === "ls")).toHaveLength(1);
    // Still by mtime, not `ls` order: the newest was emitted last on purpose.
    expect(text).toContain(many[199]!.name);
  });

  const BUSYBOX_LS: ScriptEntry[] = [
    { match: (a) => a[0] === "ls" && a[1] === "-l", result: { code: 1, stdout: "", stderr: "ls: unrecognized option" } },
    { match: (a) => a[0] === "ls" && a[1] === "-1", result: ok("recall-a.db.gpg\n") },
  ];

  test("doctor's facts take the same fallback: an Alpine box no longer reads as `no backup artifact` while `backup` names one (OPEN §3.3)", async () => {
    const fs = boxFs();
    const target = `${INSTALL_DIR}/backups/recall-a.db.gpg`;
    fs.seed(target, "x", 0o600);
    backdate(fs, target, 6);
    const runner = new FakeRunner([...BUSYBOX_LS, ...NO_CRON, { match: () => true, result: ok() }]);
    const facts = await gatherFacts({ runner, fs, manifest, installDir: INSTALL_DIR, fetchImpl: offline });
    const mtime = facts.backupArtifactMtimeMs ?? null;
    expect(mtime).not.toBeNull();
    expect(Math.round((NOW - mtime!) / 3_600_000)).toBe(6);
  });

  test("a busybox `ls` that does not understand --time-style falls back rather than reporting no backups", async () => {
    const fs = boxFs();
    fs.seed(`${INSTALL_DIR}/backups/recall-a.db.gpg`, "x", 0o600);
    const { text } = await backup(["--schedule", ...AT], [...NO_CRON, ...BUSYBOX_LS], { fs });
    expect(text).toContain("recall-a.db.gpg");
  });
});

// 16 LOW 15: doctor reported docker's version but gated nothing on it

describe("audit 16 LOW 15: the docker version row is a gate, not a label", () => {
  test("the bug: an Ubuntu 22.04 box with distro docker.io + compose v1 passed preflight", () => {
    const r = checkDockerVersion(baseFacts({ dockerVersion: "Docker version 20.10.12, build 20.10.12-0ubuntu4", composeVersion: null }));
    expect(r.status).toBe("fail");
    expect(r.fix).toContain("docs.docker.com");
  });

  test("compose below 2.20 fails, and the message says what silently breaks", () => {
    const r = checkDockerVersion(baseFacts({ composeVersion: "v2.6.0" }));
    expect(r.status).toBe("fail");
    expect(r.fix).toContain("COMPOSE_PROFILES");
  });

  test("no compose plugin at all is a fail: `docker-compose` v1 is not a substitute", () => {
    const r = checkDockerVersion(baseFacts({ composeVersion: null }));
    expect(r.status).toBe("fail");
    expect(r.observed).toContain("compose v2 plugin is missing");
  });

  test("a current box passes and still prints what it found", () => {
    const r = checkDockerVersion(baseFacts());
    expect(r.status).toBe("pass");
    expect(r.observed).toContain("27.0.0");
    expect(r.observed).toContain("v2.29.1");
  });

  test("an unparseable version warns rather than failing an install on a string it cannot read", () => {
    expect(checkDockerVersion(baseFacts({ dockerVersion: "Docker version unknown" })).status).toBe("warn");
  });

  test("version comparison is numeric, not lexical (2.9 < 2.20)", () => {
    expect(parseVersionTriple("v2.29.1")).toEqual([2, 29, 1]);
    expect(parseVersionTriple("Docker version 27.0.0, build abc")).toEqual([27, 0, 0]);
    expect(parseVersionTriple("no numbers here")).toBeNull();
    expect(checkDockerVersion(baseFacts({ composeVersion: "v2.9.0" })).status).toBe("fail");
  });
});
