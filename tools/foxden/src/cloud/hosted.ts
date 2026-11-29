/**
 * A free address for a server foxden just rented: `<name>-<4 letters>.hosted.codefox.ai`, with `*.` beside it:
 * and giving it back. Only Codefox can write records under
 * `codefox.ai`, so a small service in Admin does the writing; this machine never holds a DNS credential, and nor
 * does the box. The person renting is usually a stranger to Codefox, so a name is tied to control of the IP, proved
 * the way ACME's HTTP-01 proves control of a name:
 *
 *   1. claim: the service picks a free label and answers with a one-time challenge (a path and a body);
 *   2. over the SSH this machine already has, the body goes onto the box and a one-off responder serves it on
 *      port 80: python3's own http.server, under `timeout`, so it can never outlive a crash here;
 *   3. verify: the service fetches it from the IPv4 itself, and only on a match writes the two A records and
 *      returns the name's release secret, once: saved in the server's record before anything else can fail;
 *   4. the responder is stopped and its files removed whatever happened (port 80 is init's next);
 *   5. the box is set to renew the name's lease itself: a systemd timer that sends the release secret to the
 *      service every six hours, so a server deleted outside foxden stops renewing and its name lapses within a week
 *      (contract §5). Nothing on the box waits on it: a failed renewal changes nothing until a week of them;
 *   6. only then does this wait for the name to resolve to the server, never asking before the records exist, so
 *      no resolver caches a "no such name".
 *
 * The challenge comes from the network, so both halves are held to strict patterns before either goes near a
 * remote shell, and every remote command is built from argv words through `shellJoin`. Everything external is a
 * port: the runner (ssh), `fetch`, a resolver, a clock, so the whole of it runs over fakes.
 *
 * `foxden init` gives the same address to a server the person brought themselves (
 * `commands/init/address.ts`). The steps are one function, `claimAddress`, over an `AddressTarget`: how a script
 * reaches the box, whether its commands need `sudo`, and where the name and its release secret are kept. A rented
 * server's target is its record on this machine and its recorded key (`giveAddress`); init's is the box's own
 * runner and a record on the box.
 */
import {
  claimHostedName,
  releaseHostedName,
  verifyHostedName,
  type FetchLike,
  type HostedRefusal,
} from "../adapters/issuer.ts";
import { shellJoin } from "../adapters/ssh-runner.ts";
import { DEFAULT_ISSUER, issuerProblem, readCredentials } from "../auth/credentials.ts";
import type { FsPort } from "../ports/fs.ts";
import type { CommandRunner, RunResult } from "../ports/runner.ts";
import type { Capabilities, Env } from "../term/capabilities.ts";
import { rentedSshArgv, type Progress } from "./create.ts";
import { HOSTED_LABEL, RELEASE_SECRET, writeServer, type CloudServer, type HostedAddress } from "./workspace.ts";

/** The challenge as it may reach a shell: a path under the one well-known prefix, a token of URL-safe base64. */
export const CHALLENGE_PATH = /^\/\.well-known\/foxden-hosted\/[A-Za-z0-9_-]{16,128}$/;
export const CHALLENGE_BODY = /^[A-Za-z0-9_-]{16,256}$/;

/** Where the responder serves from: tmpfs, gone at the next boot whatever happens here. */
export const RESPONDER_DIR = "/run/foxden-hosted";
/** The challenge's own lifetime (10 minutes): the responder never outlives it. */
export const RESPONDER_SECONDS = 600;
const RESPONDER = ["python3", "-m", "http.server", "80", "--bind", "0.0.0.0", "--directory", RESPONDER_DIR];
/** pgrep/pkill's pattern for the responder. The bracket keeps it from matching the shell running the script, whose
 * own command line carries this text: without it, `pkill -f` kills the script that called it. */
export const RESPONDER_PATTERN = `[p]${RESPONDER.join(" ").slice(1)}`;
/** Fetches the challenge from the responder on the box itself and compares it, byte for byte, with the body. The
 * values arrive as argv, never inside the program. */
const SELF_CHECK = "import sys, urllib.request as u; sys.exit(0 if u.urlopen(sys.argv[1], timeout=2).read() == sys.argv[2].encode() else 1)";

/** The renewer's files on the box: the header carrying the secret (root, 0600 in 0700), and the two units. */
export const RENEWER_HEADER = "/etc/foxden/hosted-renew.header";
export const RENEWER_UNIT = "foxden-hosted-renew";
/** The issuer as it may sit in a unit file's ExecStart: an origin, nothing systemd or a shell would read as syntax. */
const RENEWER_ISSUER = /^https?:\/\/[A-Za-z0-9.:[\]-]+$/;

/** What goes before a command that needs root on a rented server: its login is `deploy`, with passwordless sudo. */
export const RENTED_SUDO: readonly string[] = ["sudo", "-n"];

/** The start script's exits, besides 0 (serving) and ssh's own 255. */
const PORT_BUSY = 10;
const NOT_WRITTEN = 11;
const NOT_SERVING = 12;

const DEFAULT_WAITS = { pollMs: 5_000, giveUpMs: 5 * 60_000 };

export class AddressError extends Error {
  constructor(
    message: string,
    /** The contract's refusal code, or one of this side's: `bad_challenge`, `port_busy`, `ssh`, `responder`, `issuer`. */
    readonly code: string,
    /** What the service said (one cleaned line), when it said something. */
    readonly detail: string = "",
  ) {
    super(message);
    this.name = "AddressError";
  }
}

export interface AddressDeps {
  /** This machine's runner: ssh goes through it, as argv. */
  runner: CommandRunner;
  fs: FsPort;
  /** `~/.config/foxden/cloud`, where the record is. */
  cloudDir: string;
  fetch: FetchLike;
  /** The service's origin (`hostedIssuer`). */
  issuer: string;
  /** A records for a name; null when the lookup itself failed. */
  resolve: (name: string) => Promise<string[] | null>;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  progress: (event: Progress) => void;
  /** How often the resolve wait polls, and when it gives up: a test sets both near zero. */
  waits?: { pollMs: number; giveUpMs: number };
}

/** A box a free address is given to, as the address rung reaches it. */
export interface AddressTarget {
  /** The name asked for; the address is this plus four letters Codefox picks. */
  name: string;
  /** The public IPv4 the address will point at, and that Codefox reads the check from. */
  ipv4: string;
  /** Runs a shell script on the box. `stdin` reaches the script; an unreachable box answers ssh's 255 or throws. */
  run(script: string, opts?: { stdin?: string; timeoutMs?: number }): Promise<RunResult>;
  /** The words before a command that needs root: `RENTED_SUDO`, or none where the script already runs as root. */
  sudo: readonly string[];
  /** Keeps the address, release secret and all, the moment Codefox gives it: before anything else can fail. */
  save(address: HostedAddress): Promise<void>;
  /** Sets the box to renew the name's lease itself, and notes it; false when that failed. Never throws. */
  renew(address: HostedAddress): Promise<boolean>;
}

export interface ClaimedAddress {
  address: HostedAddress;
  resolved: boolean;
  stopped: boolean;
  renewing: boolean;
}

export interface GivenAddress {
  /** The record, now holding the address. */
  server: CloudServer;
  /** The name resolved to the server before the wait gave up. */
  resolved: boolean;
  /** The responder is gone and port 80 free again. False only when stopping it failed: it ends itself within
   * `RESPONDER_SECONDS` regardless. */
  stopped: boolean;
  /** The box renews the name itself. False when setting that up failed: the name then lapses a week after it was
   * given, unless `foxden cloud create --name <server>` is run again. */
  renewing: boolean;
}

/** The service to ask: a saved login's issuer (a staging login asks staging), else `FOXDEN_ISSUER`, else Codefox's
 * own: as `self-update` and `login` choose it. No login is needed: a name is tied to the IP, not to an account. */
export async function hostedIssuer(fs: FsPort, env: Env, caps: Capabilities): Promise<{ issuer: string } | { problem: string }> {
  const saved = await readCredentials(fs, env, caps).catch(() => null);
  if (saved !== null) return { issuer: new URL(saved.issuer).origin };
  const named = env.FOXDEN_ISSUER || DEFAULT_ISSUER;
  if (!named) return { problem: "no Codefox console is named to ask for a free address (sign in with foxden login --issuer, or set FOXDEN_ISSUER)" };
  const wanted = named.replace(/\/+$/, "");
  // An environment variable is never the insecure escape hatch: the release secret travels to this origin.
  if (issuerProblem(wanted, false) !== null) {
    return { problem: `FOXDEN_ISSUER is "${wanted.slice(0, 80)}", and a free address is asked for only over https` };
  }
  return { issuer: new URL(wanted).origin };
}

/** The script that puts the body where the service will look, starts the responder and waits until it serves exactly
 * that body: refused unless both halves of the challenge are in shape. */
export function responderStartScript(challenge: { path: string; body: string }, sudo: readonly string[] = RENTED_SUDO): string {
  if (!CHALLENGE_PATH.test(challenge.path) || !CHALLENGE_BODY.test(challenge.body)) {
    throw new AddressError("Codefox sent a check this foxden will not put on a server", "bad_challenge");
  }
  const file = `${RESPONDER_DIR}${challenge.path}`;
  const local = `http://127.0.0.1${challenge.path}`;
  return [
    // Nothing else may be serving 80: the service would read its answer, and init needs the port next.
    `if ss -ltn 'sport = :80' 2>/dev/null | grep -q LISTEN; then exit ${PORT_BUSY}; fi`,
    `${shellJoin([...sudo, "rm", "-rf", RESPONDER_DIR])} && ${shellJoin([...sudo, "mkdir", "-p", file.slice(0, file.lastIndexOf("/"))])} && ` +
      `${shellJoin(["printf", "%s", challenge.body])} | ${shellJoin([...sudo, "tee", file])} >/dev/null || exit ${NOT_WRITTEN}`,
    `${shellJoin([...sudo, "nohup", "timeout", String(RESPONDER_SECONDS), ...RESPONDER])} >/dev/null 2>&1 </dev/null &`,
    "i=0",
    'while [ "$i" -lt 40 ]; do',
    `  ${shellJoin(["python3", "-c", SELF_CHECK, local, challenge.body])} 2>/dev/null && exit 0`,
    "  i=$((i + 1))",
    "  sleep 0.25",
    "done",
    `exit ${NOT_SERVING}`,
  ].join("\n");
}

/** The script that stops the responder, removes its files and waits: 10 s at most, until it is gone and, when it
 * was started, nothing listens on port 80. */
export function responderStopScript(checkPort: boolean, sudo: readonly string[] = RENTED_SUDO): string {
  const busy = `pgrep -f ${shellJoin([RESPONDER_PATTERN])} >/dev/null${checkPort ? " || ss -ltn 'sport = :80' 2>/dev/null | grep -q LISTEN" : ""}`;
  return [
    `${shellJoin([...sudo, "pkill", "-f", RESPONDER_PATTERN])}`,
    `${shellJoin([...sudo, "rm", "-rf", RESPONDER_DIR])}`,
    "i=0",
    `while ${busy}; do`,
    `  if [ "$i" -eq 20 ]; then ${shellJoin([...sudo, "pkill", "-KILL", "-f", RESPONDER_PATTERN])}; fi`,
    '  if [ "$i" -ge 40 ]; then exit 1; fi',
    "  i=$((i + 1))",
    "  sleep 0.25",
    "done",
  ].join("\n");
}

/** The renewer's two units: a oneshot that POSTs to the renew route with the secret's header file (never the secret
 * on a command line, where `ps` would show it), and the timer that runs it every six hours, jittered, and once a
 * quarter of an hour after each boot. Refused unless the label and issuer are in shape: both land in a unit file. */
export function renewerUnits(address: Pick<HostedAddress, "label" | "fqdn" | "issuer">): { service: string; timer: string } {
  if (!HOSTED_LABEL.test(address.label) || !RENEWER_ISSUER.test(address.issuer)) {
    throw new AddressError("this server's record holds an address foxden will not put in a unit file", "unexpected");
  }
  const url = `${address.issuer}/api/cli/hosted-names/${address.label}/renew`;
  return {
    service: [
      "[Unit]",
      `Description=Renew ${address.label}, this server's free address from Codefox`,
      "Wants=network-online.target",
      "After=network-online.target",
      "",
      "[Service]",
      "Type=oneshot",
      `ExecStart=/usr/bin/curl -fsS --max-time 30 --retry 3 --retry-delay 60 -X POST -H @${RENEWER_HEADER} ${url}`,
      "",
    ].join("\n"),
    timer: [
      "[Unit]",
      `Description=Renew ${address.label} every six hours`,
      "",
      "[Timer]",
      "OnBootSec=15min",
      "OnUnitActiveSec=6h",
      "RandomizedDelaySec=20min",
      "",
      "[Install]",
      "WantedBy=timers.target",
      "",
    ].join("\n"),
  };
}

/** The script that installs the renewer. The secret arrives on stdin, one line, and goes only into the header file
 * (created 0600 before it is written); everything else is argv words. Running it again rewrites all three files. */
export function renewerInstallScript(address: Pick<HostedAddress, "label" | "fqdn" | "issuer">, sudo: readonly string[] = RENTED_SUDO): string {
  const units = renewerUnits(address);
  const unit = (suffix: string) => `/etc/systemd/system/${RENEWER_UNIT}.${suffix}`;
  return [
    "set -e",
    "IFS= read -r secret",
    shellJoin([...sudo, "install", "-d", "-m", "700", RENEWER_HEADER.slice(0, RENEWER_HEADER.lastIndexOf("/"))]),
    shellJoin([...sudo, "install", "-m", "600", "/dev/null", RENEWER_HEADER]),
    `printf 'Authorization: Bearer %s\\n' "$secret" | ${shellJoin([...sudo, "tee", RENEWER_HEADER])} >/dev/null`,
    `${shellJoin(["printf", "%s", units.service])} | ${shellJoin([...sudo, "tee", unit("service")])} >/dev/null`,
    `${shellJoin(["printf", "%s", units.timer])} | ${shellJoin([...sudo, "tee", unit("timer")])} >/dev/null`,
    shellJoin([...sudo, "systemctl", "daemon-reload"]),
    shellJoin([...sudo, "systemctl", "enable", "--now", `${RENEWER_UNIT}.timer`]),
  ].join("\n");
}

/**
 * Sets the box to renew its name, and notes it in the record. Never throws: a box that does not renew keeps its name
 * for a week, which the end screen says, and running `create` again retries just this.
 */
export async function installRenewer(
  server: CloudServer,
  deps: Pick<AddressDeps, "runner" | "fs" | "cloudDir" | "now">,
): Promise<{ server: CloudServer; renewing: boolean }> {
  const address = server.address;
  if (address === undefined || server.ipv4 === null || !RELEASE_SECRET.test(address.releaseSecret)) return { server, renewing: false };
  try {
    const script = renewerInstallScript(address);
    const res = await deps.runner.run(rentedSshArgv(server.sshKey, server.ipv4, script), { stdin: `${address.releaseSecret}\n`, timeoutMs: 60_000 });
    if (res.code !== 0) return { server, renewing: false };
    const next: CloudServer = { ...server, address: { ...address, renewing: deps.now().toISOString() }, updatedAt: deps.now().toISOString() };
    await writeServer(deps.fs, deps.cloudDir, next);
    return { server: next, renewing: true };
  } catch {
    return { server, renewing: false };
  }
}

/** A refusal from the service, in the person's words. */
function fromService(answer: HostedRefusal, server: { name: string; ipv4: string }, issuer: string): AddressError {
  const why: Record<string, string> = {
    not_configured: "Codefox is not giving out free addresses right now",
    capacity: "Codefox has given out all the free addresses it gives in a week",
    rate_limited: "Codefox is limiting how often this network can ask; wait a few minutes",
    ip_not_public: `Codefox names only public addresses, and ${server.ipv4} is not one`,
    bad_request: `Codefox would not name "${server.name}"`,
    challenge_failed: `Codefox could not read the check from ${server.ipv4} on port 80`,
    expired: "the request for a name ran out before it was checked",
    not_found: "the request for a name ran out before it was checked",
    not_pending: "the request for a name was already used",
    dns_failed: "Codefox could not write the address's DNS records",
    unauthorized: "Codefox did not accept this machine's release secret for it",
    unreachable: `could not reach Codefox at ${issuer}`,
    unexpected: `${issuer} answered with something this foxden cannot use`,
  };
  return new AddressError(why[answer.code] ?? why.unexpected!, answer.code, answer.message);
}

/** The responder's failure to start, by the script's exit. */
function startFailure(code: number, ip: string, stderr: string): AddressError {
  if (code === PORT_BUSY) return new AddressError(`something on ${ip} already answers on port 80, so foxden could not prove the server is yours`, "port_busy");
  if (code === 255) return new AddressError(`could not reach ${ip} over SSH to prove the server is yours`, "ssh", stderr.trim().split("\n").at(-1) ?? "");
  if (code === NOT_WRITTEN) return new AddressError(`could not write Codefox's check on ${ip}`, "responder");
  return new AddressError(`${ip} did not answer Codefox's check on port 80`, "responder");
}

/** What the claim needs besides the box: the service, a resolver, a clock, and where to say what it is doing. */
export type ClaimDeps = Pick<AddressDeps, "fetch" | "issuer" | "resolve" | "now" | "sleep" | "progress" | "waits">;

/**
 * Claim, prove, verify, save, stop, renew, resolve: the address rung, for any box. Throws `AddressError` when there is
 * no address; the box itself is untouched by any failure here. A name that went live has been handed to `target.save`
 * before this returns or throws, release secret and all.
 */
export async function claimAddress(target: AddressTarget, deps: ClaimDeps): Promise<ClaimedAddress> {
  const ip = target.ipv4;
  deps.progress({ rung: "address", state: "start", text: "ask Codefox for a free address" });
  const claim = await claimHostedName(deps.fetch, deps.issuer, { name: target.name, ipv4: ip });
  if (!claim.ok) throw fromService(claim, { name: target.name, ipv4: ip }, deps.issuer);
  // Refused here, before any ssh: the path and body are the network's choice.
  const start = responderStartScript(claim.value.challenge, target.sudo);

  deps.progress({ rung: "address", state: "detail", text: `${claim.value.fqdn}: prove ${ip} is yours, on port 80` });
  let address: HostedAddress | null = null;
  let started = true;
  let failure: unknown = null;
  try {
    const res = await target.run(start, { timeoutMs: 60_000 });
    if (res.code !== 0) {
      started = res.code !== PORT_BUSY;
      throw startFailure(res.code, ip, res.stderr);
    }
    deps.progress({ rung: "address", state: "detail", text: `${claim.value.fqdn}: Codefox checks ${ip}` });
    const verified = await verifyHostedName(deps.fetch, deps.issuer, claim.value.id);
    if (!verified.ok) throw fromService(verified, { name: target.name, ipv4: ip }, deps.issuer);
    const grant = verified.value;
    // Given once: written before anything else can fail, whatever it names, it is what releases that name.
    address = { label: grant.label, fqdn: grant.fqdn, ipv4: grant.ipv4, releaseSecret: grant.releaseSecret, issuer: deps.issuer, at: deps.now().toISOString() };
    await target.save(address);
    if (grant.ipv4 !== ip || grant.fqdn !== claim.value.fqdn) {
      throw new AddressError(`${deps.issuer} gave ${grant.fqdn} for ${grant.ipv4}, not the name it offered for ${ip}`, "unexpected");
    }
  } catch (err) {
    failure = err;
  }
  // Always: the responder stops and its files go, whatever happened above, port 80 is init's next.
  const stopped = await stopResponder(target, started);
  if (failure !== null || address === null) {
    // The responder ends itself within its timeout; until then port 80 is not init's, and the person should know.
    if (!stopped && failure instanceof AddressError) {
      throw new AddressError(`${failure.message}, and its check may hold port 80 for up to ${RESPONDER_SECONDS / 60} minutes`, failure.code, failure.detail);
    }
    throw failure;
  }

  const fqdn = address.fqdn;
  deps.progress({ rung: "address", state: "detail", text: `${fqdn}: set ${ip} to renew it itself` });
  const renewing = await target.renew(address);
  deps.progress({ rung: "address", state: "detail", text: `${fqdn}: wait for it to point at ${ip}` });
  const resolved = await resolvesTo(fqdn, ip, deps);
  deps.progress({ rung: "address", state: "done", text: resolved ? fqdn : `${fqdn} (not resolving yet)` });
  return { address, resolved, stopped, renewing };
}

/**
 * The address rung for a server foxden rented: its record on this machine keeps the name, and ssh with its recorded
 * key reaches it. Throws `AddressError` when there is no address; the server itself is untouched by any failure here.
 * A name that went live is in the record before this returns or throws, release secret and all.
 */
export async function giveAddress(server: CloudServer, deps: AddressDeps): Promise<GivenAddress> {
  const ip = server.ipv4;
  if (ip === null) throw new AddressError(`${server.name} has no IPv4 address to name`, "unexpected");
  let saved = server;
  const claimed = await claimAddress(
    {
      name: server.name,
      ipv4: ip,
      sudo: RENTED_SUDO,
      run: (script, opts) => deps.runner.run(rentedSshArgv(server.sshKey, ip, script), opts),
      save: async (address) => {
        saved = { ...server, address, updatedAt: deps.now().toISOString() };
        await writeServer(deps.fs, deps.cloudDir, saved);
      },
      renew: async () => {
        const renewer = await installRenewer(saved, deps);
        saved = renewer.server;
        return renewer.renewing;
      },
    },
    deps,
  );
  return { server: saved, resolved: claimed.resolved, stopped: claimed.stopped, renewing: claimed.renewing };
}

async function stopResponder(target: Pick<AddressTarget, "run" | "sudo">, checkPort: boolean): Promise<boolean> {
  try {
    return (await target.run(responderStopScript(checkPort, target.sudo), { timeoutMs: 60_000 })).code === 0;
  } catch {
    return false;
  }
}

/** Polls until `fqdn` resolves to `ip`: first after one interval, since the records were only just written. */
async function resolvesTo(fqdn: string, ip: string, deps: Pick<AddressDeps, "resolve" | "now" | "sleep" | "waits">): Promise<boolean> {
  const { pollMs, giveUpMs } = deps.waits ?? DEFAULT_WAITS;
  const started = deps.now().getTime();
  for (;;) {
    await deps.sleep(pollMs);
    const got = await deps.resolve(fqdn).catch(() => null);
    if (got?.includes(ip)) return true;
    if (deps.now().getTime() - started >= giveUpMs) return false;
  }
}

/** Gives the name back, and drops it from the record. Throws `AddressError` (the record unchanged, the secret kept)
 * when the service did not release it. */
export async function releaseAddress(
  server: CloudServer,
  deps: Pick<AddressDeps, "fs" | "cloudDir" | "fetch" | "now">,
): Promise<CloudServer> {
  const address = server.address;
  if (address === undefined) return server;
  const answer = await releaseHostedName(deps.fetch, address.issuer, address.label, address.releaseSecret);
  if (!answer.ok) throw fromService(answer, { name: server.name, ipv4: address.ipv4 }, address.issuer);
  const { address: _released, ...rest } = server;
  const next: CloudServer = { ...rest, updatedAt: deps.now().toISOString() };
  await writeServer(deps.fs, deps.cloudDir, next);
  return next;
}
