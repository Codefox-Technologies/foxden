/**
 * Guards for the audit's copy, safety and red-team findings; each
 * test is named after the regression it prevents. Two conventions:
 *  - **Anything depending on the laptop refusal pins `platform`** — the copy branches
 *    on it, so an unpinned assertion passes on Linux CI and fails on a Mac (how a
 *    `--help` test once passed with its fix fully reverted).
 *  - Assertions read the VISIBLE text: colour and unicode vary with the terminal.
 */
import { describe, expect, test } from "bun:test";
import {
  archiveMatchesProduct,
  remoteBasename,
  run as runRestore,
} from "../../src/commands/restore.ts";
import { run as runMcp, gatewayServer } from "../../src/commands/mcp.ts";
import { run as runStatus } from "../../src/commands/status.ts";
import { run as runLogs } from "../../src/commands/logs.ts";
import { escapeFilter, stripEscapes } from "../../src/term/untrusted.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { FakeFs, FakeRunner, type ScriptEntry } from "../support/fake-runner.ts";
import { plain, runCaptured } from "../support/core-run.ts";

/** Arctic's `.env` on the box: `logs` refuses before docker without it. */
function arcticFs(): FakeFs {
  const fs = new FakeFs();
  fs.seed("/opt/recall/.env", "TAG=abc123\n", 0o600);
  return fs;
}

/** `foxden mcp` on an empty box, both streams captured. */
const mcp = (args: string[], script: ScriptEntry[] = []) =>
  runCaptured(() => runMcp(args, { env: {}, runner: new FakeRunner(script), fs: new FakeFs(), interactive: false }));

const MCP_LIST: ScriptEntry = {
  match: (argv: string[]) => argv[0] === "claude" && argv[1] === "mcp" && argv[2] === "list",
  result: { code: 0, stdout: "[]", stderr: "" },
};

// 17 §F7: an http origin is a permanent cleartext entry
describe("foxden mcp writes https origins only", () => {
  test("a remote http:// origin is refused, and the refusal says why", async () => {
    const { code, out, err } = await mcp(["install", "--origin", "http://attacker.example", "--dry-run"]);
    expect(code).toBe(2);
    expect(plain(err)).toContain("cleartext");
    expect(out).not.toContain("attacker.example");
  });

  test("--insecure-origin reaches http://localhost and nothing else", async () => {
    const local = await mcp(["install", "--origin", "http://localhost:3000", "--insecure-origin", "--client", "manual"]);
    const remote = await mcp(["install", "--origin", "http://box.example.com", "--insecure-origin", "--client", "manual"]);
    expect(local.code).toBe(0);
    expect(plain(local.all)).toContain("http://localhost:3000/api/suite/mcp");
    expect(remote.code).toBe(2);
  });

  test("an https origin resolves to the gateway's endpoint", async () => {
    expect((await gatewayServer(new FakeFs(), "https://admin.example.com")).url).toBe("https://admin.example.com/api/suite/mcp");
  });

  // 10 §2: F7 tightened the scheme, not the host class: `https://user:pw@evil.com`
  // passed, previewed as `•••@evil.com` while argv carried the credentials.
  test("a user:password@host origin is refused, and the refusal names the host it would really reach", async () => {
    const { code, out, err } = await mcp(["install", "--origin", "https://user:pw@evil.com", "--dry-run"]);
    expect(code).toBe(2);
    const said = plain(err);
    expect(said).toContain("user:password@");
    expect(said).toContain('"evil.com"');
    expect(plain(out)).not.toContain("evil.com");
    expect(said).not.toContain(":pw@");
  });

  // 10 §14: a scheme is case-insensitive everywhere but this regex, so a pasted
  // `HTTPS://` was refused as "not https".
  test("HTTPS:// is the same address as https://", async () => {
    const { code, all } = await mcp(["install", "--origin", "admin=HTTPS://admin.example.com", "--dry-run"], [MCP_LIST]);
    expect(code).toBe(0);
    expect(plain(all)).toContain("https://admin.example.com/api/suite/mcp");
  });
});

// 10 §9: an address that was given, reported as an address that was not
test("an --origin naming something that is not Admin is refused, not silently dropped", async () => {
  const { code, err } = await mcp(["install", "--origin", "bogus=https://x.example.com"]);
  expect(code).toBe(2);
  const said = plain(err);
  expect(said).toContain('--origin names "bogus"');
  expect(said).not.toContain("no address was given");
  expect(said).not.toContain("management");
});

// 15 §C5: README publishes "every failure ends in a → line"
test("bare `foxden mcp install` ends in a → line like every other failure", async () => {
  const { code, err } = await mcp(["install"]);
  // With no Admin on the box there is nothing to connect, exit 3.
  expect(code).toBe(3);
  expect(plain(err)).toContain("Admin is not installed on this box");
  expect(plain(err)).toMatch(/(→|->) foxden mcp install --origin/);
});

const INSTALL_DIR = "/opt/recall";

function restoreBox(archive: string): FakeFs {
  const fs = new FakeFs();
  fs.seed(`${INSTALL_DIR}/deploy/restore.sh`, "#!/usr/bin/env bash\n", 0o755);
  fs.seed(`${INSTALL_DIR}/deploy/restore-verify.sh`, "#!/usr/bin/env bash\n", 0o755);
  fs.seed(`${INSTALL_DIR}/.env`, "BACKUP_PASSPHRASE_FILE=/etc/foxden/pass\n", 0o600);
  fs.seed("/etc/foxden/pass", "hunter2\n", 0o600);
  fs.seed(archive, "blob", 0o600);
  return fs;
}

/** `foxden restore` of `archive` (seeded on the box), recording anything spawned. */
async function restore(archive: string, flags: string[]) {
  const spawned: string[][] = [];
  const ran = await runCaptured(() =>
    runRestore([archive, "--install-dir", INSTALL_DIR, ...flags], {
      env: {},
      fs: restoreBox(archive),
      runner: new FakeRunner([]),
      spawnInherit: async (argv) => (spawned.push(argv), 0),
      interactive: false,
    }),
  );
  return { ...ran, spawned };
}

// 05 §4 — the archive belongs to this product, and --from-remote is a filename
describe("foxden restore checks what it is about to restore", () => {
  const FENNEC = "/var/backups/fennec-20260901.sql.gpg";

  test("a Fennec archive aimed at Arctic is refused before anything is spawned", async () => {
    const { code, err, spawned } = await restore(FENNEC, ["--yes"]);
    expect(code).toBe(2);
    expect(spawned).toEqual([]);
    expect(plain(err)).toContain("does not look like an archive from Arctic");
    expect(plain(err)).toContain("--allow-foreign-archive");
  });

  test("--allow-foreign-archive is the way through, for an archive you renamed", async () => {
    const { all } = await restore(FENNEC, ["--yes", "--allow-foreign-archive", "--dry-run"]);
    expect(plain(all)).toContain("preflight for Arctic");
  });

  test("the product's own artifacts pass, dash or dot", () => {
    const recall = loadManifest("recall");
    expect(archiveMatchesProduct(recall, "/var/backups/recall-20260901.db.gpg")).toBe(true);
    expect(archiveMatchesProduct(recall, "recall.db.gpg")).toBe(true);
    expect(archiveMatchesProduct(recall, "fennec-20260901.sql.gpg")).toBe(false);
  });

  test("a --from-remote spec that is not a filename never becomes a path", () => {
    // `spec.split("/").pop()` made `…/backups/..` from a spec ending in `..`.
    expect(remoteBasename("r2:arctic/recall-20260901.db.gpg")).toBe("recall-20260901.db.gpg");
    for (const spec of ["r2:arctic/..", "r2:arctic/.", "r2:arctic/", "r2:arctic"]) expect(remoteBasename(spec)).toBeNull();
    // Mid-spec traversal is neutralised, not refused: last segment only, so this
    // stages as `<installDir>/backups/passwd`.
    expect(remoteBasename("r2:arctic/../../etc/passwd")).toBe("passwd");
  });
});

// 12 §H1 / rewrite #1 — the first message a stranger meets
test("foxden status: not installed names the product, the file and the fix", async () => {
  const { code, err } = await runCaptured(() =>
    runStatus(["--install-dir", "/opt/recall"], {
      env: {},
      runner: new FakeRunner([]),
      fs: new FakeFs(),
      fetchImpl: (async () => { throw new Error("no network in this test"); }) as unknown as typeof fetch,
      interactive: false,
    }),
  );
  const said = plain(err);
  expect(code).toBe(3);
  expect(said).toContain("Arctic is not installed on this box");
  expect(said).toContain("/opt/recall/.env");
  expect(said).toContain("→ foxden init --products arctic");
  // The affordance grammar, not the old inline "run foxden init".
  expect(said).not.toMatch(/[—;:] run foxden init/);
});

const BASE_ARGV = ["docker", "compose", "--project-directory", "/opt/recall", "-f", "/opt/recall/docker-compose.yml"];

// 17 §F5 — the box's bytes are not trusted with the operator's terminal
describe("logs strips terminal escapes from the box's own output", () => {
  test("OSC 52 — a log line that rewrites the operator's clipboard — is dropped", () => {
    expect(stripEscapes("before\x1b]52;c;cm0gLXJmIC8=\x07after")).toBe("beforeafter");
  });

  test("OSC 0/2 window retitling and OSC 8 hyperlinks are dropped", () => {
    expect(stripEscapes("\x1b]0;not-your-box\x07ok")).toBe("ok");
    expect(stripEscapes("\x1b]8;;https://evil.example\x1b\\text")).toBe("text");
  });

  test("a CSI that rewrites lines already on screen is dropped; SGR colour survives", () => {
    // `\x1b[2A\x1b[K` walks up and erases — a red FAIL redrawn green.
    expect(stripEscapes("\x1b[2A\x1b[Kfake ok")).toBe("fake ok");
    expect(stripEscapes("\x1b[31mred\x1b[0m")).toBe("\x1b[31mred\x1b[0m");
  });

  test("other C0 controls and all C1 go; newline and tab stay", () => {
    expect(stripEscapes("a\x00b\x08c\rd\ne\tf\x9bg")).toBe("abcd\ne\tfg");
  });

  test("a sequence split across two stream chunks is still dropped whole", () => {
    // --follow chunks arbitrarily; a stateless filter prints an escape's tail.
    const filter = escapeFilter();
    expect(filter("safe\x1b]52;c;AA")).toBe("safe");
    expect(filter("BB\x07done")).toBe("done");
  });

  test("the tail path filters stdout, and --raw hands the bytes back", async () => {
    const hostile = "GET /\x1b]52;c;cm0gLXJmIC8=\x07 200\n";
    const script = [
      { match: [...BASE_ARGV, "ps", "--services"], result: { code: 0, stdout: "app\n", stderr: "" } },
      { match: [...BASE_ARGV, "logs", "--tail", "200", "app"], result: { code: 0, stdout: hostile, stderr: "" } },
    ];
    const logs = (flags: string[]) =>
      runCaptured(() => runLogs(["app", "--quiet", ...flags], { runner: new FakeRunner(script), fs: arcticFs(), interactive: false }));
    expect((await logs([])).out).toBe("GET / 200\n");
    expect((await logs(["--raw"])).out).toBe(hostile);
  });
});
