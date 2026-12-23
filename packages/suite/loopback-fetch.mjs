/**
 * Loaded into every product process of the suite container (`node --import`, set by supervisor.mjs): a product's
 * `fetch` to another product's public address is sent straight to that product's port in this same container,
 * instead of out through DNS, TLS and the box's nginx and back in again.
 *
 * Admin's feeds, profile, MCP directives and LLM gateway, the suite events and Admin's MCP gateway into each product
 * are all server-to-server calls between programs of this one container. The supervisor knows each product's public
 * address (its row's `publicOrigin`, read from the product's own env, with any path nginx sends elsewhere such as
 * Fennec's /mcp) and the port behind it, and hands every program the routes as SUITE_LOOPBACK_ORIGINS: a JSON object
 * of public address (an origin, optionally with a path prefix) to `http://127.0.0.1:<port>`, or to null for a path
 * nginx keeps to itself (`allow 127.0.0.1; deny all`), which goes the public way so nginx still decides it.
 *
 * Only the connection changes. The request keeps its URL, so its Host header is still the public name (an MCP
 * server's DNS-rebind check, a product's host checks and a signature over the path see what they saw behind nginx),
 * and it carries the headers every vhost sets: X-Forwarded-Proto, X-Real-IP (the loopback address) and
 * X-Forwarded-For with it appended. Node's fetch is undici: a dispatcher of ours decides each hop, a redirect's
 * included, by that hop's own address, and an undici Agent whose `connect` opens a plain socket to the port carries
 * the ones that match. A hop that matches nothing goes out exactly as before, with nothing added.
 *
 * A call that brings its own `dispatcher` (an SSRF-safe agent with its own limits, on a URL a user gave) is left
 * entirely alone.
 */
import { connect as tcpConnect } from "node:net";

/**
 * The routes from SUITE_LOOPBACK_ORIGINS, longest path first: http(s) addresses to a loopback http port, or to null
 * (the public way). Anything else is dropped.
 */
export function loopbackRoutes(raw) {
  if (!raw) return [];
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const routes = [];
  for (const [from, to] of Object.entries(parsed ?? {})) {
    let source;
    try {
      source = new URL(from);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(source.protocol)) continue;
    const path = source.pathname.replace(/\/+$/, "");
    if (to === null) {
      routes.push({ origin: source.origin, path, port: null });
      continue;
    }
    let target;
    try {
      target = new URL(to);
    } catch {
      continue;
    }
    if (target.protocol !== "http:" || (target.hostname !== "127.0.0.1" && target.hostname !== "localhost")) continue;
    routes.push({ origin: source.origin, path, port: Number(target.port || 80) });
  }
  return routes.sort((a, b) => b.path.length - a.path.length);
}

/**
 * The port `url` is sent to, or null to leave it alone. A path route matches its own path and anything below it;
 * the longest matching route decides, so a null route keeps its path public under a looped origin.
 */
export function routeFor(routes, url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  for (const r of routes) {
    if (r.origin !== parsed.origin) continue;
    if (!r.path || parsed.pathname === r.path || parsed.pathname.startsWith(`${r.path}/`)) return r.port;
  }
  return null;
}

const SET_BY_NGINX = new Set(["x-forwarded-proto", "x-real-ip"]);

/**
 * A dispatch's headers with what nginx would have added: X-Forwarded-Proto and X-Real-IP replaced, the loopback
 * address appended to X-Forwarded-For. Takes undici's forms (an object, a flat [name, value, ...] array, or an array
 * of pairs) and returns an object for an object, a flat array otherwise.
 */
export function withForwarded(headers, protocol) {
  const pairs = [];
  if (Array.isArray(headers)) {
    if (headers.length > 0 && Array.isArray(headers[0])) for (const [k, v] of headers) pairs.push([String(k), v]);
    else for (let i = 0; i + 1 < headers.length; i += 2) pairs.push([String(headers[i]), headers[i + 1]]);
  } else if (headers) {
    for (const [k, v] of Object.entries(headers)) pairs.push([k, v]);
  }
  const kept = pairs.filter(([k]) => !SET_BY_NGINX.has(k.toLowerCase()));
  const xff = kept.findIndex(([k]) => k.toLowerCase() === "x-forwarded-for");
  if (xff >= 0) kept[xff] = [kept[xff][0], `${kept[xff][1]}, 127.0.0.1`];
  else kept.push(["x-forwarded-for", "127.0.0.1"]);
  kept.push(["x-forwarded-proto", protocol], ["x-real-ip", "127.0.0.1"]);
  if (headers && !Array.isArray(headers)) return Object.fromEntries(kept);
  return kept.flat();
}

/**
 * undici's Agent class and Node's own fetch dispatcher; null where they cannot be found. Node 26 (undici 8) keeps
 * them under a second symbol and leaves a wrapper, not an Agent, under the first, which is where Node 24 and older
 * have them.
 */
export function undiciDispatchers() {
  const fallback = globalThis[Symbol.for("undici.globalDispatcher.2")] ?? globalThis[Symbol.for("undici.globalDispatcher.1")];
  const Agent = fallback?.constructor;
  if (typeof Agent !== "function" || typeof fallback.dispatch !== "function") return null;
  return { Agent, fallback };
}

/** One Agent per port, each opening a plain TCP connection to 127.0.0.1:<port> whatever the URL's host and scheme. */
export function loopbackAgents(Agent) {
  const agents = new Map();
  return (port) => {
    let agent = agents.get(port);
    if (!agent) {
      agent = new Agent({
        connect(_options, callback) {
          const socket = tcpConnect(port, "127.0.0.1");
          socket.setNoDelay(true);
          socket.once("connect", () => callback(null, socket));
          socket.once("error", (err) => callback(err, null));
          return socket;
        },
      });
      agents.set(port, agent);
    }
    return agent;
  };
}

/**
 * The dispatcher a looped request travels with: each hop (the first, and every redirect) goes to the port its own
 * address routes to, with nginx's headers, or else to `fallback` (Node's own dispatcher) untouched.
 */
export function loopbackDispatcher(routes, agentFor, fallback) {
  return {
    dispatch(options, handler) {
      const origin = String(options.origin).replace(/\/+$/, "");
      const port = routeFor(routes, `${origin}${options.path ?? "/"}`);
      if (port === null) return fallback.dispatch(options, handler);
      const protocol = new URL(origin).protocol.slice(0, -1);
      return agentFor(port).dispatch({ ...options, headers: withForwarded(options.headers, protocol) }, handler);
    },
    close: () => Promise.resolve(),
    destroy: () => Promise.resolve(),
  };
}

/** `fetch`, with the routes applied. Returns the original when there are no routes. */
export function withLoopback(original, routes, dispatcher) {
  if (routes.length === 0) return original;
  return function fetch(input, init) {
    if (init?.dispatcher) return original(input, init);
    const url = input instanceof Request ? input.url : input instanceof URL ? input.href : String(input);
    if (routeFor(routes, url) === null) return original(input, init);
    return original(input, { ...init, dispatcher });
  };
}

const routes = loopbackRoutes(process.env.SUITE_LOOPBACK_ORIGINS);
if (routes.some((r) => r.port !== null) && typeof globalThis.fetch === "function") {
  // Node creates its fetch's dispatcher on first use: one request that never leaves the process brings it up.
  await globalThis.fetch("data:,").catch(() => {});
  const found = undiciDispatchers();
  if (found) {
    const dispatcher = loopbackDispatcher(routes, loopbackAgents(found.Agent), found.fallback);
    globalThis.fetch = withLoopback(globalThis.fetch, routes, dispatcher);
  }
}
