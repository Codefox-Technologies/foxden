/**
 * Terminal capability resolution: decision F, PRD §4.1–4.2 and §9.7–9.8. The
 * one place deciding `{interactive, color, unicode, fox, json, quiet}` from
 * argv/env/TTY; nothing else calls `isatty`, reads `process.env` or inspects
 * argv for these flags. Pure: the caller supplies every input.
 */

export type ColorTier = "truecolor" | "256" | "16" | "none";

export interface Capabilities {
  interactive: boolean;
  color: ColorTier;
  unicode: boolean;
  fox: boolean;
  json: boolean;
  quiet: boolean;
  /** `--yes` / `-y`: confirmations answered yes. Value prompts still ask. */
  yes: boolean;
  /** Terminal width in cells, 80 when unknown. */
  columns: number;
  /** Terminal rows, null when stdout is not a terminal; the ladder folds to it. */
  rows: number | null;
  /** stderr is a terminal: where the redrawing primitives draw, so it decides
   * whether they may redraw in place. */
  stderrIsTTY: boolean;
  stdinIsTTY: boolean;
  /** Resolved once here so no command reads the process (plan §10b). */
  platform: string;
  arch: string;
  /** The running binary, for `self-update` to replace. Absent where no process
   * was read (a test's caps), which self-update treats as "not a foxden binary". */
  execPath?: string;
}

/** Threaded from `main`, never read from `process` below here (plan §10b). */
export type Env = Readonly<Record<string, string | undefined>>;

export interface CapabilitiesInput {
  argv: string[];
  env: Record<string, string | undefined>;
  isTTY: boolean;
  /** Can anyone ANSWER a prompt. Defaults to `isTTY`. */
  stdinIsTTY?: boolean;
  columns?: number;
  stderrIsTTY?: boolean;
  rows?: number | null;
  /** Default "linux"/"x64", so a test that does not care gets a server. */
  platform?: string;
  arch?: string;
  execPath?: string;
}

const AGENT_SNIFF_KEYS = ["CLAUDE_CODE", "CLAUDECODE", "AGENT"];

function isSet(value: string | undefined): boolean {
  return value !== undefined;
}

function isAgentHarness(env: Record<string, string | undefined>): boolean {
  if (AGENT_SNIFF_KEYS.some((key) => isSet(env[key]))) return true;
  return Object.keys(env).some((key) => key.startsWith("ANTHROPIC_") && isSet(env[key]));
}

/** Does this locale state UTF-8? `undefined` when nothing is set: the two
 * callers disagree only there. `LC_ALL=C`/`LANG=C` says no (how cron and
 * systemd pin a non-UTF-8 locale); unset says nothing (macOS ships no LANG). */
function localeUtf8(env: Record<string, string | undefined>): boolean | undefined {
  // POSIX: an EMPTY LC_ALL/LC_CTYPE means "fall through", not a refusal, `??`
  // stopped at the empty one and rendered a UTF-8 terminal in ASCII.
  const locale = [env.LC_ALL, env.LC_CTYPE, env.LANG].find((v) => v !== undefined && v !== "");
  if (locale === undefined) return undefined;
  return /utf-?8/i.test(locale);
}

export function resolveCapabilities(input: CapabilitiesInput): Capabilities {
  const { argv, env, isTTY } = input;
  // clig.dev: prompt only if STDIN is a terminal, `config set KEY < /dev/null`
  // prompted into a closed stdin.
  const stdinIsTTY = input.stdinIsTTY ?? isTTY;
  const columns = input.columns ?? 80;

  const json = argv.includes("--json");
  const quiet = argv.includes("--quiet");
  const yes = argv.includes("--yes") || argv.includes("-y");
  // `--interactive` wins over every sniff below, but does not bring the fox
  // back: §9.8 is about what the terminal can show, not who is there.
  const forceInteractive = argv.includes("--interactive");

  const ci = isSet(env.CI);
  const agentSniff = isAgentHarness(env);
  // clig.dev's env vars as flags: `--no-color`=NO_COLOR, `--color`=FORCE_COLOR.
  const noColor = isSet(env.NO_COLOR) || argv.includes("--no-color");
  const term = env.TERM ?? "";
  const colorTerm = env.COLORTERM ?? "";
  const isDumb = term === "dumb";
  // PRD §9.7's fourth tier: the one lever not depending on a right guess.
  const ascii = argv.includes("--ascii") || isSet(env.FOXDEN_ASCII);
  const noFox = isSet(env.FOXDEN_NO_FOX) || argv.includes("--no-fox");
  const narrow = columns < 40;

  // Overrides the SNIFFS, never stdin's fact: with nothing there to answer, the
  // first question hung until killed.
  const interactive =
    !json &&
    !argv.includes("--non-interactive") &&
    stdinIsTTY &&
    (forceInteractive || !(ci || !isTTY || agentSniff));

  // A pipe gets no colour (`foxden install --list > file` carried SGR codes into it);
  // FORCE_COLOR is how the far end says it can show them.
  const forceColor =
    (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== "0") || argv.includes("--color");
  const color: ColorTier =
    json || noColor || (!isTTY && !forceColor) || isDumb || ascii
      ? "none"
      : colorTerm === "truecolor" || colorTerm === "24bit"
        ? "truecolor"
        : term.includes("256color")
          ? "256"
          : "16";

  // The Linux console needs UTF-8 *stated*: unset there means the 8-bit font.
  const utf8 = localeUtf8(env);
  const unicode = !(isDumb || ascii || utf8 === false || (term === "linux" && utf8 !== true));

  // `!unicode` covers the mark: 500 half-blocks.
  const fox = !(
    !unicode ||
    json ||
    quiet ||
    !isTTY ||
    ci ||
    noColor ||
    agentSniff ||
    narrow ||
    isDumb ||
    noFox
  );

  return {
    columns,
    interactive,
    color,
    unicode,
    fox,
    json,
    quiet,
    yes,
    rows: input.rows ?? null,
    stderrIsTTY: input.stderrIsTTY ?? input.isTTY,
    stdinIsTTY: input.stdinIsTTY ?? input.isTTY,
    platform: input.platform ?? "linux",
    arch: input.arch ?? "x64",
    ...(input.execPath !== undefined ? { execPath: input.execPath } : {}),
  };
}

/** `resolveCapabilities` for the real process. It exists because call sites
 * passed two of the five inputs, killing the narrow-terminal rule and leaving
 * stdin unconsidered. */
export function processCapabilities(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
): Capabilities {
  return resolveCapabilities(processInput(argv, env));
}

/** The only `process.*` reads below `main.ts`. */
function processInput(argv: string[], env: Record<string, string | undefined>): CapabilitiesInput {
  return {
    argv,
    env,
    isTTY: Boolean(process.stdout.isTTY),
    stdinIsTTY: Boolean(process.stdin.isTTY),
    stderrIsTTY: Boolean(process.stderr.isTTY),
    columns: process.stdout.columns ?? 80,
    rows: process.stdout.rows ?? null,
    platform: process.platform,
    arch: process.arch,
    execPath: process.execPath,
  };
}

