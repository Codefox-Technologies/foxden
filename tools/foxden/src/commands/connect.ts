/**
 * `foxden server add [address]`: from a computer that is not the server, which server foxden looks after. It is reached
 * once over SSH, to prove it can be, and saved (`src/connection.ts`); every command after that works there.
 *
 * A person needs the address their provider shows, and nothing they would have to look up:
 *  - an address with nobody in front (`203.0.113.7`) is tried as root, who a new server knows, then as the name they
 *    have on this computer;
 *  - a server never met before shows its fingerprint and waits for a yes. Nothing is trusted silently: a yes to the wrong
 *    server hands it whatever foxden sends. `--trust-host-key` answers ahead of time, for a script;
 *  - a server that does not know this computer is opened with what the person does have: its password, typed once to ssh
 *    itself and never seen here, a key file, or one line to send to whoever runs it.
 * Every later connection signs in with a key (`BatchMode=yes`).
 */
import { gatherHostFacts, type HostFacts } from "../adapters/host-facts.ts";
import { LocalRunner } from "../adapters/local-runner.ts";
import { SshFs } from "../adapters/ssh-fs.ts";
import { muxHost, parseHost, SshRunner } from "../adapters/ssh-runner.ts";
import { homeDir } from "../auth/credentials.ts";
import { discoverBoxes, type BoxCandidate } from "../box-discovery.ts";
import { fullName } from "../catalog.ts";
import { connectionPath, isBoxName, readBoxes, readConnection, savedAge, saveBox } from "../connection.ts";
import { isOffline } from "../network.ts";
import { RealFs, type FsPort } from "../ports/fs.ts";
import { RunnerError, type CommandRunner } from "../ports/runner.ts";
import { likelyServers, readSshHosts, type SshConfigHost } from "../ssh-config.ts";
import { classifyFailure, createKey, hostFingerprint, letInArgv, localPublicKeys, normalizeSpec, type Failure } from "../ssh-onboard.ts";
import { cancelled, clackAsk, type Ask } from "../term/ask.ts";
import { processCapabilities, type Capabilities, type Env } from "../term/capabilities.ts";
import { sentenceList } from "../term/format.ts";
import { emitJson, failJson, note } from "../term/json.ts";
import { statusLine } from "../term/live.ts";
import { paint, symbol } from "../term/render.ts";
import { stripEscapes } from "../term/untrusted.ts";
import { emitHelp, flagFailure, truncateArg, wantsHelp } from "../term/usage.ts";
import { realSpawnInherit, type SpawnInherit } from "./backup.ts";
import { installedProducts, runningComposeProjects } from "./resolve-product.ts";

const COMMAND = "foxden server add";

const HELP = [
  "foxden server add: usage: foxden server add [address] [options]",
  "",
  "Say which server foxden looks after from this computer. Every command after that works there.",
  "",
  "  foxden server add                     asks for the address",
  "  foxden server add 203.0.113.7         a server you have; root is tried first, then your own name",
  "  foxden server add deploy@203.0.113.7  as somebody else",
  "",
  "The first time, it shows the server's fingerprint and asks whether to trust it. If the server does not know this computer yet, you can type its password once, or point at the key file your provider gave you.",
  "",
  "Options",
  "  --name <name>          what to call it (default: its address)",
  "  --identity <file>      the private key to sign in with",
  "  --jump <user@host>     reach it through another server (ssh's -J)",
  "  --trust-host-key       trust its fingerprint without asking, for a script that has checked it",
  "  --where                the saved server, without reaching it",
  "  --json                 one JSON document",
  "",
  "It is saved in ~/.config/foxden/connection.json: the address and the key's path, never a secret.",
].join("\n");

export interface ConnectDeps {
  /** The runner that spawns `ssh` on this computer. */
  localRunner?: CommandRunner;
  fs?: FsPort;
  env?: Env;
  caps?: Capabilities;
  ask?: Ask;
  /** Runs ssh in this terminal, so it can ask for the server's password itself. */
  spawn?: SpawnInherit;
  /** Test seam: the servers this computer knows. */
  discover?: () => Promise<BoxCandidate[]>;
  now?: () => Date;
  /** Another command goes on from here: no next step is printed. */
  thenRuns?: boolean;
}

const VALUED = ["--identity", "--jump", "--name"] as const;

interface Parsed {
  spec?: string;
  identity?: string;
  jump?: string;
  name?: string;
  trust: boolean;
  where: boolean;
  json: boolean;
}

function parse(args: readonly string[]): Parsed {
  const parsed: Parsed = { trust: args.includes("--trust-host-key"), where: args.includes("--where"), json: args.includes("--json") };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const valued = VALUED.find((f) => f === arg);
    if (valued !== undefined) {
      const value = args[++i];
      if (value !== undefined) parsed[valued.slice(2) as "identity" | "jump" | "name"] = value;
    } else if (!arg.startsWith("-") && parsed.spec === undefined) parsed.spec = arg;
  }
  return parsed;
}

/** What `--json` says about a server that was reached. */
export interface Probe {
  host: string;
  identity: string | null;
  user: string;
  /** How root is reached from that user. */
  access: "root" | "sudo" | "none";
  os: string | null;
  installed: string[];
  hostFacts: HostFacts | null;
}

/** ssh got no further: what it means, and its own words. */
class Refused extends Error {
  constructor(
    readonly failure: Failure,
    readonly stderr: string,
  ) {
    super(failure.says);
  }
}

/** How a server is reached. */
interface Way {
  spec: string;
  identity?: string;
  jump?: string;
  trust: boolean;
}

/** Reaches the server and looks at it. Throws `Refused` when ssh cannot get in. */
async function look(way: Way, localRunner: CommandRunner, env: Env, platform: string): Promise<Probe> {
  const host = parseHost(way.spec)!;
  if (way.identity !== undefined) host.identity = way.identity;
  if (way.jump !== undefined) host.proxyJump = way.jump;
  if (way.trust) host.acceptNewHostKey = true;
  // One connection for all of it.
  const runner = new SshRunner(muxHost(host, env, platform), localRunner);
  let who;
  try {
    who = await runner.runUnprivileged(["id", "-un"], { timeoutMs: 20_000 });
  } catch (err) {
    if (!(err instanceof RunnerError)) throw err;
    if (err.kind !== "spawn") throw new Refused(classifyFailure("connection timed out"), "");
    throw new Refused({ kind: "unknown", says: "foxden reaches a server with ssh, and it is not installed on this computer.", next: "Install the OpenSSH client, then run this again." }, "");
  }
  if (who.code !== 0) throw new Refused(classifyFailure(who.stderr), who.stderr);

  const fs = new SshFs(runner);
  const [access, uname, hostFacts, installed] = await Promise.all([
    runner.accessLevel(),
    runner.run(["uname", "-srm"], { timeoutMs: 15_000 }).catch(() => null),
    gatherHostFacts({ runner, fs, probeEgress: false, timeoutMs: 15_000 }).catch(() => null),
    runningComposeProjects(runner).then((running) => installedProducts(fs, undefined, running)).catch(() => [] as string[]),
  ]);
  return {
    host: way.spec,
    identity: way.identity ?? null,
    // The server chose these words, and they are printed.
    user: stripEscapes(who.stdout).trim() || host.destination,
    access,
    os: uname?.code === 0 ? stripEscapes(uname.stdout).trim() : null,
    installed,
    hostFacts,
  };
}

/** Why the server a connection goes through is in the way, or null. ssh opens that leg with a process of its own, which
 * asks its questions behind foxden's back and then reads as the far server not answering, so it is tried first, alone. */
async function jumpRefuses(jump: string, localRunner: CommandRunner): Promise<string | null> {
  const host = parseHost(jump);
  // Several in a row are ssh's own to sort out.
  if (host === null || jump.includes(",")) return null;
  const res = await localRunner
    .run(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", ...(host.port === undefined ? [] : ["-p", String(host.port)]), "--", host.destination, "true"], { timeoutMs: 20_000 })
    .catch(() => null);
  if (res === null || res.code !== 255) return null;
  const failure = classifyFailure(res.stderr);
  return failure.kind === "unknown" ? null : failure.says;
}

export async function run(args: string[], deps: ConnectDeps = {}): Promise<number> {
  const env = deps.env ?? {};
  const caps = deps.caps ?? processCapabilities(args, env);
  const fs = deps.fs ?? new RealFs();
  const localRunner = deps.localRunner ?? new LocalRunner(env);
  const ask = deps.ask ?? clackAsk;
  const now = deps.now ?? (() => new Date());

  if (wantsHelp(args)) return emitHelp(args, "connect", HELP, caps);
  const badFlag = flagFailure(COMMAND, args, caps, { positionals: 1, boolean: ["--trust-host-key", "--where", "--verbose"], valued: [...VALUED] });
  if (badFlag !== null) return badFlag;
  const parsed = parse(args);
  const { json } = parsed;
  const person = caps.interactive && !json;
  const refuse = (message: string): number => failJson(json, `${COMMAND}: ${message}`, { extra: { connected: false }, caps });

  if (args.includes("--host")) return refuse(`the address is a word of its own here.\n  → ${COMMAND} ${truncateArg(args[args.indexOf("--host") + 1] ?? "") || "203.0.113.7"}`);
  if (parsed.name !== undefined && !isBoxName(parsed.name)) return refuse(`"${truncateArg(parsed.name)}" cannot be a name: one word of letters, digits, dots, dashes and underscores.`);
  if (parsed.where) return reportWhere(fs, env, caps, json, now());
  let identity: string | undefined;
  if (parsed.identity !== undefined) {
    const checked = await checkIdentity(parsed.identity, fs, env);
    if (!checked.ok) return refuse(`--identity: ${checked.why}`);
    identity = checked.path;
  }

  let spec = parsed.spec === undefined ? undefined : normalizeSpec(parsed.spec);
  let name = parsed.name;
  if (spec === undefined) {
    if (!person) return refuse(`which server? Give its address.\n  → ${COMMAND} root@203.0.113.7\n  → foxden server   the ones that are saved`);
    const discover = deps.discover ?? (() => discoverBoxes({ fs, env, runner: localRunner, offline: isOffline(args, env) }));
    const picked = await askServer(discover, fs, env, caps, ask);
    if (picked === null) return 130;
    spec = picked.spec;
    identity ??= picked.identity;
    name ??= picked.name;
  }
  if (parseHost(spec) === null) return refuse(`"${truncateArg(spec)}" is not a server's address. One looks like 203.0.113.7, root@203.0.113.7 or vps.example.com.`);

  const known = likelyServers(await readSshHosts(fs, env));
  const way: Way = { spec, trust: parsed.trust, ...(identity !== undefined ? { identity } : {}), ...(parsed.jump ? { jump: parsed.jump } : {}) };
  const between = way.jump === undefined ? null : await jumpRefuses(way.jump, localRunner);
  if (between !== null) return refuse(`the server in between, ${truncateArg(way.jump!)}, does not let this computer through. ${between}\n  → ssh ${truncateArg(way.jump!)}   sign in to it once, then run this again`);
  // A person who named nobody is tried as root, then as themselves. A script gets exactly what it wrote.
  const nameless = person && !spec.includes("@") && !known.some((h) => h.alias === spec);
  let others: string[] = [];
  if (nameless) {
    way.spec = `root@${spec}`;
    others = [spec];
  }
  let letIn = false;
  let probe: Probe | null = null;
  while (probe === null) {
    const watching = person ? statusLine(caps, `connecting to ${way.spec}`) : null;
    let refused: Refused;
    try {
      probe = await look(way, localRunner, env, caps.platform);
      break;
    } catch (err) {
      if (!(err instanceof Refused)) throw err;
      refused = err;
    } finally {
      watching?.stop();
    }
    const { failure, stderr } = refused;
    if (json) {
      note(`${COMMAND}: could not connect to ${way.spec}`, undefined, caps);
      // The one failure a second run settles: the document carries the line to compare.
      const fingerprint = failure.kind === "host-key-unknown" ? await fingerprintOf(way.spec, known, localRunner) : undefined;
      emitJson({ ok: false, connected: false, host: way.spec, error: failure.says, kind: failure.kind, ...(fingerprint !== undefined ? { fingerprint } : {}), ssh: stderr.trim() });
      return 1;
    }
    if ((failure.kind === "host-key-unknown" || (failure.kind === "host-key-changed" && person)) && !way.trust) {
      if (!(await trusts(way.spec, known, localRunner, caps, ask, failure.kind === "host-key-changed"))) return 1;
      way.trust = true;
    } else if (failure.kind === "no-permission" && others.length > 0) {
      way.spec = others.shift()!;
    } else if (failure.kind === "no-permission" && !letIn) {
      const opened = await getIn(nameless ? spec : way.spec, way, { fs, env, caps, ask, localRunner, spawn: deps.spawn ?? realSpawnInherit(env) });
      if (typeof opened === "number") return opened;
      Object.assign(way, opened.way);
      letIn = opened.letIn;
    } else {
      note(`${paint(caps, `Could not connect to ${way.spec}.`, "error")} ${failure.says}`, undefined, caps);
      // Its key was put there a moment ago, so what is in the way is on this computer.
      if (letIn && failure.kind === "no-permission") note(`  This computer's key is there now, but it has a passphrase, which foxden cannot type.\n  → ssh-add   unlock it once\n  → ${COMMAND} ${way.spec}`, undefined, caps);
      else if (failure.next !== null) note(`  ${failure.next}`, undefined, caps);
      const said = stripEscapes(stderr).trim().split("\n").filter(Boolean).at(-1);
      if (said !== undefined && said !== failure.says) note(paint(caps, `  ssh said: ${said}`, "dim"), undefined, caps);
      return 1;
    }
  }

  const saved = await saveBox(fs, env, { host: way.spec, connectedAt: now().toISOString(), ...(way.identity !== undefined ? { identity: way.identity } : {}), ...(way.jump !== undefined ? { jump: way.jump } : {}), ...(name !== undefined ? { name } : {}) }, caps);
  if (json) {
    emitJson({ connected: true, name: saved.box.name, ...probe });
    return 0;
  }
  const os = probe.hostFacts?.os.prettyName ?? probe.os;
  const holds = probe.installed.length > 0 ? sentenceList(probe.installed.map(fullName)) : "nothing installed yet";
  note(`${paint(caps, symbol(caps, "ok"), "ok")} Connected to ${paint(caps, way.spec, "heading")}: ${os === null ? "" : `${stripEscapes(os)}, `}${holds}.`, undefined, caps);
  note(paint(caps, "  From now on, every foxden command on this computer works there.", "dim"), undefined, caps);
  if (probe.os !== null && !probe.os.startsWith("Linux")) note(paint(caps, "  That server is not Linux, and Foxden runs on Linux only.", "warn"), undefined, caps);
  if (probe.access === "none") {
    const address = addressIn(way.spec);
    note(
      `  ${paint(caps, `But ${probe.user} cannot act as root there without a password,`, "warn")} and the apps belong to root.\n` +
        `  → ${COMMAND} root@${address}   the same server, as root\n` +
        `  → ssh ${probe.user}@${address}   or sign in and run foxden there: on the server it asks for the password`,
      undefined,
      caps,
    );
  } else if (!deps.thenRuns) note(probe.installed.length === 0 ? "  → foxden install   put Foxden on it" : "  → foxden   how it is doing, and what you can do", undefined, caps);
  return 0;
}

/** `203.0.113.7` of `root@203.0.113.7:2222`. */
function addressIn(spec: string): string {
  return parseHost(spec)!.destination.split("@").at(-1)!;
}

/** The address: a server this computer has been to, or typed. Null when the person stopped. */
async function askServer(discover: () => Promise<BoxCandidate[]>, fs: FsPort, env: Env, caps: Capabilities, ask: Ask): Promise<{ spec: string; identity?: string; name?: string } | null> {
  const saved = new Set((await readBoxes(fs, env, caps)).boxes.map((b) => b.host));
  const known = (await discover()).filter((c) => !saved.has(c.spec));
  if (known.length > 0) {
    const picked = await ask.select({
      message: "Which server?",
      options: [
        ...known.map((c) => ({ value: c.spec, label: c.name !== undefined && c.name !== c.spec ? `${c.name}  ${c.spec}` : c.spec, hint: c.where })),
        { value: "", label: "Another one", hint: "type its address" },
      ],
      maxItems: 12,
    });
    if (cancelled(picked)) return null;
    const found = known.find((c) => c.spec === picked);
    if (found !== undefined) return found;
  }
  const typed = await ask.text({
    message: "The server's address, as your provider shows it",
    placeholder: "203.0.113.7",
    validate: (value) => (parseHost(normalizeSpec(value)) === null ? "An address looks like 203.0.113.7, root@203.0.113.7 or vps.example.com." : undefined),
  });
  return cancelled(typed) ? null : { spec: normalizeSpec(typed) };
}

/** `ssh-keyscan` does not read `~/.ssh/config`, so an alias is looked up first. */
async function fingerprintOf(spec: string, known: readonly SshConfigHost[], localRunner: CommandRunner): Promise<string | null> {
  const entry = known.find((h) => h.alias === spec);
  return hostFingerprint(localRunner, entry?.hostName ?? addressIn(spec), entry?.port ?? parseHost(spec)!.port).catch(() => null);
}

/** "Is it your server?", the one question that is never skipped: no until somebody says yes. `changed`: this computer knows
 * another server at that address, and forgets it only on that yes. */
async function trusts(spec: string, known: readonly SshConfigHost[], localRunner: CommandRunner, caps: Capabilities, ask: Ask, changed: boolean): Promise<boolean> {
  const address = addressIn(spec);
  const fingerprint = await fingerprintOf(spec, known, localRunner);
  if (fingerprint === null) {
    note(`${address} did not say who it is, so there is nothing to check. Is the address right, and the server on?`, "warn", caps);
    return false;
  }
  note(
    `${changed ? `${paint(caps, `${address} is not the server this computer met there before.`, "warn")} Its fingerprint is now` : `This computer has not met ${address} before. Its fingerprint is`}\n  ${paint(caps, fingerprint, "accent")}\n` +
      (changed ? "A server that was reinstalled, or deleted and made again, does this. So does somebody standing between you and it.\n" : "") +
      paint(caps, "Where you can look it up (your provider's page, a colleague), it must be the same line.", "dim"),
    undefined,
    caps,
  );
  if (!caps.interactive) {
    note(`  → ${COMMAND} ${spec} --trust-host-key   once you have checked it`, undefined, caps);
    return false;
  }
  if ((await ask.confirm({ message: changed ? "Was it reinstalled or made again, and is it yours?" : "Is it your server?", initialValue: false })) === true) {
    if (changed) await forgetHost(spec, known, localRunner);
    return true;
  }
  note("Nothing was trusted and nothing was saved.", undefined, caps);
  return false;
}

/** Takes a server this computer knew off its list of known ones, under the name ssh wrote it down as. */
async function forgetHost(spec: string, known: readonly SshConfigHost[], localRunner: CommandRunner): Promise<void> {
  const entry = known.find((h) => h.alias === spec);
  const name = entry?.hostName ?? addressIn(spec);
  const port = entry?.port ?? parseHost(spec)!.port;
  await localRunner.run(["ssh-keygen", "-R", port === undefined || port === 22 ? name : `[${name}]:${port}`], { timeoutMs: 20_000 });
}

interface GetInDeps {
  fs: FsPort;
  env: Env;
  caps: Capabilities;
  ask: Ask;
  localRunner: CommandRunner;
  spawn: SpawnInherit;
}

/** The server refused every key this computer has. What the person has instead opens it, or they get the line to send.
 * A number is the exit code to stop with. */
async function getIn(spec: string, way: Way, deps: GetInDeps): Promise<{ way: Partial<Way>; letIn: boolean } | number> {
  const { fs, env, caps, ask } = deps;
  const address = addressIn(spec);
  if (!caps.interactive) return sendLine(address, await ownKey(deps, false), caps);

  note(`${address} does not know this computer yet.`, undefined, caps);
  const how = await ask.select({
    message: "How do you sign in to it?",
    options: [
      { value: "password", label: "With a password", hint: "you type it once, to ssh itself; foxden never sees it" },
      { value: "file", label: "With a key file", hint: "one your provider gave you, like my-server.pem" },
      { value: "nobody", label: "I don't: somebody else runs it", hint: "you get one line to send them" },
    ],
  });
  if (cancelled(how)) return 130;
  if (how === "nobody") return sendLine(address, await ownKey(deps, true), caps);

  let as = spec;
  if (!spec.includes("@")) {
    const user = await ask.text({ message: "Sign in as", initialValue: "root", validate: (v) => (parseHost(`${v.trim()}@${spec}`) === null ? "One word, like root or ubuntu." : undefined) });
    if (cancelled(user)) return 130;
    as = `${user.trim()}@${spec}`;
  }
  if (how === "file") {
    for (;;) {
      const typed = await ask.text({ message: "Where is the key file, on this computer?", placeholder: "~/Downloads/my-server.pem" });
      if (cancelled(typed)) return 130;
      const checked = await checkIdentity(typed, fs, env);
      if (!checked.ok || checked.path === undefined) {
        note(checked.ok ? "Type where the file is, like ~/Downloads/my-server.pem." : `Not that one: ${checked.why}`, "warn", caps);
        continue;
      }
      // A browser saves it readable by everybody on this computer, and ssh refuses a key like that.
      const mode = await fs.stat(checked.path).then((s) => s.mode & 0o777, () => 0o600);
      if ((mode & 0o077) !== 0) await fs.chmod(checked.path, 0o600).then(() => note(paint(caps, `Made ${checked.path} readable by you only: ssh takes no other.`, "dim"), undefined, caps), () => {});
      return { way: { spec: as, identity: checked.path }, letIn: false };
    }
  }
  const key = await ownKey(deps, true);
  if (key === null) return failJson(false, `${COMMAND}: this computer has no key to sign in with, and one could not be made.\n  → ssh-keygen -t ed25519   then run this again`, { caps });
  note(paint(caps, "ssh asks for the server's password now. Nothing shows while you type it.", "dim"), undefined, caps);
  const code = await deps.spawn(letInArgv({ ...parseHost(as)!, ...(way.jump !== undefined ? { proxyJump: way.jump } : {}) }, key));
  if (code === 0) return { way: { spec: as }, letIn: true };
  return failJson(
    false,
    `${COMMAND}: the server did not take that password. Some servers take none at all.\n` +
      `  → ${COMMAND} ${as}   try again\n` +
      "  → or sign in the way your provider shows you, and run foxden there: on the server it works the same",
    { caps },
  );
}

/** This computer's public key, made when there is none and `make` allows it. Null when there still is none. */
async function ownKey({ fs, env, localRunner, caps }: GetInDeps, make: boolean): Promise<string | null> {
  let [path] = await localPublicKeys(fs, env);
  if (path === undefined && make) {
    path = await createKey(localRunner, env, "foxden").then((key) => key.publicPath, () => undefined);
    if (path !== undefined) note(paint(caps, `Made this computer a key to sign in with: ${path.replace(/\.pub$/, "")}`, "dim"), undefined, caps);
  }
  return path === undefined ? null : fs.readFile(path).then((text) => text.trim() || null, () => null);
}

function sendLine(address: string, key: string | null, caps: Capabilities): number {
  note(
    key === null
      ? `${address} does not know this computer, and this computer has no key to sign in with yet.\n  → ${COMMAND} ${address}   on a terminal: it makes one, or takes the server's password once`
      : `Send this line to whoever runs ${address}, and ask them to let it in. It is safe to send: it is not a password.\n\n${key}\n\n  → ${COMMAND} ${address}   once they have`,
    undefined,
    caps,
  );
  return 1;
}

/** `--where`: the server every command here works on, without reaching it. */
async function reportWhere(fs: FsPort, env: Env, caps: Capabilities, json: boolean, now: Date): Promise<number> {
  const saved = await readConnection(fs, env, caps);
  const age = saved === null ? null : savedAge(saved.connectedAt, now);
  if (json) {
    emitJson({
      connected: saved !== null,
      name: saved?.name ?? null,
      host: saved?.host ?? null,
      identity: saved?.identity ?? null,
      connectedAt: saved?.connectedAt || null,
      ageDays: age?.days ?? null,
      stale: age?.stale ?? false,
    });
  } else if (saved === null) note(`No server is saved.\n  → ${COMMAND}`, undefined, caps);
  else note(`${paint(caps, saved.name, "heading")}, ${saved.host}, added ${age!.words} ${paint(caps, `(${connectionPath(env)})`, "dim")}`, undefined, caps);
  return 0;
}

type IdentityCheck = { ok: true; path: string | undefined } | { ok: false; why: string };

/** A key file as `ssh -i` takes it: a path, with `~` expanded here because no shell will. A pasted key is named as such. */
export async function checkIdentity(answer: string, fs: FsPort, env: Env): Promise<IdentityCheck> {
  const value = answer.trim().replace(/^(['"])(.*)\1$/, "$2");
  if (value === "") return { ok: true, path: undefined };
  if (/^(ssh-|ecdsa-|sk-ssh-|sk-ecdsa-)/.test(value) || value.startsWith("-----BEGIN")) return { ok: false, why: "that is the key itself; give the file it is in, like ~/.ssh/id_ed25519." };
  const home = homeDir(env) ?? "";
  const path = value.startsWith("~/") && home ? `${home}${value.slice(1)}` : value;
  if (!(await fs.exists(path))) return { ok: false, why: `there is no file at ${truncateArg(path)}.` };
  if (path.endsWith(".pub")) return { ok: false, why: `${path} is the public half; the private one signs in, and has the same name without .pub.` };
  return { ok: true, path };
}
