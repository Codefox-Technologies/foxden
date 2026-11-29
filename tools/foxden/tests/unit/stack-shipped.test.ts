/** Doctor's `stack-files` row: a box keeps the stack files the release that
 * installed it staged, and nothing re-stages them. The row warns only for a
 * copy an earlier release carried; a copy no release carried is left alone. */
import { describe, expect, test } from "bun:test";
import { checkStackFiles } from "../../src/commands/doctor/checks.ts";
import { readStackFiles, type Facts } from "../../src/commands/doctor/facts.ts";
import { MANIFEST_IDS, loadManifest } from "../../src/manifest/load.ts";
import { manifestAt } from "../../src/commands/resolve-product.ts";
import { stackFile, stackFilePaths } from "../../src/stack/files.ts";
import { SHIPPED } from "../../src/stack/shipped.data.ts";
import { classifyCopy, sha256Hex } from "../../src/stack/shipped.ts";
import { FakeFs, FakeRunner } from "../support/fake-runner.ts";

const recall = loadManifest("recall");
const GUARD = "scripts/disk-guard.sh";
const OLD = "a".repeat(64);
const TABLE = { recall: { [GUARD]: [{ sha256: OLD, release: "foxden-v0.1.0-rc.19" }] } };
// The pre-#896 guard, which prunes images daemon-wide: every release through rc.22 shipped it.
const PRE_896_GUARD = "136ae43f779ca45e06acec878b7b9ba76526457bad83ac13fdc6bcc7c15de872";

function facts(stackFiles: Facts["stackFiles"]): Facts {
  return {
    isRoot: true, hasAptGet: true, dockerVersion: null, listeningPorts: [],
    composeContainerNames: [], composeProjectLabel: null, nproc: null,
    ramBytes: null, diskAvailBytes: null, envFileExists: true, envFileMode: 0o600,
    envValues: {}, domain: null, dnsA: null, interfaceAddrs: [], publicIp: null,
    lookupPerformed: false, egressGhcrReachable: false, healthResult: null,
    cronContainsBackup: false, hostFacts: null,
    botAuthAgeDays: null, botAuthFileMissing: false, enrichmentProbe: null,
    emailSendingDomain: null, emailSpfTxt: null, emailDkimTxt: {},
    emailDmarcTxt: null, emailResendWebhooks: null,
    stackFiles,
  };
}

const current = (rel: string) => ({ path: rel, sha256: sha256Hex(stackFile("recall", rel)) });

describe("classifyCopy", () => {
  test("the copy this binary embeds is current", () => {
    expect(classifyCopy("recall", GUARD, sha256Hex(stackFile("recall", GUARD)), TABLE)).toEqual({ state: "current" });
  });

  test("a copy an earlier release carried is older, and names that release", () => {
    expect(classifyCopy("recall", GUARD, OLD, TABLE)).toEqual({ state: "older", release: "foxden-v0.1.0-rc.19" });
  });

  test("a copy no release carried is unknown — never a guess that it is stale", () => {
    expect(classifyCopy("recall", GUARD, "b".repeat(64), TABLE)).toEqual({ state: "unknown" });
  });
});

describe("the committed fingerprints", () => {
  test("name only products and paths this binary still embeds", () => {
    for (const [id, files] of Object.entries(SHIPPED)) {
      expect(MANIFEST_IDS).toContain(id);
      for (const rel of Object.keys(files)) expect(stackFilePaths(id)).toContain(rel);
    }
  });

  test("Arctic's pre-#896 disk guard — found in root's crontab on a client box — is older, as rc.22 last shipped it", () => {
    expect(classifyCopy("recall", GUARD, PRE_896_GUARD)).toEqual({ state: "older", release: "foxden-v0.1.0-rc.22" });
  });
});

describe("checkStackFiles", () => {
  test("a box with no staged files gets no row", () => {
    expect(checkStackFiles(facts([]), recall)).toBeNull();
    expect(checkStackFiles(facts(undefined), recall)).toBeNull();
  });

  test("every copy current passes", () => {
    const r = checkStackFiles(facts([current("docker-compose.yml"), current(GUARD)]), recall);
    expect(r?.status).toBe("pass");
    expect(r?.observed).toMatch(/2 of 2 staged files match this binary's copies/);
  });

  test("an older copy warns, names the release, and says how to re-stage it", () => {
    const r = checkStackFiles(facts([current("docker-compose.yml"), { path: GUARD, sha256: PRE_896_GUARD }]), recall);
    expect(r?.status).toBe("warn");
    expect(r?.observed).toContain("scripts/disk-guard.sh (as releases up to foxden-v0.1.0-rc.22 staged it)");
    expect(r?.fix).toMatch(/foxden init --products recall/);
    expect(r?.fix).not.toMatch(/--install-dir/);
    expect(r?.fix).toMatch(/self-update/);
  });

  test("a copy no release carried passes and is named as left alone", () => {
    const r = checkStackFiles(facts([current("docker-compose.yml"), { path: "infra/caddy/Caddyfile", sha256: "c".repeat(64) }]), recall);
    expect(r?.status).toBe("pass");
    expect(r?.observed).toMatch(/infra\/caddy\/Caddyfile matches no copy foxden shipped/);
  });

  test("an install outside the manifest's directory carries --install-dir into the fix", () => {
    const r = checkStackFiles(facts([{ path: GUARD, sha256: PRE_896_GUARD }]), manifestAt(recall, "/opt/zed-arctic"));
    expect(r?.fix).toMatch(/--install-dir \/opt\/zed-arctic/);
  });
});

describe("readStackFiles", () => {
  const cron = (lines: string) =>
    new FakeRunner([
      { match: (argv) => argv[0] === "crontab", result: { code: 0, stdout: lines, stderr: "" } },
      { match: (argv) => argv[0] === "grep", result: { code: 1, stdout: "", stderr: "" } },
    ]);

  test("reads what the box runs: a present file is hashed, an absent one is skipped", async () => {
    const fs = new FakeFs();
    fs.seed("/opt/recall/docker-compose.yml", "services: {}\n");
    const files = await readStackFiles(cron(""), fs, recall, "/opt/recall", 1000);
    expect(files).toEqual([{ path: "docker-compose.yml", sha256: sha256Hex("services: {}\n") }]);
  });

  test("a disk guard no cron runs is not a finding — the fleet box keeps one whose line was removed by hand", async () => {
    const fs = new FakeFs();
    fs.seed("/opt/recall/scripts/disk-guard.sh", "#!/bin/sh\n");
    expect(await readStackFiles(cron(""), fs, recall, "/opt/recall", 1000)).toEqual([]);
    const scheduled = await readStackFiles(cron("10 8 * * 1-5 /opt/recall/scripts/disk-guard.sh\n"), fs, recall, "/opt/recall", 1000);
    expect(scheduled?.map((f) => f.path)).toEqual([GUARD]);
  });

  test("the env example is reference text and never compared", async () => {
    const fs = new FakeFs();
    fs.seed("/opt/recall/.env.prod.example", "X=\n");
    expect(await readStackFiles(cron(""), fs, recall, "/opt/recall", 1000)).toEqual([]);
  });
});
