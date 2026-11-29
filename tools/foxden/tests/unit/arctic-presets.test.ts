import { describe, expect, test } from "bun:test";
import { cloud, HOME, pipe, tty, machine, CLOUD, record } from "../support/cloud-harness.ts";
import { FakeFs } from "../support/fake-runner.ts";
import { scriptedAsk } from "../../src/term/ask.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { installCapacity } from "../../src/commands/init/capacity.ts";
import { writeServer, readServer } from "../../src/cloud/workspace.ts";
import { answersFromRent } from "../../src/commands/init/apply.ts";
import { hetzner } from "../../src/cloud/providers/hetzner.ts";

const args = ["create", "--provider", "hetzner", "--products", "arctic", "--region", "nbg1", "--address", "own"];
const token = "TestOnly".repeat(8);
const env = { HOME, HCLOUD_TOKEN: token };
function availability(available = true, architecture = "x86"): typeof fetch {
  return (async (url: Parameters<typeof fetch>[0], opts?: Parameters<typeof fetch>[1]) => {
    expect(String(url)).toBe("https://api.hetzner.cloud/v1/server_types?per_page=50&page=1");
    expect(opts?.redirect).toBe("error");
    expect(opts?.signal).toBeDefined();
    expect((opts?.headers as Record<string, string>).Authorization).toBe(`Bearer ${token}`);
    return Response.json({ server_types: hetzner.types.map((t) => ({ name: t.name, cores: t.vcpu, memory: t.ramGb, disk: t.includedDiskGb, architecture, locations: [{ name: "nbg1", available: t.name.startsWith("cx") ? available : true }], prices: [] })) });
  }) as unknown as typeof fetch;
}

describe("Arctic cloud presets", () => {
  test("Standard is the default; Starter refuses the disk shortfall", async () => {
    expect((await cloud([...args, "--dry-run", "--json"], { fs: new FakeFs() })).doc?.plan).toMatchObject({ type: "cx33", tier: "personal" });
    const starter = await cloud([...args, "--preset", "starter", "--dry-run", "--json"], { fs: new FakeFs() });
    expect(starter.code).toBe(2);
    expect(starter.doc?.error).toContain("CX23 cannot fit");
  });
  test("refuses ambiguous or invalid presets", async () => {
    for (const flags of [["--preset", "unknown"], ["--preset", "team", "--type", "cx43"], ["--preset", "team", "--tier", "fleet"]]) {
      expect((await cloud([...args, ...flags, "--dry-run", "--json"], { fs: new FakeFs() })).code).toBe(2);
    }
  });
  test("the nearby-region default stays inside the chosen preset's locations", async () => {
    const got = await cloud(["create", "--provider", "hetzner", "--products", "arctic", "--address", "own", "--dry-run"], { fs: new FakeFs(), caps: tty(), timeZone: "Asia/Singapore" });
    expect(got.code).toBe(0);
    expect(got.out + got.err).toContain("nbg1");
    expect(got.out + got.err).toContain("cx33");
  });
  test("changing capacity then region keeps the chosen server and tier", async () => {
    const fs = new FakeFs(), m = machine(fs);
    const ask = scriptedAsk(["preset", "team", "where", "nbg1", "rent"]);
    const got = await cloud(["create", "--provider", "hetzner", "--products", "arctic", "--address", "own"], { fs, runner: m.runner, env, caps: tty(), ask, fetch: availability(), init: async () => 0 });
    expect(got.code).toBe(0);
    expect(await readServer(fs, CLOUD, "foxden-arctic")).toMatchObject({ type: "cx43", tier: "fleet", region: "nbg1" });
  });
  test("presets cannot size other products or a different cloud", async () => {
    expect((await cloud(["create", "--provider", "digitalocean", "--products", "arctic", "--region", "fra1", "--preset", "team", "--dry-run", "--json"], { fs: new FakeFs() })).code).toBe(2);
    expect((await cloud(["create", "--provider", "hetzner", "--products", "fennec", "--region", "nbg1", "--preset", "team", "--dry-run", "--json"], { fs: new FakeFs() })).code).toBe(2);
  });
  test("unavailable CX stops before any provision command and prices alternatives", async () => {
    const fs = new FakeFs(), m = machine(fs);
    const got = await cloud([...args, "--yes", "--json"], { fs, runner: m.runner, env, caps: pipe("--yes", "--json"), fetch: availability(false) });
    expect(got.code).toBe(2);
    expect(got.doc?.rented).toBe(false);
    expect(got.doc?.alternatives).toContainEqual({ type: "cpx32", estimateMonthlyUsd: 42.59 });
    expect(got.doc?.error).toContain("No replacement was selected");
    expect(m.calls).toHaveLength(0);
    expect(got.out + got.err).not.toContain(token);
  });
  test("a changed architecture and missing availability fail closed", async () => {
    for (const fetch of [availability(true, "arm"), (async () => Response.json({ server_types: [{ name: "cx33", architecture: "x86" }] })) as unknown as typeof globalThis.fetch]) {
      const fs = new FakeFs(), m = machine(fs);
      expect((await cloud([...args, "--yes", "--json"], { fs, runner: m.runner, env, caps: pipe("--yes", "--json"), fetch })).code).toBe(2);
      expect(m.calls).toHaveLength(0);
    }
  });
  test("availability failure is actionable and cannot leak a provider response or credential", async () => {
    const fs = new FakeFs(), m = machine(fs);
    const got = await cloud([...args, "--yes", "--json"], { fs, runner: m.runner, env, caps: pipe("--yes", "--json"), fetch: (async () => { throw Error(token); }) as unknown as typeof fetch });
    expect(got.code).toBe(1);
    expect(got.doc?.error).toContain("could not verify");
    expect(got.out + got.err).not.toContain(token);
    expect(m.calls).toHaveLength(0);
  });
  test("successful creation persists the tier for a later install", async () => {
    const fs = new FakeFs(), m = machine(fs);
    const got = await cloud([...args, "--yes", "--json"], { fs, runner: m.runner, env, caps: pipe("--yes", "--json"), fetch: availability() });
    expect(got.code).toBe(0);
    const server = await readServer(fs, CLOUD, "foxden-arctic");
    expect(server).toMatchObject({ type: "cx33", tier: "personal" });
    expect(await answersFromRent([], fs, CLOUD, "deploy@203.0.113.7", "2000-01-01", {})).toContain("personal");
  });
  test("the plan can change to Team without offering advanced capacity", async () => {
    const fs = new FakeFs(), m = machine(fs);
    const ask = scriptedAsk(["preset", "team", "rent"]);
    let installArgs: string[] = [];
    const got = await cloud(args, { fs, runner: m.runner, env, caps: tty(), ask, fetch: availability(), init: async (a) => { installArgs = a; return 0; } });
    expect(installArgs.slice(-2)).toEqual(["--tier", "fleet"]);
    expect(got.code).toBe(0);
    expect(got.out + got.err).toContain("Team: 4 simultaneous");
    expect(await readServer(fs, CLOUD, "foxden-arctic")).toMatchObject({ type: "cx43", tier: "fleet" });
  });
  test("ready servers resume without a stock lookup or resizing", async () => {
    const fs = new FakeFs();
    await writeServer(fs, CLOUD, record({ name: "foxden-arctic", provider: "hetzner", type: "cx33", region: "nbg1", products: ["recall"], tier: "personal" }));
    const got = await cloud(["create", "--name", "foxden-arctic", "--address", "own", "--json"], { fs, fetch: (() => { throw Error("no stock lookup for existing VM"); }) as unknown as typeof fetch });
    expect(got.code).toBe(0);
    expect(got.doc?.already).toBe(true);
  });
  test("an unfinished rental cannot silently replace an explicit preset", async () => {
    const fs = new FakeFs();
    await writeServer(fs, CLOUD, record({ name: "foxden-arctic", provider: "hetzner", type: "cx33", region: "nbg1", products: ["recall"], tier: "personal", status: "failed" }));
    const got = await cloud([...args, "--preset", "team", "--dry-run", "--json"], { fs });
    expect(got.code).toBe(2);
    expect(got.doc?.error).toContain("unfinished with a different preset");
  });
  test("a destroyed rental's name can be reused at another capacity", async () => {
    const fs = new FakeFs();
    await writeServer(fs, CLOUD, record({ name: "foxden-arctic", provider: "hetzner", type: "cx33", region: "nbg1", products: ["recall"], tier: "personal", status: "destroyed" }));
    const got = await cloud([...args, "--name", "foxden-arctic", "--preset", "team", "--dry-run", "--json"], { fs });
    expect(got.code).toBe(0);
    expect(got.doc?.plan).toMatchObject({ type: "cx43", tier: "fleet" });
  });
});

describe("Arctic install capacity", () => {
  const m = loadManifest("recall");
  const large = { vcpu: 16, ramGb: 30, freeDiskGb: 280 };
  test("a fresh large server defaults to four; eight is explicit", () => {
    expect(installCapacity(m, large, {}, false)).toEqual({ tier: "fleet" });
    expect(installCapacity(m, large, {}, false, "fleet-8")).toEqual({ tier: "fleet-8" });
    expect(installCapacity(m, large, {}, false, "personal")).toEqual({ tier: "personal" });
  });
  test("existing overlay is preserved and cannot be resized by init", () => {
    const env = { COMPOSE_FILE: "docker-compose.yml:docker-compose.fleet-8.yml" };
    expect(installCapacity(m, large, env, true)).toEqual({ tier: "fleet-8" });
    expect(installCapacity(m, large, env, true, "personal")).toHaveProperty("error");
  });
  test("unknown, unmeasured and undersized capacity are refused", () => {
    expect(installCapacity(m, large, {}, false, "unknown")).toHaveProperty("error");
    expect(installCapacity(m, { vcpu: 4, ramGb: 7.5, freeDiskGb: 65 }, {}, false, "fleet-8")).toHaveProperty("error");
    expect(installCapacity(m, { ...large, vcpu: null }, {}, false, "personal")).toHaveProperty("error");
    expect(installCapacity(loadManifest("fennec"), large, {}, false, "fleet")).toHaveProperty("error");
  });
});
