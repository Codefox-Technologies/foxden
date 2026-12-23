// The suite's loopback preload (../loopback-fetch.mjs), against real HTTP servers: `node --test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loopbackAgents, loopbackDispatcher, loopbackRoutes, routeFor, undiciDispatchers, withForwarded, withLoopback } from "../loopback-fetch.mjs";

const PRELOAD = fileURLToPath(new URL("../loopback-fetch.mjs", import.meta.url));

/** A server that answers with what it saw; `routes` may answer a path itself (a redirect). */
async function echoServer(t, name, routes = {}) {
  const hits = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      hits.push(`${req.headers.host}${req.url}`);
      if (routes[req.url]) return routes[req.url](req, res);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ name, url: req.url, method: req.method, body, headers: req.headers }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  return { port: server.address().port, hits };
}

async function loopbackFetch(routes) {
  await fetch("data:,").catch(() => {});
  const found = undiciDispatchers();
  assert.ok(found, "Node's own fetch exposes its undici dispatcher");
  return withLoopback(globalThis.fetch, routes, loopbackDispatcher(routes, loopbackAgents(found.Agent), found.fallback));
}

const routesOf = (map) => loopbackRoutes(JSON.stringify(map));

test("loopbackRoutes keeps loopback http ports and public (null) paths, longest path first", () => {
  const routes = routesOf({
    "https://crm.example.com": "http://127.0.0.1:3010",
    "https://crm.example.com/collab/": "http://localhost:3100",
    "https://library.example.com/api/ops": null,
    "https://evil.example.com": "http://10.0.0.5:80",
    "ftp://files.example.com": "http://127.0.0.1:21",
    "https://tls.example.com": "https://127.0.0.1:443",
    "not a url": "http://127.0.0.1:1",
  });
  assert.deepEqual(routes, [
    { origin: "https://library.example.com", path: "/api/ops", port: null },
    { origin: "https://crm.example.com", path: "/collab", port: 3100 },
    { origin: "https://crm.example.com", path: "", port: 3010 },
  ]);
  assert.deepEqual(loopbackRoutes(""), []);
  assert.deepEqual(loopbackRoutes("{not json"), []);
});

test("routeFor: the longest matching route decides, a path route covers its own path and below", () => {
  const routes = routesOf({
    "https://crm.example.com": "http://127.0.0.1:3010",
    "https://crm.example.com/collab": "http://127.0.0.1:3100",
    "https://crm.example.com/api/ops": null,
  });
  assert.equal(routeFor(routes, "https://crm.example.com/api/health"), 3010);
  assert.equal(routeFor(routes, "https://crm.example.com/collab"), 3100);
  assert.equal(routeFor(routes, "https://crm.example.com/collab/sse?x=1"), 3100);
  assert.equal(routeFor(routes, "https://crm.example.com/collabx"), 3010, "a longer word is not below the path");
  assert.equal(routeFor(routes, "https://crm.example.com/api/ops/metrics"), null, "a path nginx keeps to itself goes the public way");
  assert.equal(routeFor(routes, "http://crm.example.com/api"), null, "another scheme is another origin");
  assert.equal(routeFor(routes, "https://other.example.com/"), null);
  assert.equal(routeFor(routes, "/relative"), null);
});

test("withForwarded sets what the vhosts set, in each of undici's header forms", () => {
  assert.deepEqual(withForwarded({ "X-Forwarded-For": "203.0.113.9", "x-real-ip": "6.6.6.6", a: "1" }, "https"), {
    "X-Forwarded-For": "203.0.113.9, 127.0.0.1",
    a: "1",
    "x-forwarded-proto": "https",
    "x-real-ip": "127.0.0.1",
  });
  assert.deepEqual(withForwarded(["a", "1", "X-Forwarded-Proto", "http"], "https"), ["a", "1", "x-forwarded-for", "127.0.0.1", "x-forwarded-proto", "https", "x-real-ip", "127.0.0.1"]);
  assert.deepEqual(withForwarded([["a", "1"]], "http"), ["a", "1", "x-forwarded-for", "127.0.0.1", "x-forwarded-proto", "http", "x-real-ip", "127.0.0.1"]);
  assert.deepEqual(withForwarded(undefined, "https"), ["x-forwarded-for", "127.0.0.1", "x-forwarded-proto", "https", "x-real-ip", "127.0.0.1"]);
});

test("an https URL reaches the local port with its own Host, path, method, body and headers", async (t) => {
  const app = await echoServer(t, "app");
  const mcp = await echoServer(t, "mcp");
  const f = await loopbackFetch(routesOf({ "https://crm.example.com": `http://127.0.0.1:${app.port}`, "https://crm.example.com/collab": `http://127.0.0.1:${mcp.port}` }));

  const a = await (await f("https://crm.example.com/api/llm?x=1", { method: "POST", body: "hello", headers: { authorization: "Bearer k" } })).json();
  assert.equal(a.name, "app");
  assert.equal(a.headers.host, "crm.example.com", "the Host header is still the public name");
  assert.equal(a.url, "/api/llm?x=1");
  assert.equal(a.method, "POST");
  assert.equal(a.body, "hello");
  assert.equal(a.headers.authorization, "Bearer k");
  assert.equal(a.headers["x-forwarded-proto"], "https");
  assert.equal(a.headers["x-real-ip"], "127.0.0.1");

  const b = await (await f(new URL("https://crm.example.com/collab"))).json();
  assert.equal(b.name, "mcp", "the path nginx sends elsewhere goes to that program");

  const c = await (await f(new Request("https://crm.example.com/api/events", { method: "PUT", body: '{"n":1}', headers: { "x-sig": "s" } }))).json();
  assert.equal(c.method, "PUT");
  assert.equal(c.body, '{"n":1}');
  assert.equal(c.headers["x-sig"], "s");
});

test("each redirect hop is routed by its own address: to another product's port, or out the public way", async (t) => {
  const other = await echoServer(t, "other");
  const outside = await echoServer(t, "outside");
  const app = await echoServer(t, "app", {
    "/to-other": (_q, res) => res.writeHead(302, { location: "https://other.example.com/landing" }).end(),
    "/to-outside": (_q, res) => res.writeHead(302, { location: `http://127.0.0.1:${outside.port}/elsewhere` }).end(),
  });
  const f = await loopbackFetch(routesOf({ "https://a.example.com": `http://127.0.0.1:${app.port}`, "https://other.example.com": `http://127.0.0.1:${other.port}` }));

  const toOther = await (await f("https://a.example.com/to-other")).json();
  assert.equal(toOther.name, "other");
  assert.equal(toOther.headers.host, "other.example.com");
  assert.deepEqual(app.hits, ["a.example.com/to-other"], "the first product saw only its own hop");

  const toOutside = await (await f("https://a.example.com/to-outside")).json();
  assert.equal(toOutside.name, "outside");
  assert.equal(toOutside.headers["x-real-ip"], undefined, "a hop that leaves the container carries nothing of ours");
  assert.equal(toOutside.headers["x-forwarded-for"], undefined);
});

test("a call with its own dispatcher, an unmatched URL and a public path all go to the original untouched", async () => {
  const calls = [];
  const original = async (input, init) => {
    calls.push({ input, init });
    return new Response("ok");
  };
  const routes = routesOf({ "https://admin.example.com": "http://127.0.0.1:1", "https://admin.example.com/api/ops": null });
  const f = withLoopback(original, routes, { dispatch() {} });
  const own = { dispatch() {} };
  const init = { method: "GET", dispatcher: own };
  await f("https://admin.example.com/a", init);
  assert.equal(calls[0].init, init, "the caller's dispatcher (an SSRF-safe agent) stays");
  await f("https://elsewhere.example.com/a");
  assert.equal(calls[1].init, undefined);
  await f("https://admin.example.com/api/ops/metrics");
  assert.equal(calls[2].init, undefined, "nginx still decides a path it keeps to itself");
  await f("https://admin.example.com/b");
  assert.ok(calls[3].init.dispatcher, "a matched URL travels with the loopback dispatcher");
  assert.equal(withLoopback(original, [], {}), original);
});

test("preloaded with --import, it applies SUITE_LOOPBACK_ORIGINS to the process's own fetch", async (t) => {
  const admin = await echoServer(t, "admin");
  const script = 'const r = await fetch("https://admin.example.com/api/feed"); process.stdout.write(await r.text());';
  const child = await new Promise((resolve) => {
    const out = [];
    const p = spawn(process.execPath, [`--import=${PRELOAD}`, "--input-type=module", "-e", script], {
      env: { ...process.env, SUITE_LOOPBACK_ORIGINS: JSON.stringify({ "https://admin.example.com": `http://127.0.0.1:${admin.port}` }) },
    });
    p.stdout.on("data", (d) => out.push(d));
    p.stderr.pipe(process.stderr);
    p.on("close", (code) => resolve({ code, text: Buffer.concat(out).toString() }));
  });
  assert.equal(child.code, 0);
  const seen = JSON.parse(child.text);
  assert.equal(seen.name, "admin");
  assert.equal(seen.headers.host, "admin.example.com");
  assert.equal(seen.url, "/api/feed");
});
