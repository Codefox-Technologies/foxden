import { request, type Server } from "node:http";
import { createServer as createNetServer } from "node:net";
import { chmodSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "@/lib/test/db";
import { workerFixture } from "@/lib/test/worker";
import { listenForDecisions } from "./http";

/**
 * Review F2 I1: the `net` container is gone. App and engine are separate containers on the ordinary compose network,
 * either recreated or restarted in any order, and the engine's RPC listens on a Unix socket in a volume the two share
 * (`/run/cape/engine.sock`). The boundary is the socket's mode (0600, Cape's uid) plus the bearer secret.
 */
const dir = mkdtempSync(join(tmpdir(), "cape-engine-sock-"));
const socket = join(dir, "engine.sock");
let server: Server | null = null;
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });
beforeEach(async () => { await resetDb(); });
afterEach(async () => { if (server) { server.closeAllConnections(); await new Promise<void>(r => server!.close(() => r())); server = null; } });

function post(path: string, body: string, secret?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath: socket, path, method: "POST", headers: secret ? { authorization: `Bearer ${secret}` } : {} }, res => {
      let text = ""; res.on("data", c => { text += c; }); res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
    });
    req.on("error", reject); req.end(body);
  });
}

describe("review F2 I1: the engine's RPC on a Unix socket", () => {
  it("answers over the socket, mode 0600, and still refuses a caller without the secret", async () => {
    const w = await workerFixture();
    server = await listenForDecisions({ port: 0, socket, secret: "socket-test-secret", gate: w.gate, plan: w.plan, version: "abc" });
    expect(statSync(socket).mode & 0o777).toBe(0o600);
    expect((await post("/health", "{}")).status).toBe(403);
    expect(await post("/health", "{}", "socket-test-secret")).toMatchObject({ status: 200, body: expect.stringContaining('"version":"abc"') });
  });
  it("replaces a socket file a dead engine left behind", async () => {
    rmSync(socket, { force: true });
    writeFileSync(socket, "");
    const w = await workerFixture();
    server = await listenForDecisions({ port: 0, socket, secret: "socket-test-secret", gate: w.gate, plan: w.plan });
    expect((await post("/health", "{}", "socket-test-secret")).status).toBe(200);
  });
  it("RV2 M3: never unlinks a socket it may not connect to (EACCES is not a dead engine)", async () => {
    rmSync(socket, { force: true });
    const other = createNetServer();
    await new Promise<void>(r => other.listen(socket, r));
    chmodSync(socket, 0o000);
    try {
      const w = await workerFixture();
      await expect(listenForDecisions({ port: 0, socket, secret: "socket-test-secret", gate: w.gate, plan: w.plan }))
        .rejects.toThrow(/engine_socket_unusable|EACCES/);
      expect(existsSync(socket)).toBe(true);
    } finally { chmodSync(socket, 0o600); await new Promise<void>(r => other.close(() => r())); }
  });
  it("never takes the socket from a live listener", async () => {
    const other = createNetServer();
    await new Promise<void>(r => other.listen(socket, r));
    try {
      const w = await workerFixture();
      await expect(listenForDecisions({ port: 0, socket, secret: "socket-test-secret", gate: w.gate, plan: w.plan }))
        .rejects.toThrow("engine_socket_in_use");
    } finally { await new Promise<void>(r => other.close(() => r())); }
  });
});
