/**
 * The socket adapter, on a real unix socket in a temp directory (no port, no network): a request written the way
 * Admin's client writes one reaches the handler with its method, its path and query, its headers in lower case and
 * its body, and the handler's answer goes back as JSON with its status. The signature a client computes over what it
 * sent verifies against what the adapter hands on, which is the one thing a pure test of the handler cannot show.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { listenUnix, type SocketServer } from "../../src/adapters/control-socket.ts";
import { MAX_BODY_BYTES, type ControlRequest } from "../../src/control/contract.ts";
import { createControlService } from "../../src/control/handler.ts";
import { BIN, controlBox, foxden, KEY, signed } from "../support/control-box.ts";

let dir: string | null = null;
let server: SocketServer | null = null;

function socketPath(): string {
  // Short: a unix socket path is capped near 100 bytes.
  dir = mkdtempSync(path.join(tmpdir(), "fxc-"));
  return path.join(dir, "c.sock");
}

afterEach(async () => {
  await server?.stop();
  server = null;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = null;
});

/** One request over the socket, written as a client would. */
async function ask(at: string, req: ControlRequest): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`http://foxden${req.path}`, {
    unix: at,
    method: req.method,
    headers: Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k.replace(/(^|-)([a-z])/g, (_m, dash, c) => dash + c.toUpperCase()), v!])),
    ...(req.method === "GET" ? {} : { body: req.body }),
  } as RequestInit);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe("the control socket", () => {
  test("hands the handler the request as it was sent, and sends its answer back", async () => {
    const at = socketPath();
    const seen: ControlRequest[] = [];
    server = listenUnix(at, async (req) => {
      seen.push(req);
      return { status: 202, body: { ok: true, job: "j1" } };
    });
    const got = await ask(at, { method: "POST", path: "/v1/ops/config-set?x=1", body: '{"params":{}}', headers: { "x-foxden-time": "1", "x-foxden-nonce": "ab", "x-foxden-signature": "cd" } });
    expect(got).toEqual({ status: 202, body: { ok: true, job: "j1" } });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: "POST", path: "/v1/ops/config-set?x=1", body: '{"params":{}}' });
    expect(seen[0]!.headers).toMatchObject({ "x-foxden-time": "1", "x-foxden-nonce": "ab", "x-foxden-signature": "cd" });
  });

  test("the whole service over it: a signed read answers, an unsigned one and a tampered one are refused", async () => {
    const at = socketPath();
    const fox = foxden(() => ({ doc: { boxKey: true, links: [], wired: true } }));
    const now = Date.now();
    const service = createControlService({ key: KEY, bin: BIN, version: "1.2.3", runner: fox.runner, fs: controlBox(), now: () => now, newId: () => "j1", log: async () => undefined });
    server = listenUnix(at, service.handle);
    expect(await ask(at, signed("GET", "/v1/read/links", undefined, { at: now }))).toEqual({ status: 200, body: { ok: true, result: { v: 1, ok: true, boxKey: true, links: [], wired: true } } });
    expect(await ask(at, signed("GET", "/v1/read/status?product=fennec", undefined, { at: now }))).toMatchObject({ status: 200 });
    expect(fox.calls[1]!.words).toEqual(["--agent", "status", "--product", "fennec"]);
    expect(await ask(at, { method: "GET", path: "/v1/info", body: "", headers: {} })).toEqual({ status: 401, body: { ok: false, error: "unauthorized" } });
    const tampered = signed("POST", "/v1/ops/restart", { params: { product: "fennec" } }, { at: now });
    expect(await ask(at, { ...tampered, body: '{"params":{"product":"corsac"}}' })).toEqual({ status: 401, body: { ok: false, error: "unauthorized" } });
    const accepted = await ask(at, signed("POST", "/v1/ops/restart", { params: { product: "fennec" } }, { at: now }));
    expect(accepted).toEqual({ status: 202, body: { ok: true, job: "j1" } });
    await service.idle();
    expect(await ask(at, signed("GET", "/v1/jobs/j1", undefined, { at: now }))).toMatchObject({ status: 200, body: { job: { state: "done", op: "restart" } } });
  });

  test("a handler that throws is one fixed sentence, and a body past the limit never reaches it", async () => {
    const at = socketPath();
    let reached = 0;
    server = listenUnix(at, async (req) => {
      reached++;
      if (req.path === "/boom") throw new Error("secret detail in a stack");
      return { status: 200, body: { ok: true } };
    });
    const boom = await ask(at, { method: "GET", path: "/boom", body: "", headers: {} });
    expect(boom).toEqual({ status: 500, body: { ok: false, error: "the control service could not answer" } });
    const big = await fetch("http://foxden/v1/ops/config-set", { unix: at, method: "POST", body: "x".repeat(MAX_BODY_BYTES + 1) } as RequestInit);
    expect(big.status).toBe(413);
    expect(reached).toBe(1);
  });

  test("a read slower than Bun's 10 s default still answers (the updates read took 12 s on a real box)", async () => {
    const at = socketPath();
    server = listenUnix(at, async () => {
      await Bun.sleep(14_000);
      return { status: 200, body: { ok: true, result: { products: [] } } };
    });
    const got = await ask(at, { method: "GET", path: "/v1/read/updates", body: "", headers: {} });
    expect(got).toEqual({ status: 200, body: { ok: true, result: { products: [] } } });
  }, 25_000);

  test("stop closes it: `closed` resolves, which is what `console serve` waits on", async () => {
    const at = socketPath();
    const s = listenUnix(at, async () => ({ status: 200, body: { ok: true } }));
    let done = false;
    void s.closed.then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);
    await s.stop();
    await s.closed;
    expect(done).toBe(true);
  });
});
