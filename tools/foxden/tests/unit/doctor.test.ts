import { describe, expect, test } from "bun:test";
import {
  checkBackupCron,
  checkDns,
  checkDockerPresent,
  checkDockerVersion,
  checkEgressGhcr,
  checkEnvFile,
  checkEscrowWarning,
  checkHealth,
  checkPorts,
  checkRoot,
  checkSizing,
  checkDisk,
  checkStackName,
  dnsMatches,
  requiredEnvKeys,
  runChecks,
  type CheckResult,
} from "../../src/commands/doctor/checks.ts";
import { type Facts } from "../../src/commands/doctor/facts.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { captureStderr } from "../support/capture.ts";
import { emptyFacts, GB } from "../support/ops-facts.ts";

const manifest = loadManifest("recall");
const fennec = loadManifest("fennec");
const NOW = Date.now();

// A fully "healthy, installed, fleet-tier" box: every test overrides just the fields it cares about.
function baseFacts(overrides: Partial<Facts> = {}): Facts {
  // Every value init generates or asks for, so the fixture is "installed by foxden" whatever the manifest grows.
  const generated: Record<string, string> = {};
  const required = requiredEnvKeys(manifest);
  for (const key of [...required.hard, ...required.soft]) generated[key] = "x".repeat(64);
  // A constant is written as the manifest has it: COMPOSE_PROFILES decides which env rows and ports are this stack's.
  for (const row of manifest.env) if (row.kind === "fixed" || row.kind === "immutable") generated[row.key] = row.value;
  return emptyFacts({
    isRoot: true,
    hasAptGet: true,
    dockerVersion: "Docker version 27.0.0, build abc123",
    composeContainerNames: ["codefox-recall-app-1", "codefox-recall-caddy-1"],
    composeProjectLabel: "codefox-recall",
    nproc: 8,
    ramBytes: 10 * GB,
    diskAvailBytes: 65 * GB,
    envFileExists: true,
    envFileMode: 0o600,
    envValues: {
      ...generated,
      AUTH_SECRET: "a".repeat(64),
      BOT_SERVICE_SECRET: "b".repeat(64),
      DATABASE_PATH: "/app/data/recall.db",
      PUBLIC_BASE_URL: "http://app:3000",
      STACK_NAME: "codefox-recall",
      BACKUP_PASSPHRASE_FILE: "/run/secrets/backup-passphrase",
      BACKUP_RCLONE_REMOTE: "r2:arctic",
      BACKUP_ALERT_CMD: "curl -fsS https://alerts.example/backup",
      MONITOR_ALERT_CMD: "curl -fsS https://alerts.example/monitor",
      MONITOR_HEARTBEAT_CMD: "curl -fsS https://heartbeat.example/monitor",
    },
    domain: "arctic.example.com",
    dnsA: ["203.0.113.9"],
    interfaceAddrs: ["203.0.113.9"],
    egressGhcrReachable: true,
    healthResult: { ok: true, db: true, version: "abc1234" },
    cronContainsBackup: true,
    // The widened cron gather (audit 13 F3): exactly one schedule is the healthy shape; two is the double-run corruption, not "extra safe".
    backupCronSchedules: [{ source: "crontab -l", line: `35 1 * * * ${manifest.installDir}/${manifest.backup.script}` }],
    backupArtifactMtimeMs: NOW - 6 * 3_600_000,
    backupPassphraseFileExists: true,
    nowMs: NOW,
    botAuthAgeDays: 1,
    // recall opts out of email (email.used=false), so the email fields stay inert.
    ...overrides,
  });
}

/** A box with nothing installed yet: the state in which the sizing check
 * judges free disk against the tier's install floor. `baseFacts` is an
 * installed box, where the floor no longer applies (see checkSizing). */
const freshFacts = (overrides: Partial<Facts> = {}): Facts => baseFacts({ envFileExists: false, ...overrides });

/** The installed box with these `.env` keys removed. */
function without(...keys: string[]): Facts {
  const facts = baseFacts();
  for (const key of keys) delete facts.envValues[key];
  return facts;
}

/** [what, the check's verdict, status, observed (substring or pattern), fix]. */
type Row = [string, CheckResult, CheckResult["status"], (string | RegExp)?, (string | RegExp)?];

function expectRows(rows: Row[]): void {
  // Padded to a fixed width: bun hands a short row's missing cells the test's `done` callback.
  test.each(rows.map(([what, r, status, observed, fix]) => [what, r, status, observed ?? null, fix ?? null] as const))(
    "%s",
    (_what, r, status, observed, fix) => {
      expect(r.status).toBe(status);
      if (observed !== null) expect(r.observed).toMatch(observed);
      if (fix !== null) expect(r.fix).toMatch(fix);
    },
  );
}

const DNS = { domain: "arctic.example.com", noIpLookup: false };
const MISMATCH = { dnsA: ["203.0.113.9"], interfaceAddrs: ["10.0.0.5"] };
// The Zed Meet AWS box: 2 vCPU / 4 GB / 50 GB, Arctic installed. Once the images are pulled it can never
// show 40 GB free again, so the install floor would fail doctor on every run from then on.
const zedMeet = { nproc: 2, ramBytes: 3924236 * 1024, diskAvailBytes: 22 * GB };

describe("the checks over a synthetic box", () => {
  expectRows([
    ["checkRoot: pass as root", checkRoot(baseFacts()), "pass"],
    ["checkRoot: fail, naming sudo", checkRoot(baseFacts({ isRoot: false })), "fail", undefined, /sudo/],
    ["checkDockerPresent: pass when docker --version succeeded", checkDockerPresent(baseFacts()), "pass"],
    ["checkDockerVersion: pass, quoting it", checkDockerVersion(baseFacts()), "pass", "27.0.0"],
    ["checkDockerPresent: fail when docker is absent, naming init", checkDockerPresent(baseFacts({ dockerVersion: null })), "fail", undefined, /foxden init/],
    ["checkDockerVersion: fail when docker is absent", checkDockerVersion(baseFacts({ dockerVersion: null })), "fail"],

    // The own-Caddy exception.
    ["checkPorts: a product with no host ports says so instead of printing an empty list", checkPorts(baseFacts({ listeningPorts: [80] }), fennec), "pass", /shared ingress/],
    ["checkPorts: pass, nothing listening", checkPorts(baseFacts({ listeningPorts: [] }), manifest), "pass"],
    [
      "checkPorts: 80/443 held by this install's own Caddy is the idempotent re-run path",
      checkPorts(baseFacts({ listeningPorts: [80, 443], composeContainerNames: ["codefox-recall-caddy-1", "codefox-recall-app-1"] }), manifest),
      "pass",
      /own Caddy/,
    ],
    ["checkPorts: fail, 80/443 held by something that is not this install's Caddy", checkPorts(baseFacts({ listeningPorts: [80], composeContainerNames: [] }), manifest), "fail", undefined, /stop and disable/],
    [
      "checkPorts: an install running without the tls profile is fronted by the box's own nginx, by design",
      checkPorts(baseFacts({ listeningPorts: [80, 443], envValues: { COMPOSE_PROFILES: "updater" } }), manifest),
      "pass",
      /"tls" profile/,
    ],
    [
      "checkPorts: a box with no .env yet is judged as init would write it, tls on",
      checkPorts(baseFacts({ listeningPorts: [80], composeContainerNames: [], envFileExists: false, envValues: {} }), manifest),
      "fail",
    ],

    // Sizing bands.
    ["checkSizing: below every tier floor", checkSizing(freshFacts({ nproc: 1, ramBytes: 2 * GB, diskAvailBytes: 20 * GB }), manifest), "fail", /below the baseline tier floor/],
    // AWS t3.medium: MemTotal 3924236 kB. Hetzner CX22 reports about the same.
    // Launch test: a healthy 4 GB server never read "fits" because 3.7 GB was judged against a bare 4.
    ["checkSizing: a nominal 4 GB box reporting 3.7 GB after kernel reservations fits", checkSizing(baseFacts({ nproc: 2, ramBytes: 3924236 * 1024, diskAvailBytes: 45 * GB }), manifest), "pass", /fits the baseline tier/],
    ["checkSizing: fail, RAM more than the reservation allowance below the floor", checkSizing(baseFacts({ nproc: 2, ramBytes: 3.5 * GB, diskAvailBytes: 45 * GB }), manifest), "fail", /RAM 3.5 GB < 4 GB/],
    ["checkSizing: warn within the disk headroom of the baseline tier floor", checkSizing(freshFacts({ nproc: 2, ramBytes: 4.5 * GB, diskAvailBytes: 40.5 * GB }), manifest), "warn", /baseline tier floor/],
    ["checkSizing: pass, comfortably fits the baseline tier", checkSizing(baseFacts({ nproc: 2, ramBytes: 6 * GB, diskAvailBytes: 45 * GB }), manifest), "pass", /fits the baseline tier/],
    ["checkSizing: pass, comfortably fits the fleet tier", checkSizing(baseFacts(), manifest), "pass", /fits the fleet tier/],
    ["checkSizing: warn when nproc/free/df all failed to resolve", checkSizing(baseFacts({ nproc: null, ramBytes: null, diskAvailBytes: null }), manifest), "warn"],
    // Installed, free disk is judged against the tier headroom, not the install floor.
    ["checkSizing installed: an installed box below the headroom is still a fail", checkSizing(baseFacts({ ...zedMeet, diskAvailBytes: 0.4 * GB }), manifest), "fail", "disk 0.4 GB free < 1 GB headroom", /operating headroom[\s\S]*free space up/],
    // Little free disk is the server's finding, said once on the box-wide `disk` row, not once per product here.
    ["checkSizing installed: 1.5 GB free leaves the disk to the disk row", checkSizing(baseFacts({ ...zedMeet, diskAvailBytes: 1.5 * GB }), manifest), "pass", "the disk row says how full the disk is"],
    // Soft-launch test: at 3 GB free doctor passed while every update refused for want of 4 GB.
    ["checkDisk: under the 4 GB an update needs is a warning that says why", checkDisk(baseFacts({ ...zedMeet, ramBytes: 6 * GB, diskAvailBytes: 3 * GB })), "warn", "under the 4 GB an update needs", /updates refuse until 4 GB is free/],
    // Launch test: Admin's Home warned at 80% and showed danger at 90% while doctor said nothing.
    ["checkDisk: 82% full warns at Admin's first level", checkDisk(baseFacts({ diskTotalBytes: 100 * GB, diskAvailBytes: 18 * GB })), "warn", "the server's disk is 82% full, 18.0 GB free"],
    ["checkDisk: 91% full warns at Admin's second level", checkDisk(baseFacts({ diskTotalBytes: 100 * GB, diskAvailBytes: 9 * GB })), "warn", "91% full, 9.0 GB free: backups and updates are about to run out of room"],
    ["checkDisk: 79% full passes", checkDisk(baseFacts({ diskTotalBytes: 100 * GB, diskAvailBytes: 21 * GB })), "pass", "79% full"],
    ["checkSizing installed: the Zed Meet box (4 GB nominal, 22 GB free) passes outright", checkSizing(baseFacts(zedMeet), manifest), "pass", "installed: 22.0 GB free, headroom 1 GB"],
    ["checkSizing: the same box, not yet installed, is refused against the install floor", checkSizing(freshFacts(zedMeet), manifest), "fail", /disk 22\.0 GB < 40 GB[\s\S]*fresh install:/],
    // `free` reports what the box has, not what is unused, so RAM keeps the tier floor either way.
    ["checkSizing: RAM keeps the tier floor installed too", checkSizing(baseFacts({ nproc: 2, ramBytes: 3.5 * GB, diskAvailBytes: 30 * GB }), manifest), "fail", "RAM 3.5 GB < 4 GB"],

    // DNS.
    ["checkDns: warn, no domain given", checkDns(baseFacts({ domain: null }), { noIpLookup: false }), "warn", /no domain to check/],
    ["checkDns: warn, A record could not be resolved", checkDns(baseFacts({ dnsA: null }), DNS), "warn"],
    ["checkDns: fail, A record resolved to nothing", checkDns(baseFacts({ dnsA: [] }), DNS), "fail"],
    ["checkDns: pass, A record matches this box's own interface", checkDns(baseFacts(), DNS), "pass"],
    ["checkDns: mismatched interfaces, but the public-IP fallback matches (NAT)", checkDns(baseFacts({ ...MISMATCH, lookupPerformed: true, publicIp: "203.0.113.9" }), DNS), "pass", /NAT/],
    ["checkDns: mismatched interfaces, and the public-IP fallback also doesn't match", checkDns(baseFacts({ ...MISMATCH, lookupPerformed: true, publicIp: "198.51.100.1" }), DNS), "fail"],
    ["checkDns: mismatched interfaces, fallback skipped via --no-ip-lookup", checkDns(baseFacts(MISMATCH), { ...DNS, noIpLookup: true }), "warn", /--no-ip-lookup/],

    ["checkEgressGhcr: pass when reachable", checkEgressGhcr(baseFacts(), manifest), "pass"],
    ["checkEgressGhcr: fail when unreachable", checkEgressGhcr(baseFacts({ egressGhcrReachable: false }), manifest), "fail"],
    // A mirror install is judged on its mirror, not on ghcr.io; one on this machine is plain HTTP, as Docker reads it.
    ["checkEgressGhcr: names the mirror it probed", checkEgressGhcr(baseFacts({ egressRegistry: "mirror.example.com" }), manifest), "pass", "https://mirror.example.com/v2/"],
    ["checkEgressGhcr: a local mirror is HTTP", checkEgressGhcr(baseFacts({ egressGhcrReachable: false, egressRegistry: "localhost:5050" }), manifest), "fail", "http://localhost:5050/v2/"],

    // The env file.
    ["checkEnvFile: warn, not fail, with no .env: not installed yet, the fix is init", checkEnvFile(baseFacts({ envFileExists: false, envValues: {} }), manifest), "warn", /not installed here yet/, /foxden init/],
    // COMPOSE_PROFILES is a `fixed` row foxden writes; a hand deploy may not.
    ["checkEnvFile: a hand-deployed .env with the secrets but not foxden's pinned rows warns, naming them", checkEnvFile(without("COMPOSE_PROFILES"), manifest), "warn", "COMPOSE_PROFILES", /by hand/],
    ["checkEnvFile: fail, required key missing (deploy/preflight.sh's error list)", checkEnvFile(without("AUTH_SECRET"), manifest), "fail", "AUTH_SECRET"],
    ["checkEnvFile: warn, mode is not 0600", checkEnvFile(baseFacts({ envFileMode: 0o644 }), manifest), "warn", undefined, "chmod 600 .env"],
    ["checkEnvFile: warn, complete and 0600 but missing backup/monitor vars", checkEnvFile(without("BACKUP_PASSPHRASE_FILE", "BACKUP_RCLONE_REMOTE"), manifest), "warn", "BACKUP_PASSPHRASE_FILE"],
    ["checkEnvFile: pass, complete, 0600, every backup/monitor var set", checkEnvFile(baseFacts(), manifest), "pass"],

    // STACK_NAME, three ways.
    ["checkStackName: pass, manifest, .env and running compose all agree", checkStackName(baseFacts(), manifest), "pass"],
    ["checkStackName: pass, nothing running yet and .env doesn't have it", checkStackName({ ...without("STACK_NAME"), composeProjectLabel: null }, manifest), "pass"],
    // This used to FAIL, quoting whatever unrelated compose project was running and telling the operator to align an .env `env-file` had just said does not exist.
    ["checkStackName: pass with no .env at all: a bare box has no install to disagree with", checkStackName(baseFacts({ envFileExists: false, composeProjectLabel: "bot-service" }), manifest), "pass", "nothing installed here yet"],

    // Health.
    ["checkHealth: warn, not fail, with nothing to probe where the product is not installed", checkHealth(baseFacts({ envFileExists: false, envValues: {}, healthResult: null }), manifest), "warn", /not installed here yet/],
    ["checkHealth: a route that does not report its database is not told it is undefined", checkHealth(baseFacts({ healthResult: { ok: true, db: undefined, version: "abc" } }), manifest), "pass", /^ok, version=abc$/],
    ["checkHealth: pass, ok", checkHealth(baseFacts(), manifest), "pass"],
    ["checkHealth: fail, unreachable/timed out", checkHealth(baseFacts({ healthResult: null }), manifest), "fail"],
    ["checkHealth: fail, responded but ok=false", checkHealth(baseFacts({ healthResult: { ok: false, db: false, version: null } }), manifest), "fail"],

    ["checkBackupCron: pass when crontab has the backup script", checkBackupCron(baseFacts(), manifest), "pass"],
    ["checkBackupCron: warn when it doesn't", checkBackupCron(baseFacts({ cronContainsBackup: false, backupCronSchedules: [] }), manifest), "warn", /foxden init installs them/],

    ["checkEscrowWarning: names the manifest's own generated secrets once they exist", checkEscrowWarning(baseFacts(), manifest), "warn", "AUTH_SECRET"],
    ["checkEscrowWarning: Fennec's are its own, not Arctic's", checkEscrowWarning(baseFacts(), fennec), "warn", /^(?![\s\S]*AUTH_SECRET)[\s\S]*APP_SECRET/],
    ["checkEscrowWarning: before install there is nothing to escrow yet: informational", checkEscrowWarning(baseFacts({ envFileExists: false, envValues: {} }), manifest), "pass", /nothing generated yet/],
  ]);
});

describe("the checks' negative findings", () => {
  test("checkSizing names only the short dimension, and the product is the manifest's", () => {
    const fennecDisk = checkSizing(freshFacts({ nproc: 8, ramBytes: 16 * GB, diskAvailBytes: 6 * GB }), fennec);
    expect(fennecDisk.status).toBe("fail");
    expect(fennecDisk.observed).toMatch(/disk 6\.0 GB < 40 GB/);
    expect(fennecDisk.observed).not.toMatch(/vCPU 8/);
    expect(fennecDisk.fix).toContain("Fennec");
    expect(fennecDisk.fix).toMatch(/free space up/);

    const diskOnly = checkSizing(freshFacts({ diskAvailBytes: 11 * GB }), manifest);
    expect(diskOnly.observed).toContain("disk 11.0 GB <");
    expect(diskOnly.observed).not.toContain("vCPU 8 <");
    expect(diskOnly.observed).not.toContain("RAM 10.0 GB <");

    // The remedy names the product being checked, not whichever one it used to hardcode.
    const r = checkSizing(freshFacts({ diskAvailBytes: 1 * GB }), fennec);
    expect(r.fix).toContain(fennec.name);
    expect(r.fix).not.toContain("Arctic");
  });

  test("checkSizing on the installed Zed Meet box: disk stopped failing, and 3.7 GB of RAM meets a 4 GB tier", () => {
    const r = checkSizing(baseFacts(zedMeet), manifest);
    expect(r.status).toBe("pass");
    expect(r.observed).toContain("installed: 22.0 GB free, headroom 1 GB");
    expect(r.observed).not.toContain("< 40 GB");
    expect(checkSizing(freshFacts(zedMeet), manifest).observed).toContain("disk 22.0 GB < 40 GB");
  });

  test("the required keys come from the manifest: Fennec is never asked for Arctic's", () => {
    const r = checkEnvFile(baseFacts({ envValues: {} }), fennec);
    expect(r.status).toBe("fail");
    expect(r.observed).not.toContain("AUTH_SECRET");
    expect(r.observed).not.toContain("BOT_SERVICE_SECRET");
    expect(r.observed).toContain("APP_SECRET");
  });

  test("the backup/monitor vars are only asked of a manifest that tracks them", () => {
    // Fennec's unmanaged list has the three backup keys and no MONITOR_* ones, so a Fennec .env with the backup keys set is complete.
    const values: Record<string, string> = {};
    for (const row of fennec.env) if (row.kind !== "optional") values[row.key] = "x";
    for (const key of ["BACKUP_PASSPHRASE_FILE", "BACKUP_RCLONE_REMOTE", "BACKUP_ALERT_CMD"]) values[key] = "x";
    expect(checkEnvFile(baseFacts({ envValues: values }), fennec).status).toBe("pass");
  });

  test("a first-boot address (initialOnly) is not asked for once removed, or on a box installed before it was seeded", () => {
    // Library's SEED_OWNER_EMAIL (H15 D2) and Admin's BOOTSTRAP_ADMIN_EMAIL: read only until the first admin exists.
    for (const [id, key] of [["library", "SEED_OWNER_EMAIL"], ["management", "BOOTSTRAP_ADMIN_EMAIL"]] as const) {
      const m = loadManifest(id);
      const values: Record<string, string> = {};
      for (const row of m.env) if (row.kind !== "optional") values[row.key] = "x";
      for (const key of m.unmanaged) values[key] = "x";
      delete values[key];
      expect(requiredEnvKeys(m).soft, id).not.toContain(key);
      expect(checkEnvFile(baseFacts({ envValues: values }), m).status, `${id} without ${key}`).toBe("pass");
    }
  });

  test("the Basic-Auth pair is not required while the tls profile (Caddy, its only reader) is off", () => {
    const values = Object.fromEntries(requiredEnvKeys(manifest).hard.map((k) => [k, "x"]));
    delete values.ARCTIC_BASIC_AUTH_HASH;
    delete values.ARCTIC_BASIC_AUTH_USER;
    const off = checkEnvFile(baseFacts({ envValues: { ...values, COMPOSE_PROFILES: "updater" } }), manifest);
    expect(off.observed).not.toMatch(/missing required/);
    const on = checkEnvFile(baseFacts({ envValues: { ...values, COMPOSE_PROFILES: "tls,updater" } }), manifest);
    expect(on.status).toBe("fail");
    expect(on.observed).toMatch(/ARCTIC_BASIC_AUTH_HASH, ARCTIC_BASIC_AUTH_USER/);
  });

  test("checkStackName fails an install.sh-pinned manifest vs a directory-derived .env/running project", () => {
    const facts = baseFacts({ composeProjectLabel: "recall" });
    facts.envValues.STACK_NAME = "recall";
    const r = checkStackName(facts, manifest);
    expect(r.status).toBe("fail");
    expect(r.fix).toMatch(/docker volume ls/);
    expect(r.observed).toContain('manifest="codefox-recall"');
    expect(r.observed).toContain('.env STACK_NAME="recall"');
  });

  test("dnsMatches: true when an A record equals an interface address, false when none match", () => {
    expect(dnsMatches(["203.0.113.9"], ["10.0.0.5", "203.0.113.9"])).toBe(true);
    expect(dnsMatches(["198.51.100.1"], ["10.0.0.5"])).toBe(false);
  });
});

describe("runChecks", () => {

  test("a fully healthy box (no hostFacts) has zero fails and warns for host-facts and escrow only", () => {
    const results = runChecks(baseFacts(), manifest, { domain: "arctic.example.com", noIpLookup: false });
    expect(results.filter((r) => r.status === "fail")).toHaveLength(0);
    expect(results.filter((r) => r.status === "warn").map((r) => r.id)).toEqual(["host-facts", "escrow-warning"]);
  });
});

describe("doctor run() — product resolution", () => {
  test("an unknown --product exits 2 before gathering any facts", async () => {
    const { run } = await import("../../src/commands/doctor.ts");
    const { FakeFs, FakeRunner } = await import("../support/fake-runner.ts");
    const runner = new FakeRunner([]);

    const c = captureStderr();
    let code: number;
    try {
      code = await run(["--product", "nosuch"], { runner, fs: new FakeFs() });
    } finally {
      c.restore();
    }

    expect(code).toBe(2);
    expect(runner.calls).toHaveLength(0);
    expect(c.chunks.join("")).toContain("nosuch");
  });
});
