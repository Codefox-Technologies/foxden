import { describe, expect, it, vi } from "vitest";
import { SUITE_RESTART_QUERY, SUITE_UPDATE_PATH, answerSuiteUpdate, suiteUpdateHeaders, type SuiteUpdateOptions } from "../src/updates/suite-update.ts";
import type { UpdateCheck } from "../src/updates/registry-check.ts";

/**
 * Admin runs a product's update: one signed route per product. What is held here is the door (the feed secret, a
 * fresh timestamp, the method in the signed string) and that an update names no version of the caller's choosing.
 */

const SECRET = "feed-secret-of-at-least-32-characters-x";
const NOW = 1_800_000_000_000;
const STAMP = { version: "abc1234", build: "12", release: "0.1.0.12", builtAt: null } as never;
const available: UpdateCheck = { state: "available", running: "0.1.0.12", latest: "0123456789abcdef0123456789abcdef01234567", checkedAt: "2026-11-11T00:00:00Z" };
const current: UpdateCheck = { state: "current", running: "0123456789abcdef0123456789abcdef01234567", latest: "0123456789abcdef0123456789abcdef01234567", checkedAt: "2026-11-11T00:00:00Z" };

function options(over: Partial<SuiteUpdateOptions> & { check?: UpdateCheck; configured?: boolean } = {}) {
  const request = vi.fn(async () => ({ ok: true }) as const);
  const o: SuiteUpdateOptions = {
    secret: SECRET,
    inputs: { stamp: STAMP, check: async () => over.check ?? available, configured: over.configured ?? true, journal: async () => null },
    request,
    now: () => NOW,
    ...over,
  };
  return { o, request };
}
const call = (method: "GET" | "POST", headers: Record<string, string> = suiteUpdateHeaders(method, SECRET, NOW)) =>
  new Request(`https://product.example${SUITE_UPDATE_PATH}`, { method, headers });

describe("a product's answer to Admin about its updates", () => {
  it("has no route without the feed secret", async () => {
    const { o } = options({ secret: null });
    expect((await answerSuiteUpdate(call("GET"), o)).status).toBe(404);
  });

  it("answers a signed read with what its own Updates page reads", async () => {
    const { o } = options();
    const res = await answerSuiteUpdate(call("GET"), o);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toMatchObject({ check: available, updater: { configured: true } });
  });

  it("installs the newest published build on a signed POST, and the caller names no version", async () => {
    const { o, request } = options();
    const res = await answerSuiteUpdate(call("POST"), o);
    expect(res.status).toBe(202);
    expect(request).toHaveBeenCalledExactlyOnceWith("0123456789abcdef0123456789abcdef01234567");
  });

  it("refuses an update when nothing newer is published, without asking the sidecar", async () => {
    const { o, request } = options({ check: current });
    const res = await answerSuiteUpdate(call("POST"), o);
    expect(res.status).toBe(409);
    expect(request).not.toHaveBeenCalled();
  });

  it("refuses an update on a product that keeps its updater's secret out of the app", async () => {
    const { o, request } = options({ configured: false });
    const res = await answerSuiteUpdate(call("POST"), o);
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/One-click update is not enabled/);
    expect(request).not.toHaveBeenCalled();
  });

  it("refuses a read's signature on an update: the method is signed", async () => {
    const { o, request } = options();
    const res = await answerSuiteUpdate(call("POST", suiteUpdateHeaders("GET", SECRET, NOW)), o);
    expect(res.status).toBe(401);
    expect(request).not.toHaveBeenCalled();
  });

  it("refuses another secret, a stale call and a call with no timestamp", async () => {
    const { o } = options();
    expect((await answerSuiteUpdate(call("GET", suiteUpdateHeaders("GET", "another-secret-of-32-characters-xxxxx", NOW)), o)).status).toBe(401);
    expect((await answerSuiteUpdate(call("GET", suiteUpdateHeaders("GET", SECRET, NOW - 3_600_000)), o)).status).toBe(401);
    expect((await answerSuiteUpdate(call("GET", { accept: "application/json" }), o)).status).toBe(401);
  });
});

describe("Admin asks a product to restart", () => {
  const RUNNING = "fedcba9876543210fedcba9876543210fedcba98";
  const running = { version: RUNNING, build: 12, release: "0.1.0.12", builtAt: null } as never;
  const ask = (headers: Record<string, string> = suiteUpdateHeaders("POST", SECRET, NOW, SUITE_RESTART_QUERY), query = SUITE_RESTART_QUERY) =>
    new Request(`https://product.example${SUITE_UPDATE_PATH}${query}`, { method: "POST", headers });
  const withRestart = (over: Partial<SuiteUpdateOptions> & { configured?: boolean } = {}) => {
    const restart = vi.fn(async () => ({ ok: true }) as const);
    const { o, request } = options({ restart, ...over });
    o.inputs = { ...o.inputs, stamp: over.inputs?.stamp ?? running };
    return { o, request, restart };
  };

  it("restarts the build that is running, and installs nothing", async () => {
    const { o, request, restart } = withRestart();
    const res = await answerSuiteUpdate(ask(), o);
    expect(res.status).toBe(202);
    expect(restart).toHaveBeenCalledExactlyOnceWith(RUNNING);
    expect(request).not.toHaveBeenCalled();
  });

  it("signs the action: an update cannot be replayed as a restart, nor a restart as an update", async () => {
    const { o, request, restart } = withRestart();
    // Signed for an update, sent as a restart.
    expect((await answerSuiteUpdate(ask(suiteUpdateHeaders("POST", SECRET, NOW)), o)).status).toBe(401);
    // Signed for a restart, sent as an update.
    expect((await answerSuiteUpdate(call("POST", suiteUpdateHeaders("POST", SECRET, NOW, SUITE_RESTART_QUERY)), o)).status).toBe(401);
    expect(restart).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it("knows one action, and only on a POST", async () => {
    const { o, restart } = withRestart();
    const other = "?action=shutdown";
    expect((await answerSuiteUpdate(ask(suiteUpdateHeaders("POST", SECRET, NOW, other), other), o)).status).toBe(400);
    const get = new Request(`https://product.example${SUITE_UPDATE_PATH}${SUITE_RESTART_QUERY}`, { method: "GET", headers: suiteUpdateHeaders("GET", SECRET, NOW, SUITE_RESTART_QUERY) });
    expect((await answerSuiteUpdate(get, o)).status).toBe(400);
    expect(restart).not.toHaveBeenCalled();
  });

  it("says why when it cannot: no restart wired, the updater kept from the app, or a build with no version", async () => {
    const none = options();
    none.o.inputs = { ...none.o.inputs, stamp: running };
    expect((await answerSuiteUpdate(ask(), none.o)).status).toBe(404);

    const apart = withRestart({ configured: false });
    const refused = await answerSuiteUpdate(ask(), apart.o);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toContain("foxden restart");
    expect(apart.restart).not.toHaveBeenCalled();

    const unstamped = withRestart({ inputs: { stamp: { version: null, build: null, release: null, builtAt: null }, check: async () => current, configured: true, journal: async () => null } });
    expect((await answerSuiteUpdate(ask(), unstamped.o)).status).toBe(409);
    expect(unstamped.restart).not.toHaveBeenCalled();
  });

  it("passes on the sidecar's own sentence when it refuses", async () => {
    const { o } = withRestart({ restart: async () => ({ ok: false, error: "An update is already running." }) });
    const res = await answerSuiteUpdate(ask(), o);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "An update is already running." });
  });
});
