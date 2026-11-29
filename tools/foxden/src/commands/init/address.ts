/**
 * The free address for a server the person brought themselves: `<name>-xxxx.hosted.codefox.ai`, asked of Codefox when
 * `init`'s address question is answered "a free one" (product owner).
 * Until now only a server `foxden cloud` rented could have one, so a
 * person with a server and no domain had to buy a domain and make a DNS record before anything could be installed.
 *
 * The claim is `cloud/hosted.ts`'s, unchanged: Codefox picks a name, this server proves it holds the IP on port 80,
 * Codefox writes the records. What differs is the box (`AddressTarget`):
 *  - it is reached through the runner `init` already drives it with, which is root (or `sudo -n`) already, so the
 *    scripts carry no `sudo` of their own;
 *  - there is no rented-server record on this machine, so the name and its release secret are kept on the box, in
 *    `BOX_ADDRESS_PATH` (root, 0600). That is also what a second run reads: a box that holds an address keeps it,
 *    and Codefox is not asked again;
 *  - the name is the owner's email domain (`ops@acme.io` gives `acme-io-xxxx`), not a server name.
 *
 * It runs after the questions and before the plan, because every later step needs the domain. It is not a plan step:
 * what it leaves on the box is the record, the renewal timer and nothing else, and a dry run never reaches it.
 * Every side effect crosses the runner or `FsPort`; the service is asked through an injected `fetch`.
 */
import { publicIpLookup, resolveAOrNone } from "../../adapters/dns.ts";
import type { FetchLike } from "../../adapters/issuer.ts";
import { AddressError, claimAddress, hostedIssuer, renewerInstallScript, type AddressTarget } from "../../cloud/hosted.ts";
import { isServerName, parseAddress, type HostedAddress } from "../../cloud/workspace.ts";
import type { FsPort } from "../../ports/fs.ts";
import type { CommandRunner } from "../../ports/runner.ts";
import type { Capabilities, Env } from "../../term/capabilities.ts";
import type { Ladder } from "../../term/ladder.ts";
import { ipv4Of } from "./dns-gate.ts";

/** The box's own record of its free address: the name, where it points and what releases it. Root only. */
export const BOX_ADDRESS_PATH = "/etc/foxden/hosted-address.json";

/** The name asked for when the email's domain does not make one Codefox will take. */
export const FALLBACK_NAME = "foxden-server";

/** The free address this box already holds, from its own record; null when it has none or the record is not one. */
export async function heldAddress(boxFs: FsPort): Promise<HostedAddress | null> {
  try {
    if (!(await boxFs.exists(BOX_ADDRESS_PATH))) return null;
    return parseAddress(JSON.parse(await boxFs.readFile(BOX_ADDRESS_PATH)));
  } catch {
    return null;
  }
}

async function keep(boxFs: FsPort, address: HostedAddress): Promise<void> {
  await boxFs.mkdir(BOX_ADDRESS_PATH.slice(0, BOX_ADDRESS_PATH.lastIndexOf("/")), 0o700);
  await boxFs.writeFileAtomic(BOX_ADDRESS_PATH, `${JSON.stringify(address, null, 2)}\n`, 0o600);
}

/** The name to ask Codefox for, from the owner's email: `ops@acme.io` gives `acme-io`. A domain that makes no name
 * the service takes (it starts with a digit, it is one letter) gives `FALLBACK_NAME`. */
export function addressName(email: string): string {
  const domain = email.slice(email.lastIndexOf("@") + 1).toLowerCase();
  const name = domain
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28)
    .replace(/-+$/, "");
  return isServerName(name) ? name : FALLBACK_NAME;
}

/** Whether Codefox is giving out free addresses right now: `GET /api/cli/hosted-names` answers `{ giving: true }`.
 * The installer offers the free address only on a yes (FL-51): an Admin that is not set up to give names (an outside
 * install's own, or Codefox's own while the service is off) answers `giving: false`, and one older than the question
 * answers 405. Anything but a clear yes, in three seconds, is a no: the person is asked for their own domain, as
 * before. Never throws. */
export async function freeAddressGiven(input: { localFs: FsPort; env: Env; caps: Capabilities; fetch: FetchLike }): Promise<boolean> {
  try {
    const service = await hostedIssuer(input.localFs, input.env, input.caps);
    if ("problem" in service) return false;
    const res = await input.fetch(`${service.issuer}/api/cli/hosted-names`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(3_000),
    });
    if (!res.ok) return false;
    const body = (await res.json()) as unknown;
    return typeof body === "object" && body !== null && (body as { giving?: unknown }).giving === true;
  } catch {
    return false;
  }
}

export interface FreeAddressInput {
  /** The box's runner and disk: the ones `init` installs through. */
  runner: CommandRunner;
  boxFs: FsPort;
  /** This machine's disk and environment, for which Codefox to ask (`hostedIssuer`). */
  localFs: FsPort;
  env: Env;
  caps: Capabilities;
  /** How the box was reached (`root@203.0.113.7`), or null when `init` runs on the box itself. */
  host: string | null;
  /** The owner's email: its domain names the address. */
  email: string;
  /** `--no-ip-lookup`: never ask a third party for this server's public IP. */
  noIpLookup: boolean;
  fetch: FetchLike;
  /** A records for a name. Defaults to the real resolver. */
  resolve?: (name: string) => Promise<string[] | null>;
  sleep: (ms: number) => Promise<void>;
  now?: () => Date;
  /** How often the resolve wait polls, and when it gives up: a test sets both near zero. */
  waits?: { pollMs: number; giveUpMs: number };
  say(text: string): void;
  /** The one spinner: a ladder with a single rung, drawn only where the run is live. */
  climb(rung: { id: string; label: string }): Ladder;
}

export type FreeAddress =
  | { ok: true; fqdn: string; /** The box already held it: Codefox was not asked. */ reused: boolean; renewing: boolean }
  | { ok: false; /** Why, as one sentence with no full stop. */ why: string; /** What Codefox said, when it said something. */ detail: string; code: string };

const RUNG = "address";

/** A free address for this box: the one it holds, or a new one from Codefox. Never throws. */
export async function takeFreeAddress(input: FreeAddressInput): Promise<FreeAddress> {
  const now = input.now ?? (() => new Date());
  const run: AddressTarget["run"] = (script, opts) => input.runner.run(["sh", "-c", script], opts);
  const renew = async (address: HostedAddress): Promise<boolean> => {
    try {
      const res = await run(renewerInstallScript(address, []), { stdin: `${address.releaseSecret}\n`, timeoutMs: 60_000 });
      if (res.code !== 0) return false;
      await keep(input.boxFs, { ...address, renewing: now().toISOString() });
      return true;
    } catch {
      return false;
    }
  };

  const held = await heldAddress(input.boxFs);
  if (held !== null) {
    // A box whose renewal timer could not be set the first time gets another go: without it the name lapses in a week.
    const renewing = held.renewing !== undefined || (await renew(held));
    return { ok: true, fqdn: held.fqdn, reused: true, renewing };
  }

  const service = await hostedIssuer(input.localFs, input.env, input.caps);
  if ("problem" in service) return { ok: false, why: service.problem, detail: "", code: "issuer" };

  let found = ipv4Of(input.host);
  if (found === null && !input.noIpLookup) {
    input.say("foxden init: looking up this server's public IP via https://checkip.amazonaws.com (skip with --no-ip-lookup)");
    found = await publicIpLookup(input.runner);
  }
  const ip = found;
  if (ip === null) {
    return { ok: false, why: "foxden could not tell this server's public IPv4 address, which is what the address points at", detail: "", code: "no_ip" };
  }

  const rung = input.climb({ id: RUNG, label: "asking Codefox for a free address" });
  rung.start(RUNG);
  const claim = (name: string) =>
    claimAddress(
      { name, ipv4: ip, sudo: [], run, save: (address) => keep(input.boxFs, address), renew },
      {
        fetch: input.fetch,
        issuer: service.issuer,
        resolve: input.resolve ?? ((name) => resolveAOrNone(name)),
        now,
        sleep: input.sleep,
        progress: (event) => rung.update(RUNG, event.text),
        ...(input.waits ? { waits: input.waits } : {}),
      },
    );
  try {
    const name = addressName(input.email);
    // A name Codefox will not give (it holds a reserved word) is asked again as the plain one, once.
    const claimed = await claim(name).catch((err: unknown) => {
      if (err instanceof AddressError && err.code === "bad_request" && name !== FALLBACK_NAME) return claim(FALLBACK_NAME);
      throw err;
    });
    const fqdn = claimed.address.fqdn;
    if (!claimed.resolved) {
      rung.fail(RUNG, `${fqdn} does not resolve yet`);
      return {
        ok: false,
        why: `${fqdn} is this server's address now, but it does not point here yet. Run foxden init again in a few minutes: it keeps this address`,
        detail: "",
        code: "not_resolving",
      };
    }
    rung.done(RUNG, `${fqdn} points at this server`);
    return { ok: true, fqdn, reused: false, renewing: claimed.renewing };
  } catch (err) {
    rung.fail(RUNG, "no free address");
    if (err instanceof AddressError) return { ok: false, why: err.message, detail: err.detail, code: err.code };
    return { ok: false, why: err instanceof Error ? err.message : String(err), detail: "", code: "unexpected" };
  }
}
