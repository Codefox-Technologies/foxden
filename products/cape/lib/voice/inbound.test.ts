import { createServer, type IncomingHttpHeaders } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { env } from "@/lib/config/env";
import { planInboundCall } from "./inbound";
import type { InboundContext } from "@/lib/engine/inbound";
vi.mock("@/lib/config/env", () => ({ env: vi.fn() }));
const ctx: InboundContext = { inboxId: 42n, accountSid: "ACtest", callSid: "CAtest", baseUrl: "https://calls.test.invalid",
  attribution: { state: "attributed", numberId: "num_test", tenantId: "tnt_test", clientId: "cli_test", label: "Test", greeting: null } };
function configuration(secret?: string) { vi.mocked(env).mockReturnValue({ CAPE_ENGINE_SECRET: secret, CAPE_ENGINE_PORT: 3319 } as ReturnType<typeof env>); }
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
describe("9N route-to-worker RPC", () => {
  it("refuses an absent shared secret before making a request", async () => {
    configuration(); const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    await expect(planInboundCall(ctx)).rejects.toThrow("engine_rpc_secret_missing");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("sends only the receipt reference over authenticated loopback", async () => {
    configuration("secret");
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ status: "refused", reason: "inbound_replay_unproven" })));
    vi.stubGlobal("fetch", fetcher);
    await planInboundCall(ctx);
    expect(fetcher).toHaveBeenCalledWith("http://127.0.0.1:3319/plan", expect.objectContaining({
      headers: { authorization: "Bearer secret", "content-type": "application/json" }, body: '{"inboxId":"42"}', redirect: "error",
    }));
  });
  it("fails closed on an unavailable worker instead of making a local decision", async () => {
    configuration("secret"); vi.stubGlobal("fetch", vi.fn(async () => new Response("unavailable", { status: 503 })));
    await expect(planInboundCall(ctx)).rejects.toThrow("engine_unavailable");
  });
  it("review F5: an engine with no phone provider says so, over TCP too", async () => {
    configuration("secret"); vi.stubGlobal("fetch", vi.fn(async () => new Response('{"error":"provider_unconfigured"}', { status: 503 })));
    await expect(planInboundCall(ctx)).rejects.toThrow("provider_unconfigured");
  });
  it("bounds a stalled RPC, including an uncertain post-commit response", async () => {
    configuration("secret");
    vi.stubGlobal("fetch", vi.fn((_url, options: RequestInit) => new Promise((_resolve, reject) => {
      options.signal!.addEventListener("abort", () => reject(options.signal!.reason));
    })));
    const start = Date.now();
    await expect(planInboundCall(ctx)).rejects.toThrow();
    expect(Date.now() - start).toBeLessThan(2500);
  });
});

// Review F2 I1: app and engine no longer share a network namespace (the `net` container stranded both when it
// restarted). The RPC goes over a Unix socket on a volume the two share; the bearer secret still authenticates it.
describe("review F2 I1: the RPC over the engine's Unix socket", () => {
  async function engineOnSocket(answer: (path: string) => { status: number; body: string; stall?: boolean }) {
    const dir = mkdtempSync(join(tmpdir(), "cape-rpc-")), socket = join(dir, "engine.sock");
    const seen: { path: string; headers: IncomingHttpHeaders; body: string }[] = [];
    const server = createServer((req, res) => {
      let body = ""; req.on("data", c => { body += c; }); req.on("end", () => {
        seen.push({ path: req.url ?? "", headers: req.headers, body });
        const a = answer(req.url ?? ""); if (a.stall) return;
        res.writeHead(a.status, { "content-type": "application/json" }).end(a.body);
      });
    });
    await new Promise<void>(r => server.listen(socket, r));
    vi.mocked(env).mockReturnValue({ CAPE_ENGINE_SECRET: "secret", CAPE_ENGINE_PORT: 3319, CAPE_ENGINE_SOCKET: socket } as ReturnType<typeof env>);
    return { seen, close: async () => { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); rmSync(dir, { recursive: true, force: true }); } };
  }
  it("sends the receipt reference and the secret over the socket, never TCP", async () => {
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    const engine = await engineOnSocket(() => ({ status: 200, body: JSON.stringify({ status: "refused", reason: "inbound_replay_unproven" }) }));
    try {
      expect(await planInboundCall(ctx)).toEqual({ status: "refused", reason: "inbound_replay_unproven" });
      expect(engine.seen).toEqual([expect.objectContaining({ path: "/plan", body: '{"inboxId":"42"}',
        headers: expect.objectContaining({ authorization: "Bearer secret", "content-type": "application/json" }) })]);
      expect(fetcher).not.toHaveBeenCalled();
    } finally { await engine.close(); }
  });
  it("fails closed on an engine that refuses", async () => {
    const engine = await engineOnSocket(() => ({ status: 503, body: '{"error":"engine_unavailable"}' }));
    try { await expect(planInboundCall(ctx)).rejects.toThrow("engine_unavailable"); expect(engine.seen).toHaveLength(1); }
    finally { await engine.close(); }
  });
  // Review F5: the engine's two named 503s reach the console over the socket as they do over TCP — production's path
  // (F2) said "engine unavailable" for both, so F1's "Reconnecting to the phone system…" never showed there.
  it.each(["phone_system_reconnecting", "provider_unconfigured", "softphone_unconfigured", "agent_connection_unsafe"])("passes the engine's %s through", async code => {
    const engine = await engineOnSocket(() => ({ status: 503, body: JSON.stringify({ error: code }) }));
    try { await expect(planInboundCall(ctx)).rejects.toThrow(code); }
    finally { await engine.close(); }
  });
  it("fails closed when nothing listens on the socket", async () => {
    const engine = await engineOnSocket(() => ({ status: 200, body: "{}" }));
    await engine.close();
    await expect(planInboundCall(ctx)).rejects.toThrow();
  });
  it("bounds a stalled RPC", async () => {
    const engine = await engineOnSocket(() => ({ status: 200, body: "", stall: true }));
    try {
      const start = Date.now();
      await expect(planInboundCall(ctx)).rejects.toThrow();
      expect(Date.now() - start).toBeLessThan(2500);
      expect(engine.seen).toHaveLength(1);
    } finally { await engine.close(); }
  });
});
