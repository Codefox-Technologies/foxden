import { lookup as dnsLookup } from "node:dns/promises";
import { type IncomingHttpHeaders, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";

/**
 * The outbound SSRF guard and address-pinned HTTP. Resolve ONCE, vet every returned address, and dial exactly
 * those: fetch() cannot be address-pinned here, so its second DNS lookup would reopen the rebinding window. What a
 * product allows arrives as arguments; no environment is read.
 */

/** Never buffer more than this from an endpoint's response, unless told otherwise. */
export const DEFAULT_RESPONSE_MAX_BYTES = 64 * 1024;

/** Default error for a refused URL. Products subclass it to keep their own mapping. */
export class OutboundBlockedError extends Error {}

/**
 * `unresolved`: the name did not resolve, a moment of DNS trouble rather than an internal host. Set on the refusal
 * as `reason`.
 */
export type OutboundRefusalReason = "unresolved";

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
 * Ranges an outbound request must never reach. BlockList matches v4-mapped v6 addresses (::ffff:10.0.0.1) against
 * the v4 rules, closing that bypass.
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

/** Opt-in: not every product's policy blocks multicast. */
const MULTICAST_RANGES: Array<[string, number, "ipv4" | "ipv6", string]> = [
  ["224.0.0.0", 4, "ipv4", "multicast"],
  ["ff00::", 8, "ipv6", "multicast"],
];

function blockListOf(ranges: Array<[string, number, "ipv4" | "ipv6", string]>): BlockList {
  const list = new BlockList();
  for (const [net, prefix, family] of ranges) list.addSubnet(net, prefix, family);
  return list;
}

/** Optional: IPv6 transition and special-use ranges. */
const EMBEDDED_V4 = blockListOf([
  ["::", 96, "ipv6", "IPv4-compatible"],
  ["64:ff9b:1::", 48, "ipv6", "local-use NAT64"],
  ["100::", 64, "ipv6", "discard-only"],
  ["2001::", 32, "ipv6", "Teredo"],
  ["2002::", 16, "ipv6", "6to4"],
]);

const PRIVATE_RANGES = blockListOf(RANGES);
const PRIVATE_RANGES_WITH_MULTICAST = blockListOf([...RANGES, ...MULTICAST_RANGES]);

/** True when `address` is unparseable or falls in a private/special range. */
export function isBlocked(address: string, opts: Pick<OutboundPolicy, "blockMulticast" | "blockEmbeddedV4"> = {}): boolean {
  const family = isIP(address);
  if (family === 0) return true; // unparseable — never deliverable
  if (family === 6 && opts.blockEmbeddedV4 && EMBEDDED_V4.check(address, "ipv6")) return true;
  const list = opts.blockMulticast ? PRIVATE_RANGES_WITH_MULTICAST : PRIVATE_RANGES;
  return list.check(address, family === 6 ? "ipv6" : "ipv4");
}

/**
 * What a product allows. `subject` is the noun of every refusal message; `newError` the class the product's error
 * mapping keys on. Env reads belong to the caller.
 */
export interface OutboundPolicy {
  subject: string;
  newError?: (message: string) => Error;
  /** Test seam: resolve with no refusals at all. */
  allowPrivate?: boolean;
  /** Add the multicast ranges to the block list. */
  blockMulticast?: boolean;
  /** Refuse IPv6 transition addresses that could route to an embedded private IPv4 address. */
  blockEmbeddedV4?: boolean;
  /** Refuse anything but https (instead of allowing http too). */
  requireHttps?: boolean;
  /** Refuse an explicit port. */
  requireDefaultPort?: boolean;
  /** Refuse single-label hosts and the .internal/.local/.localhost family. */
  refuseNonPublicHostnames?: boolean;
  /**
   * An operator's exceptions to the private-range refusal ({@link parsePrivateTargets}). An address in a private
   * range passes only when named, and plain http only to such an address. Never reaches {@link NEVER_ALLOWED}.
   */
  privateTargets?: PrivateTargets;
  lookup?: LookupFn;
}

/**
 * Ranges no operator setting can open: link-local and cloud metadata, the unspecified and reserved blocks,
 * multicast, and NAT64 (a private or metadata v4 address in a v6 suit).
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
 * An IP, a CIDR or a host name, comma or whitespace separated. Anything else, a range that is too wide (IPv4 below
 * /8, IPv6 below /7) or one inside {@link NEVER_ALLOWED} is a problem, never silently dropped. An empty list is
 * `targets: null`.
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
 * A literal needs its address in a named range; a name needs to be named, or to resolve into one. Never an address
 * in {@link NEVER_ALLOWED}.
 */
function privateTargetAllows(targets: PrivateTargets, host: string, address: string): boolean {
  if (isNeverAllowed(address)) return false;
  if (isIP(host) !== 0) return targets.matches(address);
  return targets.hosts.has(host) || targets.matches(address);
}

function blocked(policy: OutboundPolicy, message: string, reason?: OutboundRefusalReason): Error {
  const err = policy.newError ? policy.newError(message) : new OutboundBlockedError(message);
  return reason ? Object.assign(err, { reason }) : err;
}

/**
 * Neither the host literal nor ANY resolved address may be private: one in a round-robin set rejects the lot. The
 * caller MUST dial exactly the returned addresses and never look the host up again.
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
    throw blocked(policy, `${subject} host did not resolve: ${host}`, "unresolved");
  }
  if (addrs.length === 0) throw blocked(policy, `${subject} host did not resolve: ${host}`, "unresolved");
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
 * Dials ONLY the vetted `address`; the Host header and TLS verification still use the URL's hostname. Redirects
 * are never followed. Past `maxBytes` the connection is destroyed and the attempt resolves with what was buffered,
 * so an endless answer cannot grow the heap.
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
 * Pinned and capped as pinnedPost. With `refuseRedirects` a 3xx rejects, so nothing is reached that did not itself
 * pass the guard.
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
          // At the cap: keep the byte-exact prefix, hang up and answer with it. Late errors from the hangup land after this
          // resolve.
          chunks.push(c.subarray(0, room));
          buffered = maxBytes;
          res.destroy();
          settle();
        });
        res.on("error", fail);
        res.on("end", settle);
      },
    );
    // Overall deadline, covering connect, headers and body, not just socket idleness.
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
 * A pre-check only: the connection must still dial through {@link outboundSafeLookup}, or a rebinding name can
 * answer differently at connect time.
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
 * Refuses a host when ANY of its addresses is blocked, and hands the socket exactly the addresses it vetted. For
 * an undici `Agent` as `connect.lookup`. undici calls it with `{ all: true }` and reads an ARRAY; a plain `net`
 * caller wants `(address, family)`. Both are honoured.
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
 * For `new Agent(...)`. undici enforces `maxResponseSize` in its body parser. Node skips a custom lookup for an
 * IP-literal host, so follow redirects by hand (`redirect: "manual"`) and run {@link hostIsPublic} on every hop.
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
