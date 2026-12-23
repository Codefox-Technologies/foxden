import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { run, waitForRestoredHealth, type RestoreDeps } from "../../src/commands/restore.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import type { DoctorDeps } from "../../src/commands/doctor.ts";
import { resolveCapabilities } from "../../src/term/capabilities.ts";
import { FakeFs, FakeRunner, type ScriptEntry } from "../support/fake-runner.ts";
import { scriptedAsk } from "../../src/term/ask.ts";
import { captured, CURSOR_BYTES, INSTALL_DIR, ok, SGR } from "../support/ops-box.ts";

// recall.yaml: installDir /opt/recall, restore.script deploy/restore.sh; its
// Encryption roots and service credentials must survive a database restore.
const VERIFY = `${INSTALL_DIR}/deploy/restore-verify.sh`;
const RESTORE = `${INSTALL_DIR}/deploy/restore.sh`;
const PASSPHRASE = "/etc/foxden/arctic-backup.pass";
const ARCHIVE = "/var/backups/recall-20260901.db.gpg";
const REKEYED: string[] = [];

const ENV_OK = [
  `BACKUP_PASSPHRASE_FILE=${PASSPHRASE}`,
  "BACKUP_RCLONE_REMOTE=r2:arctic-backups",
  "AUTH_SECRET=old-auth-secret-that-must-be-preserved",
  "BOT_SERVICE_SECRET=old-bot",
  "ARCTIC_UPDATER_SECRET=old-updater",
  "ARCTIC_BASIC_AUTH_HASH=old-hash",
  "CRON_SECRET=old-cron",
  "",
].join("\n");

interface BoxOptions {
  env?: string;
  restoreScript?: boolean;
  passphrase?: boolean;
}

function makeFs(opts: BoxOptions = {}): FakeFs {
  const fs = new FakeFs();
  if (opts.restoreScript !== false) fs.seed(RESTORE, "#!/usr/bin/env bash\n", 0o755);
  fs.seed(VERIFY, "#!/usr/bin/env bash\n", 0o755);
  fs.seed(`${INSTALL_DIR}/.env`, opts.env ?? ENV_OK, 0o600);
  if (opts.passphrase !== false) fs.seed(PASSPHRASE, "hunter2\n", 0o600);
  fs.seed(ARCHIVE, "encrypted-blob", 0o600);
  return fs;
}

function opensslRunner(extra: ScriptEntry[] = []): FakeRunner {
  return new FakeRunner([
    ...extra,
    // The updater's `/status`: idle unless a test says otherwise (`extra` wins, being first).
    { match: (argv) => argv[0] === "docker" && argv[1] === "exec", result: ok(JSON.stringify({ state: "succeeded" })) },
    // Function matcher: `openssl rand -hex 32` returns a deterministic value each call, so the re-key rewrite has something to assert on.
    { match: (argv) => argv[0] === "openssl" && argv[1] === "rand", result: ok("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n") },
  ]);
}

/** One run with both streams captured (`output` is both in one) and `--install-dir` appended unless
 * `dir: false`. The default spawn records argv and exits `exits[script] ?? 0`; doctor is green unless
 * `doctorCode` says otherwise. */
async function restore(
  argv: string[],
  opts: { fs?: FakeFs; runner?: FakeRunner; dir?: boolean; exits?: Record<string, number>; doctorCode?: number } & Partial<RestoreDeps> = {},
) {
  const { fs = makeFs(), runner = opensslRunner(), dir = true, exits = {}, doctorCode = 0, ...deps } = opts;
  const spawned: string[][] = [];
  let doctorCalls = 0;
  const { value: code, out, err } = await captured(() =>
    run(dir ? [...argv, "--install-dir", INSTALL_DIR] : argv, {
      env: {},
      fs,
      runner,
      spawnInherit: async (a) => (spawned.push(a), exits[a[0]!] ?? 0),
      runDoctor: async () => (doctorCalls++, doctorCode),
      waitForHealth: async () => undefined,
      ...deps,
    }),
  );
  const docs = argv.includes("--json") ? out.split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { code, out, output: out + err, docs, doc: docs[0], spawned, doctorCalls, fs, runner };
}

describe("foxden restore: refusals name the exact fix", () => {
  test("no archive given: refuses with usage", async () => {
    const { code, output } = await restore([]);
    expect(code).toBe(2);
    expect(output).toContain("no archive given");
  });

  test("wrong --product: refuses before touching the box, exit 2", async () => {
    const { code, runner } = await restore(["--product", "nosuch", ARCHIVE], { fs: new FakeFs(), runner: new FakeRunner([]), dir: false });
    expect(code).toBe(2);
    expect(runner.calls).toHaveLength(0);
  });

  test.each([
    ["missing restore.sh: refuses with the exact fix (foxden install)", { restoreScript: false }, [`${RESTORE} is not installed`, "foxden install"]],
    // A new passphrase will NOT open the old archive.
    ["BACKUP_PASSPHRASE_FILE unset: refuses", { env: "BACKUP_PASSPHRASE_FILE=\n" }, ["BACKUP_PASSPHRASE_FILE", "not set"]],
    ["BACKUP_PASSPHRASE_FILE names a missing file: refuses and names the file", { passphrase: false }, [PASSPHRASE, "does not exist"]],
  ] as [string, BoxOptions, string[]][])("%s", async (_case, box, said) => {
    const { code, output } = await restore([ARCHIVE, "--yes"], { fs: makeFs(box) });
    expect(code).toBe(3);
    for (const s of said) expect(output).toContain(s);
  });

  test("archive integrity FAILS: refuses before running the restore, doctor never runs", async () => {
    const { code, output, spawned, doctorCalls } = await restore([ARCHIVE, "--yes"], { exits: { [VERIFY]: 5 } });
    expect(code).toBe(1);
    expect(output).toContain("could not be opened and checked, so nothing was changed");
    // The restore script never ran, and doctor never ran.
    expect(spawned.some((a) => a[0] === RESTORE)).toBe(false);
    expect(doctorCalls).toBe(0);
  });
});

describe("foxden restore: the run's environment through deps (plan §10b)", () => {
  test("FOXDEN_PRODUCT in deps.env names the product: this process's environment is not consulted", async () => {
    const { code, doc } = await restore([ARCHIVE, "--yes", "--json"], { env: { FOXDEN_PRODUCT: "nosuch" }, runner: new FakeRunner([]), dir: false });
    expect(code).toBe(2);
    expect(String(doc.error)).toContain("nosuch");
  });

  test("both scripts inherit the run's environment with COMPOSE_DIR set to the install dir (--install-dir correctness)", async () => {
    const spawned: Array<{ argv: string[]; env: Record<string, string> | undefined }> = [];
    const inherited: Array<Record<string, string> | undefined> = [];
    const { code } = await restore([ARCHIVE, "--yes"], {
      env: { PATH: "/usr/bin", HOME: "/home/op" },
      inheritArgv: async (argv, env) => (inherited.push(env), [...argv]),
      spawnInherit: async (argv, opts) => (spawned.push({ argv, env: opts?.env }), 0),
    });
    expect(code).toBe(0);
    expect(spawned.map((s) => s.argv[0])).toEqual([VERIFY, RESTORE]);
    // The whole run environment, COMPOSE_DIR laid over: never a bare `{COMPOSE_DIR}` that would strip the script of PATH.
    for (const s of spawned) expect(s.env).toEqual({ PATH: "/usr/bin", HOME: "/home/op", COMPOSE_DIR: INSTALL_DIR });
    // Over --host the same variable travels inline in the remote command.
    expect(inherited).toEqual([{ COMPOSE_DIR: INSTALL_DIR }, { COMPOSE_DIR: INSTALL_DIR }]);
  });
});

describe("foxden restore: the re-key path, provider handoff and doctor gate", () => {
  test("preserves encryption keys, service pairings and Basic Auth through restore", async () => {
    const { code, output, fs } = await restore([ARCHIVE, "--yes"]);
    expect(code).toBe(0);
    expect(output).not.toContain("regenerated AUTH_SECRET");
    expect(await fs.readFile(`${INSTALL_DIR}/.env`)).toBe(ENV_OK);
    // The operator handoff checklist names each provider from the manifest.
    for (const said of ["Google OAuth redirect URI", "GHCR pull token", "[RECALL_REGISTRY_TOKEN]"]) expect(output).toContain(said);
    // It is for a backup from another server, and says so, once.
    expect(output.split("if it comes from another server").length).toBe(2);
    expect(output).toMatch(/DNS.*certificates/);
    expect(output).toContain("Meetings is back, and every check passes.");
  });

  // Recovery drill: Fennec's restore wrote a new UPDATER_SECRET and FENNEC_DB_APP_PASSWORD after
  // restore.sh had started the stack, so the updater stopped answering the app and the role refused .env's password.
  test("Fennec: the values its running stack holds are the values .env keeps, before and after restore.sh", async () => {
    const env = [
      `BACKUP_PASSPHRASE_FILE=${PASSPHRASE}`,
      "APP_SECRET=old-app-secret",
      "UPDATER_SECRET=this-box-updater",
      "FENNEC_DB_APP_PASSWORD=this-box-login",
      "ACQUISITION_WORKER_SECRET=this-box-worker",
      "",
    ].join("\n");
    const fs = makeFs({ env });
    const archive = "/var/backups/codefox_crm-20261126-010000.dump.gpg";
    fs.seed(archive, "encrypted-blob", 0o600);
    const seen: string[] = [];
    const look = async (who: string) => seen.push(`${who} ${(await fs.readFile(`${INSTALL_DIR}/.env`)) === env ? "same" : "changed"}`);
    const { code, output } = await restore(["--product", "fennec", archive, "--yes"], {
      fs,
      spawnInherit: async (a) => (await look(a[0]!), 0),
      runDoctor: async () => (await look("doctor"), 0),
    });
    expect(code).toBe(0);
    expect(seen).toEqual([`${VERIFY} same`, `${RESTORE} same`, "doctor same"]);
    expect(fs.atomicWrites).toEqual([]);
    expect(output).not.toContain("makes new values for");
    expect(output).not.toContain("regenerated UPDATER_SECRET");
  });

  test("Fennec: a second restore in a row, and one whose restore.sh fails halfway, leave .env as it was too", async () => {
    const env = [`BACKUP_PASSPHRASE_FILE=${PASSPHRASE}`, "UPDATER_SECRET=this-box-updater", "FENNEC_DB_APP_PASSWORD=this-box-login", ""].join("\n");
    const fs = makeFs({ env });
    const archive = "/var/backups/codefox_crm-20261126-010000.dump.gpg";
    fs.seed(archive, "encrypted-blob", 0o600);
    const again = await restore(["--product", "fennec", archive, "--yes"], { fs, spawnInherit: async () => 0, runDoctor: async () => 0 });
    const twice = await restore(["--product", "fennec", archive, "--yes"], { fs, spawnInherit: async () => 0, runDoctor: async () => 0 });
    // The restore script dies after it stopped the app: its own trap brings the services back on this .env.
    const halfway = await restore(["--product", "fennec", archive, "--yes"], {
      fs,
      spawnInherit: async (a) => (a[0] === RESTORE ? 1 : 0),
      runDoctor: async () => 0,
    });
    expect([again.code, twice.code]).toEqual([0, 0]);
    expect(halfway.code).not.toBe(0);
    expect(await fs.readFile(`${INSTALL_DIR}/.env`)).toBe(env);
    expect(fs.atomicWrites).toEqual([]);
  });

  test("a red doctor keeps the command from declaring success", async () => {
    const { code, output, fs } = await restore([ARCHIVE, "--yes"], { doctorCode: 1 });
    expect(code).toBe(1);
    expect(output).toContain("Meetings is back, but not everything is well.");
    // The failed health gate must not change the restored data encryption key.
    expect(await fs.readFile(`${INSTALL_DIR}/.env`)).toBe(ENV_OK);
  });

  test("mid-update: refuses before the archive is even verified: exit 1, → foxden status", async () => {
    const runner = opensslRunner([
      { match: (argv) => argv[0] === "docker" && argv[1] === "exec", result: ok(JSON.stringify({ state: "restoring-db", tag: "b".repeat(40) })) },
    ]);
    const { code, output, spawned } = await restore([ARCHIVE, "--yes"], { runner });
    expect(code).toBe(1);
    expect(output).toContain("is running right now (restoring-db)");
    expect(output).toContain("foxden status");
    expect(spawned).toEqual([]);
  });

  test("--dry-run prints the plan and writes nothing", async () => {
    const { code, output, spawned, fs, runner } = await restore([ARCHIVE, "--dry-run"]);
    expect(code).toBe(0);
    expect(output).toContain("This puts Meetings on this server back from a backup");
    expect(output).toContain("nothing was written");
    expect(spawned).toEqual([]);
    expect(fs.atomicWrites).toEqual([]);
    expect(runner.calls.filter((c) => c.argv[0] === "openssl")).toEqual([]);
  });

  test("on a terminal without --yes, asks for confirmation and honours a no", async () => {
    const ask = scriptedAsk([false]);
    const { code, output, spawned, fs } = await restore([ARCHIVE], { interactive: true, ask });
    expect(code).toBe(0);
    expect(output).toContain("cancelled");
    expect(spawned).toEqual([]);
    expect(fs.atomicWrites).toEqual([]);
    expect(ask.asked[0]!.kind).toBe("confirm");
  });
});

describe("foxden restore --json", () => {
  // The bug: preflight, handoff and doctor's own document all went to stdout in the same run, so `JSON.parse(stdout)` threw on the second (audit 03 §5).
  test("emits exactly ONE document, carrying every phase it reached", async () => {
    const { code, docs, doc } = await restore([ARCHIVE, "--yes", "--json"]);
    expect(code).toBe(0);
    expect(docs).toHaveLength(1);
    expect(doc.v).toBe(1);
    expect(doc.ok).toBe(true);
    expect(doc.phases.map((p: { phase: string }) => p.phase)).toEqual(["preflight", "verify", "restore", "handoff", "doctor"]);
    const handoff = doc.phases.find((d: { phase: string }) => d.phase === "handoff");
    expect(handoff.regenerated).toEqual(REKEYED);
    expect(handoff.providerHandoff.length).toBeGreaterThan(0);
  });

  test("--json refusal emits an error document (not empty stdout + prose on stderr)", async () => {
    const { code, doc } = await restore([ARCHIVE, "--yes", "--json"], { fs: makeFs({ restoreScript: false }) });
    expect(code).toBe(3);
    expect(doc).toMatchObject({ ok: false, installed: false, script: RESTORE });
  });
});

describe("foxden restore: both inherited scripts are framed, never redrawn beside", () => {
  const SHOW = "\x1b[?25h";

  /** One log for the bar's writes AND the spawns, so their order is a fact. */
  async function runFramed(argv: string[]) {
    const log: string[] = [];
    const caps = resolveCapabilities({ argv: [...argv, "--install-dir", INSTALL_DIR], env: { TERM: "xterm-256color", LANG: "C.UTF-8" }, isTTY: true });
    const { code } = await restore(argv, { interactive: false, caps, write: (s) => void log.push(s), spawnInherit: async (a) => (log.push(`<spawn ${a[0]}>`), 0) });
    return { code, log };
  }

  test("the bar stops (erase, cursor back) before each child, and each settles after it", async () => {
    const { code, log } = await runFramed([ARCHIVE, "--yes"]);
    expect(code).toBe(0);
    for (const script of [VERIFY, RESTORE]) {
      const at = log.indexOf(`<spawn ${script}>`);
      expect(at).toBeGreaterThan(0);
      expect(log[at - 1]).toBe(SHOW);
      expect(log[at - 2]).toBe("\r\x1b[2K");
    }
    const text = log.join("").replace(SGR, "");
    expect(text).toContain("preparing restore-verify.sh");
    expect(text).toContain("✓ restore-verify.sh finished");
    expect(text).toContain("✓ restore.sh finished");
    expect(text.indexOf("✓ restore-verify.sh finished")).toBeLessThan(text.indexOf(`<spawn ${RESTORE}>`));
  });

  test("--no-anim: the two children and not one cursor byte", async () => {
    const { code, log } = await runFramed([ARCHIVE, "--yes", "--no-anim"]);
    expect(code).toBe(0);
    expect(log).toEqual([`<spawn ${VERIFY}>`, `<spawn ${RESTORE}>`]);
    expect(log.join("")).not.toMatch(CURSOR_BYTES);
  });
});

describe("the doctor gate waits for the product to answer first", () => {
  // Soft-launch test: a good restore of Cape read "doctor gate FAILED" because doctor asked before Cape's
  // engine had settled.
  test("health is awaited on the restored product's own URL, then doctor runs", async () => {
    const order: string[] = [];
    const { code } = await restore([ARCHIVE, "--yes"], {
      waitForHealth: async (manifest) => void order.push(`health ${manifest.health.url}`),
      runDoctor: async () => (order.push("doctor"), 0),
    });
    expect(code).toBe(0);
    expect(order).toHaveLength(2);
    expect(order[0]).toStartWith("health http");
    expect(order[1]).toBe("doctor");
  });
});

describe("SB1.2: the doctor gate examines the box the restore landed on", () => {
  test("over --host, doctor is handed the target's runner and fs, not left to resolve the laptop", async () => {
    const fs = makeFs();
    const runner = opensslRunner();
    const seen: Array<DoctorDeps | undefined> = [];
    // `--host` is consumed by splitTarget before this command parses argv, so `doctorArgs` cannot carry it: the ONLY way the gate reaches the box is the deps.
    const { code } = await restore(["--host", "deploy@203.0.113.7", ARCHIVE, "--yes"], {
      fs,
      runner,
      inheritArgv: async (argv) => [...argv],
      runDoctor: async (_args, deps) => (seen.push(deps), 0),
    });
    expect(code).toBe(0);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.runner).toBe(runner);
    expect(seen[0]?.fs).toBe(fs);
    expect(seen[0]?.fetchImpl).toBeDefined();
  });
});

describe("waitForRestoredHealth", () => {
  test("asks the restored product's own health URL and returns once it answers healthy", async () => {
    const manifest = loadManifest("recall");
    const asked: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      asked.push(String(url));
      return new Response(JSON.stringify({ ok: true, [manifest.health.versionField]: "abc1234" }), { status: 200 });
    }) as typeof fetch;
    await waitForRestoredHealth(manifest, fetchImpl);
    expect(asked).toEqual([manifest.health.url]);
  });
});
