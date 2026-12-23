/**
 * Root on this box, asked for in-line, never by making the operator become root.
 *
 * foxden runs as the person who typed it (their ssh keys, saved boxes and sign-in stay theirs). When a step on this
 * box needs root, foxden says what needs it and why, then runs that one command through `sudo` itself:
 *
 * - `sudo -n true` first: a box with passwordless sudo, or a sudo ticket still warm, is never asked anything;
 * - otherwise, on a terminal, it asks for the sudo password with its own prompt and hands it to `sudo -S -v` on
 *   stdin (never an argv, never kept), so sudo's ticket covers the commands after it;
 * - with no one to ask (no terminal, `--json`, `--quiet`, an agent) it refuses with the reason and the way out.
 *
 * Only the denied command is elevated, never the process. Two ways a command gets there:
 * - throughout (every command that works on a server: `main.ts` calls `throughout()` for an `onServer` word): the
 *   first step asks, and every step of that run goes through `sudo -n`. An install belongs to root (its crontab, its
 *   `.env` files, its backup scripts), and some of what a plain user is answered is wrong rather than refused:
 *   `crontab -l` reads that user's own table, so `status` said "no backup cron" on a box whose backups were scheduled.
 * - reactive (everything else): a command refused for lack of permission before it did anything (docker's socket,
 *   a root-owned file, apt's lock) is run again through sudo once root is granted. Commands that could have half
 *   run before failing (a shell script) are never run twice: their failure is reported as it is.
 *
 * The process is read once, in `main.ts` (`configureElevation`); a run with nothing configured (every test, a
 * remote box, root itself) gets the plain runner and filesystem, unchanged.
 */
import { SshFs } from "./adapters/ssh-fs.ts";
import { agentMode } from "./agent.ts";
import { MERGE_PROGRAM } from "./stack/suite-container.ts";
import type { Capabilities, Env } from "./term/capabilities.ts";
import type { FileStat, FsPort } from "./ports/fs.ts";
import { RunnerError, type CommandRunner, type RunOptions, type RunResult } from "./ports/runner.ts";

export interface ElevationOptions {
  /** The user foxden runs as, for the prompt. */
  user: string;
  /** Someone can answer a password prompt: a terminal, not `--json`, `--quiet` or an agent. */
  canAsk: boolean;
  /** The step that needs root, said before anything is asked. */
  say: (line: string) => void;
  /** The sudo password, or a symbol when the person cancelled. */
  askPassword: (message: string) => Promise<string | symbol>;
}

/** Root could not be had for this run: the message says why and what to do instead. */
export class ElevationRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ElevationRefused";
  }
}

const TRIES = 3;

/** What a command that works on the box needs root for, whatever its first step happens to be. */
const THE_APPS = "looking after the apps on this server";

/** One per run: whether root has been granted, refused, or not asked about yet. */
export class Elevation {
  private state: "unknown" | "granted" | "refused" = "unknown";
  private refusal = "";
  private pending: Promise<void> | null = null;
  private all = false;
  private must = false;

  constructor(
    private readonly base: CommandRunner,
    readonly options: ElevationOptions,
  ) {}

  /** From here on every step of the run goes through sudo: a command that works on the box is starting. One that
   * changes the box from its first step to its last (`must`) does not start without root. */
  throughout(must = false): void {
    this.all = true;
    this.must = must;
  }

  /** Whether the next step goes through sudo from the start. A person sudo does not serve still gets their answer on
   * a server they own themselves (an install made by hand, their own docker group): the step runs as them, and one
   * that does need root is refused with the reason. */
  async fromTheStart(why: string): Promise<boolean> {
    if (!this.all) return false;
    try {
      await this.ensure(why);
      return true;
    } catch (err) {
      if (this.must || !(err instanceof ElevationRefused)) throw err;
      return false;
    }
  }

  /** Resolves once root is granted for this run; throws `ElevationRefused` otherwise. Asked once: a second step that
   * needs root waits for the first answer instead of asking again. */
  async ensure(why: string): Promise<void> {
    if (this.state === "granted") return;
    if (this.state === "refused") throw new ElevationRefused(this.refusal);
    // Whatever step came first, the reason a person is given is the command's, not that step's.
    this.pending ??= this.ask(this.all ? THE_APPS : why).finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  private refuse(message: string): never {
    this.state = "refused";
    this.refusal = message;
    throw new ElevationRefused(message);
  }

  private async ask(why: string): Promise<void> {
    let quiet: RunResult;
    try {
      quiet = await this.base.run(["sudo", "-n", "true"], { timeoutMs: 15_000 });
    } catch (err) {
      if (err instanceof RunnerError && err.kind === "spawn") {
        this.refuse(`foxden: ${why} needs root, and sudo is not installed on this server.\n  → install sudo, or log in as root to run this one command`);
      }
      throw err;
    }
    if (quiet.code === 0) {
      this.state = "granted";
      return;
    }
    if (!this.options.canAsk) {
      this.refuse(
        `foxden: ${why} needs root, and this run cannot ask for a sudo password (no terminal, --json, --quiet or an agent).\n` +
          "  → run the same command in a terminal: foxden asks for the password itself\n" +
          `  → or give ${this.options.user} passwordless sudo on this server`,
      );
    }
    this.options.say(
      why === THE_APPS
        ? "The apps on this server belong to root, so foxden needs your sudo password. It is asked once and not kept."
        : `${why} needs root on this server. foxden runs that step through sudo; nothing else runs as root.`,
    );
    for (let attempt = 1; attempt <= TRIES; attempt++) {
      const answer = await this.options.askPassword(
        attempt === 1 ? `sudo password for ${this.options.user}` : `sudo password for ${this.options.user} (try ${attempt} of ${TRIES})`,
      );
      if (typeof answer !== "string") this.refuse(`foxden: cancelled; ${why} needs root and none was given.`);
      // -S reads the password from stdin, -p "" keeps sudo's own prompt off the screen, -v only refreshes the ticket.
      const res = await this.base.run(["sudo", "-S", "-p", "", "-v"], { stdin: `${answer}\n`, timeoutMs: 30_000 });
      if (res.code === 0) {
        this.state = "granted";
        return;
      }
      if (/not in the sudoers|not allowed to run sudo|may not run sudo/i.test(res.stderr)) {
        this.refuse(`foxden: ${why} needs root, and ${this.options.user} may not use sudo on this server.\n  → ask whoever runs this server to add ${this.options.user} to the sudo group`);
      }
      if (attempt < TRIES) this.options.say("that password was not accepted.");
    }
    this.refuse(`foxden: ${why} needs root, and sudo did not accept the password ${TRIES} times.`);
  }
}

/** The argv that runs `argv` as root through the ticket `ensure` left. The names of the variables the command was
 * given travel as `--preserve-env`, so their values stay off the command line (and out of `ps` and sudo's log). */
export function sudoArgv(argv: readonly string[], env?: Record<string, string>): string[] {
  const keys = Object.keys(env ?? {}).sort();
  return ["sudo", "-n", ...(keys.length > 0 ? [`--preserve-env=${keys.join(",")}`] : []), "--", ...argv];
}

/** Commands that are refused before they change anything, so running one again as root is safe. */
const RETRY_SAFE = new Set([
  "docker", "cat", "test", "ls", "stat", "df", "du", "crontab", "find", "head", "tail", "wc", "journalctl",
  "mkdir", "install", "cp", "mv", "rm", "chmod", "chown", "ln", "tee", "apt-get", "apt", "systemctl", "ufw", "tar",
]);
const DENIED = /permission denied|operation not permitted|are you root|must be root|access denied|authentication is required|requires root|need to be root/i;

/** Whether `result` is `argv` refused for want of root, in a way that changed nothing. */
export function deniedForRoot(command: readonly string[], result: RunResult): boolean {
  if (result.code === 0) return false;
  // `mergedArgv`'s wrapper only folds stderr into stdout: the command it runs is the one judged.
  const argv = command[0] === "sh" && command[2] === MERGE_PROGRAM ? command.slice(4) : command;
  const said = `${result.stderr}\n${result.stdout}`;
  if (argv[0] === "docker" && /permission denied while trying to connect to the docker/i.test(said)) return true;
  return RETRY_SAFE.has(argv[0] ?? "") && DENIED.test(said);
}

/** What a command needs root for, in the words the prompt opens with. */
export function whyRoot(command: readonly string[]): string {
  const argv = command[0] === "sh" && command[2] === MERGE_PROGRAM ? command.slice(4) : command;
  if (argv[0] === "docker") return "talking to docker (this user is not in the docker group)";
  if (argv[0] === "sudo") return "running sudo";
  return `\`${argv.slice(0, 2).join(" ")}\``;
}

/** The local runner, elevating the commands that need it (see the header). */
export class ElevatingRunner implements CommandRunner {
  constructor(
    private readonly base: CommandRunner,
    readonly elevation: Elevation,
  ) {}

  async run(argv: string[], opts: RunOptions = {}): Promise<RunResult> {
    if (argv[0] === "sudo") return this.base.run(argv, opts);
    if (await this.elevation.fromTheStart(whyRoot(argv))) return this.viaSudo(argv, opts);
    const first = await this.base.run(argv, opts);
    if (!deniedForRoot(argv, first)) return first;
    await this.elevation.ensure(whyRoot(argv));
    return this.viaSudo(argv, opts);
  }

  /** `argv` as root, answered as root itself would be: a program that is not on the box is the spawn failure every
   * caller already knows (`isMissingExecutable`), not sudo's own exit 1. */
  private async viaSudo(argv: string[], opts: RunOptions): Promise<RunResult> {
    const res = await this.base.run(sudoArgv(argv, opts.env), opts);
    if (res.code === 1 && /^sudo: .+: command not found$/m.test(res.stderr)) {
      throw new RunnerError(`failed to spawn: ${argv[0]}`, argv, "spawn", { code: "ENOENT" });
    }
    return res;
  }

  /** The argv a caller spawns with inherited stdio (a live log tail, a backup script), which cannot be run once to
   * see whether it is refused: through sudo in a run that works on the box, and for docker when this user cannot reach it. */
  async inheritArgv(argv: readonly string[], env?: Record<string, string>): Promise<string[]> {
    if (await this.elevation.fromTheStart(whyRoot(argv))) return sudoArgv(argv, env);
    if (argv[0] === "docker") {
      const probe = ["docker", "version", "--format", "{{.Server.Version}}"];
      if (deniedForRoot(probe, await this.base.run(probe, { timeoutMs: 15_000 }))) {
        await this.elevation.ensure(whyRoot(argv));
        return sudoArgv(argv, env);
      }
    }
    return [...argv];
  }

  /** The same runner with every command through sudo, for the filesystem's root fallback. */
  asRoot(): CommandRunner {
    return {
      run: async (argv, opts = {}) => {
        await this.elevation.ensure(`\`${argv[0]}\``);
        return this.viaSudo(argv, opts);
      },
    };
  }
}

function denied(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === "EACCES" || code === "EPERM";
}

/** The local filesystem, falling back to root for a file only root may touch: the same operation, through the
 * POSIX tools `SshFs` already drives, as root. A refused operation changed nothing, so doing it again is safe. Always
 * plain first, even in a run that works on the box: a file this user can write (their own config) is never written as root. */
export class ElevatingFs implements FsPort {
  private readonly root: SshFs;
  readonly assertSafeConfig?: FsPort["assertSafeConfig"];
  readonly readFilePrivate?: FsPort["readFilePrivate"];
  readonly ownedByOther?: FsPort["ownedByOther"];
  readonly listDir?: FsPort["listDir"];
  readonly readBytes?: FsPort["readBytes"];
  readonly writeBytesAtomic?: FsPort["writeBytesAtomic"];
  readonly appendFile?: FsPort["appendFile"];

  constructor(
    private readonly base: FsPort,
    private readonly elevation: Elevation,
    runner: ElevatingRunner,
  ) {
    this.root = new SshFs(runner.asRoot());
    // The optional reads and writes are about this user's own files: passed through as they are.
    if (base.assertSafeConfig) this.assertSafeConfig = base.assertSafeConfig.bind(base);
    if (base.readFilePrivate) this.readFilePrivate = base.readFilePrivate.bind(base);
    if (base.ownedByOther) this.ownedByOther = base.ownedByOther.bind(base);
    if (base.listDir) this.listDir = base.listDir.bind(base);
    if (base.readBytes) this.readBytes = base.readBytes.bind(base);
    if (base.writeBytesAtomic) this.writeBytesAtomic = base.writeBytesAtomic.bind(base);
    if (base.appendFile) this.appendFile = base.appendFile.bind(base);
  }

  private async either<T>(why: string, plain: () => Promise<T>, asRoot: () => Promise<T>): Promise<T> {
    try {
      return await plain();
    } catch (err) {
      if (!denied(err)) throw err;
      await this.elevation.ensure(why);
      return asRoot();
    }
  }

  readFile(path: string): Promise<string> {
    return this.either(`reading ${path}`, () => this.base.readFile(path), () => this.root.readFile(path));
  }
  writeFile(path: string, content: string, mode?: number): Promise<void> {
    return this.either(`writing ${path}`, () => this.base.writeFile(path, content, mode), () => this.root.writeFile(path, content, mode));
  }
  writeFileAtomic(path: string, content: string, mode?: number): Promise<void> {
    return this.either(`writing ${path}`, () => this.base.writeFileAtomic(path, content, mode), () => this.root.writeFileAtomic(path, content, mode));
  }
  rename(from: string, to: string): Promise<void> {
    return this.either(`moving ${from}`, () => this.base.rename(from, to), () => this.root.rename(from, to));
  }
  exists(path: string): Promise<boolean> {
    return this.either(`looking at ${path}`, () => this.base.exists(path), () => this.root.exists(path));
  }
  unlink(path: string): Promise<void> {
    return this.either(`removing ${path}`, () => this.base.unlink(path), () => this.root.unlink(path));
  }
  mkdir(path: string, mode?: number): Promise<void> {
    return this.either(`creating ${path}`, () => this.base.mkdir(path, mode), () => this.root.mkdir(path));
  }
  chmod(path: string, mode: number): Promise<void> {
    return this.either(`changing ${path}`, () => this.base.chmod(path, mode), () => this.root.chmod(path, mode));
  }
  stat(path: string): Promise<FileStat> {
    return this.either(`looking at ${path}`, () => this.base.stat(path), () => this.root.stat(path));
  }
}

let configured: Elevation | null = null;

/** Set once per run by `main.ts`, for a person who is not root. Null (the default) leaves every target unchanged. */
export function configureElevation(base: CommandRunner | null, options?: ElevationOptions): void {
  configured = base !== null && options !== undefined ? new Elevation(base, options) : null;
}

export function currentElevation(): Elevation | null {
  return configured;
}

/** Whether this run elevates at all; null leaves every target plain. Only a person who is not root, on a
 * Linux box (the only kind foxden operates locally), and never for `--host`, whose box decides root for itself. */
export function planElevation(input: {
  args: readonly string[];
  env: Env;
  uid: number | undefined;
  caps: Pick<Capabilities, "interactive" | "stdinIsTTY" | "json" | "quiet" | "platform">;
}): Pick<ElevationOptions, "user" | "canAsk"> | null {
  const { args, env, uid, caps } = input;
  if (uid === undefined || uid === 0 || caps.platform !== "linux") return null;
  if (args.some((a) => a === "--host" || a.startsWith("--host="))) return null;
  return {
    user: env.USER || env.LOGNAME || `uid ${uid}`,
    canAsk: caps.interactive && caps.stdinIsTTY && !caps.json && !caps.quiet && !agentMode(args, env),
  };
}
