#!/usr/bin/env bun
/** foxden: installs Foxden on a server and looks after it.
 * `surface.ts` holds the words; this file reads argv and the process once, finds the command, works out which server it
 * is for, and hands it a terminal and an environment. Nothing below this file touches the world on its own. */

// Version lives in version.ts: a command importing main.ts back deadlocks.
export { computeVersion, VERSION } from "./version.ts";
import { VERSION } from "./version.ts";
import { BoxChoiceError, splitBox, withSavedConnection } from "./connection.ts";
import { COMMANDS as SURFACE, facts, helpText, OLD_VERBS, OLD_WORDS } from "./surface.ts";
import { processCapabilities, type Capabilities, type Env } from "./term/capabilities.ts";
import { wrap } from "./term/render.ts";
import { emitHelp, expandEquals, flagFailure, wantsHelp, wantsJson } from "./term/usage.ts";

const HELP_WIDTH = 80;

/** One `--flag   description` row, description wrapped under its column. */
function option(flag: string, description: string): string[] {
  const head = `  ${flag}`.length < 23 ? `  ${flag}`.padEnd(23) : `  ${flag} `;
  const [first, ...rest] = wrap(description, HELP_WIDTH - head.length) as [string, ...string[]];
  return [head + first, ...rest.flatMap((line) => wrap(line, HELP_WIDTH - 23)).map((line) => " ".repeat(23) + line)];
}

/** `foxden help options`: what every command takes, and what a script needs to know. */
const OPTIONS_HELP = [
  "foxden help options: what every command takes",
  "",
  "Which server, which app",
  ...option("--server <name>", "That server, for this command: a saved name, or user@host[:port] over SSH"),
  ...option("--identity <file>", "The SSH private key for --server user@host"),
  ...option("--app <app>", "The same as naming the app after the command"),
  "",
  "Asking",
  ...option("--yes, -y", 'Answer every "are you sure?" yes; values are still asked'),
  ...option("--dry-run", "Say what would change, and change nothing"),
  ...option("--recommended", "Take each recommended answer (FOXDEN_RECOMMENDED=1)"),
  ...option("--non-interactive", "Never ask (a pipe, CI or --json imply it)"),
  "",
  "For a script or an assistant",
  ...option("--json", 'One JSON document on stdout, refusals too ({"ok":false,"error":…}), prose on stderr'),
  ...option("--agent", "--json --non-interactive --quiet in one (FOXDEN_AGENT=1); alone: a guide to every command"),
  ...option("--quiet", "Progress and receipts off; results and errors stay"),
  ...wrap("Secrets come from a file or stdin, never from the command line.", HELP_WIDTH, 2),
  "",
  "This computer",
  ...option("--offline", "Skip anything that reaches the network (FOXDEN_OFFLINE=1)"),
  ...option("--debug", "Show each program run, its exit and time (FOXDEN_DEBUG=1)"),
  ...option("--no-color, --no-anim", "No colour, or no motion (NO_COLOR, FOXDEN_NO_ANIM)"),
  "",
  "Exit codes",
  "  0    it worked",
  "  1    it ran and failed",
  "  2    the command was wrong, or it needs a yes (--yes) or a value",
  "  3    the server is not ready: nothing was touched, and the message names the fix",
  "  130  you cancelled (^C, or Esc at a question)",
  "",
].join("\n");

const VERSION_USAGE = [
  "foxden --version: usage: foxden --version [--json]",
  "  foxden --version              the version of this command",
  "  foxden update foxden --check  whether a newer one exists",
].join("\n");

/** What every command's `run` gets from here: terminal and environment, resolved once; nothing below reads the process. */
export interface CommandDeps {
  caps: Capabilities;
  env: Env;
}

/** A command module as the map loads it. */
export type CommandModule = { run: (args: string[], deps: CommandDeps) => Promise<number> };

/** Runs one more foxden command from inside another, as if it had been typed. */
export type Dispatch = (words: string[]) => Promise<number>;

/** `foxden use` and `foxden disconnect`, now two words of `foxden server`. */
const serverVerb = async (verb: string): Promise<CommandModule> => {
  const server = await import("./commands/server.ts");
  return { run: (args, deps) => server.run([verb, ...args], deps) };
};

/** The command map: the thirteen words, then the old ones. Null-prototype so a typed name can't reach `Object.prototype`. */
const LOADERS: Record<string, () => Promise<CommandModule>> = Object.assign(Object.create(null), {
  install: () => import("./commands/install.ts"),
  status: () => import("./commands/status-all.ts"),
  update: () => import("./commands/update.ts"),
  backup: () => import("./commands/backups.ts"),
  settings: () => import("./commands/settings.ts"),
  logs: () => import("./commands/logs.ts"),
  restart: () => import("./commands/restart.ts"),
  admin: () => import("./commands/admin.ts"),
  server: () => import("./commands/server.ts"),
  assistant: () => import("./commands/assistant.ts"),
  support: () => import("./commands/support-bundle.ts"),
  // Old words (`surface.ts`): each still runs as it did.
  init: () => import("./commands/init/index.ts"),
  list: () => import("./commands/list.ts"),
  env: () => import("./commands/env.ts"),
  checkup: () => import("./commands/checkup.ts"),
  doctor: () => import("./commands/doctor.ts"),
  restore: () => import("./commands/restore.ts"),
  config: () => import("./commands/config.ts"),
  suite: () => import("./commands/suite.ts"),
  link: () => import("./commands/link.ts"),
  services: () => import("./commands/services.ts"),
  domain: () => import("./commands/domain.ts"),
  email: () => import("./commands/email.ts"),
  console: () => import("./commands/console.ts"),
  db: () => import("./commands/db.ts"),
  "self-update": () => import("./commands/self-update.ts"),
  "support-bundle": () => import("./commands/support-bundle.ts"),
  connect: () => import("./commands/connect.ts"),
  use: () => serverVerb("use"),
  disconnect: () => serverVerb("forget"),
  cloud: () => import("./commands/cloud.ts"),
  mcp: () => import("./commands/mcp.ts"),
  try: () => import("./commands/try.ts"),
  login: () => import("./commands/login.ts"),
  logout: () => import("./commands/logout.ts"),
  completion: () => import("./commands/completion.ts"),
  version: async () => ({
    run: async (args: string[], { caps }: { caps: Capabilities }) => {
      const { emitJson } = await import("./term/json.ts");
      const badFlag = flagFailure("foxden version", args, caps, { positionals: 0 });
      if (badFlag !== null) return badFlag;
      if (wantsHelp(args)) return emitHelp(args, "version", VERSION_USAGE, caps);
      if (wantsJson(args)) emitJson({ version: VERSION });
      else console.log(VERSION);
      return 0;
    },
  }),
});

/** The commands that change the server from their first step to their last: without root they do not start. */
const NEEDS_ROOT: ReadonlySet<string> = new Set(["install", "init", "update", "backup", "restore"]);

/** What a person types for a job that has another word here. */
const MEANT: Readonly<Record<string, string>> = {
  add: "install",
  setup: "install",
  upgrade: "update",
  health: "status",
  check: "status",
  log: "logs",
  start: "restart",
  backups: "backup",
  setting: "settings",
  servers: "server",
  claude: "assistant",
};

/** Whether `command` with these words needs no server: it is about this computer, or only looks something up. */
function needsNone(command: string, args: readonly string[]): boolean {
  const { local, anywhere } = facts(command) ?? {};
  return local === true || (anywhere?.some((word) => args.includes(word)) ?? false);
}

/** `args` for `command`, with the saved server folded in as `--host` unless the command needs none. */
export async function argsFor(command: string, args: readonly string[], env: Env, caps: Capabilities): Promise<string[]> {
  if (needsNone(command, args)) {
    // `use` and `disconnect` read `--box` as the server they act on; the others would silently ignore it.
    if (command !== "use" && command !== "disconnect" && command !== "server" && splitBox(args).box !== undefined) {
      throw new BoxChoiceError(`foxden: \`foxden ${command}\` runs on this computer, so --server means nothing to it.\n  → foxden ${command}   the same, without --server`);
    }
    return [...args];
  }
  const { RealFs } = await import("./ports/fs.ts");
  return withSavedConnection(args, new RealFs(), env, caps);
}

/** `--app` is `--product`, and `--server` is a saved name (`--box`) or an address (`--host`): the spellings the commands read. */
function plainFlags(args: readonly string[]): string[] {
  return args.map((arg, i) => {
    if (arg === "--app") return "--product";
    if (arg !== "--server") return arg;
    return /[@:]/.test(args[i + 1] ?? "") ? "--host" : "--box";
  });
}

/** Single-dash spellings of the two flags everyone tries first. */
const VERSION_FLAGS = new Set(["--version", "-v", "-V", "-version"]);
const HELP_FLAGS = new Set(["--help", "-h", "-help"]);

export interface MainDeps {
  /** Test seam: the map's loader. */
  load?: (name: string) => Promise<CommandModule>;
  /** Test seam: the environment, in place of `process.env`. */
  env?: Env;
  /** Test seam: which server a person with none picks. */
  chooseServer?: typeof import("./commands/where.ts").chooseServer;
}

export async function main(argv: string[], deps: MainDeps = {}): Promise<number> {
  // The shell's tab key, before anything that could print, prompt or claim the terminal.
  if (argv[2] === "__complete") return completeWords(argv.slice(3), deps.env ?? process.env, deps.load);
  const { armSignals } = await import("./term/cursor.ts");
  armSignals();

  // The process is read here, once, and travels as deps.
  const given = deps.env ?? process.env;
  const { agentMode, withAgent } = await import("./agent.ts");
  const agent = agentMode(argv.slice(2), given);
  // `--flag=value` becomes the two words every command reads; `--agent` the switches it stands for.
  const args = plainFlags(withAgent(expandEquals(argv.slice(2)), given));
  // `--debug` travels as FOXDEN_DEBUG, the one switch every runner already reads from its env.
  let env: Env = args.includes("--debug") ? { ...given, FOXDEN_DEBUG: "1" } : given;
  const caps = processCapabilities(args, env);
  const { failJson } = await import("./term/json.ts");
  const refuse = (message: string): number => failJson(wantsJson(args), message, { caps });
  const { takeRecommended } = await import("./term/ask.ts");
  const recommended = given.FOXDEN_RECOMMENDED?.trim().toLowerCase();
  takeRecommended(args.includes("--recommended") || (recommended !== undefined && !["", "0", "false"].includes(recommended)) ? caps : null);

  if (args.some((a) => VERSION_FLAGS.has(a))) return (await LOADERS.version!()).run(wantsJson(args) ? ["--json"] : [], { caps, env });

  // The first word once the global flags' values are out of the way: `--host deploy@box status` is `status`.
  const { splitTarget } = await import("./target.ts");
  const { splitProduct } = await import("./product-flag.ts");
  const target = splitTarget(args);
  let cmd = splitProduct(splitBox(target.rest).rest).rest.find((a) => !a.startsWith("-"));

  if (cmd === "") return refuse('foxden: "" is not a command.\n  → foxden help   every command');
  // `foxden --host status` reads "status" as the server, leaving no command.
  if (cmd === undefined && target.host !== undefined && Object.hasOwn(LOADERS, target.host)) {
    return refuse(`foxden: "${target.host}" was read as the server, so no command is left.\n  → foxden ${target.host} --server <user@host>`);
  }
  if (cmd === "help") return helpFor(args, caps, env, deps);

  const at = cmd === undefined ? -1 : args.indexOf(cmd);
  if (cmd === undefined) {
    const badFlag = flagFailure("foxden", args, caps, { boolean: [...VERSION_FLAGS, ...HELP_FLAGS] });
    if (badFlag !== null) return badFlag;
    if (args.some((a) => HELP_FLAGS.has(a))) return emitHelp(args, "foxden", await topHelp(), caps);
    if (agent) {
      const { agentGuide } = await import("./agent.ts");
      (await import("./term/json.ts")).emitJson(agentGuide(VERSION));
      return 0;
    }
    if (wantsJson(args)) return refuse("foxden: no command given.\n  → foxden help   every command");
    if (!caps.interactive) return emitHelp(args, "foxden", await topHelp(), caps);
  } else {
    // `connect use`: an old command's verb that is another old command.
    const folded = OLD_VERBS[cmd]?.[args[at + 1] ?? ""];
    if (folded !== undefined) {
      args.splice(at, 2, folded);
      cmd = folded;
    }
    if (!Object.hasOwn(LOADERS, cmd)) return refuse(await unknownCommand(cmd));
  }

  let rest = cmd === undefined ? [...args] : [...args.slice(0, at), ...args.slice(at + 1)];
  const takes = cmd === undefined ? undefined : facts(cmd)?.app;
  if (takes !== undefined && !wantsHelp(rest)) {
    const { withAppWord } = await import("./app-words.ts");
    const named = withAppWord(rest, takes);
    if ("problem" in named) return refuse(`foxden ${cmd}: ${named.problem}`);
    rest = named.args;
  }

  let turnArgs: string[];
  try {
    turnArgs = await argsFor(cmd ?? "status", rest, env, caps);
  } catch (err) {
    if (!(err instanceof BoxChoiceError)) throw err;
    return refuse(err.message);
  }
  const local = cmd !== undefined && needsNone(cmd, rest);
  if (!local) env = await onThisBox(turnArgs, env, caps);

  const dispatch: Dispatch = (words) => main(["bun", "foxden", ...words], { ...deps, env });
  if (cmd === undefined) return (await import("./commands/home.ts")).run(turnArgs, { caps, env, dispatch });

  const now = calledNow(cmd, rest);
  if (now !== null) {
    if (caps.interactive && !caps.json && !caps.quiet) {
      const { note } = await import("./term/json.ts");
      note(`foxden ${cmd} is called foxden ${now} now.`, "dim", caps);
    }
    // Its help is the help of what it is called now; everything else it does as before.
    if (wantsHelp(rest)) return dispatch([...now.split(" "), "--help", ...(wantsJson(rest) ? ["--json"] : [])]);
  }

  // A person with no server yet is asked which one, whatever they typed; a script gets the command's own refusal.
  const looks = wantsHelp(rest) || local;
  let justNamed = false;
  if (facts(cmd)?.onServer && !looks) {
    const { needsServer } = await import("./commands/laptop.ts");
    if (needsServer({ hasHost: splitTarget(turnArgs).host !== undefined, caps, json: wantsJson(rest), env })) {
      const chooseServer = deps.chooseServer ?? (await import("./commands/where.ts")).chooseServer;
      const chosen = await chooseServer({ caps, env, args: rest, dispatch, forInstall: cmd === "install" || cmd === "init" });
      if ("code" in chosen) return chosen.code;
      env = chosen.env;
      turnArgs = chosen.args;
      justNamed = true;
    }
  }

  const mod = await (deps.load ? deps.load(cmd) : LOADERS[cmd]!());
  if (!looks && !justNamed) await sayWhere(cmd, turnArgs, caps);
  if (facts(cmd)?.onServer && !looks) (await import("./elevate.ts")).currentElevation()?.throughout(NEEDS_ROOT.has(cmd));
  return mod.run(turnArgs, { caps, env, dispatch } as CommandDeps);
}

/** What an old word is called now, as it is typed; null for a word that is current or that has no other name. */
function calledNow(cmd: string, rest: readonly string[]): string | null {
  const old = Object.hasOwn(OLD_WORDS, cmd) ? OLD_WORDS[cmd]! : null;
  if (old === null || old.now === "" || old.now.startsWith("-") || rest.some((a) => old.keeps?.includes(a))) return null;
  return old.now;
}

/** `foxden help`, `foxden help options`, `foxden help <command>`. */
async function helpFor(args: string[], caps: Capabilities, env: Env, deps: MainDeps): Promise<number> {
  const words = args.filter((a) => a !== "help");
  const badFlag = flagFailure("foxden help", words, caps, { positionals: 1 });
  if (badFlag !== null) return badFlag;
  const word = words.find((a) => !a.startsWith("-"));
  if (word === undefined) return emitHelp(args, "foxden", await topHelp(), caps);
  if (word === "options") return emitHelp(args, "options", OPTIONS_HELP, caps);
  if (Object.hasOwn(LOADERS, word)) return main(["bun", "foxden", word, "--help", ...(wantsJson(args) ? ["--json"] : [])], { ...deps, env });
  const { failJson } = await import("./term/json.ts");
  return failJson(wantsJson(args), await unknownCommand(word), { caps });
}

async function topHelp(): Promise<string> {
  const { displayWord, listedCatalog } = await import("./catalog.ts");
  return helpText(VERSION, listedCatalog().map((e) => displayWord(e.id)));
}

/** A word that is no command: what was probably meant, or the app it names. */
async function unknownCommand(word: string): Promise<string> {
  const { didYouMean, truncateArg } = await import("./term/usage.ts");
  const { canonicalProductId, displayWord } = await import("./catalog.ts");
  const app = canonicalProductId(word);
  if (app !== null) {
    return `foxden: "${truncateArg(word)}" is an app, not a command.\n  → foxden status ${displayWord(app)}   how it is doing\n  → foxden help   every command`;
  }
  const near = MEANT[word] ?? didYouMean(word, SURFACE.map((c) => c.word));
  return `foxden: there is no command "${truncateArg(word)}".${near ? ` Did you mean \`foxden ${near}\`?` : ""}\n  → foxden help   every command`;
}

/** `foxden __complete <words…>`: the candidates for the last word, one a line, for the scripts `foxden completion`
 * prints. Never fails and never says why: on a tab key, an error message is worse than no candidates. */
export async function completeWords(
  words: string[],
  env: Env,
  load: (name: string) => Promise<CommandModule> = (name) => LOADERS[name]!(),
): Promise<number> {
  try {
    const { complete, flagsInUsage } = await import("./completion.ts");
    const { GLOBAL_FLAGS, readUsage } = await import("./term/usage.ts");
    const { displayWord, listedCatalog } = await import("./catalog.ts");
    const { PROVIDER_IDS } = await import("./cloud/providers/types.ts");
    const { RealFs } = await import("./ports/fs.ts");
    // A pipe's capabilities: no colour, no prompt, nothing here draws.
    const caps = processCapabilities(["--json", "--quiet"], env);
    const saved = await (await import("./connection.ts")).readBoxes(new RealFs(), env, caps).catch(() => ({ boxes: [] }));
    const lines = await complete(words.length === 0 ? [""] : words, {
      commands: SURFACE.map((c) => c.word),
      globalFlags: GLOBAL_FLAGS.boolean.concat(GLOBAL_FLAGS.valued).filter((f) => f.startsWith("--")),
      valuedFlags: GLOBAL_FLAGS.valued,
      subcommands: (command) => SURFACE.find((c) => c.word === command)?.subcommands ?? [],
      takesApp: (command) => ["install", "update", "settings"].includes(command) || facts(command)?.app !== undefined,
      // The command's own `--help`: its usage text is the one list of its flags.
      flagsFor: async (command) => {
        const mod = await load(command);
        return flagsInUsage(command, (await readUsage(() => mod.run(["--help"], { caps, env }))) ?? "");
      },
      products: listedCatalog().map((e) => displayWord(e.id)),
      boxes: saved.boxes.map((b) => b.name),
      providers: PROVIDER_IDS,
    });
    if (lines.length > 0) process.stdout.write(lines.join("\n") + "\n");
  } catch {
    // Nothing to offer is the answer.
  }
  return 0;
}

/** With no server named, a machine foxden already installed onto is the server: no `FOXDEN_LOCAL=1` to remember
 * (`src/local-box.ts`). Linux only; a few file checks, no command run. */
async function onThisBox(turnArgs: string[], env: Env, caps: Capabilities): Promise<Env> {
  const { splitTarget } = await import("./target.ts");
  if (splitTarget(turnArgs).host !== undefined || caps.platform !== "linux") return env;
  const { withDetectedBox } = await import("./local-box.ts");
  const { RealFs } = await import("./ports/fs.ts");
  return withDetectedBox(env, caps.platform, new RealFs());
}

/** The line a command opens with when it works on another machine, so a saved server never takes a command unseen.
 * On the server itself there is nothing to say. */
async function sayWhere(cmd: string, turnArgs: string[], caps: Capabilities): Promise<void> {
  if (!facts(cmd)?.onServer || caps.json || caps.quiet) return;
  const { splitTarget } = await import("./target.ts");
  const { host } = splitTarget(turnArgs);
  if (host === undefined) return;
  const { note } = await import("./term/json.ts");
  const { paint } = await import("./term/render.ts");
  note(`${paint(caps, "On", "dim")} ${paint(caps, host, "target")}`, undefined, caps);
}

/** Last line of defence: a bug prints one line, or one document under `--json`, and exits 1; never a stack trace. */
export async function runCli(argv: string[], dispatch: (argv: string[]) => Promise<number> = main): Promise<number> {
  if (argv[2] !== "__complete") await setUpRoot(argv);
  try {
    return await dispatch(argv);
  } catch (err) {
    // Under `--agent` the crash still owes a document, so read argv as `main` did.
    const { withAgent } = await import("./agent.ts");
    argv = [...argv.slice(0, 2), ...withAgent(argv.slice(2), process.env)];
    const caps = processCapabilities(expandEquals(argv.slice(2)), process.env);
    const { failJson } = await import("./term/json.ts");
    const { stripEscapes } = await import("./term/untrusted.ts");
    // A server that never answered is the operator's to fix, exit 3; anything else is a bug.
    const { explainRunnerError, NOT_READY_EXIT_CODE } = await import("./commands/runner-failure.ts");
    const command = argv.slice(2).find((a) => !a.startsWith("-"));
    const explained = explainRunnerError(command ? `foxden ${command}` : "foxden", err);
    if (explained !== null) return failJson(wantsJson(argv), stripEscapes(explained), { code: NOT_READY_EXIT_CODE, caps });
    // An unexpected message is often the server's own words (`SshFs` quotes far stderr), so it crosses the escape filter.
    const message = stripEscapes(err instanceof Error ? err.message : String(err));
    return failJson(
      wantsJson(argv),
      `foxden: something went wrong that this command did not expect: ${message}\n  → send this line, and the command you ran, to Codefox.`,
      { code: 1, caps },
    );
  }
}

/** Once a run, before the first command: root is asked for in-line, one step at a time (src/elevate.ts), never
 * `sudo foxden`; and a run under sudo is told whose keys it is using. */
async function setUpRoot(argv: string[]): Promise<void> {
  const args = expandEquals(argv.slice(2));
  const caps = processCapabilities(args, process.env);
  const { note } = await import("./term/json.ts");
  const { sudoWarning } = await import("./sudo.ts");
  const warning = sudoWarning(args, process.env, process.getuid?.(), caps);
  if (warning !== null) note(warning, "dim", caps);
  const { planElevation, configureElevation } = await import("./elevate.ts");
  const plan = planElevation({ args, env: process.env, uid: process.getuid?.(), caps });
  if (plan === null) return;
  const { LocalRunner } = await import("./adapters/local-runner.ts");
  const { paint } = await import("./term/render.ts");
  const { clackAsk } = await import("./term/ask.ts");
  const { stopActivePulses } = await import("./term/live.ts");
  const { stopActiveBars } = await import("./term/bar.ts");
  const { stopActiveLadders } = await import("./term/ladder.ts");
  configureElevation(new LocalRunner(process.env), {
    ...plan,
    say: (line) => {
      // A prompt and a spinner want the same line; the spinner loses.
      stopActivePulses();
      stopActiveBars();
      stopActiveLadders();
      note(paint(caps, line, "action"), undefined, caps);
    },
    askPassword: (message) => clackAsk.password({ message }),
  });
}

if (import.meta.main) {
  process.exitCode = await runCli(process.argv);
}
