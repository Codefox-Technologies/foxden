import { BlockList, isIP } from "node:net";
import { resolveOutboundAddresses, type LookupFn, type ResolvedAddress } from "@codefox/shared/net/outbound.ts";
import { env } from "@/lib/config/env";
import { DomainError } from "@/lib/core/errors";

/**
 * Every outbound connection a workspace's configuration can aim resolves here ONCE and dials only the
 * vetted addresses (never a second DNS lookup).
 * default: https only, public addresses only (one private answer refuses the lot), no
 * single-label/.internal/.local names
 * SECHURA_EGRESS_DENY: a host (or an IP literal it resolves to) is never called
 * SECHURA_EGRESS_ALLOW: that host (or host:port) may be private and plain http, still pinned
 * A refusal (`egress_refused`) fails the step and is never retried.
 */

export interface EgressTarget { url: URL; addresses: ResolvedAddress[] }

/** Lower case, without the root label's trailing dot. */
const hostKey = (h: string) => h.toLowerCase().replace(/\.+$/, "");

const list = (raw: string | undefined): string[] =>
  (raw ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean).map((s) => {
    const [, h, port] = /^(.*?)(:\d+)?$/.exec(s)!;
    return isIP(h!.replace(/^\[|\]$/g, "")) ? s : hostKey(h!) + (port ?? "");
  });

/** Matches any spelling, and v4-mapped v6 against the v4 rule. */
function denyAddresses(entries: string[]): BlockList {
  const b = new BlockList();
  for (const e of entries) {
    const ip = e.replace(/^\[|\]$/g, "");
    const fam = isIP(ip);
    if (fam) b.addAddress(ip, fam === 6 ? "ipv6" : "ipv4");
  }
  return b;
}
const deniedIp = (b: BlockList, address: string) => {
  const fam = isIP(address);
  return fam !== 0 && b.check(address, fam === 6 ? "ipv6" : "ipv4");
};

const refuse = (message: string) => new DomainError("validation", message, { reason: "egress_refused" });

/**
 * Two v6 forms the suite guard doesn't refuse: IPv4-translated addresses (SIIT, `::ffff:0:a.b.c.d`) and
 * the deprecated site-local range.
 */
const NOT_PUBLIC_V6 = new BlockList();
NOT_PUBLIC_V6.addSubnet("::ffff:0:0:0", 96, "ipv6");
NOT_PUBLIC_V6.addSubnet("fec0::", 10, "ipv6");

/** host and host:port forms both match an entry. */
function listed(entries: string[], host: string, port: string): boolean {
  const h = host.toLowerCase();
  return entries.includes(h) || entries.includes(`${h}:${port}`);
}

export async function vetEgress(rawUrl: string, opts: { lookup?: LookupFn; protocols?: string[] } = {}): Promise<EgressTarget> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw refuse("That isn't a valid URL.");
  }
  if (url.username || url.password) throw refuse("A URL can't carry credentials.");
  const protocols = opts.protocols ?? ["https:", "http:"];
  if (!protocols.includes(url.protocol)) throw refuse(`${url.protocol} URLs can't be called.`);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const port = url.port || (url.protocol === "http:" ? "80" : url.protocol === "https:" ? "443" : "");
  const e = env();
  const deny = list(e.SECHURA_EGRESS_DENY);
  const denyIps = denyAddresses(deny);
  if (listed(deny, hostKey(host), port) || deniedIp(denyIps, host)) throw refuse(`${host} is on this install's deny list.`);
  const allowed = listed(list(e.SECHURA_EGRESS_ALLOW), isIP(host) ? host : hostKey(host), port);
  if (!allowed && url.protocol === "http:") throw refuse("Only https URLs can be called.");

  let addresses: ResolvedAddress[];
  try {
    addresses = await resolveOutboundAddresses(url.toString(), {
      subject: "outbound",
      newError: (m) => refuse(m),
      allowPrivate: allowed,
      blockMulticast: true,
      blockEmbeddedV4: true,
      refuseNonPublicHostnames: true,
      lookup: opts.lookup,
    });
  } catch (err) {
    if (err instanceof DomainError) throw err;
    throw refuse(`${host} did not resolve.`);
  }
  // The allow path skips the range checks, not the deny list.
  for (const a of addresses) if (deniedIp(denyIps, a.address)) throw refuse(`${host} resolves to a denied address.`);
  if (!allowed) for (const a of addresses) if (isIP(a.address) === 6 && NOT_PUBLIC_V6.check(a.address, "ipv6")) throw refuse(`${host} is not publicly routable.`);
  if (!addresses.length) throw refuse(`${host} did not resolve.`);
  return { url, addresses };
}

/** For a non-HTTP protocol (IMAP): the vetted address and the name for TLS. */
export async function vetHost(host: string, port: number): Promise<{ address: string; servername: string | undefined }> {
  const literal = isIP(host.replace(/^\[|\]$/g, "")) !== 0;
  // As an https URL with the mailbox's port: the same range and name rules apply.
  const t = await vetEgress(`https://${literal && host.includes(":") && !host.startsWith("[") ? `[${host}]` : host}:${port}/`, { protocols: ["https:"] });
  return { address: t.addresses[0]!.address, servername: literal ? undefined : t.url.hostname };
}
