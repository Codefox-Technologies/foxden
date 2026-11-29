import { createServer, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_RESPONSE_MAX_BYTES,
  flattenHeaders,
  isBlocked,
  type LookupFn,
  OutboundBlockedError,
  type OutboundPolicy,
  isNeverAllowed,
  parsePrivateTargets,
  pinnedGet,
  pinnedPost,
  resolveOutboundAddresses,
} from "../src/net/outbound.ts";

/**
 * The suite's outbound SSRF guard. Every case here names the attack it
 * refuses; the three the guard exists for are:
 *
 * - **DNS rebinding.** A hostile name answers public on the check and
 *   private on the connect. The guard resolves ONCE and returns the vetted
 *   addresses so the socket dials exactly those — and refuses the whole
 *   round-robin set if any single answer is private, so an attacker cannot
 *   hide 10.0.0.1 behind a public sibling.
 * - **NAT64 (`64:ff9b::/96`) — a v4 private address in a v6 suit.**
 *   `64:ff9b::a00:1` is 10.0.0.1 translated; nothing in the v4 rules sees
 *   it, so the range is blocked outright. The v4-mapped form
 *   (`::ffff:10.0.0.1`) is the same trick and BlockList catches it against
 *   the v4 rules.
 * - **Redirect to a private address.** No redirect is ever followed: the
 *   POST path returns the 3xx like any other status, and the GET path
 *   (which is the one that would otherwise fetch the Location) hangs up and
 *   refuses, so every destination reached is one that passed this guard.
 *
 * Corsac's policy (http allowed, any port) and Pampas' (https-only in
 * production, hostname-shape refusals) live in the products; both are
 * exercised here as options.
 */

const corsac: OutboundPolicy = { subject: "webhook" };
const pampas: OutboundPolicy = {
  subject: "outbound",
  blockMulticast: true,
  refuseNonPublicHostnames: true,
};

const resolvesTo = (...addrs: Array<{ address: string; family: number }>): LookupFn =>
  async () => addrs;

const neverCalled: LookupFn = async (hostname) => {
  throw new Error(`unexpected DNS lookup for ${hostname}`);
};

describe("isBlocked", () => {
  it("blocks the private, loopback, link-local and reserved v4 ranges", () => {
    for (const a of [
      "0.0.0.0",
      "10.1.2.3",
      "100.64.0.1", // CGNAT
      "127.0.0.1",
      "169.254.169.254", // cloud metadata
      "172.16.0.1",
      "192.0.0.171", // IETF protocol assignments
      "192.168.1.1",
      "198.19.100.5", // benchmarking, upper half of the /15
      "255.255.255.255", // broadcast, inside 240.0.0.0/4
    ])
      expect(isBlocked(a), a).toBe(true);
  });

  it("blocks the v6 loopback, unspecified, ULA and link-local ranges", () => {
    for (const a of ["::", "::1", "fc00::1", "fe80::1"]) expect(isBlocked(a), a).toBe(true);
  });

  it("attack: NAT64 — a v4 private address in a v6 suit", () => {
    // 64:ff9b::/96 is the well-known prefix a NAT64 gateway translates; the
    // low 32 bits are the v4 address, so these reach 10.0.0.1 and 127.0.0.1
    // without ever looking like a v4 address to a v4 rule.
    expect(isBlocked("64:ff9b::a00:1")).toBe(true); // 10.0.0.1
    expect(isBlocked("64:ff9b::7f00:1")).toBe(true); // 127.0.0.1
    expect(isBlocked("64:ff9b::cb00:710a")).toBe(true); // even a public one: the whole /96 goes
  });

  it("attack: a v4-mapped v6 address smuggling a private v4 address", () => {
    expect(isBlocked("::ffff:127.0.0.1")).toBe(true);
    expect(isBlocked("::ffff:10.0.0.1")).toBe(true);
  });

  it("treats an unparseable address as blocked", () => {
    expect(isBlocked("not-an-address")).toBe(true);
    expect(isBlocked("")).toBe(true);
  });

  it("blocks multicast only when the policy asks (Pampas does, Corsac does not)", () => {
    expect(isBlocked("224.0.0.251")).toBe(false); // mDNS
    expect(isBlocked("ff02::1")).toBe(false); // all-nodes
    expect(isBlocked("224.0.0.251", { blockMulticast: true })).toBe(true);
    expect(isBlocked("ff02::1", { blockMulticast: true })).toBe(true);
  });

  it("allows public addresses", () => {
    for (const a of ["203.0.113.10", "8.8.8.8", "2606:4700::1"])
      expect(isBlocked(a), a).toBe(false);
  });
});

describe("resolveOutboundAddresses", () => {
  it("refuses an unparseable URL and a non-http(s) scheme without touching DNS", async () => {
    await expect(
      resolveOutboundAddresses("not a url", { ...corsac, lookup: neverCalled }),
    ).rejects.toThrow("not a valid URL: not a url");
    await expect(
      resolveOutboundAddresses("ftp://example.com/x", { ...corsac, lookup: neverCalled }),
    ).rejects.toThrow("webhook URLs must be http(s)");
    await expect(
      resolveOutboundAddresses("file:///etc/passwd", { ...corsac, lookup: neverCalled }),
    ).rejects.toThrow("webhook URLs must be http(s)");
  });

  it("refuses private IP-literal hosts without touching DNS", async () => {
    for (const host of [
      "127.0.0.1",
      "10.0.0.5",
      "169.254.169.254",
      "[::1]",
      "[fc00::1]",
      "[::ffff:127.0.0.1]",
      "[64:ff9b::7f00:1]",
    ])
      await expect(
        resolveOutboundAddresses(`http://${host}/x`, { ...corsac, lookup: neverCalled }),
        host,
      ).rejects.toThrow(/is not publicly routable/);
  });

  it("resolves a public IP literal to itself, with no DNS call", async () => {
    await expect(
      resolveOutboundAddresses("http://203.0.113.10/hook", { ...corsac, lookup: neverCalled }),
    ).resolves.toEqual([{ address: "203.0.113.10", family: 4 }]);
    await expect(
      resolveOutboundAddresses("https://[2606:4700::1]/hook", { ...corsac, lookup: neverCalled }),
    ).resolves.toEqual([{ address: "2606:4700::1", family: 6 }]);
  });

  it("attack: DNS rebinding — returns the vetted addresses so the caller dials exactly those", async () => {
    // The guard's whole contract: one resolution, handed back. A caller that
    // dials these can never reach an address a second lookup would have
    // answered with.
    await expect(
      resolveOutboundAddresses("https://hooks.example/x", {
        ...corsac,
        lookup: resolvesTo({ address: "203.0.113.10", family: 4 }, { address: "2606:4700::1", family: 6 }),
      }),
    ).resolves.toEqual([
      { address: "203.0.113.10", family: 4 },
      { address: "2606:4700::1", family: 6 },
    ]);
  });

  it("attack: DNS rebinding — ANY private answer in a round-robin set rejects the lot", async () => {
    await expect(
      resolveOutboundAddresses("https://hooks.example/x", {
        ...corsac,
        lookup: resolvesTo({ address: "203.0.113.10", family: 4 }, { address: "10.1.2.3", family: 4 }),
      }),
    ).rejects.toThrow("webhook host resolves to a non-routable address: hooks.example");
  });

  it("attack: NAT64 and v4-mapped answers from DNS are refused like literals", async () => {
    for (const address of ["64:ff9b::a00:1", "::ffff:127.0.0.1"])
      await expect(
        resolveOutboundAddresses("https://hooks.example/x", {
          ...corsac,
          lookup: resolvesTo({ address, family: 6 }),
        }),
        address,
      ).rejects.toThrow(/non-routable address/);
  });

  it("refuses an unresolvable or empty-resolving hostname", async () => {
    const enotfound: LookupFn = async () => {
      throw Object.assign(new Error("queryA ENOTFOUND"), { code: "ENOTFOUND" });
    };
    await expect(
      resolveOutboundAddresses("https://hooks.example/x", { ...corsac, lookup: enotfound }),
    ).rejects.toThrow("webhook host did not resolve: hooks.example");
    await expect(
      resolveOutboundAddresses("https://hooks.example/x", { ...corsac, lookup: resolvesTo() }),
    ).rejects.toThrow("webhook host did not resolve: hooks.example");
  });

  it("throws the policy's own error class, so each product's mapping still keys on it", async () => {
    class SsrfError extends Error {}
    await expect(
      resolveOutboundAddresses("http://127.0.0.1/x", {
        ...corsac,
        newError: (m) => new SsrfError(m),
        lookup: neverCalled,
      }),
    ).rejects.toThrow(SsrfError);
    await expect(
      resolveOutboundAddresses("http://127.0.0.1/x", { ...pampas, lookup: neverCalled }),
    ).rejects.toThrow(OutboundBlockedError);
  });

  it("writes every refusal with the policy's subject", async () => {
    await expect(
      resolveOutboundAddresses("http://127.0.0.1/x", { ...pampas, lookup: neverCalled }),
    ).rejects.toThrow("outbound host is not publicly routable: 127.0.0.1");
  });

  describe("requireHttps / requireDefaultPort (Pampas in production)", () => {
    const prod: OutboundPolicy = { ...pampas, requireHttps: true, requireDefaultPort: true };

    it("refuses plain http and an explicit port", async () => {
      await expect(
        resolveOutboundAddresses("http://hooks.example.com/x", { ...prod, lookup: neverCalled }),
      ).rejects.toThrow("outbound URLs must be https");
      await expect(
        resolveOutboundAddresses("https://hooks.example.com:8443/x", { ...prod, lookup: neverCalled }),
      ).rejects.toThrow("outbound URLs must use the default port");
    });

    it("accepts default-port https", async () => {
      await expect(
        resolveOutboundAddresses("https://hooks.example.com/x", {
          ...prod,
          lookup: resolvesTo({ address: "203.0.113.10", family: 4 }),
        }),
      ).resolves.toEqual([{ address: "203.0.113.10", family: 4 }]);
    });

    it("leaves http and odd ports alone when the policy does not ask (Corsac)", async () => {
      await expect(
        resolveOutboundAddresses("http://hooks.example.com:8080/x", {
          ...corsac,
          lookup: resolvesTo({ address: "203.0.113.10", family: 4 }),
        }),
      ).resolves.toEqual([{ address: "203.0.113.10", family: 4 }]);
    });
  });

  describe("refuseNonPublicHostnames (Pampas)", () => {
    it("refuses single-label hosts and the .internal/.local/.localhost family before any lookup", async () => {
      const called: string[] = [];
      const recording: LookupFn = async (hostname) => {
        called.push(hostname);
        return [{ address: "203.0.113.10", family: 4 }];
      };
      for (const host of ["db", "internal-api", "foo.internal", "printer.local", "x.localhost", "localhost"])
        await expect(
          resolveOutboundAddresses(`http://${host}/x`, { ...pampas, lookup: recording }),
          host,
        ).rejects.toThrow(`outbound host is not publicly resolvable: ${host}`);
      expect(called).toEqual([]);
    });

    it("lets those shapes through when the policy does not ask (Corsac)", async () => {
      await expect(
        resolveOutboundAddresses("http://intranet/x", {
          ...corsac,
          lookup: resolvesTo({ address: "203.0.113.10", family: 4 }),
        }),
      ).resolves.toEqual([{ address: "203.0.113.10", family: 4 }]);
    });
  });

  it("allowPrivate is a test seam that bypasses every refusal", async () => {
    const seam: OutboundPolicy = {
      ...pampas,
      allowPrivate: true,
      requireHttps: true,
      requireDefaultPort: true,
      lookup: resolvesTo({ address: "127.0.0.1", family: 4 }),
    };
    await expect(resolveOutboundAddresses("http://127.0.0.1:1/x", seam)).resolves.toEqual([
      { address: "127.0.0.1", family: 4 },
    ]);
    await expect(resolveOutboundAddresses("http://localhost:1/x", seam)).resolves.toEqual([
      { address: "127.0.0.1", family: 4 },
    ]);
  });
});

describe("flattenHeaders", () => {
  it("joins a multi-valued header with ', ' and drops undefined", () => {
    expect(flattenHeaders({ "x-one": "a", "set-cookie": ["a=1", "b=2"], "x-gone": undefined })).toEqual({
      "x-one": "a",
      "set-cookie": "a=1, b=2",
    });
  });
});

describe("pinnedPost / pinnedGet", () => {
  let servers: Server[] = [];

  function serve(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<number> {
    return new Promise((resolve) => {
      const s = createServer(handler);
      servers.push(s);
      s.listen(0, "127.0.0.1", () => resolve((s.address() as AddressInfo).port));
    });
  }

  afterEach(async () => {
    await Promise.all(
      servers.map(
        (s) =>
          new Promise((r) => {
            s.close(() => r(null));
            s.closeAllConnections();
          }),
      ),
    );
    servers = [];
  });

  it("dials the vetted address while the Host header keeps the URL's hostname", async () => {
    let seen: { method?: string; url?: string; headers?: IncomingHttpHeaders; body?: string } = {};
    const port = await serve((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        seen = {
          method: req.method,
          url: req.url,
          headers: req.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        };
        res.setHeader("x-single", "one");
        res.setHeader("set-cookie", ["a=1", "b=2"]);
        res.writeHead(200);
        res.end("ok");
      });
    });
    const out = await pinnedPost({
      url: new URL(`http://hooks.example.com:${port}/hook?a=1`),
      address: "127.0.0.1", // the vetted address the guard handed back
      headers: { "content-type": "application/json", "x-event": "e1" },
      body: '{"k":1}',
      timeoutMs: 5_000,
      timeoutLabel: "webhook delivery",
    });
    expect(out.status).toBe(200);
    expect(out.body).toBe("ok");
    expect(out.headers["x-single"]).toBe("one");
    expect(out.headers["set-cookie"]).toBe("a=1, b=2");
    expect(seen.method).toBe("POST");
    expect(seen.url).toBe("/hook?a=1");
    expect(seen.headers?.host).toBe(`hooks.example.com:${port}`);
    expect(seen.headers?.["content-type"]).toBe("application/json");
    expect(seen.body).toBe('{"k":1}');
  });

  it("attack: redirect to a private address — POST returns the 3xx and never follows it", async () => {
    let requests = 0;
    const port = await serve((_req, res) => {
      requests += 1;
      res.writeHead(302, { location: "http://127.0.0.1:1/elsewhere" });
      res.end();
    });
    const out = await pinnedPost({
      url: new URL(`http://hooks.example.com:${port}/hook`),
      address: "127.0.0.1",
      headers: {},
      body: "",
      timeoutMs: 5_000,
      timeoutLabel: "webhook delivery",
    });
    expect(out.status).toBe(302);
    expect(out.headers.location).toBe("http://127.0.0.1:1/elsewhere");
    await new Promise((r) => setTimeout(r, 50));
    expect(requests).toBe(1); // the Location was never fetched
  });

  it("attack: redirect to a private address — GET refuses it rather than following", async () => {
    const port = await serve((_req, res) => {
      res.writeHead(301, { location: "http://169.254.169.254/latest/meta-data/" });
      res.end();
    });
    await expect(
      pinnedGet({
        url: new URL(`http://docs.example.com:${port}/brief`),
        address: "127.0.0.1",
        headers: {},
        timeoutMs: 5_000,
        timeoutLabel: "outbound request",
        refuseRedirects: () => new OutboundBlockedError("outbound redirects are not allowed"),
      }),
    ).rejects.toThrow("outbound redirects are not allowed");
  });

  it("caps the response at exactly maxBytes and hangs up on the endpoint", async () => {
    let closed = false;
    const port = await serve((_req, res) => {
      res.on("close", () => {
        closed = true;
      });
      res.writeHead(200);
      res.write(Buffer.alloc(70 * 1024, 0x61)); // never ended — only the cap can settle this
    });
    const out = await pinnedPost({
      url: new URL(`http://hooks.example.com:${port}/hook`),
      address: "127.0.0.1",
      headers: {},
      body: "",
      timeoutMs: 5_000,
      timeoutLabel: "webhook delivery",
    });
    expect(Buffer.byteLength(out.body)).toBe(DEFAULT_RESPONSE_MAX_BYTES);
    await vi.waitFor(() => expect(closed).toBe(true));
  });

  it("rejects at the overall deadline, in the caller's words", async () => {
    const port = await serve(() => {
      // hold the request open forever
    });
    await expect(
      pinnedPost({
        url: new URL(`http://hooks.example.com:${port}/hook`),
        address: "127.0.0.1",
        headers: {},
        body: "x",
        timeoutMs: 200,
        timeoutLabel: "webhook delivery",
      }),
    ).rejects.toThrow("webhook delivery timed out after 200 ms");
    await expect(
      pinnedGet({
        url: new URL(`http://hooks.example.com:${port}/hook`),
        address: "127.0.0.1",
        headers: {},
        timeoutMs: 200,
        timeoutLabel: "outbound request",
      }),
    ).rejects.toThrow("outbound request timed out after 200 ms");
  });
});

/**
 * An operator's private-target list (agent events to an agent on the same box). Off by default; allows only what it
 * names; never link-local or cloud metadata, whatever it names or whatever a name resolves to.
 */
describe("operator private targets", () => {
  const to = (...addresses: string[]): LookupFn => async () =>
    addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  const events = (list: string): OutboundPolicy => {
    const { targets, problems } = parsePrivateTargets(list);
    expect(problems).toEqual([]);
    return { subject: "event subscription URL", requireHttps: true, privateTargets: targets ?? undefined };
  };

  it("is off without a list: a private address and plain http stay refused", async () => {
    const off: OutboundPolicy = { subject: "event subscription URL", requireHttps: true };
    await expect(resolveOutboundAddresses("https://10.0.0.5/h", off)).rejects.toBeInstanceOf(OutboundBlockedError);
    await expect(resolveOutboundAddresses("http://agent/h", { ...off, lookup: to("10.0.0.5") })).rejects.toThrow("must be https");
    expect(parsePrivateTargets("").targets).toBeNull();
    expect(parsePrivateTargets(undefined).targets).toBeNull();
  });

  it("allows a named CIDR, over http, and nothing outside it", async () => {
    const policy = events("10.0.0.0/24");
    await expect(resolveOutboundAddresses("http://10.0.0.5:8080/h", policy)).resolves.toEqual([{ address: "10.0.0.5", family: 4 }]);
    await expect(resolveOutboundAddresses("http://10.0.1.5/h", policy)).rejects.toThrow("not publicly routable");
    await expect(resolveOutboundAddresses("http://172.18.0.2/h", policy)).rejects.toThrow("not publicly routable");
  });

  it("allows a named host, or a name resolving wholly inside a named range, and nothing else", async () => {
    const byName = events("agent");
    await expect(resolveOutboundAddresses("http://agent/h", { ...byName, lookup: to("172.18.0.9") })).resolves.toHaveLength(1);
    // A name nobody listed that resolves private is the SSRF the guard exists for.
    await expect(resolveOutboundAddresses("http://other/h", { ...byName, lookup: to("172.18.0.9") })).rejects.toThrow("non-routable");
    const byRange = events("172.18.0.0/16");
    await expect(resolveOutboundAddresses("http://other/h", { ...byRange, lookup: to("172.18.0.9") })).resolves.toHaveLength(1);
    await expect(resolveOutboundAddresses("http://other/h", { ...byRange, lookup: to("172.18.0.9", "10.0.0.1") })).rejects.toThrow("non-routable");
  });

  it("gives plain http to private targets only: a public host still needs https", async () => {
    const policy = events("agent");
    await expect(resolveOutboundAddresses("http://agent/h", { ...policy, lookup: to("93.184.216.34") })).rejects.toThrow("must be https");
    await expect(resolveOutboundAddresses("https://agent/h", { ...policy, lookup: to("93.184.216.34") })).resolves.toHaveLength(1);
  });

  it("never reaches link-local or cloud metadata, listed or not, literal or by name", async () => {
    for (const list of ["169.254.0.0/16", "169.254.169.254", "fe80::/10", "10.0.0.0/8", "100.64.0.0/10", "agent"]) {
      const { targets, problems } = parsePrivateTargets(list);
      const policy: OutboundPolicy = { subject: "event subscription URL", requireHttps: true, privateTargets: targets ?? undefined };
      for (const meta of ["169.254.169.254", "169.254.170.2", "fe80::1", "fd00:ec2::254", "100.100.100.200", "64:ff9b::a9fe:a9fe", "::ffff:169.254.169.254"]) {
        const host = meta.includes(":") ? `[${meta}]` : meta;
        await expect(resolveOutboundAddresses(`http://${host}/latest/meta-data`, policy)).rejects.toBeInstanceOf(OutboundBlockedError);
        await expect(resolveOutboundAddresses("http://agent/h", { ...policy, lookup: to(meta) })).rejects.toBeInstanceOf(OutboundBlockedError);
        // A round-robin set hiding one metadata answer among allowed ones is refused whole.
        await expect(resolveOutboundAddresses("http://agent/h", { ...policy, lookup: to("10.0.0.5", meta) })).rejects.toBeInstanceOf(OutboundBlockedError);
      }
      // Naming metadata is itself refused at parse, so it cannot be mistaken for working.
      if (list.startsWith("169.254") || list.startsWith("fe80")) expect(problems.length).toBe(1);
    }
    expect(isNeverAllowed("169.254.169.254")).toBe(true);
    expect(isNeverAllowed("10.0.0.5")).toBe(false);
  });

  it("refuses a list that is malformed or wider than a private block, rather than reading it loosely", () => {
    for (const bad of ["0.0.0.0/0", "10.0.0.0/4", "::/0", "10.0.0.0/33", "http://agent", "bad host!", "10.0.0.0/8/9", "a_b"]) {
      const r = parsePrivateTargets(bad);
      expect(r.targets).toBeNull();
      expect(r.problems.length).toBeGreaterThan(0);
    }
    const ok = parsePrivateTargets("10.0.0.0/8, 192.168.1.5 agent  fd12:3456::/48,Agent.Internal");
    expect(ok.problems).toEqual([]);
    expect([...ok.targets!.hosts]).toEqual(["agent", "agent.internal"]);
  });
});
