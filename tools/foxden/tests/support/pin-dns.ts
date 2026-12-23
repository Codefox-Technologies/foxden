/**
 * Pin DNS, for the same reason as `pin-home.ts`: the gate must not depend on
 * the developer's network. Every lookup the suite makes without an injected
 * `DnsResolver` answers NXDOMAIN at once, which is what CI's resolver says for
 * the fixture domains (`meet.example.com`, `crm.example.com`, `*.invalid`).
 *
 * Before this, `init`'s preflight resolved those names for real. On a Mac with
 * a slow or blocked resolver each lookup waited out its 5 s timeout, the
 * integration tests hit theirs at the same moment, and one stalled run took
 * 64 tests down with it, none of them a regression.
 *
 * A test that needs an answer injects a `DnsResolver`; this only makes the
 * fall-through case hermetic. The last lines do the same for `fetch`.
 */
import { mock } from "bun:test";

const nxdomain = async (name: string): Promise<never> => {
  throw Object.assign(new Error(`queryA ENOTFOUND ${name}`), { code: "ENOTFOUND" });
};

// An A lookup is refused rather than answered "no such name": `resolveA` folds every failure into null (as it did),
// and the DNS wait (init/dns.ts) reads null as "could not ask" and stays out of a test about something else. A
// name not created yet is `[]`, which a test of it injects as a probe.
const unreachable = async (name: string): Promise<never> => {
  throw Object.assign(new Error(`queryA ECONNREFUSED ${name}`), { code: "ECONNREFUSED" });
};

mock.module("node:dns/promises", () => ({ resolve4: unreachable, resolveTxt: nxdomain, resolveNs: unreachable, resolveMx: unreachable }));

// The same for `fetch`. `init` now asks Codefox for a free address when a person takes the first row
// of its address question, through the real `fetch` unless a test injects one (`InitDeps.hostedFetch`). A test that
// answers that question by accident must fail at once, here, and never reach admin.example.com. Loopback and unix
// sockets are a test's own servers and pass through.
const realFetch = globalThis.fetch;
globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  const own = (init as { unix?: string } | undefined)?.unix !== undefined || ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (!own) return Promise.reject(new TypeError(`fetch failed: the suite does not reach the network (${url.origin}); inject a fetch`));
  return realFetch(input, init);
}) as typeof fetch;
