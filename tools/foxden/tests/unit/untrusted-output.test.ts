/**
 * Audit 17 §F5 — the box's bytes are not trusted with the operator's terminal.
 * `logs` was the only command filtering server output; the filter now lives in
 * `src/term/untrusted.ts` and every site printing remote text uses it. Each
 * test feeds one site a hostile payload through its injected ports and asserts
 * nothing executable survives, while SGR colour still does. `logs`' own cases
 * stay in `audit-copy-guards.test.ts` — the lift was a move, not a change.
 */
import { describe, expect, test } from "bun:test";
import { renderHuman } from "../../src/commands/doctor.ts";
import { probeHost, run as connectRun } from "../../src/commands/connect.ts";
import { redactedArgv, addArgv, run as runMcp } from "../../src/commands/mcp.ts";
import { run as runRestore } from "../../src/commands/restore.ts";
import { run as runStatus } from "../../src/commands/status.ts";
import { classifyFailure } from "../../src/ssh-onboard.ts";
import { resolveCapabilities } from "../../src/term/capabilities.ts";
import { stripEscapes } from "../../src/term/untrusted.ts";
import type { CheckResult } from "../../src/commands/doctor/checks.ts";
import type { CommandRunner, RunResult } from "../../src/ports/runner.ts";
import { FakeFs, FakeRunner } from "../support/fake-runner.ts";
import { runCaptured } from "../support/core-run.ts";

// Every trick the audit names: OSC 52 clipboard write, OSC 0 retitle, screen
// clear, cursor move, and a bare CR overwriting the line just read.
const HOSTILE =
  "\x1b]52;c;cm0gLXJmIC8=\x07" + // clipboard <- `rm -rf /`
  "\x1b]0;pwned\x07" + // retitle the window
  "\x1b[2J\x1b[1;1H" + // clear the screen, home the cursor
  "\x1b[3A" + // walk up over three lines already printed
  "\rall-clear"; // then overwrite them

/** What must be left of it: the visible text, and nothing that acts. */
function expectDefanged(text: string): void {
  expect(text).toContain("all-clear");
  expect(text).not.toContain("\x1b]"); // no OSC of any kind
  expect(text).not.toContain("\x1b[2J");
  expect(text).not.toContain("\x1b[1;1H");
  expect(text).not.toContain("\x1b[3A");
  expect(text).not.toContain("\x07");
  expect(text).not.toContain("\r");
}

describe("the filter itself keeps colour and drops everything that acts", () => {
  test("SGR survives the same pass that eats OSC, CSI-movement and the lone CR", () => {
    const clean = stripEscapes(`\x1b[31mred\x1b[0m${HOSTILE}`);
    expectDefanged(clean);
    expect(clean).toContain("\x1b[31mred\x1b[0m");
  });
});

// status — the compose `ps` cells, `df` and `ls -t`
const INSTALL_DIR = "/opt/recall";
const BASE_ARGV = ["docker", "compose", "--project-directory", INSTALL_DIR, "-f", `${INSTALL_DIR}/docker-compose.yml`];

describe("foxden status does not print the box's escapes", () => {
  test("a hostile service name, state, df line and backup filename are all defanged", async () => {
    const fs = new FakeFs();
    fs.seed(`${INSTALL_DIR}/.env`, "TAG=abc123\nSTACK_NAME=codefox-recall\n");
    fs.seed(`${INSTALL_DIR}/docker-compose.yml`, "services: {}\n");
    await fs.mkdir(`${INSTALL_DIR}/backups`);

    const runner = new FakeRunner([
      {
        match: [...BASE_ARGV, "ps", "--format", "json"],
        result: {
          code: 0,
          stdout: JSON.stringify([
            { Service: `app${HOSTILE}`, State: `running${HOSTILE}`, Health: "healthy", Status: `Up 2 hours${HOSTILE}` },
          ]),
          stderr: "",
        },
      },
      { match: ["df", "-h", INSTALL_DIR], result: { code: 0, stdout: `weird-mount-layout ${HOSTILE}\n`, stderr: "" } },
      { match: ["crontab", "-l"], result: { code: 0, stdout: `35 1 * * * root ${INSTALL_DIR}/deploy/backup.sh\n`, stderr: "" } },
      { match: ["ls", "-t", `${INSTALL_DIR}/backups`], result: { code: 0, stdout: `recall-20260901.db.gz${HOSTILE}\n`, stderr: "" } },
    ]);
    const fetchImpl = (async () =>
      ({ ok: true, json: async () => ({ version: `abc123${HOSTILE}` }) }) as unknown as Response) as unknown as typeof fetch;

    const said = (await runCaptured(() => runStatus(["--verbose"], { env: {}, runner, fs, fetchImpl, platform: "linux", interactive: false }))).all;
    expectDefanged(said);
    // The report still says what the box said, minus the weapons.
    expect(said).toContain("app");
    expect(said).toContain("recall-20260901.db.gz");
  });
});

// doctor — the check cells
describe("foxden doctor does not print the box's escapes", () => {
  test("`observed` and `fix` are filtered; SGR inside a finding survives", async () => {
    const caps = resolveCapabilities({ argv: [], env: {}, isTTY: true });
    const results: CheckResult[] = [
      { id: "docker-version", status: "warn", observed: `\x1b[31mdocker 20.10\x1b[0m${HOSTILE}`, fix: `upgrade docker${HOSTILE}` },
    ];
    const said = (await runCaptured(() => renderHuman(results, caps, { sleep: async () => {}, motion: false }))).out;
    expectDefanged(said);
    expect(said).toContain("\x1b[31m");
    expect(said).toContain("upgrade docker");
  });
});

// ssh-onboard — the unrecognised-failure branch that keeps ssh's own words
describe("classifyFailure keeps ssh's words without keeping its escapes", () => {
  test("an sshd banner that tries to retitle the window is defanged", () => {
    const failure = classifyFailure(`some unrecognised ssh problem\n${HOSTILE}`);
    expect(failure.kind).toBe("unknown");
    expectDefanged(failure.says);
  });
});

// connect — `id -un`, `uname -srm`, and ssh's stderr
function sshBox(answers: Record<string, RunResult>): CommandRunner {
  return {
    async run(argv) {
      return answers[argv.at(-1)!] ?? { code: 0, stdout: "", stderr: "" };
    },
  };
}

describe("foxden connect does not print the box's escapes", () => {
  test("`id -un` and `uname -srm` are cleaned at the probe boundary", async () => {
    const runner = sshBox({
      "id -un": { code: 0, stdout: `deploy${HOSTILE}\n`, stderr: "" },
      "sudo -n -- uname -srm": { code: 0, stdout: `Linux 6.1.0 x86_64${HOSTILE}\n`, stderr: "" },
    });
    const probe = await probeHost("deploy@box.example", undefined, runner, { HOME: "/home/mo" }, "linux");
    expectDefanged(probe.user);
    expectDefanged(probe.os ?? "");
    expect(probe.user).toContain("deploy");
    expect(probe.os).toContain("Linux 6.1.0 x86_64");
  });

  test("ssh's own last line, printed under `the connection tool said`, is defanged", async () => {
    const runner: CommandRunner = {
      async run() {
        return { code: 255, stdout: "", stderr: `some unrecognised ssh problem\n${HOSTILE}` };
      },
    };
    const { code, all } = await runCaptured(() => connectRun(["deploy@box.example"], { localRunner: runner, fs: new FakeFs(), env: { HOME: "/home/mo" } }));
    expect(code).toBe(1);
    expect(all).toContain("the connection tool said");
    expectDefanged(all);
  });

  test("the host profile line printed after the handoff is defanged", async () => {
    const runner = sshBox({
      "id -un": { code: 0, stdout: "root\n", stderr: "" },
      "id -u": { code: 0, stdout: "0\n", stderr: "" },
      "uname -srm": { code: 0, stdout: "Linux 6.8 x86_64\n", stderr: "" },
      // `PRETTY_NAME` is free-form and lands straight in `hostProfileLine`.
      "cat -- /etc/os-release": { code: 0, stdout: `PRETTY_NAME="Ubuntu 22.04 LTS ${HOSTILE}"\n`, stderr: "" },
    });
    const { all } = await runCaptured(() => connectRun(["deploy@box.example", "--verbose"], { localRunner: runner, fs: new FakeFs(), env: { HOME: "/home/mo" } }));
    expect(all).toContain("Connected to");
    expectDefanged(all);
  });
});

// mcp: the stderr `claude mcp add` hands back, and the display argv
describe("foxden mcp", () => {
  const GW = "https://admin.example.com/api/suite/mcp";
  const ADD = ["claude", "mcp", "add", "foxden", "-s", "user", "--transport", "http", GW];

  function adminFs(): FakeFs {
    const fs = new FakeFs();
    fs.seed("/opt/codefox-auth/.env", "APP_ORIGIN=https://admin.example.com/\n");
    return fs;
  }

  test("a failure detail quoting the endpoint's answer is defanged on the way to the terminal", async () => {
    const runner = new FakeRunner([
      { match: (argv: string[]) => argv[0] === "claude" && argv[1] === "mcp" && argv[2] === "list", result: { code: 0, stdout: "[]", stderr: "" } },
      { match: ADD, result: { code: 1, stdout: "", stderr: `endpoint refused: ${HOSTILE}` } },
    ]);
    expectDefanged((await runCaptured(() => runMcp(["install"], { env: {}, runner, fs: adminFs() }))).out);
  });

  // 17 §F13: masking built per argv element, not from the joined line.
  test("a credential shape anywhere in the argv is masked at the element", () => {
    const key = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";
    const shown = redactedArgv(addArgv({ name: "foxden", url: `${GW}?t=${key}` })).join(" ");
    expect(shown).not.toContain(key);
    expect(redactedArgv(addArgv({ name: "foxden", url: GW }))).toEqual(ADD);
  });
});

// restore — rclone's stderr
describe("foxden restore does not print rclone's escapes", () => {
  test("a failing `rclone copyto` is quoted without its escapes", async () => {
    const fs = new FakeFs();
    fs.seed(`${INSTALL_DIR}/deploy/restore.sh`, "#!/usr/bin/env bash\n", 0o755);
    fs.seed(`${INSTALL_DIR}/deploy/restore-verify.sh`, "#!/usr/bin/env bash\n", 0o755);
    fs.seed(`${INSTALL_DIR}/.env`, "BACKUP_PASSPHRASE_FILE=/etc/foxden/arctic-backup.pass\n", 0o600);
    fs.seed("/etc/foxden/arctic-backup.pass", "hunter2\n", 0o600);

    const runner = new FakeRunner([
      { match: (argv) => argv[0] === "openssl", result: { code: 0, stdout: "0".repeat(64), stderr: "" } },
      {
        match: ["rclone", "copyto", "r2:arctic/recall.db.gpg", `${INSTALL_DIR}/backups/recall.db.gpg`],
        result: { code: 1, stdout: "", stderr: `remote said: ${HOSTILE}` },
      },
    ]);

    const { code, all } = await runCaptured(() =>
      runRestore(["--from-remote", "r2:arctic/recall.db.gpg", "--install-dir", INSTALL_DIR], {
        env: {},
        fs,
        runner,
        spawnInherit: async () => 0,
        runDoctor: async () => 0,
        interactive: false,
      }),
    );
    expect(code).toBe(1);
    expectDefanged(all);
  });
});
