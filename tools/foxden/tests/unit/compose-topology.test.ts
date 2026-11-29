import { describe, expect, test } from "bun:test";
import { readEnvValues } from "../../src/env/parse.ts";
import { presentComposeFiles, readComposeEnv } from "../../src/stack/compose.ts";
import { buildPlan } from "../../src/commands/init/plan.ts";
import { recreateAll } from "../../src/commands/domain.ts";
import { enableSidecar, recreateUpdater } from "../../src/updater/enable.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { FakeFs, FakeRunner } from "../support/fake-runner.ts";
import { BOX_FACTS, planOptions } from "../support/plan-inputs.ts";
import { ANSWERS, seededValues } from "../support/seed-ops.ts";
import { fakeCtx } from "../support/exec-ctx.ts";
import { ok } from "../support/ops-box.ts";

const arctic = loadManifest("recall");
const at = arctic.installDir;
const records = [
  ["no profile key", "", ""],
  ["explicitly empty", "COMPOSE_PROFILES=\n", ""],
  ["external proxy", "COMPOSE_PROFILES=updater\n", "updater"],
  ["standalone", "COMPOSE_PROFILES=tls,updater\n", "tls,updater"],
  ["quoted with comment", 'export COMPOSE_PROFILES="updater" # own proxy\n', "updater"],
] as const;

function box(record: string): FakeFs {
  const fs = new FakeFs();
  fs.seed(`${at}/.env`, record);
  fs.seed(`${at}/docker-compose.yml`, "services: {}\n");
  return fs;
}

describe("installed topology survives maintenance", () => {
  test("a missing recorded capacity file refuses before recreating any service", async () => {
    const fs = box("COMPOSE_PROFILES=updater\nCOMPOSE_FILE=docker-compose.yml:docker-compose.single-bot.yml\n");
    const runner = new FakeRunner([{ match: () => true, result: ok() }]);
    await expect(recreateAll(runner, fs, [arctic])).rejects.toThrow("docker-compose.single-bot.yml");
    await expect(recreateUpdater(fs, runner, arctic, at, null)).rejects.toThrow("docker-compose.single-bot.yml");
    expect(runner.calls).toHaveLength(0);
  });

  test("an unreadable capacity record never silently selects the full fleet", async () => {
    const fs = box("");
    const read = fs.readFile.bind(fs);
    fs.readFile = async (p) => { if (p.endsWith("/.env")) throw new Error("permission denied"); return read(p); };
    await expect(presentComposeFiles(fs, at, arctic)).rejects.toThrow("permission denied");
  });

  test("the operator's compose.override.yaml is read last, and only when it is there", async () => {
    const fs = box("COMPOSE_PROFILES=updater\n");
    expect((await presentComposeFiles(fs, at, arctic)).present).not.toContain("compose.override.yaml");
    fs.seed(`${at}/compose.override.yaml`, "services: {}\n");
    expect((await presentComposeFiles(fs, at, arctic)).present.at(-1)).toBe("compose.override.yaml");
  });

  test.each(records)("%s", async (_label, record, expected) => {
    const fs = box(record);
    expect(await readComposeEnv(fs, at)).toEqual({ COMPOSE_PROFILES: expected });
    const runner = new FakeRunner([{ match: () => true, result: ok() }]);
    await recreateAll(runner, fs, [arctic]);
    await recreateUpdater(fs, runner, arctic, at, "a".repeat(40));
    expect(runner.calls).toHaveLength(2);
    expect(runner.calls[0]!.env).toEqual({ COMPOSE_PROFILES: expected });
    expect(runner.calls[1]!.env).toEqual({ COMPOSE_PROFILES: expected, TAG: "a".repeat(40) });
    expect(await fs.readFile(`${at}/.env`)).toBe(record);
  });

  test("enabling the updater reads the newly saved profile without enabling TLS", async () => {
    const fs = box("COMPOSE_PROFILES=\n");
    const runner = new FakeRunner([{ match: () => true, result: ok('{"phase":"idle"}') }]);
    const result = await enableSidecar({
      fs, runner, manifest: arctic, env: readEnvValues(await fs.readFile(`${at}/.env`)),
      envPath: `${at}/.env`, installDir: at, gaps: { profile: true, secret: true, container: true },
      newSecret: "b".repeat(64), tag: null, pollIntervalMs: 0,
    });
    expect(result.ok).toBe(true);
    expect(readEnvValues(await fs.readFile(`${at}/.env`)).get("COMPOSE_PROFILES")).toBe("updater");
    const start = runner.calls.find((c) => c.argv.includes("compose"));
    expect(start?.env).toEqual({ COMPOSE_PROFILES: "updater" });
  });

  test("an unreadable env never falls back to the release's TLS profile", async () => {
    const fs = new FakeFs();
    const runner = new FakeRunner([]);
    await expect(recreateAll(runner, fs, [arctic])).rejects.toThrow();
    await expect(recreateUpdater(fs, runner, arctic, at, null)).rejects.toThrow();
    expect(runner.calls).toHaveLength(0);
  });
});

describe("init preserves the existing proxy on re-run", () => {
  test.each(records)("%s", async (_label, record, expected) => {
    const raw: Record<string, string> = record ? { COMPOSE_PROFILES: record.split("=").slice(1).join("=").trim() } : {};
    const plan = buildPlan(arctic, ANSWERS, { ...BOX_FACTS, envExists: true, envValues: raw }, planOptions(arctic));
    const { ctx } = fakeCtx();
    const calls: Array<{ argv: string[]; env?: Record<string, string> }> = [];
    ctx.mutate = async (argv, opts) => { calls.push({ argv, env: opts?.env }); return ok(); };
    for (const id of ["compose-pull", "compose-up"]) await plan.steps.find((s) => s.id === id)!.execute(ctx);
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.env).toEqual({ COMPOSE_PROFILES: expected });
      expect(call.argv.includes("tls")).toBe(expected.includes("tls"));
    }
    expect(seededValues({ manifest: arctic, current: raw, fresh: false }).COMPOSE_PROFILES).toBeUndefined();
  });

  test("fresh and explicitly forced installs keep the standalone default", () => {
    for (const force of [false, true]) {
      const plan = buildPlan(arctic, ANSWERS, { ...BOX_FACTS, envExists: force, envValues: { COMPOSE_PROFILES: "updater" } }, { ...planOptions(arctic), force });
      expect(plan.steps.find((s) => s.id === "compose-up")!.preview.join(" ")).toContain("--profile tls --profile updater");
    }
    expect(seededValues({ manifest: arctic, current: {}, fresh: true }).COMPOSE_PROFILES).toBe("tls,updater");
  });
});
