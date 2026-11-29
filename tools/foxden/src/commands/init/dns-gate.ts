/**
 * The DNS gate: asked right after the domain is entered, before the long questions.
 *
 * Until now `init` read the domain, asked every other question, and only then looked at DNS, so a person who had not
 * created the A record yet answered the lot and was refused at the end (or got a certificate failure after the
 * install). Here the check runs the moment the name is known. A name that already points at this server costs nothing;
 * one that does not shows the record to create (name, type, value) and offers three ways on: wait (poll, one spinner,
 * capped), continue anyway (the preflight after the interview checks again and still refuses), or quit and resume.
 *
 * Interactive only. A script keeps today's behaviour: no question, and the same blocking refusal at the preflight, so
 * nothing in `init`'s command sequence (tests/fixtures/install-sh-transcript.json) moves. The probe, the clock and the
 * prompt are all deps; nothing here reads the process.
 */
import { resolveAOrNone } from "../../adapters/dns.ts";
import { recordRows } from "../dns-records.ts";
import { cancelled, type Ask, type Choice } from "../../term/ask.ts";
import type { Ladder } from "../../term/ladder.ts";

export const POLL_MS = 10_000;
export const WAIT_CAP_MS = 10 * 60_000;

export type GateAnswer = "go" | "quit";

export interface DnsGateDeps {
  /** The names that must point at the box for this base domain: one, or one per product on a shared ingress. */
  names(domain: string): string[];
  /** This box's own interface addresses (the facts the preflight gathered). */
  interfaceAddrs(): readonly string[];
  /** The IPv4 address the person reached the box by, when it was one: that is the value to point the record at. */
  reachedBy: string | null;
  /** The box's public IP via the announced third-party lookup; null when skipped (`--no-ip-lookup`) or failed. */
  publicIp(): Promise<string | null>;
  /** A records for a name: `[]` none yet, `null` could not ask. Defaults to the real resolver. */
  probe?(name: string): Promise<string[] | null>;
  ask: Ask;
  say(text: string): void;
  /** The one spinner: a ladder with a single rung, drawn only where the run is live. */
  climb(rung: { id: string; label: string }): Ladder;
  sleep(ms: number): Promise<void>;
  pollMs?: number;
  capMs?: number;
  /** A fresh label for the wildcard probe, one per survey. Defaults to a random one. */
  label?(): string;
  /** Once, the moment a name is found not pointing here, before anything is asked: the caller keeps the answers so
   * far, so quitting, or ^C during the wait, leaves a run `foxden init --resume` continues from this check. */
  onNotReady?(): Promise<void>;
}

/** What a person who stops at the DNS check is told: their answers are kept, and how to come back. */
export const RESUME_AFTER_DNS = "Nothing has been applied, and your answers so far are kept. When the record is live, run:\n\n  foxden init --resume\n";

/** What a person who stops the install part-way (^C) is told, in the same words: what is kept, and how to carry on. */
export const RESUME_AFTER_STOP = "The steps already finished are kept, and so are your answers. To carry on from here, run:\n\n  foxden init --resume\n";

/** The IPv4 address in an ssh destination (`user@203.0.113.7:2222`), else null: a name says nothing about DNS. */
export function ipv4Of(host: string | null | undefined): string | null {
  const address = host?.slice(host.lastIndexOf("@") + 1).replace(/:\d+$/, "") ?? "";
  return /^(?:\d{1,3}\.){3}\d{1,3}$/.test(address) ? address : null;
}

interface NameState {
  name: string;
  found: string[] | null;
  here: boolean;
}

const mmss = (ms: number): string => {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

/** Does every name already point at this server (or could it not be told)? On "go" the interview carries on. */
export async function dnsGate(deps: DnsGateDeps, domain: string): Promise<GateAnswer> {
  const names = [...new Set(deps.names(domain))];
  const probe = deps.probe ?? ((name: string) => resolveAOrNone(name));
  const pollMs = deps.pollMs ?? POLL_MS;
  const capMs = deps.capMs ?? WAIT_CAP_MS;
  const local = new Set<string>([...deps.interfaceAddrs(), ...(deps.reachedBy !== null ? [deps.reachedBy] : [])]);
  // undefined = not asked yet; the lookup is a third-party call, made once and only when an answer needs it.
  let publicIp: string | null | undefined;
  const lookup = async (): Promise<string | null> => {
    if (publicIp === undefined) publicIp = await deps.publicIp();
    return publicIp;
  };

  // On a suite every product is a name under the domain, so one wildcard `*.<domain>` covers them all. It is asked
  // through a fresh random name each time: re-asking a product's own name could keep answering the "not found" the
  // resolver cached from the first look for minutes after the record went live.
  const under = names.length > 0 && names.every((n) => n !== domain && n.endsWith(`.${domain}`));
  const label = deps.label ?? (() => `foxden-${Math.random().toString(36).slice(2, 10)}`);
  const WILD = `*.${domain}`;
  const survey = async (): Promise<NameState[]> => {
    const states: NameState[] = [];
    for (const name of under ? [...names, WILD] : names) {
      const found = await probe(name === WILD ? `${label()}.${domain}` : name);
      states.push({ name, found, here: found !== null && found.some((a) => local.has(a)) });
    }
    return states;
  };
  /** A name that resolves but matches no interface: a box behind NAT answers with its public address. */
  const settle = async (states: NameState[]): Promise<NameState[]> => {
    if (!states.some((s) => !s.here && s.found !== null && s.found.length > 0)) return states;
    const ip = await lookup();
    return states.map((s) => (ip !== null && s.found?.includes(ip) ? { ...s, here: true } : s));
  };
  /** Not pointing here yet. A name the resolver could not answer is not a verdict, so it never blocks. */
  const behind = (states: NameState[]): NameState[] => {
    const wild = states.find((s) => s.name === WILD);
    // A product name with no record of its own is covered once the wildcard points here.
    const covered = (s: NameState): boolean => wild?.here === true && s.found !== null && s.found.length === 0;
    return states.filter((s) => s.name !== WILD && !s.here && s.found !== null && !covered(s));
  };
  let wildLive = false;
  const check = async (): Promise<NameState[]> => {
    const states = await settle(await survey());
    wildLive = states.some((s) => s.name === WILD && s.here);
    return behind(states);
  };

  let bad = await check();
  if (bad.length === 0) return "go";

  await deps.onNotReady?.();
  const target = (await lookup()) ?? deps.reachedBy ?? "this server's public IP";
  const show = (): void => {
    const rows = recordRows(domain, bad, target, wildLive);
    const width = Math.max(4, ...rows.map((r) => r.name.length));
    deps.say(
      [
        `${bad.length === 1 ? "This name does" : "These names do"} not point at this server yet. Where you manage the domain, create:`,
        "",
        `  ${"name".padEnd(width)}  type  value`,
        ...rows.map((r) => `  ${r.name.padEnd(width)}  A     ${r.value}  (${r.note})`),
        "",
      ].join("\n"),
    );
  };

  show();
  const options: Array<Choice<GateAnswer | "wait">> = [
    { value: "wait", label: "wait", recommended: true, hint: `check every ${pollMs / 1000} seconds for up to ${mmss(capMs)}; ^C stops` },
    { value: "go", label: "continue anyway", hint: "foxden checks again before it installs anything, and stops if it is still wrong" },
    { value: "quit", label: "quit", hint: "come back when the record is live: foxden init --resume" },
  ];

  for (;;) {
    const picked = await deps.ask.select<GateAnswer | "wait">({ message: "DNS is not ready. What now?", options, initialValue: "wait" });
    if (cancelled(picked) || picked === "quit") {
      deps.say(RESUME_AFTER_DNS);
      return "quit";
    }
    if (picked === "go") return "go";

    // wait: one spinner, polled through the same probe, until every name points here or the cap runs out.
    const shown = under ? WILD : names.join(", ");
    const rung = deps.climb({ id: "dns", label: `waiting for DNS: ${shown}` });
    rung.start("dns");
    for (let waited = 0; ; waited += pollMs) {
      bad = await check();
      if (bad.length === 0) {
        rung.done("dns", `${shown} now points at this server`);
        return "go";
      }
      if (waited >= capMs) break;
      rung.update("dns", `waiting for DNS: ${bad.map((s) => s.name).join(", ")}, ${mmss(capMs - waited)} left (^C to stop)`);
      await deps.sleep(pollMs);
    }
    rung.fail("dns", `still not pointing at this server after ${mmss(capMs)}`);
  }
}
