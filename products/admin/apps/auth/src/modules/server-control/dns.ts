import { originFor } from "@codefox/shared/apps/registry.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";

/**
 * Before the suite moves to a domain: does each product's new name already point at this server? The move itself
 * (`foxden domain set`, run through the control service) recreates every product, so a name that is not in DNS yet
 * means a product nobody can reach and a certificate that cannot be issued. This asks first, and says per name
 * what was found. Pure but for the lookups, which the caller passes in.
 */
export interface HostCheck {
  host: string;
  /** `here`: it points at this server. `elsewhere`: it points somewhere else. `missing`: it is not in DNS. `found`: it resolves, and this server's own address is not known to compare with. */
  state: "here" | "elsewhere" | "missing" | "found";
  found: string[];
}
/** The wildcard `*.<domain>`: asked through a fresh random name, so a cached "not found" for a product's own name cannot hide it. */
export interface WildcardCheck { host: string; state: HostCheck["state"]; found: string[] }
export interface DomainCheck { domain: string; expected: string[]; hosts: HostCheck[]; wildcard: WildcardCheck; ready: boolean }

export type Lookup = (host: string) => Promise<string[]>;

/** The name each installed product would have under `domain`, as the registry derives it. */
export function hostsUnder(domain: string, apps: readonly AppId[]): string[] {
  const hosts = apps.flatMap((app) => {
    const origin = originFor(app, { CODEFOX_APEX: domain });
    return origin ? [new URL(origin).host] : [];
  });
  return [...new Set(hosts)];
}

/**
 * Look each name up. `current` is the host Admin is reached at today: what it resolves to is this server's
 * address, the thing every new name has to match. With no such address to compare (an install reached by IP, or a
 * lookup that fails), a name that resolves at all is reported as `found` and the move is left to the person.
 */
export async function checkDomain(domain: string, apps: readonly AppId[], current: string | null, lookup: Lookup, random: () => string = () => `probe-${Math.random().toString(36).slice(2, 10)}`): Promise<DomainCheck> {
  const safe = async (host: string) => { try { return await lookup(host); } catch { return []; } };
  const isAddress = current !== null && /^[0-9.]+$/.test(current);
  const expected = current === null ? [] : isAddress ? [current] : await safe(current);
  const stateOf = (found: string[]): HostCheck["state"] =>
    found.length === 0 ? "missing" : expected.length === 0 ? "found" : found.some((address) => expected.includes(address)) ? "here" : "elsewhere";
  const hosts = await Promise.all(hostsUnder(domain, apps).map(async (host): Promise<HostCheck> => {
    const found = await safe(host);
    return { host, state: stateOf(found), found };
  }));
  const wildFound = await safe(`${random()}.${domain}`);
  const wildcard: WildcardCheck = { host: `*.${domain}`, state: stateOf(wildFound), found: wildFound };
  const okState = (state: HostCheck["state"]) => state === "here" || state === "found";
  // A record of a product's own that points elsewhere wins over the wildcard, so it blocks the move either way.
  const covered = (host: HostCheck) => okState(host.state) || (host.state === "missing" && okState(wildcard.state));
  return { domain, expected, hosts, wildcard, ready: hosts.length > 0 && hosts.every(covered) };
}
