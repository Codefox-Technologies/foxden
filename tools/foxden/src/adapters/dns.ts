/** DNS + network-identity facts for `foxden doctor`'s DNS check.
 * Public-IP method rule (PRD §4.9 "nothing phones home", plan T6 revision): the box's own interface addresses are
 * compared against the domain's A record FIRST, entirely locally. `publicIpLookup` is the NATed-case fallback and is
 * never called from here: `commands/doctor.ts` decides, announces the call, and skips it on `--no-ip-lookup`.
 * A and TXT lookups (R12) go through the `DnsResolver` seam so tests inject a fake and never touch the network. */
import { resolve4, resolveTxt as nodeResolveTxt } from "node:dns/promises";
import { networkInterfaces } from "node:os";
import type { CommandRunner } from "../ports/runner.ts";

const DEFAULT_TIMEOUT_MS = 5000;

/** Races a promise against a timer. Shared with adapters/docker.ts so a wedged daemon cannot hang a probe. */
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** A record(s) for `domain`: a pure network read, no third party. null on any failure, so the caller can tell
 * "resolved to nothing" (fail) from "couldn't check" (warn). */
export async function resolveA(domain: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<string[] | null> {
  try {
    return await withTimeout(resolve4(domain), timeoutMs);
  } catch {
    return null;
  }
}

/** Resolver seam: `defaultDnsResolver` wraps `node:dns/promises`, tests inject a fake. TXT records are rejoined to one
 * string each (RFC 1035 §3.3.14): a TXT record is a *set* of strings that every parser in the wild treats as one
 * concatenation, and Node's `resolveTxt` splits them. */
export interface DnsResolver {
  /** A records for `name`; `null` on any failure, as `resolveA`. */
  resolveA(name: string, timeoutMs?: number): Promise<string[] | null>;
  /** Records for `name`, each concatenated. `null` on any failure: same convention as `resolveA`. */
  resolveTxt(name: string, timeoutMs?: number): Promise<string[] | null>;
}

/** The resolver's own "this name has no such record": an answer, unlike a timeout. */
const NO_RECORD_CODES = new Set(["ENOTFOUND", "ENODATA"]);

/** A records for `domain`, telling "no such record" (`[]`: a name not created yet, the common first-install state)
 * from "could not ask" (`null`: a resolver that answers nothing). `resolveA` folds both into null; the DNS wait cannot. */
export async function resolveAOrNone(domain: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<string[] | null> {
  try {
    return await withTimeout(resolve4(domain), timeoutMs);
  } catch (err) {
    return NO_RECORD_CODES.has((err as { code?: string }).code ?? "") ? [] : null;
  }
}

export const defaultDnsResolver: DnsResolver = {
  resolveA,
  async resolveTxt(name: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<string[] | null> {
    try {
      const chunks = await withTimeout(nodeResolveTxt(name), timeoutMs);
      return chunks.map((rec) => rec.join(""));
    } catch (err) {
      // NXDOMAIN is "no record" (a finding); anything else is "could not ask" (a warning).
      return NO_RECORD_CODES.has((err as { code?: string }).code ?? "") ? [] : null;
    }
  },
};

/** `dig +short` TXT output → one string per record: each line is a record, its quoted character-strings rejoined.
 * A line that is not quoted is a CNAME hop, not a record. Exported for the test. */
export function parseDigTxt(stdout: string): string[] {
  const records: string[] = [];
  for (const line of stdout.split("\n")) {
    if (!line.trim().startsWith('"')) continue;
    const parts = [...line.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) =>
      m[1]!.replace(/\\(\d{3}|.)/g, (_, esc: string) => (esc.length === 3 ? String.fromCharCode(Number(esc)) : esc)),
    );
    records.push(parts.join(""));
  }
  return records;
}

/** TXT lookups made ON the box, through the runner. The records that matter are the box's view of the world: the
 * operator's laptop may sit behind a resolver that answers nothing (every email check on prod-box
 * read "could not resolve" from a Mac whose UDP 53 was blocked, and DKIM read that as a missing record). A box
 * without `dig` falls back to resolving here. */
export function dnsResolverVia(runner: CommandRunner, fallback: DnsResolver = defaultDnsResolver): DnsResolver {
  // Products on one box usually share a sending domain: ask once per name per run.
  const asked = new Map<string, Promise<string[] | null>>();
  const lookup = async (name: string, timeoutMs: number): Promise<string[] | null> => {
    const seconds = String(Math.max(1, Math.floor(timeoutMs / 1000)));
    const res = await runner
      .run(["dig", "+short", `+time=${seconds}`, "+tries=1", "TXT", name], { timeoutMs: timeoutMs + 5000 })
      .catch(() => null);
    if (res === null) return null;
    if (res.code === 127) return fallback.resolveTxt(name, timeoutMs);
    // dig exits 0 on NXDOMAIN with no output; 9 is "no servers could be reached".
    if (res.code !== 0) return null;
    return parseDigTxt(res.stdout);
  };
  return {
    // The A record is still read here: only TXT has a box's-eye view that differs in practice.
    resolveA: (name, timeoutMs) => fallback.resolveA(name, timeoutMs),
    resolveTxt(name: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<string[] | null> {
      let answer = asked.get(name);
      if (answer === undefined) asked.set(name, (answer = lookup(name, timeoutMs)));
      return answer;
    },
  };
}

/** This box's own IPv4 addresses, via `ip -j addr` through the runner (the D5 remote seam works the same over SSH);
 * falls back to `node:os.networkInterfaces()` where `ip` is absent (macOS dev boxes), a courtesy, not a contract. */
export async function interfaceAddrs(runner: CommandRunner): Promise<string[]> {
  const res = await runner.run(["ip", "-j", "addr"], { timeoutMs: DEFAULT_TIMEOUT_MS }).catch(() => null);
  if (res && res.code === 0) {
    try {
      const parsed = JSON.parse(res.stdout) as Array<{
        addr_info?: Array<{ family: string; local: string }>;
      }>;
      const addrs = parsed.flatMap((iface) =>
        (iface.addr_info ?? []).filter((a) => a.family === "inet").map((a) => a.local),
      );
      if (addrs.length > 0) return addrs;
    } catch {
      // fall through to the node:os fallback below
    }
  }

  const addrs: string[] = [];
  for (const iface of Object.values(networkInterfaces())) {
    for (const addr of iface ?? []) {
      if (addr.family === "IPv4" && !addr.internal) addrs.push(addr.address);
    }
  }
  return addrs;
}

/** The third-party fallback: this box's public IP via checkip.amazonaws.com, curled through the runner so the call is
 * visible to the FakeRunner. ONLY call after the caller has decided a NAT check is warranted and announced it. */
export async function publicIpLookup(runner: CommandRunner, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<string | null> {
  const res = await runner
    .run(["curl", "-fsS", "--max-time", String(Math.ceil(timeoutMs / 1000)), "https://checkip.amazonaws.com"], { timeoutMs })
    .catch(() => null);
  return (res?.code === 0 && res.stdout.trim()) || null;
}
