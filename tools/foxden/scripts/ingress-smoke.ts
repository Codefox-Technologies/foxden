/** Real Caddy routing test using synthetic loopback backends.
 * bun scripts/ingress-smoke.ts /path/to/caddy
 * No Docker daemon, customer credentials, public listener or ACME requests. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { ingressCaddyfile, type ArcticGate } from "../src/commands/init/ingress.ts";

const binary = Bun.argv[2];
if (!binary) throw new Error("Usage: bun scripts/ingress-smoke.ts /path/to/caddy");
const dir = await mkdtemp(join(tmpdir(), "foxden-ingress-"));
const probes: Headers[] = [];
let consoleVisits = 0;
let machineVisits = 0;
const app = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
  const path = new URL(request.url).pathname;
  // Routing fixture only. Real Arctic verifies timestamped HMAC signatures.
  if (["/api/admin/mirror", "/api/admin/members"].includes(path)) {
    machineVisits++;
    return new Response("machine", { status: request.headers.get("X-Test-Machine") === "allowed" ? 200 : 401 });
  }
  if (path === "/api/connect/authz") {
    probes.push(request.headers);
    return new Response(null, { status: request.headers.get("Cookie") === "test-admin=1" ? 200 : 403 });
  }
  if (path === "/api/events") return new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode("data: first\n\n")); },
  }), { headers: { "Content-Type": "text/event-stream" } });
  return new Response("app:" + path);
} });
const consoleBackend = Bun.serve({ hostname: "127.0.0.1", port: 0,
  fetch(request, server) {
    consoleVisits++;
    if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      if (server.upgrade(request)) return;
      return new Response(null, { status: 400 });
    }
    return new Response("console:" + new URL(request.url).pathname);
  },
  websocket: { message(ws, message) { ws.send(message); } },
});
const admin = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("admin") });

async function runGate(gate: ArcticGate): Promise<void> {
  const configFile = join(dir, "Caddyfile");
  await Bun.write(configFile, ingressCaddyfile([
    { host: "meet.example.test", upstreamPort: 3000, arctic: gate },
    { host: "admin.example.test", upstreamPort: 3020 },
  ], "test@example.test"));
  const validation = Bun.spawn([binary!, "validate", "--config", "-", "--adapter", "caddyfile"], { stdin: Bun.file(configFile), stdout: "pipe", stderr: "pipe" });
  assert.equal(await validation.exited, 0, await new Response(validation.stderr).text());
  const adapt = Bun.spawn([binary!, "adapt", "--config", configFile, "--adapter", "caddyfile"], { stdout: "pipe", stderr: "pipe" });
  const json = await new Response(adapt.stdout).text();
  assert.equal(await adapt.exited, 0, await new Response(adapt.stderr).text());
  const portProbe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = portProbe.port!;
  await portProbe.stop(true);
  const config = JSON.parse(json.replaceAll("127.0.0.1:3000", `127.0.0.1:${app.port}`)
    .replaceAll("127.0.0.1:6080", `127.0.0.1:${consoleBackend.port}`)
    .replaceAll("127.0.0.1:3020", `127.0.0.1:${admin.port}`));
  config.admin = { disabled: true };
  for (const server of Object.values(config.apps.http.servers) as Array<Record<string, unknown>>) {
    server.listen = [`127.0.0.1:${port}`];
    server.automatic_https = { disable: true };
  }
  const runtimeFile = join(dir, "caddy.json");
  await Bun.write(runtimeFile, JSON.stringify(config));
  const process = Bun.spawn([binary!, "run", "--config", runtimeFile], { stdout: "pipe", stderr: "pipe" });
  const url = `http://127.0.0.1:${port}`;
  const request = (path: string, headers: Record<string, string> = {}) => fetch(url + path, {
    headers: { Host: "meet.example.test", ...headers }, signal: AbortSignal.timeout(3000),
  });
  try {
    let ready = false;
    for (let i = 0; i < 50; i++) {
      try { await request("/"); ready = true; break; } catch { await Bun.sleep(50); }
    }
    assert.ok(ready, "Caddy did not start");
    assert.equal(await (await request("/", { Host: "admin.example.test" })).text(), "admin");
    for (const path of ["/api/admin/mirror", "/api/admin/members"]) {
      const beforeMachine = machineVisits;
      assert.equal((await request(path)).status, 401);
      assert.equal(machineVisits, beforeMachine + 1, "machine auth must reach the application");
      assert.equal((await request(path + "?cursor=1", { "X-Test-Machine": "allowed" })).status, 200);
    }
    if (gate.kind === "basic") {
      for (const path of ["/", "/api/admin/mirror/", "/api/admin/members/extra", "/api/admin/other", "/api/connect/authz"]) {
        assert.equal((await request(path, { "X-Test-Machine": "allowed" })).status, 401, path);
      }
    }
    const credential: Record<string, string> = gate.kind === "basic"
      ? { Authorization: "Basic " + btoa("arctic:synthetic-test-password"), Cookie: "test-admin=1" }
      : { Cookie: "test-admin=1" };
    const before = consoleVisits;
    if (gate.kind === "basic") {
      assert.equal((await request("/bot-connect/vnc.html", { Authorization: credential.Authorization! })).status, 403);
      assert.equal(consoleVisits, before, "the shared site password must not grant console access");
    }
    assert.equal((await request("/bot-connect/vnc.html")).status, gate.kind === "basic" ? 401 : 403);
    assert.equal(consoleVisits, before, "denied requests reached the console");
    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/bot-connect/socket`, { headers: { Host: "meet.example.test" } });
      const timer = setTimeout(() => { socket.close(); reject(new Error("Denied WebSocket timeout")); }, 3000);
      socket.onopen = () => { clearTimeout(timer); socket.close(); reject(new Error("Unauthenticated WebSocket was admitted")); };
      socket.onerror = () => { clearTimeout(timer); resolve(); };
    });
    assert.equal(consoleVisits, before, "denied WebSocket reached the console");
    assert.equal(await (await request("/bot-connect/vnc.html", credential)).text(), "console:/vnc.html");
    assert.equal(await (await request("/api/health", credential)).text(), "app:/api/health");
    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/bot-connect/socket`, { headers: { Host: "meet.example.test", ...credential } });
      const timer = setTimeout(() => { socket.close(); reject(new Error("WebSocket timeout")); }, 3000);
      socket.onopen = () => socket.send("synthetic-message");
      socket.onmessage = (event) => { clearTimeout(timer); socket.close(); try { assert.equal(event.data, "synthetic-message"); resolve(); } catch (error) { reject(error); } };
      socket.onerror = () => { clearTimeout(timer); reject(new Error("WebSocket failed")); };
    });
    if (gate.kind === "session") {
      assert.ok(probes.length > 0);
      for (const headers of probes) {
        assert.equal(headers.get("Upgrade"), null);
        assert.notEqual(headers.get("Connection")?.toLowerCase(), "upgrade");
      }
    }
    const events = await request("/api/events", credential);
    assert.equal(events.headers.get("Content-Encoding"), null);
    const reader = events.body!.getReader();
    const first = await reader.read();
    assert.match(new TextDecoder().decode(first.value), /data: first/);
    await reader.cancel();
    console.log(`PASS ${gate.kind}: separate sites, exact machine paths, denied console, prefix removal, WebSocket echo, live SSE`);
  } finally {
    process.kill();
    await process.exited;
  }
}

try {
  await runGate({ kind: "session" });
  const hash = await Bun.password.hash("synthetic-test-password", { algorithm: "bcrypt", cost: 4 });
  await runGate({ kind: "basic", user: "arctic", hash });
} finally {
  await Promise.all([app.stop(true), consoleBackend.stop(true), admin.stop(true)]);
  await rm(dir, { recursive: true, force: true });
}
