/** `foxden db` and what it stands on (`src/stack/postgres.ts`): each product's own Postgres, read without a password
 * and without starting anything, the three doctor rows, init's staged-major guard, and the upgrade script run
 * through the runner. No VPS, Docker or network. */
import "../support/pin-terminal.ts";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "bun:test";
import { run, shortImage, type DbDeps } from "../../src/commands/db.ts";
import {
  checkDbAppSuperuser,
  checkDbDrillImage,
  checkDbMajor,
  checkDbMajorStaged,
  pgUpgradeFix,
  runChecks,
} from "../../src/commands/doctor/checks.ts";
import type { Facts } from "../../src/commands/doctor/facts.ts";
import { loadManifest, MANIFEST_IDS } from "../../src/manifest/load.ts";
import { hasStackFile, pgMajorUpgradeScript, stackFile, stackFilePaths } from "../../src/stack/files.ts";
import {
  composeServiceImage,
  drillImageOf,
  embeddedUpgradeScript,
  imageMajor,
  PG_UPGRADE_PRODUCTS,
  readDbFacts,
  stagedDbImage,
  upgradeCommands,
  type DbFacts,
} from "../../src/stack/postgres.ts";
import { scriptedAsk } from "../../src/term/ask.ts";
import { resolveCapabilities } from "../../src/term/capabilities.ts";
import { dbEntries, PG16, PG17, pampasFs } from "../support/db-box.ts";
import { FakeFs, FakeRunner, type ScriptEntry } from "../support/fake-runner.ts";
import { captured, ok } from "../support/ops-box.ts";
import { emptyFacts } from "../support/ops-facts.ts";

const pampas = loadManifest("pampas");
const fennec = loadManifest("fennec");
const repoFile = (rel: string) => readFileSync(fileURLToPath(new URL(`../../../../${rel}`, import.meta.url)), "utf8");

const facts = (db: Partial<DbFacts> | null): Facts =>
  ({
    db:
      db === null
        ? null
        : {
            composeFile: "docker-compose.deploy.yml",
            composeImage: PG17,
            composeMajor: 17,
            staged: { image: PG17, major: 17 },
            container: true,
            running: true,
            volume: "pampas_pampas-pg",
            dataMajor: 17,
            serverVersion: "17.6",
            serverMajor: 17,
            owner: "pampas",
            appLogin: "pampas",
            appSuperuser: true,
            appNote: null,
            drill: { state: "follows-compose" },
            upgradeScript: true,
            ...db,
          },
  }) as unknown as Facts;

describe("reading a compose file's database image", () => {
  test("the db service's image line, as the upgrade script's awk reads it", () => {
    const text = [
      "x-env: &env",
      "  image: not-this",
      "services:",
      "  app:",
      "    image: ghcr.io/x/app:latest",
      "  db:",
      "    # pinned",
      '    image: "postgres:16-alpine"   # comment',
      "    restart: always",
      "volumes:",
      "  db:",
      "    image: nor-this",
    ].join("\n");
    expect(composeServiceImage(text, "db")).toBe("postgres:16-alpine");
    expect(composeServiceImage(text, "app")).toBe("ghcr.io/x/app:latest");
    expect(composeServiceImage(text, "worker")).toBeNull();
    expect(composeServiceImage("services:\n  db:\n    image:\n", "db")).toBeNull();
  });

  test("a major from a tag or a known digest, never a guess", () => {
    expect(imageMajor("postgres:17-alpine")).toBe(17);
    expect(imageMajor("docker.io/library/postgres:16")).toBe(16);
    expect(imageMajor("postgres:16.4-bookworm")).toBe(16);
    expect(imageMajor(PG16)).toBe(16);
    expect(imageMajor(PG17)).toBe(17);
    expect(imageMajor("postgres@sha256:0000")).toBeNull();
    expect(imageMajor("postgres:latest")).toBeNull();
    expect(imageMajor("mysql:8")).toBeNull();
  });

  // The guard decides before anything is pulled, so a re-pin to a digest foxden does not know must fail here.
  test.each(MANIFEST_IDS.filter((id) => stackFilePaths(id).length > 0).map((id) => [id] as const))(
    "%s: the compose file this binary stages names a db image whose major foxden knows",
    (id) => {
      const staged = stagedDbImage(loadManifest(id));
      expect(staged).not.toBeNull();
      expect(staged!.major).toBe(17);
    },
  );

  test("every compose file in the products the script covers pins the digest the script upgrades to", () => {
    const target = /^TARGET_IMAGE='([^']+)'/m.exec(pgMajorUpgradeScript())![1];
    expect(target).toBe(PG17);
    for (const file of ["products/cape/docker-compose.deploy.yml", "products/corsac/compose.prod.yaml", "products/pampas/docker-compose.deploy.yml"]) {
      expect(composeServiceImage(repoFile(file), "db")).toBe(target!);
    }
  });
});

describe("the upgrade script reaches the box", () => {
  test("the products foxden offers it for are exactly the script's own", () => {
    const script = pgMajorUpgradeScript();
    const cases = [...script.matchAll(/^  (\w+)\)\s+d_compose=/gm)].map((m) => m[1]);
    expect(cases.sort()).toEqual([...PG_UPGRADE_PRODUCTS].sort());
  });

  test("Pampas and Corsac embed it (init stages it); Cape gets the same text from `db upgrade`; nobody else", () => {
    expect(hasStackFile("pampas", "deploy/pg-major-upgrade.sh")).toBe(true);
    expect(hasStackFile("corsac", "deploy/pg-major-upgrade.sh")).toBe(true);
    expect(stackFile("pampas", "deploy/pg-major-upgrade.sh")).toBe(pgMajorUpgradeScript());
    expect(embeddedUpgradeScript("cape")).toBe(pgMajorUpgradeScript());
    expect(embeddedUpgradeScript("fennec")).toBeNull();
    // The product symlinks resolve to the one script.
    expect(repoFile("products/corsac/deploy/pg-major-upgrade.sh")).toBe(pgMajorUpgradeScript());
  });

  test("upgrade commands only for a product the script covers", () => {
    expect(upgradeCommands("pampas", "pampas")).toEqual({
      dryRun: "foxden db upgrade --product pampas",
      apply: "foxden db upgrade --product pampas --apply",
    });
    expect(upgradeCommands("fennec", "fennec")).toBeNull();
  });
});

describe("the restore drill's image, from the script's text", () => {
  test("follows the compose file, falls back to a fixed tag, absent, or unknown", () => {
    expect(drillImageOf(stackFile("pampas", "deploy/restore-verify.sh"))).toEqual({ state: "follows-compose" });
    expect(drillImageOf('PG_IMAGE=${PG_IMAGE:-postgres:16-alpine}\n')).toEqual({ state: "hard-coded", major: 16 });
    expect(drillImageOf(null)).toEqual({ state: "absent" });
    expect(drillImageOf("#!/bin/sh\n")).toEqual({ state: "unknown" });
  });
});

describe("readDbFacts", () => {
  test("a running Pampas: majors, server version, the app's login and that it is a superuser, no password read", async () => {
    const runner = new FakeRunner(dbEntries({ data: 16, superuser: "true" }));
    const db = await readDbFacts(runner, pampasFs({ image: PG16, upgradeScript: true }), pampas, "/opt/pampas", 1000);
    expect(db).toMatchObject({
      composeFile: "docker-compose.deploy.yml",
      composeImage: PG16,
      composeMajor: 16,
      staged: { image: PG17, major: 17 },
      container: true,
      running: true,
      volume: "pampas_pampas-pg",
      dataMajor: 16,
      serverVersion: "16.6",
      serverMajor: 16,
      owner: "pampas",
      appLogin: "pampas",
      appSuperuser: true,
      drill: { state: "follows-compose" },
      upgradeScript: true,
    });
    // The login is cut out inside the app container; the psql session is read-only and takes it as a variable.
    const login = runner.expectCall((a) => a[2] === "appid");
    expect(login.argv.join(" ")).toContain("DATABASE_URL");
    const psql = runner.expectCall((a) => a.includes("psql"));
    expect(psql.argv).toContain("PGOPTIONS=-c default_transaction_read_only=on");
    expect(psql.argv).toContain("app=pampas");
    expect(psql.stdin).toContain(":'app'");
    for (const call of runner.calls) expect(call.timeoutMs).toBe(1000);
  });

  test("a stopped db: PG_VERSION through a read-only, offline, never-pulling one-off; nothing asked of the app", async () => {
    const runner = new FakeRunner(dbEntries({ running: false, data: 16 }));
    const db = await readDbFacts(runner, pampasFs(), pampas, "/opt/pampas", 1000);
    expect(db).toMatchObject({ running: false, dataMajor: 16, appLogin: null, appNote: "the database is stopped" });
    const oneOff = runner.expectCall((a) => a[1] === "run");
    expect(oneOff.argv).toEqual(expect.arrayContaining(["--rm", "--pull", "never", "--network", "none", "pampas_pampas-pg:/d:ro"]));
    expect(runner.calls.some((c) => c.argv.includes("psql"))).toBe(false);
  });

  test("no container yet, no app, a login that is not an identifier, a role that does not exist", async () => {
    expect(await readDbFacts(new FakeRunner(dbEntries({ noContainer: true })), pampasFs(), pampas, "/opt/pampas", 1000)).toMatchObject({
      container: false,
      dataMajor: null,
    });
    const noApp = await readDbFacts(new FakeRunner(dbEntries({ appRunning: false })), pampasFs(), pampas, "/opt/pampas", 1000);
    expect(noApp).toMatchObject({ appLogin: null, appNote: "the app is not running, so its login was not read", serverMajor: 17 });
    const hostile = await readDbFacts(new FakeRunner(dbEntries({ login: "x'; DROP" })), pampasFs(), pampas, "/opt/pampas", 1000);
    expect(hostile).toMatchObject({ appLogin: null, appNote: "the app's DATABASE_URL could not be read" });
    const gone = await readDbFacts(new FakeRunner(dbEntries({ login: "pampas_app", superuser: "missing" })), pampasFs(), pampas, "/opt/pampas", 1000);
    expect(gone).toMatchObject({ appLogin: "pampas_app", appSuperuser: null, appNote: "no role pampas_app on the server" });
  });

  test("an unknown digest asks the box's image; not installed, or no db service, is null", async () => {
    const odd = "postgres@sha256:abc";
    const runner = new FakeRunner([
      { match: (a) => a[1] === "image", result: ok("PATH=/usr/bin\nPG_MAJOR=18\n") },
      ...dbEntries({ data: 18 }),
    ]);
    expect(await readDbFacts(runner, pampasFs({ image: odd }), pampas, "/opt/pampas", 1000)).toMatchObject({ composeMajor: 18, dataMajor: 18 });
    expect(await readDbFacts(new FakeRunner(), new FakeFs(), pampas, "/opt/pampas", 1000)).toBeNull();
    const noDb = new FakeFs();
    noDb.seed("/opt/pampas/docker-compose.deploy.yml", "services:\n  app:\n    image: x\n");
    expect(await readDbFacts(new FakeRunner(), noDb, pampas, "/opt/pampas", 1000)).toBeNull();
  });
});

describe("doctor's database rows", () => {
  test("db-major: matching passes, a mismatch fails with the upgrade commands, unknowns warn, no data yet passes", () => {
    expect(checkDbMajor(facts(null), pampas)).toBeNull();
    expect(checkDbMajor(facts({}), pampas)!.status).toBe("pass");
    const bad = checkDbMajor(facts({ dataMajor: 16 }), pampas)!;
    expect(bad.status).toBe("fail");
    expect(bad.observed).toContain("data is Postgres 16");
    expect(bad.fix).toContain("`foxden db upgrade --product pampas --apply`");
    expect(checkDbMajor(facts({ dataMajor: null, container: false }), pampas)!.status).toBe("pass");
    expect(checkDbMajor(facts({ dataMajor: null }), pampas)!.status).toBe("warn");
    expect(checkDbMajor(facts({ composeMajor: null }), pampas)!.status).toBe("warn");
  });

  test("the fix is honest about a product no script covers, and about data newer than the image", () => {
    expect(pgUpgradeFix(fennec, 16, 17)).toContain("no upgrade script in this release covers Fennec");
    expect(pgUpgradeFix(pampas, 17, 16)).toContain("runs Postgres 17");
    const elsewhere = { ...pampas, installDir: "/srv/pampas" };
    expect(pgUpgradeFix(elsewhere, 16, 17)).toContain("--apply --install-dir /srv/pampas");
  });

  test("db-major-staged: init's guard against the compose file it would stage", () => {
    expect(checkDbMajorStaged(facts({ dataMajor: null }), pampas)).toBeNull();
    expect(checkDbMajorStaged(facts({ staged: null }), pampas)).toBeNull();
    expect(checkDbMajorStaged(facts({}), pampas)!.status).toBe("pass");
    const refused = checkDbMajorStaged(facts({ dataMajor: 16, composeMajor: 16, composeImage: PG16 }), pampas)!;
    expect(refused.status).toBe("fail");
    expect(refused.fix).toContain("`foxden db upgrade --product pampas --apply`");
    expect(refused.fix).toContain("then run `foxden init` again");
  });

  test("db-app-superuser warns and names the product; a runtime role passes; unknown is no row", () => {
    const row = checkDbAppSuperuser(facts({}), pampas)!;
    expect(row.status).toBe("warn");
    expect(row.observed).toBe("Pampas's app connects as pampas, the database owner, a superuser: Pampas is not on a runtime role yet");
    expect(checkDbAppSuperuser(facts({ appLogin: "cape_app", appSuperuser: false }), pampas)!.status).toBe("pass");
    expect(checkDbAppSuperuser(facts({ appSuperuser: null }), pampas)).toBeNull();
  });

  test("db-drill-image: follows passes, a fixed older major fails, a fixed same major warns, absent is no row", () => {
    expect(checkDbDrillImage(facts({}), pampas)!.status).toBe("pass");
    expect(checkDbDrillImage(facts({ drill: { state: "hard-coded", major: 16 } }), pampas)!.status).toBe("fail");
    expect(checkDbDrillImage(facts({ drill: { state: "hard-coded", major: 17 } }), pampas)!.status).toBe("warn");
    expect(checkDbDrillImage(facts({ drill: { state: "unknown" } }), pampas)!.status).toBe("warn");
    expect(checkDbDrillImage(facts({ drill: { state: "absent" } }), pampas)).toBeNull();
  });

  test("runChecks carries the three rows, never init's guard", () => {
    const ids = runChecks(emptyFacts({ db: facts({ dataMajor: 16 }).db! }), pampas, { noIpLookup: true }).map((r) => r.id);
    expect(ids).toEqual(expect.arrayContaining(["db-major", "db-app-superuser", "db-drill-image"]));
    expect(ids).not.toContain("db-major-staged");
  });
});

const TTY = resolveCapabilities({ argv: [], env: { NO_COLOR: "1" }, isTTY: true });
const PIPE = resolveCapabilities({ argv: [], env: {}, isTTY: false });

async function db(argv: string[], deps: Partial<DbDeps> & { script?: ScriptEntry[] } = {}) {
  const { script = [], ...rest } = deps;
  const runner = deps.runner ?? new FakeRunner(script);
  const err: string[] = [];
  const { value: code, out, err: stderr } = await captured(() =>
    run(argv, { env: {}, caps: PIPE, runner, fs: pampasFs(), writeErr: (s) => void err.push(s), now: () => 0, ...rest }),
  );
  const docs = argv.includes("--json") ? out.split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { code, out, err: stderr + err.join(""), doc: docs[0], runner: runner as FakeRunner };
}

describe("foxden db status", () => {
  test("one block per installed product, each row with what it was read from and doctor's verdict", async () => {
    const { code, out } = await db(["status"], { script: dbEntries({ data: 17 }) });
    expect(code).toBe(0);
    expect(out).toContain("Pampas  /opt/pampas");
    expect(out).toContain("server    Postgres 17.6, running");
    expect(out).toContain("data      Postgres 17  volume pampas_pampas-pg");
    expect(out).toContain(`compose   Postgres 17  ${shortImage(PG17)}  docker-compose.deploy.yml`);
    expect(out).toContain("app login pampas, a superuser (the database owner): no runtime role yet");
    expect(out).toContain("drill     follows the compose image");
    expect(out).toContain("→ nothing to run on the box");
  });

  test("a mismatch exits 1 and prints the upgrade command; --json carries the facts and the rows", async () => {
    const fs = pampasFs({ image: PG17 });
    const human = await db([], { script: dbEntries({ data: 16 }), fs });
    expect(human.code).toBe(1);
    expect(human.out).toContain("foxden db upgrade --product pampas --apply");
    const { code, doc } = await db(["status", "--json"], { script: dbEntries({ data: 16 }), fs: pampasFs({ image: PG17 }) });
    expect(code).toBe(1);
    expect(doc.ok).toBe(false);
    expect(doc.products[0]).toMatchObject({ id: "pampas", installed: true, db: { dataMajor: 16, composeMajor: 17 } });
    expect(doc.products[0].checks.map((c: { id: string }) => c.id)).toEqual(["db-major", "db-app-superuser", "db-drill-image"]);
  });

  test("a staged major ahead of the box is said; a named product that is not installed says so", async () => {
    const { out } = await db(["status"], { script: dbEntries({ data: 16 }), fs: pampasFs({ image: PG16 }) });
    expect(out).toContain("this foxden stages Postgres 17");
    const other = await db(["status", "--product", "corsac"], { script: [] });
    expect(other.code).toBe(0);
    expect(other.out).toContain("not installed on this box");
  });

  test("nothing installed, an unknown verb, --apply on status: refusals", async () => {
    expect((await db(["status"], { fs: new FakeFs() })).code).toBe(3);
    const verb = await db(["frob"]);
    expect(verb.code).toBe(2);
    expect(verb.err).toContain('unknown verb "frob"');
    expect((await db(["status", "--apply"])).err).toContain("belongs to `foxden db upgrade`");
  });
});

const SCRIPT_ARGV = ["bash", "/opt/pampas/deploy/pg-major-upgrade.sh", "--product", "pampas", "--dir", "/opt/pampas"];
const isScript = (a: string[]) => a[0] === "bash" && a[1] === SCRIPT_ARGV[1];

describe("foxden db upgrade", () => {
  test("a dry run by default: the script, no --apply, its lines streamed through the filter, then the next step", async () => {
    const script: ScriptEntry[] = [
      { match: isScript, result: ok(), chunks: ["  now   Postgres 16\n  after Postgres \x1b]0;pwn\x07", "17\nno newline at the end"] },
    ];
    const { code, err, runner } = await db(["upgrade", "--product", "pampas"], { script, fs: pampasFs({ upgradeScript: true }) });
    expect(code).toBe(0);
    expect(runner.calls[0]!.argv).toEqual(SCRIPT_ARGV);
    expect(runner.calls[0]!.timeoutMs).toBe(15 * 60_000);
    expect(err).toContain("│   now   Postgres 16\n");
    expect(err).toContain("│   after Postgres 17\n");
    expect(err).toContain("│ no newline at the end\n");
    expect(err).not.toContain("\x1b]0;");
    expect(err).toContain("Pampas: dry run passed: nothing was changed");
    expect(err).toContain("→ foxden db upgrade --product pampas --apply");
  });

  test("a box without the script gets this foxden's copy, 0700, and is told", async () => {
    const fs = pampasFs();
    const { code, err } = await db(["upgrade", "--product", "pampas"], { script: [{ match: isScript, result: ok() }], fs });
    expect(code).toBe(0);
    expect(await fs.readFile("/opt/pampas/deploy/pg-major-upgrade.sh")).toBe(pgMajorUpgradeScript());
    expect(fs.modeOf("/opt/pampas/deploy/pg-major-upgrade.sh")).toBe(0o700);
    expect(err).toContain("staged /opt/pampas/deploy/pg-major-upgrade.sh from this foxden");
  });

  test("--apply asks first, and runs the script with --apply --yes only on yes", async () => {
    const yes = await db(["upgrade", "--product", "pampas", "--apply"], {
      script: [{ match: isScript, result: ok() }],
      fs: pampasFs({ upgradeScript: true }),
      caps: TTY,
      interactive: true,
      ask: scriptedAsk([true]),
    });
    expect(yes.code).toBe(0);
    expect(yes.runner.calls[0]!.argv).toEqual([...SCRIPT_ARGV, "--apply", "--yes"]);
    expect(yes.runner.calls[0]!.timeoutMs).toBe(3 * 60 * 60_000);
    expect(yes.err).toContain("Pampas: upgraded");
    expect(yes.err).toContain("→ foxden db status --product pampas");

    const no = await db(["upgrade", "--product", "pampas", "--apply"], {
      fs: pampasFs({ upgradeScript: true }),
      caps: TTY,
      interactive: true,
      ask: scriptedAsk([false]),
    });
    expect(no.code).toBe(0);
    expect(no.runner.calls).toHaveLength(0);
  });

  test("no terminal is not consent; --yes is, and --rollback passes its own flag", async () => {
    const piped = await db(["upgrade", "--product", "pampas", "--rollback", "--json"], { fs: pampasFs({ upgradeScript: true }) });
    expect(piped.code).toBe(2);
    expect(piped.doc).toMatchObject({ ok: false, needsConfirmation: true, mode: "rollback" });
    expect(piped.runner.calls).toHaveLength(0);
    const { code, doc, runner } = await db(["upgrade", "--product", "pampas", "--rollback", "--yes", "--json"], {
      script: [{ match: isScript, result: ok(), chunks: ["rolled back\n"] }],
      fs: pampasFs({ upgradeScript: true }),
    });
    expect(code).toBe(0);
    expect(runner.calls[0]!.argv).toEqual([...SCRIPT_ARGV, "--rollback", "--yes"]);
    expect(doc).toMatchObject({ ok: true, mode: "rollback", product: "pampas", code: 0, staged: false, output: ["rolled back"] });
  });

  test("the script's exit codes: 2 refused with nothing changed, anything else a stop that names the state", async () => {
    const refused = await db(["upgrade", "--product", "pampas"], {
      script: [{ match: isScript, result: { code: 2, stdout: "", stderr: "" } }],
      fs: pampasFs({ upgradeScript: true }),
    });
    expect(refused.code).toBe(2);
    expect(refused.err).toContain("refused: nothing was changed");
    const stopped = await db(["upgrade", "--product", "pampas", "--apply", "--yes"], {
      script: [{ match: isScript, result: { code: 1, stdout: "", stderr: "" } }],
      fs: pampasFs({ upgradeScript: true }),
    });
    expect(stopped.code).toBe(1);
    expect(stopped.err).toContain("stopped (exit 1)");
  });

  test("refusals: no product named, both modes, a product the script does not cover, not installed, no copy to stage", async () => {
    const unnamed = await db(["upgrade"]);
    expect(unnamed.code).toBe(2);
    expect(unnamed.err).toContain("--product <pampas|corsac|cape>");
    expect((await db(["upgrade", "--product", "pampas", "--apply", "--rollback"])).err).toContain("opposites");
    const fennecRun = await db(["upgrade", "--product", "fennec"]);
    expect(fennecRun.code).toBe(2);
    expect(fennecRun.err).toContain("Fennec's database is not one deploy/pg-major-upgrade.sh moves");
    expect((await db(["upgrade", "--product", "corsac"])).code).toBe(3);
    // FOXDEN_PRODUCT names it as well as the flag does.
    const viaEnv = await db(["upgrade"], { env: { FOXDEN_PRODUCT: "pampas" }, script: [{ match: isScript, result: ok() }], fs: pampasFs({ upgradeScript: true }) });
    expect(viaEnv.code).toBe(0);
  });

});
