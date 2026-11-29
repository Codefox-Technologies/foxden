/** The machine interface — the `--json` document contract and the exit codes.
 * Findings: docs/2026-09-04-foxden-cli-audit/{03-machine-interface,01-ux-firstrun}.md. */
import { describe, expect, test } from "bun:test";
import { COMMAND_NAMES, main } from "../../src/main.ts";
import { run as backup } from "../../src/commands/backup.ts";
import { run as config } from "../../src/commands/config.ts";
import { run as restore } from "../../src/commands/restore.ts";
import { run as selfUpdate } from "../../src/commands/self-update.ts";
import { run as supportBundle } from "../../src/commands/support-bundle.ts";
import { emitJson, failJson, SCHEMA_VERSION } from "../../src/term/json.ts";
import { resolveCapabilities } from "../../src/term/capabilities.ts";
import { FakeFs, FakeRunner } from "../support/fake-runner.ts";
import { isolatedEnv } from "../support/isolated-env.ts";
import { pinProcess, runCaptured } from "../support/core-run.ts";

/** Its own empty config home. Both sweeps below assert that `--json` puts
 * exactly ONE document on stdout: a saved connection in the developer's own
 * `~/.config/foxden` adds a second line to the stream before the command runs
 * (`readPrivateFile`'s mode warning, or the stale-box note), and the count is
 * then wrong for a reason that is nowhere in this file. */
const ENV = isolatedEnv("machine-interface");

const INSTALL_DIR = "/opt/recall";
const ENV_PATH = `${INSTALL_DIR}/.env`;
const PASSPHRASE = "/etc/foxden/arctic-backup.pass";
const ENV_TEXT = [
  "STACK_NAME=codefox-recall",
  "APP_URL=https://meet.example.com",
  "AUTH_SECRET=deadbeef",
  "EXPECTED_BOT_INSTANCES=2",
  `BACKUP_PASSPHRASE_FILE=${PASSPHRASE}`,
  "",
].join("\n");

/** The whole contract in one place: stdout is exactly one parseable document. */
function oneDocument(out: string): Record<string, unknown> {
  const lines = out.trim().split("\n").filter((l) => l !== "");
  expect(lines).toHaveLength(1);
  const doc = JSON.parse(lines[0]!) as Record<string, unknown>;
  expect(doc.v).toBe(SCHEMA_VERSION);
  expect(typeof doc.ok).toBe("boolean");
  return doc;
}

const captured = <T>(fn: () => T | Promise<T>) => runCaptured(fn, { eol: true });
const runMain = (args: string[]) => captured(() => main(["bun", "foxden", ...args], { env: ENV }));

function boxFs(): FakeFs {
  const fs = new FakeFs();
  fs.seed(ENV_PATH, ENV_TEXT, 0o600);
  return fs;
}

describe("the document envelope", () => {
  // No schema version and often no `ok`: a consumer could neither branch nor detect a break (03 §7).
  test("emitJson stamps the schema version on every document", async () => {
    const { out } = await captured(() => emitJson({ ok: true, products: [] }));
    expect(JSON.parse(out)).toEqual({ v: SCHEMA_VERSION, ok: true, products: [] });
  });

  // Refusals split across stdout and stderr, and the `→` fix line was readable only by string-parsing (03 §10, §11).
  test("failJson prints the whole message on stderr AND carries it as `error`, with its → lines as hints", async () => {
    const { out, err } = await captured(() =>
      failJson(true, "foxden thing: broke.\n  → foxden fix-it   the way out", {
        extra: { installed: false },
        caps: resolveCapabilities({ argv: [], env: {}, isTTY: false }),
      }),
    );
    expect(err).toContain("→ foxden fix-it");
    const doc = oneDocument(out);
    expect(doc.error).toContain("foxden thing: broke.");
    expect(doc.error).toContain("→ foxden fix-it");
    expect(doc.hints).toEqual(["foxden fix-it   the way out"]);
    expect(doc.installed).toBe(false);
  });
});

describe("foxden support-bundle --json", () => {
  // The laptop refusal wrote prose on stderr and ZERO bytes on stdout — the caller forgot `json:` (03 §1).
  test("the laptop refusal is one document on stdout, at exit 3", async () => {
    const { code, out, err } = await captured(() => supportBundle(["--json"], { env: {}, platform: "darwin", interactive: false }));
    expect(code).toBe(3);
    const doc = oneDocument(out);
    expect(doc.ok).toBe(false);
    expect(doc.error).toContain("this machine is a Mac");
    expect(doc.hints).toHaveLength(3);
    expect(err).toContain("this machine is a Mac");
  });
});

describe("foxden config --json", () => {
  // `config get KEY --json` wrote a bare value, so `| jq .` failed on the happy path (03 §2).
  test("get emits a document, not a bare value", async () => {
    const { code, out } = await captured(() => config(["get", "APP_URL", "--json"], { fs: boxFs(), interactive: false }));
    expect(code).toBe(0);
    expect(oneDocument(out)).toMatchObject({ ok: true, key: "APP_URL", value: "https://meet.example.com", secret: false });
  });

  test("without --json the value is still the raw line a shell can read", async () => {
    const { code, out } = await captured(() => config(["get", "APP_URL"], { fs: boxFs(), interactive: false }));
    expect(code).toBe(0);
    expect(out).toBe("https://meet.example.com\n");
  });

  // A malformed key was reported as "this machine is a Mac" — an environment problem for a typo (03 §13).
  test("the key is judged before the box is", async () => {
    const { code, out } = await captured(() => config(["get", "not-a-key", "--json"], { platform: "darwin", interactive: false }));
    expect(code).toBe(2);
    const doc = oneDocument(out);
    expect(doc.error).toContain("is not a SCREAMING_SNAKE_CASE key");
    expect(doc.error).not.toContain("this machine is a Mac");
  });
});

describe("foxden backup --json", () => {
  // `--verify --json` emitted no document, and the verify script's stdout inherited foxden's (03 §6).
  test("--verify ends in a document, and the script is told to keep off stdout", async () => {
    const fs = boxFs();
    fs.seed(`${INSTALL_DIR}/deploy/backup.sh`, "#!/usr/bin/env bash\n", 0o755);
    fs.seed(`${INSTALL_DIR}/deploy/restore-verify.sh`, "#!/usr/bin/env bash\n", 0o755);
    fs.seed(PASSPHRASE, "hunter2\n", 0o600);
    const spawned: Array<{ argv: string[]; stdoutToStderr: boolean }> = [];
    const { code, out } = await captured(() =>
      backup(["--verify", "--json", "--install-dir", INSTALL_DIR], {
        fs,
        runner: new FakeRunner([]),
        interactive: false,
        spawnInherit: async (argv, opts) => (spawned.push({ argv, stdoutToStderr: opts?.stdoutToStderr === true }), 0),
      }),
    );
    expect(code).toBe(0);
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.stdoutToStderr).toBe(true);
    expect(oneDocument(out)).toMatchObject({ ok: true, mode: "verify", code: 0 });
  });
});

describe("foxden restore — destructive, so consent is explicit", () => {
  // "No TTY" was read as consent: a piped `restore <archive>` ran with no --yes (03 §8).
  test("a non-interactive run without --yes refuses at exit 2 and runs nothing", async () => {
    const fs = boxFs();
    fs.seed(`${INSTALL_DIR}/deploy/restore.sh`, "#!/usr/bin/env bash\n", 0o755);
    fs.seed(`${INSTALL_DIR}/deploy/restore-verify.sh`, "#!/usr/bin/env bash\n", 0o755);
    fs.seed(PASSPHRASE, "hunter2\n", 0o600);
    fs.seed("/var/backups/recall.db.gpg", "blob", 0o600);
    let spawns = 0;
    const { code, out } = await captured(() =>
      restore(["/var/backups/recall.db.gpg", "--json", "--install-dir", INSTALL_DIR], {
        env: {},
        fs,
        runner: new FakeRunner([]),
        interactive: false,
        spawnInherit: async () => ((spawns += 1), 0),
        runDoctor: async () => 0,
      }),
    );
    expect(code).toBe(2);
    expect(spawns).toBe(0);
    const doc = oneDocument(out);
    expect(doc.ok).toBe(false);
    expect(doc.error).toContain("--yes");
    expect((doc.phases as Array<{ phase: string }>).map((p) => p.phase)).toEqual(["preflight"]);
  });
});

describe("foxden self-update --check", () => {
  // The prose fix line was not a `→` line, and --json collapsed a three-line message to "not signed in" (01).
  test("signed out, with nothing public yet, says the same whole thing on both channels", async () => {
    const { code, out, err } = await captured(() =>
      selfUpdate(["--check", "--json"], {
        fs: new FakeFs(),
        runner: new FakeRunner([{ match: (a: string[]) => a[0] === "curl", result: { code: 0, stdout: '{"message":"Not Found"}404', stderr: "" } }]),
        env: { HOME: "/home/op", PATH: "" },
        execPath: "/usr/local/bin/foxden",
        currentVersion: "0.1.0",
      }),
    );
    expect(code).toBe(1);
    const doc = oneDocument(out);
    // A `→` line (§H2). GUARD: the same whole string on both channels, hints from the arrows.
    expect(doc.error).toContain("no public foxden release yet");
    expect(doc.reason).toBe("none");
    expect((doc.hints as string[])[0]).toContain("foxden login");
    expect(err).toContain("→ foxden login");
    expect(err).toContain(doc.error as string);
  });
});

/**
 * The sweep that would have caught findings 1–5: every command, three argv
 * shapes, one document each — through `main`, so `argsFor` and the global flag
 * check are in the path. On darwin with no box the operate commands refuse at
 * the laptop guard (exit 3) and nothing touches a box or the network; HOME is
 * pinned empty so no saved connection or verdict cache is read or written.
 */
describe("every command, under --json, answers with exactly one document", () => {
  pinProcess("darwin", {
    HOME: `/nonexistent-home-for-machine-interface-${process.pid}`,
    XDG_CONFIG_HOME: undefined,
    FOXDEN_LOCAL: undefined,
  });

  /** `login` calls the console — a network call this suite must never make (see login.test.ts). */
  const NETWORK: ReadonlySet<string> = new Set(["login"]);
  /** Usage errors still ending in the usage line, not a `→` line (own argv
   * parsing). Pinned so the promise is checked everywhere else. */
  const NO_ARROW_YET: ReadonlySet<string> = new Set(["connect", "support-bundle"]);

  async function sweep(args: string[]): Promise<{ code: number; doc: Record<string, unknown>; err: string }> {
    const { code, out, err } = await runMain(args);
    const doc = oneDocument(out);
    if (code !== 0) {
      expect(doc.ok, args.join(" ")).toBe(false);
      expect(typeof doc.error, args.join(" ")).toBe("string");
      // Every failure ends in one `→` line naming the next command.
      if (!NO_ARROW_YET.has(args[0]!)) expect(err, args.join(" ")).toMatch(/(→|->) /);
    }
    return { code, doc, err };
  }

  for (const cmd of COMMAND_NAMES) {
    if (NETWORK.has(cmd)) continue;
    test(`\`foxden ${cmd} --json\` — a document, and a refusal that names its next command`, async () => {
      const { code, doc } = await sweep([cmd, "--json"]);
      expect([0, 1, 2, 3]).toContain(code);
      expect(doc.ok).toBe(code === 0);
    });
  }

  test("`foxden doctor zzextra --json` is exit 2 with a document — it used to run the whole doctor", async () => {
    const { code, doc } = await sweep(["doctor", "zzextra", "--json"]);
    expect(code).toBe(2);
    expect(String(doc.error)).toContain('unexpected extra argument "zzextra"');
  });

  test("a repeated --host is refused (2) rather than the last one silently winning", async () => {
    const { code, doc } = await sweep(["--host", "a@one", "--host", "b@two", "status", "--json"]);
    expect(code).toBe(2);
    expect(String(doc.error)).toContain('--host was given 2 times ("a@one", "b@two")');
    expect(doc.hints).toEqual(["name the box once: `foxden --host user@host <command>`."]);
  });

  test("`foxden init --json --non-interactive --dry-run` — the call the reference sells to agents — is a document, not an empty stdout", async () => {
    // On a Mac it is the laptop refusal; missing-answers is in tests/integration/init.test.ts.
    const { code, doc } = await sweep(["init", "--json", "--non-interactive", "--dry-run"]);
    expect(code).toBe(3);
    expect(String(doc.error)).toContain("foxden init: installs onto a Linux server");
  });
});
