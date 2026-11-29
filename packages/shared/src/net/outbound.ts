import { lookup as dnsLookup } from "node:dns/promises";
import { type IncomingHttpHeaders, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";

/**
 * The suite's outbound SSRF guard and address-pinned HTTP, written once.
 * Corsac's webhook delivery and Pampas' destinations had a copy each; the
 * differences between them (protocol/port strictness, hostname-shape
 * refusals, the multicast ranges, the error class and the wording of the
 * refusals) are POLICY and arrive here as arguments — this module reads no
 * environment and knows no product.
 *
 * The shape of the guard is the point: resolve ONCE, vet every returned
 * address, and hand the caller the vetted set so the socket dials exactly
 * those. fetch() cannot be address-pinned in this runtime, so its second,
 * independent DNS lookup would reopen the rebinding TOCTOU the guard
 * exists to close.
 */

/** Never buffer more than this from an endpoint's response, unless told otherwise. */
export const DEFAULT_RESPONSE_MAX_BYTES = 64 * 1024;

/** Default error for a refused URL. Products subclass it to keep their own mapping. */
export class OutboundBlockedError extends Error {}

export interface ResolvedAddress {
  address: string;
  family: number;
}

export type LookupFn = (
  hostname: string,
  opts: { all: true },
) => Promise<ResolvedAddress[]>;

export const defaultLookup: LookupFn = (hostname, opts) => dnsLookup(hostname, opts);

/**
 * Address ranges an outbound request must never reach. BlockList matches
 * v4-mapped v6 addresses (::ffff:10.0.0.1) against the v4 rules, closing
 * that bypass.
 */
const RANGES: Array<[string, number, "ipv4" | "ipv6", string]> = [
  ["0.0.0.0", 8, "ipv4", '"this network" incl. the unspecified address'],
  ["10.0.0.0", 8, "ipv4", "RFC1918"],
  ["100.64.0.0", 10, "ipv4", "CGNAT"],
  ["127.0.0.0", 8, "ipv4", "loopback"],
  ["169.254.0.0", 16, "ipv4", "link-local / cloud metadata"],
  ["172.16.0.0", 12, "ipv4", "RFC1918"],
  ["192.0.0.0", 24, "ipv4", "IETF protocol assignments (incl. NAT64 discovery)"],
  ["192.168.0.0", 16, "ipv4", "RFC1918"],
  ["198.18.0.0", 15, "ipv4", "benchmarking (RFC 2544)"],
  ["240.0.0.0", 4, "ipv4", "reserved for future use, incl. 255.255.255.255"],
  ["::", 128, "ipv6", "unspecified"],
  ["::1", 128, "ipv6", "loopback"],
  ["64:ff9b::", 96, "ipv6", "NAT64 — a v4 private address in a v6 suit"],
  ["fc00::", 7, "ipv6", "ULA"],
  ["fe80::", 10, "ipv6", "link-local"],
];

/** Multicast is an opt-in: Corsac's guard shipped without it, Pampas' with it. */
const MULTICAST_RANGES: Array<[string, number, "ipv4" | "ipv6", string]> = [
  ["224.0.0.0", 4, "ipv4", "multicast"],
  ["ff00::", 8, "ipv6", "multicast"],
];

function blockListOf(ranges: Array<[string, number, "ipv4" | "ipv6", string]>): BlockList {
  const list = new BlockList();
  for (const [net, prefix, family] of ranges) list.addSubnet(net, prefix, family);
  return list;
}

const PRIVATE_RANGES = blockListOf(RANGES);
const PRIVATE_RANGES_WITH_MULTICAST = blockListOf([...RANGES, ...MULTICAST_RANGES]);

/** True when `address` is unparseable or falls in a private/special range. */
export function isBlocked(address: string, opts: { blockMulticast?: boolean } = {}): boolean {
  const family = isIP(address);
  if (family === 0) return true; // unparseable — never deliverable
  const list = opts.blockMulticast ? PRIVATE_RANGES_WITH_MULTICAST : PRIVATE_RANGES;
  return list.check(address, family === 6 ? "ipv6" : "ipv4");
}

/**
 * What a product allows. `subject` is the noun every refusal message is
 * written with ("webhook" in Corsac, "outbound" in Pampas), and `newError`
 * is the class the product's error mapping keys on. Everything else is a
 * refusal one product makes and the other does not; env reads (an
 * allow-private test seam, NODE_ENV) belong to the caller.
 */
export interface OutboundPolicy {
  subject: string;
  newError?: (message: string) => Error;
  /** Test seam: resolve with no refusals at all. */
  allowPrivate?: boolean;
  /** Add the multicast ranges to the block list. */
  blockMulticast?: boolean;
  /** Refuse anything but https (instead of allowing http too). */
  requireHttps?: boolean;
  /** Refuse an explicit port. */
  requireDefaultPort?: boolean;
  /** Refuse single-label hosts and the .internal/.local/.localhost family. */
  refuseNonPublicHostnames?: boolean;
  /**
   * An operator's explicit exceptions to the private-range refusal (see {@link parsePrivateTargets}).
   * Absent: no exception. Present: an address in the private ranges is let through only when the
   * operator named it, and plain http is let through only to such an address. Never reaches the
   * {@link NEVER_ALLOWED} ranges, whatever the list says.
   */
  privateTargets?: PrivateTargets;
  lookup?: LookupFn;
}

/**
 * Ranges no operator setting can open: link-local and cloud metadata (169.254.0.0/16, fe80::/10, AWS's IPv6
 * metadata block, Alibaba's 100.100.100.200), the unspecified and reserved blocks, multicast, and NAT64
 * (a private or metadata v4 address in a v6 suit).
 */
const NEVER_ALLOWED = blockListOf([
  ["0.0.0.0", 8, "ipv4", "this network"],
  ["100.100.100.200", 32, "ipv4", "Alibaba Cloud metadata"],
  ["169.254.0.0", 16, "ipv4", "link-local / cloud metadata"],
  ["224.0.0.0", 4, "ipv4", "multicast"],
  ["240.0.0.0", 4, "ipv4", "reserved"],
  ["::", 128, "ipv6", "unspecified"],
  ["64:ff9b::", 96, "ipv6", "NAT64"],
  ["fd00:ec2::", 32, "ipv6", "AWS IPv6 metadata"],
  ["fe80::", 10, "ipv6", "link-local"],
  ["ff00::", 8, "ipv6", "multicast"],
]);

/** True when no setting may ever open `address`. Unparseable counts as never. */
export function isNeverAllowed(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  return NEVER_ALLOWED.check(address, family === 6 ? "ipv6" : "ipv4");
}

/** The private hosts and ranges an operator named. Build it with {@link parsePrivateTargets}. */
export interface PrivateTargets {
  readonly hosts: ReadonlySet<string>;
  /** Whether `address` is inside one of the named IPs or CIDRs. */
  matches(address: string): boolean;
}

const HOSTNAME = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

/**
 * Reads an operator's list (comma or whitespace separated) of private hosts: an IP, a CIDR, or a host
 * name. Anything else, a range wider than a private block could be (IPv4 below /8, IPv6 below /7), or
 * an entry inside {@link NEVER_ALLOWED}, is a problem, never silently dropped: a list that quietly
 * allows less (or more) than the operator wrote is worse than a refused start. An empty list is no
 * targets (`targets: null`).
 */
export function parsePrivateTargets(raw: string | undefined): { targets: PrivateTargets | null; problems: string[] } {
  const entries = (raw ?? "").split(/[\s,]+/).filter(Boolean);
  if (entries.length === 0) return { targets: null, problems: [] };
  const problems: string[] = [];
  const hosts = new Set<string>();
  const list = new BlockList();
  for (const entry of entries) {
    const [head, prefixText, ...extra] = entry.split("/");
    const literal = head!.replace(/^\[|\]$/g, "");
    const family = isIP(literal);
    if (extra.length > 0) {
      problems.push(`${entry}: not an address, a CIDR or a host name`);
    } else if (family !== 0) {
      const kind = family === 6 ? "ipv6" : "ipv4";
      const max = family === 6 ? 128 : 32;
      const min = family === 6 ? 7 : 8;
      const prefix = prefixText === undefined ? max : /^\d{1,3}$/.test(prefixText) ? Number(prefixText) : NaN;
      if (!(prefix >= min && prefix <= max)) {
        problems.push(`${entry}: a range must be /${min} to /${max} (a private block, never a public one)`);
      } else if (NEVER_ALLOWED.check(literal, kind)) {
        problems.push(`${entry}: link-local and cloud metadata addresses can never be allowed`);
      } else {
        list.addSubnet(literal, prefix, kind);
      }
    } else if (prefixText === undefined && HOSTNAME.test(entry.toLowerCase())) {
      hosts.add(entry.toLowerCase());
    } else {
      problems.push(`${entry}: not an address, a CIDR or a host name`);
    }
  }
  if (problems.length > 0) return { targets: null, problems };
  return {
    targets: {
      hosts,
      matches: (address) => {
        const family = isIP(address);
        return family !== 0 && list.check(address, family === 6 ? "ipv6" : "ipv4");
      },
    },
    problems: [],
  };
}

/**
 * Whether the operator's list lets `host` (as written in the URL, lower-cased, no brackets) reach `address`.
 * A literal needs its address in a named range; a name needs to be named, or to resolve into a named range.
 * Never an address in {@link NEVER_ALLOWED}.
 */
function privateTargetAllows(targets: PrivateTargets, host: string, address: string): boolean {
  if (isNeverAllowed(address)) return false;
  if (isIP(host) !== 0) return targets.matches(address);
  return targets.hosts.has(host) || targets.matches(address);
}

function blocked(policy: OutboundPolicy, message: string): Error {
  return policy.newError ? policy.newError(message) : new OutboundBlockedError(message);
}

/**
 * Resolve `url` and vet every address it answers with: neither the host
 * literal nor ANY resolved A/AAAA address may fall in a private/special
 * range (one private address in a round-robin set rejects the lot).
 * IP-literal hosts never touch DNS. Returns the vetted addresses — the
 * caller MUST dial exactly these and never look the host up a second time.
 * The lookup is injectable so tests can pin resolution.
 */
export async function resolveOutboundAddresses(
  url: string,
  policy: OutboundPolicy,
): Promise<ResolvedAddress[]> {
  const { subject } = policy;
  const lookup = policy.lookup ?? defaultLookup;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw blocked(policy, `not a valid URL: ${url}`);
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, ""); // URL keeps IPv6 brackets
  const literalFamily = isIP(host);

  if (policy.allowPrivate) {
    if (literalFamily !== 0) return [{ address: host, family: literalFamily }];
    return lookup(host, { all: true });
  }

  const plainHttp = parsed.protocol === "http:";
  if (policy.requireHttps) {
    // Plain http survives only for a private target the operator named, judged after resolution below.
    if (parsed.protocol !== "https:" && !(plainHttp && policy.privateTargets))
      throw blocked(policy, `${subject} URLs must be https`);
  } else if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw blocked(policy, `${subject} URLs must be http(s)`);
  }
  if (policy.requireDefaultPort && parsed.port !== "")
    throw blocked(policy, `${subject} URLs must use the default port`);

  const targets = policy.privateTargets;
  const lowerHost = host.toLowerCase();
  /** The operator named this address for this host. */
  const named = (address: string): boolean => !!targets && privateTargetAllows(targets, lowerHost, address);
  /** Plain http only to a private address the operator named; a public one gets https. */
  const requireNamedForHttp = (addrs: ResolvedAddress[]): void => {
    if (plainHttp && policy.requireHttps && !addrs.every((a) => isBlocked(a.address, policy) && named(a.address)))
      throw blocked(policy, `${subject} URLs must be https`);
  };

  if (literalFamily !== 0) {
    if (isBlocked(host, policy) && !named(host))
      throw blocked(policy, `${subject} host is not publicly routable: ${host}`);
    const only = [{ address: host, family: literalFamily }];
    requireNamedForHttp(only);
    return only;
  }

  if (
    policy.refuseNonPublicHostnames &&
    !targets?.hosts.has(lowerHost) &&
    (!host.includes(".") ||
      host === "localhost" ||
      host.endsWith(".internal") ||
      host.endsWith(".local") ||
      host.endsWith(".localhost"))
  )
    throw blocked(policy, `${subject} host is not publicly resolvable: ${host}`);

  let addrs: ResolvedAddress[];
  try {
    addrs = await lookup(host, { all: true });
  } catch {
    throw blocked(policy, `${subject} host did not resolve: ${host}`);
  }
  if (addrs.length === 0) throw blocked(policy, `${subject} host did not resolve: ${host}`);
  for (const a of addrs) {
    if (isBlocked(a.address, policy) && !named(a.address))
      throw blocked(policy, `${subject} host resolves to a non-routable address: ${host}`);
  }
  requireNamedForHttp(addrs);
  return addrs;
}

/** Multi-valued headers (set-cookie) join ", "; an attempt log stores one string per name. */
export function flattenHeaders(headers: IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    out[name] = Array.isArray(value) ? value.join(", ") : value;
  }
  return out;
}

interface PinnedArgs {
  url: URL;
  address: string;
  headers: Record<string, string>;
  timeoutMs: number;
  /** Prefix of the timeout message: "<label> timed out after <n> ms". */
  timeoutLabel: string;
  maxBytes?: number;
}

/**
 * POST `body` to `url`, dialing ONLY the vetted `address` — request-level
 * dispatch so no independent DNS lookup can rebind the connection (undici
 * is not importable in these runtimes, so fetch can't be address-pinned).
 * The Host header and TLS SNI/verification still use the URL's hostname.
 * Redirects are never followed — there is no follower at this level; a
 * 3xx returns like any other status.
 *
 * The response body is capped at `maxBytes`: past the cap the connection is
 * destroyed and the attempt resolves with what was buffered. A hostile
 * endpoint streaming without end must never be able to grow the heap.
 */
export function pinnedPost(
  args: PinnedArgs & { body: string },
): Promise<{ status: number; headers: Record<string, string>; body: string }> {
  return pinnedRequest({ ...args, method: "POST" }).then((res) => ({
    status: res.status,
    headers: res.headers,
    body: res.body.toString("utf8"),
  }));
}

/**
 * GET `url`, dialing ONLY the vetted `address`. Same pinning and cap as
 * pinnedPost; when `refuseRedirects` is set a 3xx hangs up and rejects
 * rather than returning, so no destination can be reached that did not
 * itself pass the guard.
 */
export function pinnedGet(
  args: PinnedArgs & { refuseRedirects?: () => Error },
): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
  return pinnedRequest({ ...args, method: "GET" });
}

function pinnedRequest(args: {
  url: URL;
  address: string;
  headers: Record<string, string>;
  method: "GET" | "POST";
  body?: string;
  timeoutMs: number;
  timeoutLabel: string;
  maxBytes?: number;
  refuseRedirects?: () => Error;
}): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
  const { url, address, headers, method, body, timeoutMs, timeoutLabel, refuseRedirects } = args;
  const maxBytes = args.maxBytes ?? DEFAULT_RESPONSE_MAX_BYTES;
  const https = url.protocol === "https:";
  const hostname = url.hostname.replace(/^\[|\]$/g, ""); // URL keeps IPv6 brackets
  return new Promise((resolve, reject) => {
    let settled = false;
    const succeed = (value: {
      status: number;
      headers: Record<string, string>;
      body: Buffer;
    }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    };
    const req = (https ? httpsRequest : httpRequest)(
      {
        host: address, // dial the vetted IP — never a DNS name
        port: url.port ? Number(url.port) : https ? 443 : 80,
        path: `${url.pathname}${url.search}`,
        method,
        headers: { ...headers, host: url.host }, // Host: the original hostname[:port]
        // SNI + certificate verification against the hostname (not the IP).
        ...(https && isIP(hostname) === 0 ? { servername: hostname } : {}),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (refuseRedirects && status >= 300 && status < 400) {
          res.destroy();
          fail(refuseRedirects());
          return;
        }

        const chunks: Buffer[] = [];
        let buffered = 0;
        const settle = (): void =>
          succeed({ status, headers: flattenHeaders(res.headers), body: Buffer.concat(chunks) });
        res.on("data", (c: Buffer) => {
          const room = maxBytes - buffered;
          if (c.length < room) {
            chunks.push(c);
            buffered += c.length;
            return;
          }
          // At the cap: keep the byte-exact prefix, hang up, and answer with
          // it. Late req/res errors from the hangup land after this resolve.
          chunks.push(c.subarray(0, room));
          buffered = maxBytes;
          res.destroy();
          settle();
        });
        res.on("error", fail);
        res.on("end", settle);
      },
    );
    // Overall deadline (matching AbortSignal.timeout semantics), covering
    // connect, headers, and body — not just socket idleness.
    const timer = setTimeout(
      () => req.destroy(new Error(`${timeoutLabel} timed out after ${timeoutMs} ms`)),
      timeoutMs,
    );
    req.on("error", fail);
    req.end(body);
  });
}

/** Hostnames that name the box or its private network whatever they resolve to. */
function isInternalHostname(host: string): boolean {
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  );
}

/**
 * A cheap pre-check before a fetch is even attempted: false for an
 * internal-looking name, a blocked IP literal, a name that does not resolve,
 * or a name ANY of whose addresses is blocked. It is a pre-check only; the
 * connection itself must still dial through {@link outboundSafeLookup}, or
 * a rebinding name can answer differently at connect time.
 */
export async function hostIsPublic(
  hostname: string,
  opts: { lookup?: LookupFn; blockMulticast?: boolean } = {},
): Promise<boolean> {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (isIP(host) !== 0) return !isBlocked(host, opts);
  if (isInternalHostname(host)) return false;
  try {
    const addrs = await (opts.lookup ?? defaultLookup)(host, { all: true });
    return addrs.length > 0 && addrs.every((a) => !isBlocked(a.address, opts));
  } catch {
    return false;
  }
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | ResolvedAddress[],
  family?: number,
) => void;

/**
 * A `net.LookupFunction`-shaped resolver that refuses a host when ANY of
 * its addresses is blocked and otherwise hands the socket exactly the
 * addresses it vetted, so validation and connect share one resolution and
 * there is no rebinding window. Give it to an undici `Agent` as
 * `connect.lookup` (see {@link outboundAgentOptions}); this package does not
 * depend on undici itself.
 *
 * undici calls it with `{ all: true }` and reads an ARRAY back; a plain
 * `net` caller wants the single `(address, family)` form. Both are honoured.
 */
export function outboundSafeLookup(
  opts: { lookup?: LookupFn; blockMulticast?: boolean } = {},
): (hostname: string, options: unknown, callback: LookupCallback) => void {
  const lookup = opts.lookup ?? defaultLookup;
  return (hostname, options, callback) => {
    lookup(hostname, { all: true })
      .then((addrs) => {
        if (addrs.length === 0) {
          callback(new Error(`unresolved host ${hostname}`) as NodeJS.ErrnoException, []);
          return;
        }
        if (addrs.some((a) => isBlocked(a.address, opts))) {
          callback(new Error(`blocked private host ${hostname}`) as NodeJS.ErrnoException, []);
          return;
        }
        const wantsAll =
          typeof options === "object" && options !== null && (options as { all?: boolean }).all;
        if (wantsAll) callback(null, addrs);
        else callback(null, addrs[0]!.address, addrs[0]!.family);
      })
      .catch((err: unknown) => callback(err as NodeJS.ErrnoException, []));
  };
}

/**
 * The options for an address-pinned undici `Agent`:
 * `new Agent(outboundAgentOptions({ maxResponseSize }))`. undici enforces
 * `maxResponseSize` inside its body parser, so a host streaming without end
 * is cut off before the caller buffers it. Node skips a custom lookup for an
 * IP-literal host, so redirects must be followed by hand (`redirect:
 * "manual"`) with {@link hostIsPublic} run on every hop.
 */
export function outboundAgentOptions(opts: {
  maxResponseSize: number;
  lookup?: LookupFn;
  blockMulticast?: boolean;
}): { connect: { lookup: never }; maxResponseSize: number } {
  return {
    // The cast bridges this net-shaped guard to undici's nominal lookup type.
    connect: { lookup: outboundSafeLookup(opts) as never },
    maxResponseSize: opts.maxResponseSize,
  };
}
