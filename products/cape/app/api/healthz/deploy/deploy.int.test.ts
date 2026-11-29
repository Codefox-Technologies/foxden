import type { Server as HttpServer } from "node:http";
import { createServer, type Server } from "node:net";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * Stage 11 P1d: the updater's health gate must see the engine. `/api/healthz` is served by Next alone, so a new engine
 * that crash-loops still left it reporting the new `version` and the updater called the deploy a success.
 * `/api/healthz/deploy` reports `version` only when the engine answers its loopback `/health` on the same commit and
 * its dispatch is open (takeover recovery finished); otherwise `version: null` (503). And `/api/healthz` gains
 * `liveCalls`, which the deploy workflow reads before it rolls (D39).
 */
const SHA = "a".repeat(40);
const SECRET = "deploy-health-test-secret-0123456789abcdef";
const port = await new Promise<number>(resolve => { const s: Server = createServer().listen(0, "127.0.0.1", () => {
  const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); }); });
process.env.GIT_SHA = SHA;
process.env.CAPE_ENGINE_SECRET = SECRET;
process.env.CAPE_ENGINE_PORT = String(port);
afterAll(() => { delete process.env.GIT_SHA; delete process.env.CAPE_ENGINE_SECRET; delete process.env.CAPE_ENGINE_PORT; });

const { ExecutorGate } = await import("@/lib/executor/lease");
const { listenForDecisions } = await import("@/lib/worker/http");
const { resetDb } = await import("@/lib/test/db");
const { workerFixture } = await import("@/lib/test/worker");
const { persistDelivery } = await import("@/lib/inbox/persist");
const { verificationEvidence } = await import("@/lib/driver/twilio/signature");
const { account, address, callFixture, e } = await import("@/lib/test/calls");
const deploy = await import("./route");
const healthz = await import("../route");

let server: HttpServer | null = null;
async function engineOn(version: string | null) {
  const w = await workerFixture();
  server = await listenForDecisions({ port, secret: SECRET, gate: w.gate, plan: w.plan, version });
}
const read = async () => { const r = await deploy.GET(); return { status: r.status, body: await r.json() as { version: string | null; reason?: string } }; };

beforeEach(async () => { await resetDb(); });
afterEach(async () => {
  if (server) { server.closeAllConnections(); await new Promise<void>(r => server!.close(() => r())); server = null; }
});

describe("stage 11 P1d: /api/healthz/deploy reports the commit only when the engine runs it too", () => {
  it("engine down → version null, 503", async () => {
    expect(await read()).toMatchObject({ status: 503, body: { version: null, reason: "engine_unreachable" } });
  });
  it("engine on another commit → version null", async () => {
    await engineOn("b".repeat(40));
    expect(await read()).toMatchObject({ status: 503, body: { version: null, reason: "engine_version_mismatch" } });
  });
  it("takeover recovery not finished (dispatch closed) → version null", async () => {
    const w = await workerFixture();
    server = await listenForDecisions({ port, secret: SECRET, gate: new ExecutorGate({ ...w.executor, recoveryRequired: true }), plan: w.plan, version: SHA });
    expect(await read()).toMatchObject({ status: 503, body: { version: null, reason: "engine_dispatch_closed" } });
  });
  it("app and engine on the same commit, dispatch open, settled and ticking → the commit", async () => {
    await engineOn(SHA);
    await settled();
    expect(await read()).toMatchObject({ status: 200, body: { version: SHA } });
  });
  it("the engine's /health refuses a caller without the secret", async () => {
    await engineOn(SHA);
    expect((await fetch(`http://127.0.0.1:${port}/health`, { method: "POST", body: "{}" })).status).toBe(403);
  });
});

// Review F2 I2: one good poll is not a healthy engine. An engine that throws on its first real tick, or is OOM-killed by
// the first AI decode, after one poll saw dispatch open, was a "succeeded" update that then crash-looped. The gate now
// also wants the engine up a minute (its executor lease's start) and its tick running (the lease heartbeat it renews
// every second), read from the database, so a dead engine cannot claim either.
const { sql } = await import("@/lib/db/client");
async function settled(startedSecondsAgo = 61, heartbeatSecondsAgo = 0) {
  await sql`UPDATE executor_leases SET started_at = clock_timestamp() - make_interval(secs => ${startedSecondsAgo}),
    heartbeat_at = clock_timestamp() - make_interval(secs => ${heartbeatSecondsAgo}) WHERE state = 'active'`;
}
describe("review F2 I2: the gate wants an engine that has stayed up and is ticking", () => {
  it("up less than a minute → version null, engine_settling", async () => {
    await engineOn(SHA);
    await settled(20, 0);
    expect(await read()).toMatchObject({ status: 503, body: { version: null, reason: "engine_settling" } });
  });
  it("its tick has not renewed the lease for 5 s → version null, engine_not_ticking", async () => {
    await engineOn(SHA);
    await settled(120, 6);
    expect(await read()).toMatchObject({ status: 503, body: { version: null, reason: "engine_not_ticking" } });
  });
  it("its lease is no longer active (another engine took over) → version null", async () => {
    await engineOn(SHA);
    await settled();
    await sql`UPDATE executor_leases SET state = 'stopped', stop_proof = 'process-instance-terminated', stopped_at = clock_timestamp()`;
    expect(await read()).toMatchObject({ status: 503, body: { version: null, reason: "engine_not_ticking" } });
  });
});

describe("review F2 I6: /api/healthz says whether STORAGE_DIR is the recordings volume", () => {
  it("no sentinel → storage.volume false; the sentinel → true", async () => {
    const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { env } = await import("@/lib/config/env");
    const d = mkdtempSync(join(tmpdir(), "cape-healthz-storage-"));
    const was = env().STORAGE_DIR;
    (env() as { STORAGE_DIR: string }).STORAGE_DIR = d;
    try {
      const storage = async () => ((await (await healthz.GET()).json()) as { storage: { volume: boolean } }).storage;
      expect(await storage()).toEqual({ volume: false });
      writeFileSync(join(d, ".cape-volume"), "");
      expect(await storage()).toEqual({ volume: true });
    } finally { (env() as { STORAGE_DIR: string }).STORAGE_DIR = was; rmSync(d, { recursive: true, force: true }); }
  });
});

describe("/api/healthz carries the build stamp", () => {
  it("reports the build said the way a person reads it beside the commit, and keeps the gate's own route untouched", async () => {
    const keep = { BUILD_NUMBER: process.env.BUILD_NUMBER, BUILD_TIME: process.env.BUILD_TIME, APP_VERSION: process.env.APP_VERSION };
    Object.assign(process.env, { BUILD_NUMBER: "143", BUILD_TIME: "2026-11-05T11:45:00Z", APP_VERSION: "0.1.0" });
    try {
      expect(await (await healthz.GET()).json()).toMatchObject({ ok: true, version: SHA, build: 143, release: "0.1.0.143", builtAt: "2026-11-05T11:45:00Z" });
      // The updater's gate (/api/healthz/deploy) reports the commit alone: nothing mechanical reads the stamp.
      const gate = await (await deploy.GET()).json() as Record<string, unknown>;
      expect(gate).not.toHaveProperty("release");
      expect(gate).not.toHaveProperty("build");
    } finally {
      for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  });
});

describe("stage 11 P1d: /api/healthz counts live calls", () => {
  it("a live call counts; at hang-up it drops", async () => {
    const f = await callFixture();
    const live = async () => ((await (await healthz.GET()).json()) as { liveCalls: number }).liveCalls;
    expect(await live()).toBe(0);
    const callSid = "CA" + "7".repeat(32);
    const r = await persistDelivery({ driver: "twilio", eventType: "instruction-request:incoming", stableKey: null, signatureVerified: true,
      verification: verificationEvidence({ valid: true, keyUsed: "current" }, e.BASE_URL, "form"), receivedAt: new Date(),
      contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null,
      rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, CallSid: callSid, To: address, From: "+27820000001", Direction: "inbound" }).toString()) });
    const reply = await f.worker.plan(r.inboxId);
    if (reply.status !== "planned") throw new Error(`fixture refused: ${reply.status}`);
    const room = { FriendlyName: reply.plan.mediaSessionId };
    await f.conferenceEvent({ ...room, CallSid: callSid, ParticipantLabel: reply.plan.legId, StatusCallbackEvent: "participant-join" });
    expect(await live()).toBe(1);
    await f.conferenceEvent({ ...room, CallSid: callSid, ParticipantLabel: reply.plan.legId, StatusCallbackEvent: "participant-leave", ReasonParticipantLeft: "participant_hung_up" });
    await f.conferenceEvent({ ...room, StatusCallbackEvent: "conference-end" });
    expect(await live()).toBe(0);
  });
});

// Review F2 I7 (a): the very first rollout. The engine has no phone account yet (it is saved in Settings → Provider once the
// app is up, D38); it used to refuse to start, so the gate never saw its commit and the updater ended `rollback-failed`.
const { idleWithoutProvider } = await import("@/lib/engine/unconfigured");
const { env: envNow } = await import("@/lib/config/env");
describe("review F2 I7: an engine with no phone account yet", () => {
  const none = { source: "none", credentials: null, accountSid: null, generation: null } as const;
  const complete = { source: "db", credentials: { apiKey: "k", publicKey: "p", texmlAppId: "a", connectionId: "c" }, accountSid: "acct", generation: 1 } as const;

  // Which provider configs count as "no phone account": lib/engine/unconfigured.test.ts.
  it("starts with dispatch closed, passes the gate on an instance that never took a call, and exits once an account is saved", async () => {
    let saved = false;
    const idle = await idleWithoutProvider({ ...envNow(), CAPE_ENGINE_PORT: port, CAPE_ENGINE_SECRET: SECRET, GIT_SHA: SHA },
      { renewMs: 100, pollMs: 50, load: async () => saved ? complete : none });
    try {
      const rpc = (path: string, body: unknown) => fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { authorization: `Bearer ${SECRET}` }, body: JSON.stringify(body) });
      expect(await (await rpc("/health", {})).json()).toMatchObject({ version: SHA, dispatchOpen: false, provider: "unconfigured" });
      expect((await rpc("/plan", { inboxId: "1" })).status).toBe(503); // nothing but `/health`: there is no account to act on
      expect(await read()).toMatchObject({ status: 503, body: { reason: "engine_settling" } });
      await settled(61, 0);
      expect(await read()).toEqual({ status: 200, body: { ok: true, version: SHA, provider: "unconfigured" } });
      // It renews its lease while it waits: the gate's "ticking" is its own, not a fixture's.
      await settled(61, 4);
      await new Promise(resolve => setTimeout(resolve, 300));
      expect(await read()).toMatchObject({ status: 200 });
      saved = true; // the account is saved in Settings → Provider: it exits so that its restart binds it
      expect(await idle.done).toBe("provider_saved");
    } finally { await idle.stop(); }
    expect((await sql<{ state: string }[]>`SELECT state FROM executor_leases`).map(r => r.state)).toEqual(["stopped"]);
  });

  it("an instance that has carried a call is never passed without its account: provider_unconfigured", async () => {
    const f = await callFixture();
    const r = await persistDelivery({ driver: "twilio", eventType: "instruction-request:incoming", stableKey: null, signatureVerified: true,
      verification: verificationEvidence({ valid: true, keyUsed: "current" }, e.BASE_URL, "form"), receivedAt: new Date(),
      contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null,
      rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, CallSid: "CA" + "8".repeat(32), To: address, From: "+27820000001", Direction: "inbound" }).toString()) });
    expect((await f.worker.plan(r.inboxId)).status).toBe("planned");
    server = await listenForDecisions({ port, secret: SECRET, gate: f.worker.gate, plan: f.worker.plan, version: SHA, providerUnconfigured: true });
    await settled();
    expect(await read()).toMatchObject({ status: 503, body: { version: null, reason: "provider_unconfigured" } });
  });
});
