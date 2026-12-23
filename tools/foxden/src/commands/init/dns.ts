/**
 * The one DNS record an install needs, and waiting for it. A person is shown the record before the install starts and
 * makes it while the apps are being put in place: the wait is the last thing before the web addresses go up, so nobody
 * watches a terminal for a record and then for an install. A script has no such wait: its preflight refuses, as before.
 */
import { resolveAOrNone, zoneOf } from "../../adapters/dns.ts";
import type { Capabilities } from "../../term/capabilities.ts";
import { paint, wrap } from "../../term/render.ts";
import { recordRows, type RecordRow } from "../dns-records.ts";
import type { PlanStep } from "./plan.ts";

const POLL_MS = 10_000;
/** After this the addresses go up anyway: Caddy asks for each certificate again until the record is there. */
const WAIT_CAP_MS = 30 * 60_000;

/** The IPv4 address in an ssh destination (`user@203.0.113.7:2222`), else null: a name says nothing about DNS. */
export function ipv4Of(host: string | null | undefined): string | null {
  const address = host?.slice(host.lastIndexOf("@") + 1).replace(/:\d+$/, "") ?? "";
  return /^(?:\d{1,3}\.){3}\d{1,3}$/.test(address) ? address : null;
}

/** An address the internet can reach: not a private range, not Docker's own bridges. */
const isPublic = (ip: string): boolean => !/^(?:10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|0\.)/.test(ip);

export interface DnsDeps {
  domain: string;
  /** The names that must reach the server: one, or one for each app under the domain. */
  names: readonly string[];
  /** The server's own addresses. */
  interfaceAddrs: readonly string[];
  /** The IPv4 address the person reached the server by, when it was one. */
  reachedBy: string | null;
  /** The server's public address, asked of a third party; null when skipped (`--no-ip-lookup`) or failed. */
  publicIp(): Promise<string | null>;
  /** A records for a name: `[]` none yet, `null` could not ask. */
  probe?(name: string): Promise<string[] | null>;
  /** A fresh label for each look at the wildcard. */
  label?(): string;
}

export interface DnsState {
  ready: boolean;
  /** The records to make, or to change. */
  rows: RecordRow[];
}

/** Looks at the names, as often as asked. A name no resolver could answer for is not a verdict, so it never holds
 * anything up. */
export function dnsWatch(deps: DnsDeps): () => Promise<DnsState> {
  const { domain } = deps;
  const names = [...new Set(deps.names)];
  const probe = deps.probe ?? ((name: string) => resolveAOrNone(name));
  const here = new Set<string>([...deps.interfaceAddrs, ...(deps.reachedBy === null ? [] : [deps.reachedBy])]);
  // Asked once, and only when an answer needs it: it is a call to somebody else.
  let asked: Promise<string | null> | undefined;
  const publicIp = async (): Promise<string | null> => deps.interfaceAddrs.find(isPublic) ?? (await (asked ??= deps.publicIp()));

  // One wildcard covers every app. It is looked at through a new name each time: a name asked before could go on
  // answering the "not found" a resolver kept from the first look, long after the record is live.
  const under = names.length > 0 && names.every((n) => n !== domain && n.endsWith(`.${domain}`));
  const label = deps.label ?? (() => `foxden-${Math.random().toString(36).slice(2, 10)}`);

  return async () => {
    const reaches = async (found: readonly string[] | null): Promise<boolean> => {
      if (found === null || found.length === 0) return false;
      if (found.some((a) => here.has(a))) return true;
      // Behind NAT the server answers with its public address.
      const ip = await publicIp();
      return ip !== null && found.includes(ip);
    };
    const wild = under ? await probe(`${label()}.${domain}`) : null;
    const wildLive = await reaches(wild);
    const behind: Array<{ name: string; found: string[] | null }> = [];
    for (const name of names) {
      const found = await probe(name);
      if (found === null || (await reaches(found)) || (wildLive && found.length === 0)) continue;
      behind.push({ name, found });
    }
    if (behind.length === 0) return { ready: true, rows: [] };
    return { ready: false, rows: recordRows(domain, behind, (await publicIp()) ?? deps.reachedBy ?? "this server's public address", wildLive) };
  };
}

/** The record as a DNS page asks for it: type, name and value, the name without the domain the page already adds. */
export async function recordLines(domain: string, rows: readonly RecordRow[], caps: Capabilities, zone: (domain: string) => Promise<string | null> = zoneOf): Promise<string[]> {
  const at = (await zone(domain)) ?? domain;
  const short = (name: string): string => (name === at ? "@" : name.endsWith(`.${at}`) ? name.slice(0, -at.length - 1) : name);
  const width = Math.max(...rows.map((r) => short(r.name).length));
  const wild = rows.find((r) => r.name.startsWith("*."));
  return [
    `Make ${rows.length === 1 ? "this DNS record" : "these DNS records"} where ${at} is managed, usually where you bought it:`,
    "",
    ...rows.map((r) => {
      const changes = r.note.startsWith("now points");
      return `  type ${paint(caps, "A", "heading")}   name ${paint(caps, short(r.name).padEnd(width), "heading")}   value ${paint(caps, r.value, "heading")}${changes ? paint(caps, `   ${r.note}`, "dim") : ""}`;
    }),
    "",
    ...wrap(
      wild === undefined ? "Your email is not touched." : `It covers every app, now and later. A page that wants the whole name takes ${wild.name}. Your website and your email are not touched.`,
      caps.columns,
    ).map((line) => paint(caps, line, "dim")),
  ];
}

/** The wait, as a step of the install: just before the web addresses go up. */
export function dnsStep(watch: () => Promise<DnsState>, say: (waiting: string) => void): PlanStep {
  return {
    id: "dns",
    title: "Wait for the DNS record",
    mutating: false,
    preview: ["wait until the apps' names point at this server"],
    execute: async (ctx) => {
      for (let waited = 0; ; waited += POLL_MS) {
        const { ready, rows } = await watch();
        if (ready) return { changed: false, note: "it points here" };
        if (waited >= WAIT_CAP_MS) return { changed: false, note: "not there yet" };
        say(`waiting for ${rows[0]!.name} to point to ${rows[0]!.value}`);
        await ctx.sleep(POLL_MS);
      }
    },
  };
}
