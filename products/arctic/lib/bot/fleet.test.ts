import { describe, it, expect, afterEach, vi } from "vitest";

// fleet.ts guards itself with `import "server-only"` (it reads BOT_SERVICE_URLS and
// handles the bot secret, so it must never reach a client bundle). That guard is
// Next-only — it isn't resolvable under vitest, which is why the other tested lib/
// modules stay free of it. Stub it so the routing logic below is testable without
// weakening the guard.
vi.mock("server-only", () => ({}));

const { pickDispatch, pickInstances, fleetHealth } = await import("./fleet");

/**
 * Routing is decided entirely by what each instance's /health says, so the tests
 * stub fetch and speak in /health payloads. `worker` + numeric `maxConcurrent` are
 * what probe()'s shape-check demands of a real bot-service — a body missing them
 * is some other server answering on the port.
 */
function health(body: Record<string, unknown>): Record<string, unknown> {
  return { ok: true, worker: "real", maxConcurrent: 4, active: 0, connecting: false, ...body };
}

/** Map each instance URL to its /health body, or "down" to refuse the connection. */
function stubFleet(fleet: Record<string, Record<string, unknown> | "down">) {
  process.env.BOT_SERVICE_URLS = Object.keys(fleet).join(",");
  vi.stubGlobal("fetch", async (input: string | URL) => {
    const body = fleet[String(input).replace(/\/health$/, "")];
    if (!body || body === "down") throw new Error("connect ECONNREFUSED");
    return new Response(JSON.stringify(body), { status: 200 });
  });
}

describe("pickInstances", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.BOT_SERVICE_URLS;
    delete process.env.BOT_SERVICE_URL;
  });

  it("excludes an instance reporting ok:false even when it has capacity free", () => {
    // The incident shape: dead PulseAudio means the box takes no meetings, so it
    // reports maximum free capacity and would otherwise sort to the front.
    stubFleet({
      "http://a:8787": health({ ok: false, audioOk: false, active: 0 }),
      "http://b:8787": health({ active: 3 }),
    });
    return expect(pickInstances()).resolves.toEqual(["http://b:8787"]);
  });

  it("routes healthy instances most-free-first", async () => {
    stubFleet({
      "http://a:8787": health({ active: 3 }), // 1 free
      "http://b:8787": health({ active: 0 }), // 4 free
      "http://c:8787": health({ active: 2 }), // 2 free
    });
    await expect(pickInstances()).resolves.toEqual([
      "http://b:8787",
      "http://c:8787",
      "http://a:8787",
    ]);
  });

  it("treats ok:true with no audioOk as healthy (a pre-rollout instance)", async () => {
    // Rollout safety: an instance still running the build whose /health predates
    // audioOk must keep taking meetings, or deploying this very filter would drop
    // the whole fleet for the length of the rollout.
    const { audioOk, ...noAudioOk } = health({ audioOk: true });
    expect(audioOk).toBe(true); // guard: the field really is absent below
    stubFleet({ "http://old:8787": noAudioOk });
    await expect(pickInstances()).resolves.toEqual(["http://old:8787"]);
  });

  it("treats a missing ok as healthy — only an explicit ok:false takes an instance out", async () => {
    // Unhealthy is a claim the instance has to make; silence isn't consent to drop
    // it. Pairs with the shape-check below, which is what actually rejects bodies
    // that aren't a bot-service at all.
    const { ok, ...noOk } = health({});
    expect(ok).toBe(true); // guard: the field really is absent below
    stubFleet({ "http://a:8787": noOk });
    await expect(pickInstances()).resolves.toEqual(["http://a:8787"]);
  });

  it("rejects a 200 from something that isn't a bot-service", async () => {
    // An unrelated process answering /health on the same port must not be handed
    // a meeting just because it returned 200.
    stubFleet({
      "http://stranger:8787": { ok: true, status: "healthy" }, // no worker/maxConcurrent
      "http://real:8787": health({}),
    });
    await expect(pickInstances()).resolves.toEqual(["http://real:8787"]);
  });

  it("skips unreachable and mid-Connect instances", async () => {
    stubFleet({
      "http://down:8787": "down",
      "http://signing-in:8787": health({ connecting: true }),
      "http://ready:8787": health({}),
    });
    await expect(pickInstances()).resolves.toEqual(["http://ready:8787"]);
  });

  it("returns nothing when no instances are configured", async () => {
    stubFleet({});
    await expect(pickInstances()).resolves.toEqual([]);
  });
});

describe("pickDispatch", () => {
  it("calls a fleet that is up but full all busy", async () => {
    stubFleet({
      "http://a:8787": health({ active: 4 }),
      "http://b:8787": health({ connecting: true }),
    });
    await expect(pickDispatch()).resolves.toEqual({ urls: [], allBusy: true });
  });

  it("does not call an unreachable or broken fleet busy", async () => {
    stubFleet({ "http://a:8787": "down", "http://b:8787": health({ ok: false }) });
    await expect(pickDispatch()).resolves.toEqual({ urls: [], allBusy: false });
  });

  it("is not busy while any instance has a free slot", async () => {
    stubFleet({ "http://a:8787": health({ active: 4 }), "http://b:8787": health({ active: 1 }) });
    await expect(pickDispatch()).resolves.toEqual({ urls: ["http://b:8787"], allBusy: false });
  });

  it("holds the call for retry when free bots' host has no room for it", async () => {
    const busyHost = { memAvailableGb: 0.4, cpuPressure: 10, load1: 3, cpus: 6 };
    stubFleet({ "http://a:8787": health({ active: 0, load: busyHost }), "http://b:8787": health({ active: 1, load: busyHost }) });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(pickDispatch()).resolves.toEqual({ urls: [], allBusy: true });
    expect(warn.mock.calls[0]?.[0]).toMatch(/no bot host has room.*0\.4 GB of memory free/);
    warn.mockRestore();
  });

  it("sends the call to a host with room, and to any bot that reports no load", async () => {
    stubFleet({
      "http://a:8787": health({ active: 0, load: { memAvailableGb: 0.4, cpuPressure: 10, load1: 3, cpus: 6 } }),
      "http://b:8787": health({ active: 2, load: { memAvailableGb: 5, cpuPressure: 3, load1: 1, cpus: 6 } }),
      "http://c:8787": health({ active: 3 }),
    });
    await expect(pickDispatch()).resolves.toEqual({ urls: ["http://b:8787", "http://c:8787"], allBusy: false });
  });
});

describe("fleetHealth", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.BOT_SERVICE_URLS;
    delete process.env.BOT_SERVICE_URL;
  });

  it("summarises reachable instances and free slots for the System panel", async () => {
    stubFleet({
      "http://a:8787": health({ active: 0 }), // 4 free
      "http://b:8787": health({ active: 4 }), // full, still reachable+healthy
      "http://c:8787": "down", // unreachable
    });
    const f = await fleetHealth();
    expect(f.configured).toBe(true);
    expect(f.totals).toEqual({ instances: 3, reachable: 2, freeSlots: 4, capacity: 8 });
    // Order preserved; the down one reports zero capacity.
    expect(f.instances[2]).toMatchObject({ reachable: false, free: 0, capacity: 0 });
  });

  it("counts an ok:false instance as not-reachable-for-work", async () => {
    // Dead media stack: it answers, but it can take no meetings, so it must not
    // inflate the 'up' count an operator reads.
    stubFleet({ "http://a:8787": health({ ok: false, audioOk: false }) });
    const f = await fleetHealth();
    expect(f.totals.reachable).toBe(0);
    expect(f.instances[0]).toMatchObject({ reachable: true, healthy: false });
  });

  it("puts what the box could carry next to the configured fleet, without acting on it", async () => {
    stubFleet({ "http://a:8787": health({ maxConcurrent: 1 }), "http://b:8787": health({ maxConcurrent: 1 }) });
    const host = { cpus: 2, memoryGb: 3.95, source: { cpus: "host", memory: "host" } } as const;
    const f = await fleetHealth(undefined, host);
    expect(f.server).toMatchObject({ recommendedBots: 1, configuredBots: 2, tone: "warning", host });
    expect(f.server.summary).toBe("This server can run about 1 bot at once (limited by CPU). Currently set to 2.");
    // Routing is untouched: both instances still count.
    expect(f.totals.capacity).toBe(2);
  });

  it("reports not-configured when no bot service is set", async () => {
    stubFleet({});
    const f = await fleetHealth();
    expect(f.configured).toBe(false);
    expect(f.totals).toEqual({ instances: 0, reachable: 0, freeSlots: 0, capacity: 0 });
  });
});
