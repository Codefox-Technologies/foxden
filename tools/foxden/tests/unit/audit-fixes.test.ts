/**
 * Regressions from the sweep of the CLI — each block names the
 * finding it pins. The sweep's report (36 findings, PR #628) was retired once
 * every row was dispositioned; the test names are its record.
 */
import { describe, expect, test } from "bun:test";
import { expandEquals } from "../../src/term/usage.ts";
import { main } from "../../src/main.ts";
import { kvLine, parseEnv } from "../../src/env/parse.ts";
import { STEPS, readFlagFile } from "../../src/commands/init/steps.ts";
import { curlAuthConfig, run as selfUpdate } from "../../src/commands/self-update.ts";
import { run as status } from "../../src/commands/status.ts";
import { run as update } from "../../src/commands/update.ts";
import { isolatedEnv } from "../support/isolated-env.ts";
import { FakeFs, FakeRunner } from "../support/fake-runner.ts";
import { runCaptured } from "../support/core-run.ts";

const capture = <T>(fn: () => T | Promise<T>) => runCaptured(fn, { eol: true });

describe("argv: --flag=value reaches every parser", () => {
  test("expandEquals splits long valued flags, leaves booleans and everything after -- alone", () => {
    expect(expandEquals(["status", "--install-dir=/x", "--json"])).toEqual(["status", "--install-dir", "/x", "--json"]);
    expect(expandEquals(["--json=1"])).toEqual(["--json=1"]);
    expect(expandEquals(["--origin=fennec=https://crm.example.com"])).toEqual(["--origin", "fennec=https://crm.example.com"]);
    expect(expandEquals(["logs", "--", "--tail=5"])).toEqual(["logs", "--", "--tail=5"]);
    expect(expandEquals(["-x=1", "a=b"])).toEqual(["-x=1", "a=b"]);
  });

  test("the command token is removed by position — a flag value spelled like the command survives", async () => {
    // `update` refuses before it acts here — after argv is parsed. With the old value-filter, `--tag update` lost its value and the refusal was "--tag needs a value".
    // Its own empty config home: with the developer's own saved box folded in
    // as `--host`, this is no longer a laptop refusal and the code changes.
    const { code, err } = await capture(() =>
      main(["bun", "foxden", "update", "--tag", "update", "--non-interactive"], { env: isolatedEnv("audit-fixes") }),
    );
    // A Mac with no box refuses the laptop, a Linux runner has nothing installed
    // — the same exit 3 either way, now that the box is stated rather than
    // inherited. (This read `process.platform === "linux" ? 3 : 2` and passed
    // only on a machine whose `~/.config/foxden` held a connection.)
    expect(code).toBe(3);
    // Either way the refusal is about the BOX, never about `--tag` losing its value to the command token — the point of the test.
    expect(err).not.toContain("--tag needs a value");
  });

  test("the branch above is not a guess: that argv on a Linux box is refused for the box, at exit 3", async () => {
    // The case above goes through `main`, which has no platform seam, so its
    // expectation reads `process.platform`. This pins the OTHER branch deterministically.
    const { code, err } = await capture(() =>
      update(["--tag", "update", "--non-interactive"], { env: {}, runner: new FakeRunner([]), fs: new FakeFs(), platform: "linux" }),
    );
    expect(code).toBe(3);
    expect(err).toContain("no .env at /opt/recall/.env");
    expect(err).not.toContain("--tag needs a value");
  });

  test('an empty command word is refused, and --json still gets one document', async () => {
    // One document on stdout — so nothing from the developer's own config home first.
    const { code, out, err } = await capture(() => main(["bun", "foxden", "", "--json"], { env: isolatedEnv("audit-fixes") }));
    expect(code).toBe(2);
    expect(JSON.parse(out.trim())).toMatchObject({ ok: false });
    expect(err).toContain('"" is not a command');
  });
});

describe(".env: one line is one variable", () => {
  test("CRLF lines are keys, and the \\r never enters the value", () => {
    const lines = parseEnv("FOO=bar\r\nBAZ=qux\r\n# c\r\n");
    expect(lines.map((l) => l.kind)).toEqual(["kv", "kv", "other", "other"]);
    expect(lines[0]).toMatchObject({ key: "FOO", value: "bar" });
  });

  test("a value with a line break is refused before it can become a second variable", () => {
    expect(() => kvLine("ORG_NAME", "Acme\nAUTH_SECRET=evil")).toThrow(/line break/);
    expect(() => kvLine("ORG_NAME", "Acme")).not.toThrow();
  });

  test("the wizard's free-text answers must be one line", () => {
    const orgName = STEPS.find((s) => s.id === "orgName")!;
    expect(orgName.validate("Acme Inc")).toBeNull();
    expect(orgName.validate("Acme\nAUTH_SECRET=evil")).toMatch(/one line/);
  });

  test("a secret read from a file loses every trailing newline, not just one", async () => {
    const fs = new FakeFs();
    const step = STEPS.find((s) => s.id === "registryToken")!;
    fs.seed("/tmp/tok", "supersecret\n\n");
    expect(await readFlagFile(fs, step, "/tmp/tok")).toBe("supersecret");
    fs.seed("/tmp/tok2", "s3cret\r\n");
    expect(await readFlagFile(fs, step, "/tmp/tok2")).toBe("s3cret");
  });
});

describe("self-update: the console's bytes are data", () => {
  test("a token with a line break cannot add a curl directive", () => {
    const cfg = curlAuthConfig("https://admin.example.com/api/cli/release", "abc\ninsecure\nurl = \"https://evil\"", { accept: "application/json" });
    expect(cfg.split("\n").some((l) => l === "insecure")).toBe(false);
    expect(cfg.split("\n").filter((l) => l.startsWith("url = "))).toHaveLength(1);
  });

  test("the checksum line is matched by exact asset name, not by prefix", async () => {
    const DIGEST = "a".repeat(64);
    const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
    const runner = new FakeRunner([
      // A longer-named sibling sorts first in SHA256SUMS; its digest is not ours.
      { match: (a) => a[0] === "grep", result: ok(`${"b".repeat(64)}  foxden-darwin-arm64-musl\n${DIGEST}  foxden-darwin-arm64\n`) },
      { match: (a) => a[0] === "curl", result: ok(JSON.stringify({ tag: "foxden-v0.2.0" }) + "200") },
      { match: (a) => a[0] === "uname" && a[1] === "-s", result: ok("Darwin\n") },
      { match: (a) => a[0] === "uname" && a[1] === "-m", result: ok("arm64\n") },
      { match: (a) => a[0] === "mktemp", result: ok("/tmp/fx\n") },
      { match: (a) => a[0] === "sha256sum", result: { code: 1, stdout: "", stderr: "" } },
      { match: (a) => a[0] === "shasum", result: ok(`${DIGEST}  /tmp/fx/foxden-darwin-arm64\n`) },
      { match: (a) => a[0] === "command", result: { code: 1, stdout: "", stderr: "" } },
      { match: (a) => a[0] === "/usr/local/bin/foxden" && a[1] === "--version", result: ok("0.2.0\n") },
      { match: () => true, result: ok() },
    ]);
    const fs = new FakeFs();
    fs.seed("/home/op/.config/foxden/credentials.json", JSON.stringify({ token: "t", issuer: "https://admin.example.com", email: "op@codefox.ai", expiresAt: "" }));
    // `--allow-unsigned` because this runner stubs `command` (the cosign probe)
    // to exit 1, and an absent cosign is now a refusal. That gate has its own
    // test; this one is about which SHA256SUMS line is read.
    const { code, out } = await capture(() =>
      selfUpdate(["--json", "--allow-unsigned"], { runner, fs, env: { HOME: "/home/op", PATH: "" }, execPath: "/usr/local/bin/foxden", currentVersion: "0.1.0" }),
    );
    expect(code).toBe(0);
    expect(JSON.parse(out.trim())).toMatchObject({ ok: true, updated: true, digest: DIGEST });
  });
});

describe("status: one bad compose line is skipped, not a stack trace", () => {
  test("NDJSON with a garbage line in the middle still reports the other services", async () => {
    const fs = new FakeFs();
    fs.seed("/opt/recall/.env", "TAG=abc\n");
    fs.seed("/opt/recall/docker-compose.yml", "services: {}\n");
    const runner = new FakeRunner([
      {
        match: (a) => a.includes("ps"),
        result: { code: 0, stdout: '{"Service":"app","State":"running","Health":"healthy"}\nnot json at all\n{"Service":"caddy","State":"running"}\n', stderr: "" },
      },
      { match: () => true, result: { code: 0, stdout: "", stderr: "" } },
    ]);
    const fetchImpl = (async () => ({ ok: true, json: async () => ({ ok: true, version: "abc" }) })) as unknown as typeof fetch;
    const { code, out } = await capture(() => status(["--json", "--product", "recall"], { env: {}, runner, fs, fetchImpl, platform: "linux" }));
    expect(code).toBe(0);
    const doc = JSON.parse(out.trim()) as { services: Array<{ name: string }> };
    expect(doc.services.map((s) => s.name)).toEqual(["app", "caddy"]);
  });
});
