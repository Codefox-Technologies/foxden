import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createRegistryCheck, sidecarCheck } from "../src/updates/registry-check.ts";
import { answerApply, answerAutoSwitch, readUpdatesStatus } from "../src/updates/status.ts";
import { readBuildStamp } from "../src/updates/build-stamp.ts";
import { requestRestart, requestUpdate, statusHeader, updaterConfigured, updaterLatest, updaterStatus, type UpdaterEndpoint } from "../src/updates/updater-client.ts";

const A = "a".repeat(40);
const B = "b".repeat(40);
const EP: UpdaterEndpoint = { appId: "fennec-updater" };
const ENV = { UPDATER_URL: "http://updater:9010/cgi-bin/", UPDATER_SECRET: "s3cret" };

describe("the updater client is one for every product", () => {
  it("is configured only with both a URL and a secret, whatever the variables are called", () => {
    expect(updaterConfigured(EP, ENV)).toBe(true);
    expect(updaterConfigured(EP, { UPDATER_URL: "http://x" })).toBe(false);
    expect(updaterConfigured({ appId: "x", urlVar: "U", secretVar: "S" }, { U: "http://x", S: "y" })).toBe(true);
  });

  it("makes no network call when unconfigured", async () => {
    const f = vi.fn();
    expect(await updaterStatus(EP, {}, f)).toBeNull();
    expect(await updaterLatest(EP, {}, f)).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });

  it("reads status and latest with the header named for the sidecar's app id", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ state: "idle", auto: { on: true } })));
    expect(await updaterStatus(EP, ENV, f as never)).toEqual({ state: "idle", auto: { on: true } });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://updater:9010/cgi-bin/status");
    expect((init.headers as Record<string, string>)[statusHeader("fennec-updater")]).toBe("s3cret");
    await updaterLatest(EP, ENV, f as never);
    expect((f.mock.calls[1] as unknown as [string])[0]).toBe("http://updater:9010/cgi-bin/latest");
  });

  it("signs /apply for this product's app id, so another product's sidecar would refuse it", async () => {
    const f = vi.fn(async () => new Response(null, { status: 202 }));
    expect(await requestUpdate(EP, A, ENV, f as never)).toEqual({ ok: true });
    const [, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    const h = init.headers as Record<string, string>;
    const payload = `${h["x-codefox-timestamp"]}.fennec-updater./apply.${init.body}`;
    expect(h["x-codefox-signature"]).toBe("sha256=" + createHmac("sha256", "s3cret").update(payload).digest("hex"));
  });

  it("asks for a restart in the signed body, so the flag cannot be added on the way", async () => {
    const f = vi.fn(async () => new Response(null, { status: 202 }));
    expect(await requestRestart(EP, A, ENV, f as never)).toEqual({ ok: true });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://updater:9010/cgi-bin/apply");
    expect(JSON.parse(String(init.body))).toEqual({ tag: A, restart: true });
    const h = init.headers as Record<string, string>;
    const payload = `${h["x-codefox-timestamp"]}.fennec-updater./apply.${init.body}`;
    expect(h["x-codefox-signature"]).toBe("sha256=" + createHmac("sha256", "s3cret").update(payload).digest("hex"));
    // An update's body says nothing of a restart.
    await requestUpdate(EP, A, ENV, f as never);
    expect(JSON.parse(String((f.mock.calls[1] as unknown as [string, RequestInit])[1].body))).toEqual({ tag: A });
  });

  it("refuses a tag that is not a commit before anything leaves the process", async () => {
    const f = vi.fn();
    expect(await requestUpdate(EP, "latest; rm -rf /", ENV, f as never)).toEqual({ ok: false, error: "That is not a version this install can run." });
    expect(f).not.toHaveBeenCalled();
  });
});

describe("sidecarCheck", () => {
  const env = { ...ENV, GIT_SHA: A };
  const answer = (body: unknown) => vi.fn(async () => new Response(JSON.stringify(body)));
  it("says available when the sidecar's :latest is a different commit", async () => {
    const c = await sidecarCheck(EP, env, answer({ latest: B, running: A, checkedAt: "t" }) as never);
    expect(c).toEqual({ state: "available", running: A, latest: B, checkedAt: "t" });
  });
  it("says current on the same commit", async () => {
    expect((await sidecarCheck(EP, env, answer({ latest: A, running: A, checkedAt: "t" }) as never)).state).toBe("current");
  });
  it("carries the sidecar's own sentence when it could not read the registry", async () => {
    const c = await sidecarCheck(EP, env, answer({ latest: null, running: A, checkedAt: "t", error: "nope" }) as never);
    expect(c).toEqual({ state: "unknown", running: A, error: "nope" });
  });
  it("is off when the box's operator set UPDATER_CHECK=0 (the sidecar asked the registry nothing)", async () => {
    expect(await sidecarCheck(EP, env, answer({ latest: null, running: null, checkedAt: "t", off: true }) as never)).toEqual({ state: "off" });
  });
  it("is none, not unknown, with no sidecar paired: nothing could be asked", async () => {
    expect(await sidecarCheck(EP, { GIT_SHA: A }, vi.fn() as never)).toEqual({ state: "none", running: A });
  });
});

describe("createRegistryCheck", () => {
  const cfg = { image: "codefox-x", registryVar: "R", usernameVar: "U", tokenVar: "T", offVar: "OFF" };
  it("never touches the network when its off variable says off", async () => {
    const f = vi.fn();
    expect(await createRegistryCheck(cfg)({ OFF: "OFF", GIT_SHA: A }, f as never)).toEqual({ state: "off" });
    expect(f).not.toHaveBeenCalled();
  });
  it("names the product's own pull variables when the registry refuses them", async () => {
    const f = vi.fn(async () => new Response(null, { status: 401 }));
    const c = await createRegistryCheck(cfg)({ GIT_SHA: A }, f as never);
    expect(c.state === "unknown" && c.error).toContain("U and T");
  });
});

describe("readUpdatesStatus", () => {
  const stamp = readBuildStamp({ GIT_SHA: A, APP_VERSION: "0.2.0", BUILD_NUMBER: "9" });
  const base = { stamp, check: async () => ({ state: "current", running: A, latest: A, checkedAt: "t" }) as const };
  it("reads the automatic-updates state from the sidecar's loop, read-only, when the product keeps no switch", async () => {
    const s = await readUpdatesStatus({ ...base, configured: true, journal: async () => ({ state: "idle", auto: { on: true } }) });
    expect(s.autoUpdate).toBe(true);
    expect(s.autoEditable).toBe(false);
  });
  it("is off and read-only with no sidecar, and never asks for a journal", async () => {
    const journal = vi.fn();
    const s = await readUpdatesStatus({ ...base, configured: false, journal });
    expect(s).toMatchObject({ autoUpdate: false, autoEditable: false, updater: { configured: false, journal: null } });
    expect(journal).not.toHaveBeenCalled();
  });
  it("lets a product that owns its switch say so (Arctic)", async () => {
    const s = await readUpdatesStatus({ ...base, configured: false, journal: async () => null, ownAuto: true });
    expect(s).toMatchObject({ autoUpdate: true, autoEditable: true });
  });
});

describe("answerApply", () => {
  const avail = async () => ({ state: "available", running: A, latest: B, checkedAt: "t" }) as const;
  const request = vi.fn(async () => ({ ok: true }) as const);
  it("refuses everything before acting, and only applies the server's own offer", async () => {
    request.mockClear();
    expect((await answerApply({ body: undefined, configured: true, check: avail, request })).status).toBe(400);
    expect((await answerApply({ body: { tag: B }, configured: false, check: avail, request })).status).toBe(409);
    expect((await answerApply({ body: { tag: "x" }, configured: true, check: avail, request })).status).toBe(400);
    expect((await answerApply({ body: { tag: A }, configured: true, check: avail, request })).status).toBe(409);
    expect(request).not.toHaveBeenCalled();
    expect(await answerApply({ body: { tag: B }, configured: true, check: avail, request })).toEqual({ status: 202, body: { ok: true } });
  });
});

describe("answerAutoSwitch", () => {
  it("refuses turning it on without the sidecar, allows turning it off", async () => {
    const set = vi.fn(async () => {});
    expect((await answerAutoSwitch({ body: { autoUpdate: true }, configured: false, set })).status).toBe(409);
    expect((await answerAutoSwitch({ body: { autoUpdate: "yes" }, configured: true, set })).status).toBe(400);
    expect(set).not.toHaveBeenCalled();
    expect((await answerAutoSwitch({ body: { autoUpdate: false }, configured: false, set })).status).toBe(200);
    expect(set).toHaveBeenCalledWith(false);
  });
});

