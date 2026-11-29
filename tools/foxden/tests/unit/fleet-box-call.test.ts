import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { boxArgv, healthFrom, lastJsonDoc, statusBox, updateBox, UPDATE_TIMEOUT_MS } from "../../src/fleet/box-call.ts";
import { RunnerError } from "../../src/ports/runner.ts";
import { FakeRunner } from "../support/fake-runner.ts";

const BOX = { id: "zed-meet", host: "deploy@198.51.100.77", identity: "/keys/zed", ring: 1 as const, cohort: "zed", products: ["recall"] };
const SHA = "a".repeat(40);

describe("one box, one product, one foxden call", () => {
  test("argv is the client binary with --host/--identity/--product, the command, and --json — never a shell string", () => {
    expect(boxArgv("/usr/local/bin/foxden", BOX, "recall", ["update", "--tag", SHA, "--yes"])).toEqual([
      "/usr/local/bin/foxden", "--host", "deploy@198.51.100.77", "--identity", "/keys/zed", "--product", "recall",
      "update", "--tag", SHA, "--yes", "--json",
    ]);
    const { identity: _, ...noKey } = BOX;
    expect(boxArgv("foxden", noKey, "recall", ["status"])).toEqual(["foxden", "--host", "deploy@198.51.100.77", "--product", "recall", "status", "--json"]);
  });

  test("the last JSON object on stdout is the document; prose above it is ignored", () => {
    expect(lastJsonDoc('warning: stale\n{"v":1,"ok":true,"tag":"x"}\n')).toEqual({ v: 1, ok: true, tag: "x" });
    expect(lastJsonDoc("nothing here\n[1,2]\n")).toBeNull();
    expect(lastJsonDoc("")).toBeNull();
  });

  test("updateBox carries the hour-long timeout and reads the answer; statusBox the same shape", async () => {
    const runner = new FakeRunner([
      { match: (argv) => argv.includes("update"), result: { code: 0, stdout: `{"v":1,"ok":true,"tag":"${SHA}"}\n`, stderr: "" } },
      { match: (argv) => argv.includes("status"), result: { code: 1, stdout: "", stderr: "foxden status: ssh: connect refused\n" } },
    ]);
    const updated = await updateBox(runner, "foxden", BOX, "recall", SHA);
    expect(updated).toEqual({ code: 0, doc: { v: 1, ok: true, tag: SHA }, error: null });
    expect(runner.calls[0]!.timeoutMs).toBe(UPDATE_TIMEOUT_MS);
    const status = await statusBox(runner, "foxden", BOX, "recall");
    expect(status).toEqual({ code: 1, doc: null, error: "no JSON document on stdout (exit 1): foxden status: ssh: connect refused" });
  });

  test("a runner failure (no binary, timeout) is an answer with no code, not a throw", async () => {
    const runner = {
      run: async (argv: string[]) => {
        throw new RunnerError("failed to spawn: foxden", argv, "spawn");
      },
    };
    expect(await statusBox(runner, "foxden", BOX, "recall")).toEqual({ code: null, doc: null, error: "spawn: failed to spawn: foxden" });
    const plain = { run: async () => { throw new Error("boom"); } };
    expect((await statusBox(plain, "foxden", BOX, "recall")).error).toBe("boom");
  });
});

describe("healthFrom folds a status document", () => {
  test("healthy: served version, service count, backup age", () => {
    const doc = {
      v: 1, ok: true, installed: true,
      services: [{ name: "app", state: "running", health: "healthy" }, { name: "caddy", state: "running", health: null }],
      version: { served: SHA, pinned: SHA, inSync: true },
      disk: {}, backup: { scheduled: true, ageHours: 5 },
    };
    expect(healthFrom({ code: 0, doc, error: null })).toEqual({ installed: true, version: SHA, services: 2, unhealthy: 0, backupAgeH: 5, error: null });
  });

  test("unhealthy: a stopped or unhealthy service counts; pinned stands in for an unserved version", () => {
    const doc = {
      ok: true, installed: true,
      services: [{ name: "app", state: "exited", health: null }, { name: "db", state: "running", health: "unhealthy" }, { name: "caddy", state: "running", health: "healthy" }],
      version: { served: null, pinned: "abc", inSync: false }, backup: { scheduled: false },
    };
    expect(healthFrom({ code: 1, doc, error: null })).toMatchObject({ version: "abc", services: 3, unhealthy: 2, backupAgeH: null });
  });

  test("a refusal and a missing document each become the row's error", () => {
    expect(healthFrom({ code: 3, doc: { ok: false, installed: false, error: "not installed\n  → foxden init" }, error: null }))
      .toEqual({ installed: false, version: null, services: 0, unhealthy: 0, backupAgeH: null, error: null });
    expect(healthFrom({ code: 2, doc: { ok: false }, error: null })).toMatchObject({ error: "refused" });
    expect(healthFrom({ code: null, doc: null, error: "spawn: gone" })).toMatchObject({ error: "spawn: gone", version: null });
    expect(healthFrom({ code: 0, doc: { ok: true }, error: null })).toMatchObject({ installed: true, services: 0, version: null });
  });
});
