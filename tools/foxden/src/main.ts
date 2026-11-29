#!/usr/bin/env bun
/** foxden: install/configure/operate CLI for the Codefox suite.
 * Dispatch is a plain map; every command gets caps + a Runner so nothing below this file touches the world
 * (architecture notes 2026-09-01 §2). */

// Version lives in version.ts: a command importing main.ts back deadlocks.
export { computeVersion, VERSION } from "./version.ts";
import { VERSION } from "./version.ts";
import { BoxChoiceError, splitBox, withSavedConnection } from "./connection.ts";
import { emitHelp, expandEquals, flagFailure, wantsJson } from "./term/usage.ts";
import { ALIASES, FOLDED_VERBS, helpCommandsBlock, leafFor } from "./commands/nav.ts";
import { wrap } from "./term/render.ts";
import { processCapabilities, type Capabilities, type Env } from "./term/capabilities.ts";
import type { FsPort } from "./ports/fs.ts";
import type { DoctorSummary } from "./last-verdict.ts";

/** `foxden --help`: 80 cols, 80 lines (one terminal, no paging). */
const HELP_WIDTH = 80;

/** One `--flag   description` row, description wrapped under its column. */
function option(flag: string, description: string): string[] {
  // An over-wide flag runs past the column; its description still wraps back under it.
  const head = `  ${flag}`.length < 23 ? `  ${flag}`.padEnd(23) : `  ${flag} `;
  const [first, ...rest] = wrap(description, HELP_WIDTH - head.length) as [string, ...string[]];
  return [head + first, ...rest.flatMap((line) => wrap(line, HELP_WIDTH - 23)).map((line) => " ".repeat(23) + line)];
}

const HELP = [
  `foxden ${VERSION}: install, configure and operate Foxden · https://codefox.ai`,
  "Usage: foxden <command> [options]",
  "Quick start:",
  "  foxden init                        guided setup: products, a server, install",
  "  foxden cloud                       rent a server in your own cloud account",
  "  foxden connect deploy@203.0.113.7  or use a server you already have",
  "  foxden next                        not sure? the one thing to do now, and why",
  "  foxden init --env-file install.env unattended: FOXDEN_DOMAIN=…, one a line",
  "",
  helpCommandsBlock(),
  "",
  "Options:",
  ...option(
    "--host [user@]host[:port]",
    "That box, over SSH, for this command (key auth; a non-root user needs passwordless sudo)",
  ),
  ...option("--box <name>", "A box `foxden connect` saved, by name, for this command"),
  ...option("--identity <file>", "The SSH private key for --host"),
  ...option("--product <id>", "Which product (arctic, admin, crm); default: the installed one; also FOXDEN_PRODUCT"),
  ...option("--json", "One JSON document on stdout, prose on stderr"),
  ...option("--quiet", "Progress and receipts off; results and errors stay"),
  ...option("--non-interactive", "Never prompt (a pipe, CI or --json imply it)"),
  ...option("--interactive", "Prompt even where an agent or CI was detected"),
  ...option("--yes, -y", 'Answer every "are you sure?" yes; values are still asked'),
  ...option("--recommended", "Take each recommended answer (FOXDEN_RECOMMENDED=1)"),
  ...option("--agent", "--json --non-interactive --quiet in one (FOXDEN_AGENT=1)"),
  ...option("--offline", "Skip anything that reaches the network (FOXDEN_OFFLINE=1)"),
  ...option("--debug", "Show each command run, its exit and time (FOXDEN_DEBUG=1)"),
  ...option("--no-color", "No ANSI colour (NO_COLOR and TERM=dumb do the same)"),
  ...option("--no-fox, --no-anim", "No mascot, or no motion (FOXDEN_NO_FOX, FOXDEN_NO_ANIM)"),
  ...option("--help, -h", "This text, or a command's; --version: the version"),
  ...wrap(
    "For an agent or a script: `foxden --agent` is a JSON guide to every command. --json is one document " +
      'on stdout, refusals too ({"ok":false,"error":…}); secrets come from a file or stdin, never argv.',
    HELP_WIDTH,
    2,
  ),
  "",
  "Exit codes:",
  "  0    it worked",
  "  1    it ran and failed (a check failed, a health gate did not pass)",
  "  2    the command was wrong: unknown command or flag, a missing value, an",
  "       argument too many, or a confirmation nothing here could give",
  "  3    the box is not ready: nothing installed, a binary missing, or this is",
  "       a laptop and not the box. Nothing was touched; the fix is a command",
  "  130  you cancelled (^C, or Esc at a prompt)",
  "",
].join("\n");

const VERSION_USAGE = [
  "foxden --version: usage: foxden --version [--json]",
  "  foxden --version            the version this binary reports",
  "  foxden self-update --check  whether a newer one exists",
  "",
  "  `foxden version` is the old word for it, still routed here; it prints the same.",
].join("\n");

/** What every command's `run` gets from here (plan §10b): terminal and env, resolved once; nothing below reads the process. */
export interface CommandDeps {
  caps: Capabilities;
  env: Env;
}

/** A command module as the map loads it. */
export type CommandModule = { run: (args: string[], deps: CommandDeps) => Promise<number> };

/** The command map. Null-prototype so a user-supplied name can't reach `Object.prototype` keys. */
const COMMANDS: Record<string, () => Promise<CommandModule>> =
  Object.assign(Object.create(null), {
    next: () => import("./commands/next.ts"),
    ask: () => import("./commands/ask.ts"),
    list: () => import("./commands/list.ts"),
    doctor: () => import("./commands/doctor.ts"),
    checkup: () => import("./commands/checkup.ts"),
    services: () => import("./commands/services.ts"),
    init: () => import("./commands/init/index.ts"),
    status: () => import("./commands/status.ts"),
    logs: () => import("./commands/logs.ts"),
    update: () => import("./commands/update.ts"),
    backup: () => import("./commands/backup.ts"),
    restore: () => import("./commands/restore.ts"),
    db: () => import("./commands/db.ts"),
    restart: () => import("./commands/restart.ts"),
    config: () => import("./commands/config.ts"),
    login: () => import("./commands/login.ts"),
    logout: () => import("./commands/logout.ts"),
    connect: () => import("./commands/connect.ts"),
    cloud: () => import("./commands/cloud.ts"),
    try: () => import("./commands/try.ts"),
    domain: () => import("./commands/domain.ts"),
    email: () => import("./commands/email.ts"),
    link: () => import("./commands/link.ts"),
    suite: () => import("./commands/suite.ts"),
    console: () => import("./commands/console.ts"),
    disconnect: () => import("./commands/disconnect.ts"),
    use: () => import("./commands/use.ts"),
    mcp: () => import("./commands/mcp.ts"),
    "self-update": () => import("./commands/self-update.ts"),
    "support-bundle": () => import("./commands/support-bundle.ts"),
    terminal: () => import("./commands/terminal.ts"),
    completion: () => import("./commands/completion.ts"),
    // `foxden version`, the old word for `--version` (an alias in nav.ts, never a launcher row). Inline: it prints a string this file holds.
    version: async () => ({
      run: async (args: string[], { caps }: { caps: Capabilities }) => {
        const { emitJson, failJson } = await import("./term/json.ts");
        // `version junk` / `--bogus` / `--json=1` used to exit 0; check flags before --help.
        const badFlag = flagFailure("foxden version", args, caps, { positionals: 0 });
        if (badFlag !== null) return badFlag;
        if (args.includes("--help") || args.includes("-h")) {
          return emitHelp(args, "version", VERSION_USAGE, caps);
        }
        // Local-only: a silently ignored `--host` is a shape a script cannot see through.
        if (args.includes("--host")) {
          return failJson(
            wantsJson(args),
            "foxden version: --host means nothing here; the version is this binary's, not a box's.\n" +
              "  → run `foxden --version`; `foxden status` reports what is on the box", { caps },
          );
        }
        // The word and the flag print the same thing, under `--json` too.
        if (wantsJson(args)) {
          emitJson({ version: VERSION });
          return 0;
        }
        console.log(VERSION);
        return 0;
      },
    }),
  });

/** Words a newcomer types for `init`, too far for edit distance; they get the real spelling. */
const INSTALL_WORDS = new Set(["install", "uninstall", "add", "remove"]);

/** The command names, for the menu's parity test. */
export const COMMAND_NAMES: readonly string[] = Object.keys(COMMANDS);

/** Commands whose `run` takes a `write` for their human report: stdout's writer on the owned screen (plan §7). */
export const SCREEN_WRITERS: ReadonlySet<string> = new Set(["doctor", "status", "checkup"]);

/** Commands about THIS machine, not the box: the saved connection is never folded into their argv.
 * `version` is in the set because refusing a folded-in `--host` it was never given made `foxden version`
 * exit 2 for everyone who had run `connect`. Everything else operates the connected box. */
export const LOCAL_ONLY_COMMANDS: ReadonlySet<string> = new Set([
  "login",
  "logout",
  "connect",
  "cloud",
  "try",
  "disconnect",
  "use",
  "self-update",
  "version",
  "completion",
]);

/** `args` for `command`, with `connect`'s box folded in as `--host` unless local-only or a box was named. */
export async function argsFor(
  command: string,
  args: readonly string[],
  env: Record<string, string | undefined>,
  caps: Capabilities,
): Promise<string[]> {
  if (LOCAL_ONLY_COMMANDS.has(command)) {
    // `use` and `disconnect` read `--box` as the box they act on; the others would silently ignore it.
    if (command !== "use" && command !== "disconnect" && splitBox(args).box !== undefined) {
      throw new BoxChoiceError(
        `foxden: \`foxden ${command}\` runs on this machine; --box picks a saved box for a box command.\n  → foxden ${command}   the same, without --box`,
      );
    }
    return [...args];
  }
  const { RealFs } = await import("./ports/fs.ts");
  return withSavedConnection(args, new RealFs(), env, caps);
}

/** Pause answer: `true` root menu; `"hub"` the command's hub; `"again"` rerun; `false` ^C → 130. */
export type PauseAnswer = boolean | "hub" | "again";

export interface LauncherDeps {
  /** Ask which command to run. `bare` is false only on the first turn; `backTo` names the hub to reopen,
   * null for root. `null` = quit; a symbol = ^C, exit 130. */
  choose: (bare: boolean, backTo: string | null) => Promise<string | null | symbol>;
  /** Run one command and give back its exit code. */
  runCommand: (name: string) => Promise<number>;
  /** After a command: true ends the session with that code. Today only a self-update that replaced the binary. */
  afterCommand?: (name: string, code: number) => Promise<boolean>;
  /** After a command's output, before the menu: wait for the operator. */
  pause?: (name: string, code: number) => Promise<PauseAnswer>;
}

/** The launcher loop: a command runs, output stays, the menu returns underneath. Only quit/^C leaves, a failing
 * command does not. The exit code is the last command's, so a script piping in still sees the failure. */
export async function launcherLoop(deps: LauncherDeps): Promise<number> {
  let code = 0;
  let backTo: string | null = null;
  for (let turn = 0; ; turn++) {
    const chosen = await deps.choose(turn > 0, backTo);
    if (typeof chosen === "symbol") return 130;
    if (!chosen) return code;
    // `r` at the pause reruns without a trip through the menu.
    for (;;) {
      code = await deps.runCommand(chosen);
      if (await deps.afterCommand?.(chosen, code)) return code;
      const next: PauseAnswer = deps.pause ? await deps.pause(chosen, code) : true;
      if (next === false) return 130;
      if (next === "again") continue;
      backTo = next === "hub" ? chosen : null;
      break;
    }
  }
}

/** Commands whose `run` takes `screenOwned`: init, whose footer is pinned to the bottom row and whose ladders
 * need the launcher to hold the screen. Without it the footer was dead in production. */
export const SCREEN_OWNERS: ReadonlySet<string> = new Set(["init"]);

/** Deps a command's `run` gets from the launcher: a writer for SCREEN_WRITERS, `screenOwned` + writer for
 * SCREEN_OWNERS, nothing otherwise: and nothing at all on an unowned screen. */
export function screenDeps(name: string, owned: boolean, write: (s: string) => void): object | undefined {
  if (!owned) return undefined;
  if (SCREEN_WRITERS.has(name)) return { write };
  if (SCREEN_OWNERS.has(name)) return { screenOwned: true, terminal: { write } };
  return undefined;
}

/** What the launcher reaches for. Every field has a process default; a test pins the ones it asserts on. */
export interface LauncherIo {
  /** stdout and stdin are both terminals: alternate screen claimed, pause reads a key from it. */
  owned: boolean;
  /** stdout: the one stream that owns the owned screen (plan §7). */
  write: (s: string) => void;
  writeErr: (s: string) => void;
  /** Terminal height, 0 when unknown: has the pause room for the fox. */
  rows: number;
  env: Record<string, string | undefined>;
  platform: string;
  now: () => number;
  load: (name: string) => Promise<CommandModule>;
  /** This machine's disk: the last-verdict cache and the saved connection. */
  fs: FsPort;
  chooseCommand: (typeof import("./commands/menu.ts"))["chooseCommand"];
  waitForKey: (typeof import("./term/pause.ts"))["waitForKey"];
  fixLoop: (typeof import("./commands/menu.ts"))["fixLoop"];
  readLastVerdict: (typeof import("./last-verdict.ts"))["readLastVerdict"];
  updatedThisProcess: () => boolean;
  /** What to ask before the first menu, when nothing is set up yet (src/opener.ts). */
  opener: (typeof import("./opener.ts"))["openWithIntent"];
}

/** Bare `foxden` on a real terminal: banner + menu, then `launcherLoop`. The box is resolved on EVERY turn, not
 * once: `connect`/`disconnect` run inside this loop. Flags survive the hand-over. Owns the terminal like `less`. */
/** The commands after which the menu asks the box again whether anything is installed. */
const CHANGES_INSTALLED = new Set(["init", "cloud", "restore"]);

export async function runLauncher(caps: Capabilities, args: string[], given: Partial<LauncherIo> = {}): Promise<number> {
  const menu = await import("./commands/menu.ts");
  const { RealFs } = await import("./ports/fs.ts");
  const io: LauncherIo = {
    owned: given.owned ?? (process.stdout.isTTY === true && process.stdin.isTTY === true),
    write: given.write ?? ((s) => void process.stdout.write(s)),
    writeErr: given.writeErr ?? ((s) => void process.stderr.write(s)),
    rows: given.rows ?? caps.rows ?? 0,
    env: given.env ?? process.env,
    platform: given.platform ?? caps.platform,
    now: given.now ?? Date.now,
    load: given.load ?? ((name) => COMMANDS[name]!()),
    fs: given.fs ?? new RealFs(),
    chooseCommand: given.chooseCommand ?? menu.chooseCommand,
    waitForKey: given.waitForKey ?? (await import("./term/pause.ts")).waitForKey,
    fixLoop: given.fixLoop ?? menu.fixLoop,
    readLastVerdict: given.readLastVerdict ?? (await import("./last-verdict.ts")).readLastVerdict,
    updatedThisProcess: given.updatedThisProcess ?? (await import("./commands/self-update.ts")).updatedThisProcess,
    // Loaded when asked, not on every launch: the opener reads the whole situation.
    opener: given.opener ?? (async (deps) => (await import("./opener.ts")).openWithIntent(deps)),
  };
  const { owned, write, env } = io;
  const { targetOrRefuse, splitTarget } = await import("./target.ts");
  const { claimScreen } = await import("./term/cursor.ts");
  const { paint } = await import("./term/render.ts");
  const { motion } = await import("./term/motion.ts");
  const { bannerTheme } = await import("./term/banner.ts");
  // Same answer as the menu's context line, from the same platform and env, so `f` is offered where the menu says.
  const localIsServer = menu.localIsServer(io.platform, env);
  const releaseScreen = owned ? claimScreen(write) : () => {};
  // How long the last command took, for the pause's outcome line.
  let elapsed = 0;
  // Where the last command was picked from: a hub id, or null for the root (palette jump). Enter at the pause
  // returns THERE, not the hub the command lives in: from the root that hub was never opened.
  let origin: string | null = null;
  // Whether anything is installed on a box, asked once per box a run: the answer only changes when a command that
  // installs or puts back runs, and asking again on every return to the menu cost a round trip to the box each time.
  const installedOn = new Map<string, Promise<boolean | null>>();
  // A self-update replaced the binary: loop ends, and the line saying so is written once the screen is back.
  let replaced = false;
  // The opener asks once, on the first turn; its last step's words wait here for `runCommand` to add to the run's flags.
  let opened = false;
  let queued: { name: string; args: string[] } | null = null;
  // One command through the map: run's global flags first, connected box folded in. `fixLoop` dispatches through
  // this, so a fix's argv is only ever a map name and its words. `emit` is doctor's `--json` capture seam.
  const runThrough = async (cmd: string, cmdArgs: string[], emit?: (doc: unknown) => void): Promise<number> => {
    const mod = await io.load(cmd);
    const turnArgs = await argsFor(cmd, [...args, ...cmdArgs], env, caps);
    await sayWhere(cmd, turnArgs, env, caps);
    return mod.run(turnArgs, { caps, env, ...(emit ? { emit } : screenDeps(cmd, owned, write)) });
  };
  try {
    return await launcherLoop({
      choose: async (bare, backTo) => {
        const turnArgs = await argsFor("list", args, env, caps);
        const target = targetOrRefuse(turnArgs, caps, env);
        if (!target) return null;
        // First turn, nothing set up: ask what they want before showing a menu of commands (src/opener.ts). What it
        // picks is a run of ordinary commands: all but the last now, the last as this turn's pick (so it gets the pause).
        if (!bare && !opened) {
          opened = true;
          const { clackAsk } = await import("./term/ask.ts");
          const outcome = await io.opener({ args: turnArgs, hasHost: target.host !== null, caps, env, fs: io.fs, ask: clackAsk });
          if (outcome.kind === "cancelled") return menu.CANCELLED;
          if (outcome.kind === "run") {
            const last = outcome.steps.at(-1)!;
            let stopped = false;
            for (const step of outcome.steps.slice(0, -1)) {
              // A step that failed said why; the menu is where they go on from, not a further step on a box that is not there.
              if ((await runThrough(step[0]!, step.slice(1))) !== 0) {
                stopped = true;
                break;
              }
            }
            if (!stopped) {
              queued = { name: last[0]!, args: last.slice(1) };
              return last[0]!;
            }
          }
        }
        return io.chooseCommand(caps, VERSION, turnArgs, env, {
          host: target.host,
          probeInstalled: () => {
            const key = target.host ?? "";
            let known = installedOn.get(key);
            if (!known) installedOn.set(key, (known = menu.probeInstalled(target.fs)));
            return known;
          },
          bare,
          screen: owned,
          // The loop names the command; the screen it was picked from wins.
          backTo: backTo === null ? null : (origin ?? backTo),
          platform: io.platform,
          env,
          onPick: (from) => {
            origin = from;
          },
          // A palette search that matched no command: its words are `foxden ask`'s goal.
          onAsk: (query) => {
            queued = { name: "ask", args: [query] };
          },
        });
      },
      runCommand: async (name) => {
        const started = io.now();
        let code: number;
        try {
          const own = queued !== null && queued.name === name ? queued.args : [];
          queued = null;
          if (name === "ask") {
            // `ask` plans and runs other commands through the map, so it goes through the map itself, words after `--`.
            code = await main(["bun", "foxden", "ask", ...args, ...(own.length > 0 ? ["--", ...own] : [])], { load: io.load, env });
            elapsed = io.now() - started;
            if (!owned) write(menu.outcomeLine(caps, name, code, elapsed) + "\n");
            return code;
          }
          const mod = await io.load(name);
          const turnArgs = await argsFor(name, [...args, ...own], env, caps);
          await sayWhere(name, turnArgs, env, caps);
          // Plan §7: the alternate buffer is stdout's, so a drawing command gets stdout's writer, not stderr.
          code = await mod.run(turnArgs, { caps, env, ...screenDeps(name, owned, write) });
        } catch (err) {
          // A bug in the command: the launcher is for the stranger, and a stack trace across the menu is the worst thing to show.
          const { stopActivePulses } = await import("./term/live.ts");
          stopActivePulses();
          const { stopActiveBars } = await import("./term/bar.ts");
          stopActiveBars();
          const { stopActiveLadders } = await import("./term/ladder.ts");
          stopActiveLadders();
          // An unreachable box or a missing binary is not a bug: say it the way `withRunnerGuard` does.
          const { explainRunnerError } = await import("./commands/runner-failure.ts");
          const explained = explainRunnerError(`foxden ${name}`, err);
          if (explained !== null) {
            io.writeErr(explained + "\n");
            code = 3;
          } else {
            const message = err instanceof Error ? err.message : String(err);
            io.writeErr(
              `foxden ${name}: something went wrong that this command did not expect: ${message}\n` +
                "  → run it again as `foxden " + name + "` outside the launcher for the full trace, and send it to Codefox.\n",
            );
            code = 1;
          }
        }
        // On the owned screen the pause draws the outcome; elsewhere there is no pause, so write the verdict here.
        elapsed = io.now() - started;
        if (CHANGES_INSTALLED.has(name)) installedOn.clear();
        if (!owned) write(menu.outcomeLine(caps, name, code, elapsed) + "\n");
        return code;
      },
      afterCommand: async (name, code) => {
        if (name !== "self-update" || code !== 0) return false;
        if (!io.updatedThisProcess()) return false;
        replaced = true;
        return true;
      },
      pause: owned
        ? async (name, ranCode) => {
            // Show the command's verdict until a fix's re-check gives a fresher one.
            let code = ranCode;
            let took = elapsed;
            // Fix-it loop (plan §5): arms on doctor's pause from the cache doctor just wrote, ids, never results:
            // and only while none of fixit.ts's guards holds. Re-read after every fix: `doctor --check` does not
            // rewrite the cache (a partial run must not overwrite the full verdict).
            const host = name === "doctor" ? (splitTarget(await argsFor("doctor", args, env, caps)).host ?? null) : null;
            const yes = args.includes("--yes") || args.includes("-y");
            const settled = new Set<string>();
            const armed = async (): Promise<string[]> => {
              if (name !== "doctor") return [];
              const cached = await io.readLastVerdict(io.fs, env, caps, host, "doctor");
              // The `doctor` file carries a DoctorSummary (typed by command).
              const found = (cached ? menu.fixIds(cached.verdict.summary as DoctorSummary) : []).filter((id) => !settled.has(id));
              return menu.fixArmed(caps, { command: name, code, yes, host, localIsServer, ids: found }) ? found : [];
            };
            let ids = await armed();
            const theme = bannerTheme(args, env);
            for (;;) {
              // A failed verdict sits under the fox in flow, never at an absolute row: output may have scrolled the mark away.
              const fox = menu.pauseFox(caps, theme, code, io.rows);
              const block = menu.pauseBlock(caps, name, code, took, ids.length > 0, origin);
              const key = await io.waitForKey((fox ? "\n" + fox + "\n\n" : "") + block.text, block.accepted);
              if (key === null) return false;
              if (key.key === "enter") return origin === null ? true : "hub";
              if (key.key === "esc") return true;
              if (key.key === "r") return "again";
              if (key.key !== "f") return true;
              // `f`: one turn of the loop, then this pause again. The loop's last act is `doctor --check <id>`, and
              // THAT verdict is what the pause shows next. (A holder, not a `let`: assigned in a callback.)
              const recheck: { last: { id: string; code: number; took: number } | null } = { last: null };
              try {
                await io.fixLoop(caps, {
                  ids,
                  commandNames: new Set(COMMAND_NAMES),
                  write,
                  motion: motion(caps, args, env),
                  run: async (cmd, cmdArgs, emit) => {
                    const started = io.now();
                    const result = await runThrough(cmd, cmdArgs, emit);
                    if (cmd === "doctor" && !emit && cmdArgs[0] === "--check" && cmdArgs[1]) {
                      recheck.last = { id: cmdArgs[1], code: result, took: io.now() - started };
                    }
                    return result;
                  },
                });
              } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                io.writeErr(`foxden: the fix could not be run: ${message}\n`);
              }
              if (recheck.last) {
                code = recheck.last.code;
                took = recheck.last.took;
                if (code === 0) settled.add(recheck.last.id);
                ids = await armed();
              }
            }
          }
        : undefined,
    });
  } finally {
    releaseScreen();
    // After the release, not before: this line used to go into the alternate buffer, which `releaseScreen` erased.
    if (replaced) write("\n" + paint(caps, "  foxden was replaced; start it again to run the new version", "accent") + "\n\n");
  }
}

/** Single-dash spellings of the two flags everyone tries first. */
const VERSION_FLAGS = new Set(["--version", "-v", "-V", "-version"]);
const HELP_FLAGS = new Set(["--help", "-h", "-help"]);

export interface MainDeps {
  /** Test seam: the map's loader, so a test can prove a refusal never loaded the command. */
  load?: (name: string) => Promise<CommandModule>;
  /** Test seam: the environment, in place of `process.env`. The saved
   * connection lives under the env's config home, so a test that must not
   * see the developer's own `foxden connect` box points this at an empty
   * one; the process is still read here and nowhere below (plan §10b). */
  env?: Record<string, string | undefined>;
}

export async function main(argv: string[], deps: MainDeps = {}): Promise<number> {
  // The shell's tab key, before anything that could print, prompt or claim the terminal.
  if (argv[2] === "__complete") return completeWords(argv.slice(3), deps.env ?? process.env, deps.load);
  const { armSignals } = await import("./term/cursor.ts");
  armSignals();

  // Plan §10b: the process is read here, once, and travels as deps.
  const given = deps.env ?? process.env;
  // `--flag=value` passes the shared flag check but no command's parser reads it; expand once to the two-word form.
  // `--agent` (or FOXDEN_AGENT) becomes the switches it stands for (`src/agent.ts`) before anything reads argv.
  const { agentMode, withAgent } = await import("./agent.ts");
  const agent = agentMode(argv.slice(2), given);
  const args = withAgent(expandEquals(argv.slice(2)), given);
  // `--debug` travels as FOXDEN_DEBUG, the one switch every runner already reads from its env.
  let env = args.includes("--debug") ? { ...given, FOXDEN_DEBUG: "1" } : given;
  const caps = processCapabilities(args, env);
  // `--recommended`: every question with a recommended answer takes it (`term/ask.ts`). Set, or cleared, every run.
  const { takeRecommended } = await import("./term/ask.ts");
  const recommended = given.FOXDEN_RECOMMENDED?.trim().toLowerCase();
  takeRecommended(
    args.includes("--recommended") || (recommended !== undefined && !["", "0", "false"].includes(recommended)) ? caps : null,
  );
  if (args.some((a) => VERSION_FLAGS.has(a))) {
    // A bare `0.1.0` was the one --json stdout JSON.parse threw on (audit 15 C6a); same emitter carries `v`/`ok`.
    if (wantsJson(args)) {
      const { emitJson } = await import("./term/json.ts");
      emitJson({ version: VERSION });
      return 0;
    }
    console.log(VERSION);
    return 0;
  }
  // First positional AFTER valued global flags are removed: else `--host deploy@box status` reads the host as the command.
  const { splitTarget } = await import("./target.ts");
  const { splitProduct } = await import("./product-flag.ts");
  const target = splitTarget(args);
  let cmd = splitProduct(splitBox(target.rest).rest).rest.find((a) => !a.startsWith("-"));

  // An empty word names nothing; a template expanding to "" used to print the whole help on exit 0.
  if (cmd === "") {
    const { failJson } = await import("./term/json.ts");
    return failJson(wantsJson(args), 'foxden: "" is not a command.\n  → run `foxden --help` for every command.', { caps });
  }

  // `foxden --host status` eats "status" as the hostname, leaving no command: it used to print help and exit 0.
  if (target.host !== undefined && Object.hasOwn(COMMANDS, target.host) && cmd === undefined) {
    const { failJson } = await import("./term/json.ts");
    return failJson(
      wantsJson(args),
      `foxden: --host took "${target.host}" as the box to operate, so no command is left.\n` +
        `  → did you mean \`foxden --host <user@host> ${target.host}\`?`, { caps },
    );
  }

  // `foxden help [command]`: routed here, not a COMMANDS row, it takes a command NAME, so an entry would make
  // `foxden help help` mean something and need a launcher row for menu.ts's parity test. Listed in HELP's
  // Commands block (docs-parity audit 08 NIT-1); the parity test only sees COMMANDS.
  if (cmd === "help") {
    // `help --bogus` / `help status extra` used to exit 0. The `help` word is not a counted positional.
    const at = args.indexOf("help");
    const badFlag = flagFailure("foxden help", [...args.slice(0, at), ...args.slice(at + 1)], caps, { positionals: 1 });
    if (badFlag !== null) return badFlag;
    const sub = args.filter((a) => !a.startsWith("-") && a !== "help")[0];
    // `--json` is forwarded, not dropped: `foxden help status --json` used to answer a machine caller with prose on 0.
    if (sub !== undefined && Object.hasOwn(COMMANDS, sub)) {
      return (await COMMANDS[sub]!()).run(wantsJson(args) ? ["--help", "--json"] : ["--help"], { caps, env });
    }
    // A non-command word is a typo: same refusal and suggester as `foxden stauts` (audit 09 §2).
    if (sub !== undefined) {
      const { didYouMean, truncateArg } = await import("./term/usage.ts");
      const near = didYouMean(sub, COMMAND_NAMES);
      const { failJson } = await import("./term/json.ts");
      return failJson(
        wantsJson(args),
        `foxden help: unknown command "${truncateArg(sub)}".` +
          (near ? ` Did you mean \`foxden help ${near}\`?` : "") +
          "\n  → run `foxden --help` for every command.", { caps },
      );
    }
    return emitHelp(args, "foxden", HELP, caps);
  }

  // An unknown flag with no command used to open the launcher (`foxden -version`) or print help on exit 0.
  if (!cmd) {
    const badFlag = flagFailure("foxden", args, caps, { boolean: [...VERSION_FLAGS, ...HELP_FLAGS] });
    if (badFlag !== null) return badFlag;
  }

  // Bare `foxden` on a real terminal opens the launcher; --help, a pipe/CI/--json/agent, or flags-only fall back to help.
  if (!cmd && !args.some((a) => HELP_FLAGS.has(a))) {
    if (caps.interactive) {
      // A `--box` naming nothing saved is refused once, here, not inside every launcher turn.
      let launchArgs: string[];
      try {
        launchArgs = await argsFor("list", args, env, caps);
      } catch (err) {
        if (!(err instanceof BoxChoiceError)) throw err;
        const { failJson } = await import("./term/json.ts");
        return failJson(false, err.message, { caps });
      }
      env = await onThisBox(launchArgs, env, caps);
      return runLauncher(caps, args, { env });
    }
  }

  // Bare `foxden --agent`: the guide an agent reads instead of the prose help.
  if (!cmd && agent && !args.some((a) => HELP_FLAGS.has(a))) {
    const { agentGuide } = await import("./agent.ts");
    const { emitJson } = await import("./term/json.ts");
    emitJson(agentGuide(VERSION));
    return 0;
  }

  // `--help` with no command is the whole surface; WITH one it belongs to that command.
  if (!cmd) {
    // A JSON caller gets a document, never 6 kB of prose on exit 0 (audit 03 §3). With `--help` it is not
    // "no command given"; only a `--json` invocation asking for nothing is a refusal.
    if (wantsJson(args) && !args.some((a) => HELP_FLAGS.has(a))) {
      const { failJson } = await import("./term/json.ts");
      return failJson(true, "foxden: no command given.\n  → run `foxden --help` for every command.", { caps });
    }
    // Otherwise this IS the answer asked for. It used to exit 2 with nothing on stderr, breaking `foxden && echo ok`.
    // `emitHelp`, not `console.log`: it is where the ASCII fold lives, bypassing it leaked `⇢, → …` under `--ascii` (tracker 1.19).
    return emitHelp(args, "foxden", HELP, caps);
  }
  // `connect use` / `connect forget` / `backup restore`: the verb directly after the command runs the command it
  // folded in (nav.ts FOLDED_VERBS). The argv becomes that command's own, so its flags, `--box` and JSON hold.
  const folded = FOLDED_VERBS[cmd]?.[args[args.indexOf(cmd) + 1] ?? ""];
  if (folded !== undefined) {
    args.splice(args.indexOf(cmd), 2, folded);
    cmd = folded;
  }
  const load = Object.hasOwn(COMMANDS, cmd) ? COMMANDS[cmd] : undefined;
  if (!load) {
    const { didYouMean, truncateArg } = await import("./term/usage.ts");
    const near = didYouMean(cmd, COMMAND_NAMES);
    const message =
      `foxden: unknown command "${truncateArg(cmd)}".` +
      (near ? ` Did you mean \`foxden ${near}\`?` : "") +
      (INSTALL_WORDS.has(cmd)
        ? "\n  → installing is `foxden init --products <id>`; there is no uninstall yet."
        : "") +
      "\n  → run `foxden --help` for every command.";
    const { failJson } = await import("./term/json.ts");
    return failJson(wantsJson(args), message, { caps });
  }
  // The command token by POSITION: dropping every equal word made `--host status status` lose the host.
  const at = args.indexOf(cmd);
  const rest = at < 0 ? [...args] : [...args.slice(0, at), ...args.slice(at + 1)];
  let turnArgs: string[];
  try {
    turnArgs = await argsFor(cmd, rest, env, caps);
  } catch (err) {
    if (!(err instanceof BoxChoiceError)) throw err;
    const { failJson } = await import("./term/json.ts");
    return failJson(wantsJson(rest), err.message, { caps });
  }
  if (!LOCAL_ONLY_COMMANDS.has(cmd)) env = await onThisBox(turnArgs, env, caps);
  // A laptop refusal BEFORE the command loads: reaching the command's own `refuseOnLaptop` meant loading its
  // manifests first (145–185 ms vs 64 ms). Same predicate and the leaf's own verb, only for the bare invocation
  // (no flag but --json), so `status --bogus` still gets its usage error. A test pins the text to the command's own.
  const leaf = leafFor(cmd);
  if (leaf?.onBox && leaf.verb !== undefined && rest.every((a) => a === "--json")) {
    const bare = splitTarget(turnArgs);
    const { connectsFirst } = await import("./commands/laptop.ts");
    // `init` on a terminal picks a box itself rather than refusing (`connectsFirst`).
    const picksABox = cmd === "init" && connectsFirst({ hasHost: bare.host !== undefined, caps, json: wantsJson(rest), env });
    if (bare.host === undefined && !picksABox) {
      const { refuseOnLaptop } = await import("./commands/laptop.ts");
      const { localTarget } = await import("./target.ts");
      const refused = refuseOnLaptop({
        command: `foxden ${cmd}`,
        verb: leaf.verb,
        target: localTarget(bare.rest, env),
        injectedRunner: false,
        json: wantsJson(rest),
        caps,
        env,
      });
      if (refused !== null) return refused;
    }
  }
  const mod = await (deps.load ? deps.load(cmd) : load());
  await sayWhere(cmd, turnArgs, env, caps);
  // `next --run` runs the step it chose through this same map, with every flag the run was given but its own.
  // `ask` runs each planned step through it too, with only the box flags it was given (`ask/flags.ts`): a step's
  // `--yes` comes from the executor once the person agreed, never from here.
  const carried = cmd === "ask" ? (await import("./ask/flags.ts")).carriedFlags(rest) : [];
  const through =
    cmd === "next"
      ? { dispatch: (words: string[]) => main(["bun", "foxden", ...words, ...rest.filter((a) => a !== "--run")], deps) }
      : cmd === "ask"
        ? { dispatch: (words: string[]) => main(["bun", "foxden", ...words, ...carried], deps) }
        : cmd === "init"
          ? // The opener's steps (`connect <host>`, `cloud create`, `try`) are commands like any other: through this map.
            { dispatch: (words: string[]) => main(["bun", "foxden", ...words], deps) }
          : {};
  return mod.run(turnArgs, { caps, env, ...through });
}

/** `foxden __complete <words…>`: the candidates for the last word, one a line, for the scripts `foxden completion`
 * prints. Never fails and never says why: on a tab key, an error message is worse than no candidates. */
export async function completeWords(
  words: string[],
  env: Record<string, string | undefined>,
  load: (name: string) => Promise<CommandModule> = (name) => COMMANDS[name]!(),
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
      // The words to use now: an alias still runs, but is not offered.
      commands: COMMAND_NAMES.filter((name) => !Object.hasOwn(ALIASES, name)),
      globalFlags: GLOBAL_FLAGS.boolean.concat(GLOBAL_FLAGS.valued).filter((f) => f.startsWith("--")),
      valuedFlags: GLOBAL_FLAGS.valued,
      subcommands: (command) => leafFor(command)?.subcommands ?? [],
      // The command's own `--help`: its usage text is the one list of its flags.
      flagsFor: async (command) => {
        const mod = await load(command);
        return flagsInUsage(command, (await readUsage(() => mod.run(["--help"], { caps, env }))) ?? "");
      },
      products: listedCatalog().map((e) => displayWord(e.id)),
      boxes: saved.boxes.map((b) => b.name),
      hosts: saved.boxes.map((b) => b.host),
      providers: PROVIDER_IDS,
    });
    if (lines.length > 0) process.stdout.write(lines.join("\n") + "\n");
  } catch {
    // Nothing to offer is the answer.
  }
  return 0;
}

/** With no box named, a machine foxden already installed onto is that box: no `FOXDEN_LOCAL=1` to remember
 * (`src/local-box.ts`). Linux only; a few file checks, no command run. */
async function onThisBox(turnArgs: string[], env: Env, caps: Capabilities): Promise<Env> {
  if (caps.platform !== "linux") return env;
  const { splitTarget } = await import("./target.ts");
  if (splitTarget(turnArgs).host !== undefined) return env;
  const { withDetectedBox } = await import("./local-box.ts");
  const { RealFs } = await import("./ports/fs.ts");
  return withDetectedBox(env, caps.platform, new RealFs());
}

/** The line every box command opens with: `⇢ deploy@box`, the launcher's and `--help`'s marker, so a saved
 * connection never aims a command invisibly. Prose only: silent under `--json` and `--quiet`, and for a command that
 * runs on this machine. Nothing is said before a laptop refusal: with no box and no opt-in there is nowhere to name. */
async function sayWhere(cmd: string, turnArgs: string[], env: Record<string, string | undefined>, caps: Capabilities): Promise<void> {
  if (!leafFor(cmd)?.onBox || caps.json || caps.quiet) return;
  const { splitTarget } = await import("./target.ts");
  const { host } = splitTarget(turnArgs);
  const { optedInLocal } = await import("./commands/laptop.ts");
  // The same judgement as `refuseOnLaptop`: only Linux can be the box, so the opt-in means nothing elsewhere.
  if (host === undefined && !(caps.platform === "linux" && optedInLocal(env))) return;
  const { whereLine } = await import("./commands/nav.ts");
  const { note } = await import("./term/json.ts");
  note(whereLine(host ?? null), "dim", caps);
}


/** Last line of defence (audit 03 §12). `withRunnerGuard` re-throws non-`RunnerError`s and only the launcher
 * caught them: outside it a bug printed a stack trace, left stdout empty under `--json` and exited outside
 * the documented {0,1,2,3,130}. One line, one document, exit 1. */
export async function runCli(argv: string[], dispatch: (argv: string[]) => Promise<number> = main): Promise<number> {
  try {
    return await dispatch(argv);
  } catch (err) {
    // Under `--agent` the crash still owes a document, so read argv as `main` did.
    const { withAgent } = await import("./agent.ts");
    argv = [...argv.slice(0, 2), ...withAgent(argv.slice(2), process.env)];
    // A command that skipped `withRunnerGuard` still gets its answer, not a bug report: a box that never
    // answered (doctor against a saved connection that is down) is the operator's to fix, exit 3.
    const { explainRunnerError, NOT_READY_EXIT_CODE } = await import("./commands/runner-failure.ts");
    const command = argv.slice(2).find((a) => !a.startsWith("-"));
    const explained = explainRunnerError(command ? `foxden ${command}` : "foxden", err);
    if (explained !== null) {
      const { failJson } = await import("./term/json.ts");
      const { stripEscapes } = await import("./term/untrusted.ts");
      return failJson(wantsJson(argv), stripEscapes(explained), {
        code: NOT_READY_EXIT_CODE,
        caps: processCapabilities(expandEquals(argv.slice(2)), process.env),
      });
    }
    // An unexpected message is often the box's own words (`SshFs` quotes far stderr), so it crosses the escape filter.
    const { stripEscapes } = await import("./term/untrusted.ts");
    const message = stripEscapes(err instanceof Error ? err.message : String(err));
    const said =
      `foxden: something went wrong that this command did not expect: ${message}\n` +
      "  → send this line, and the command you ran, to Codefox.";
    const { failJson } = await import("./term/json.ts");
    // The process, read here as `main` reads it: this is the entry file.
    return failJson(wantsJson(argv), said, { code: 1, caps: processCapabilities(expandEquals(argv.slice(2)), process.env) });
  }
}

if (import.meta.main) {
  process.exitCode = await runCli(process.argv);
}
