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

/** Which flag, variable or tty fact decided each field, for `foxden terminal`.
 * Filled on the same path that decides the field, so a reason cannot describe
 * a rule the code no longer applies. */
export interface CapabilityReasons {
  interactive: string;
  color: string;
  unicode: string;
  fox: string;
  columns: string;
}

export interface ExplainedCapabilities {
  caps: Capabilities;
  why: CapabilityReasons;
}

export function resolveCapabilities(input: CapabilitiesInput): Capabilities {
  return explainCapabilities(input).caps;
}

/** `resolveCapabilities`, with the reason beside every field. */
export function explainCapabilities(input: CapabilitiesInput): ExplainedCapabilities {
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

  // The first condition that held is the reason; listed in rule order.
  const first = (...rules: Array<[boolean, string]>): string | null => rules.find(([held]) => held)?.[1] ?? null;

  // Overrides the SNIFFS, never stdin's fact: with nothing there to answer, the
  // launcher hung on a prompt until killed.
  const interactive =
    !json &&
    !argv.includes("--non-interactive") &&
    stdinIsTTY &&
    (forceInteractive || !(ci || !isTTY || agentSniff));
  const whyNotInteractive = first(
    [json, "--json"],
    [argv.includes("--non-interactive"), "--non-interactive"],
    [!stdinIsTTY, "stdin is not a terminal"],
    [ci, "CI is set"],
    [!isTTY, "stdout is not a terminal"],
    [agentSniff, "an agent's environment (CLAUDECODE, AGENT or ANTHROPIC_*)"],
  );
  const whyInteractive = interactive
    ? forceInteractive && (ci || !isTTY || agentSniff)
      ? "--interactive, over what the environment suggested"
      : "stdin and stdout are terminals, nothing said otherwise"
    : (whyNotInteractive ?? "");

  // A pipe gets no colour (`foxden list > file` carried SGR codes into it);
  // FORCE_COLOR is how the far end says it can show them.
  const forceColor =
    (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== "0") || argv.includes("--color");
  let color: ColorTier;
  let whyColor: string;
  if (json) {
    color = "none";
    whyColor = "--json";
  } else if (noColor) {
    color = "none";
    whyColor = argv.includes("--no-color") ? "--no-color" : "NO_COLOR is set";
  } else if (!isTTY && !forceColor) {
    color = "none";
    whyColor = "stdout is not a terminal (FORCE_COLOR=1 or --color asks for it anyway)";
  } else if (isDumb || ascii) {
    color = "none";
    whyColor = isDumb ? "TERM=dumb" : argv.includes("--ascii") ? "--ascii" : "FOXDEN_ASCII is set";
  } else if (colorTerm === "truecolor" || colorTerm === "24bit") {
    color = "truecolor";
    whyColor = `COLORTERM=${colorTerm}`;
  } else if (term.includes("256color")) {
    color = "256";
    whyColor = `TERM=${term}`;
  } else {
    color = "16";
    whyColor = term === "" ? "TERM is unset, and COLORTERM claims nothing more" : `TERM=${term} claims nothing more`;
  }

  // The Linux console needs UTF-8 *stated*: unset there means the 8-bit font.
  const utf8 = localeUtf8(env);
  const unicode = !(isDumb || ascii || utf8 === false || (term === "linux" && utf8 !== true));
  const locale = [env.LC_ALL, env.LC_CTYPE, env.LANG].find((v) => v !== undefined && v !== "");
  const whyUnicode =
    first(
      [isDumb, "TERM=dumb"],
      [ascii, argv.includes("--ascii") ? "--ascii" : "FOXDEN_ASCII is set"],
      [utf8 === false, `the locale is not UTF-8 (${locale})`],
      [term === "linux" && utf8 !== true, "TERM=linux with no UTF-8 locale stated"],
    ) ?? (utf8 === true ? `the locale says UTF-8 (${locale})` : "no locale is set, and this is not the Linux console");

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
  const whyFox =
    first(
      [!unicode, "no unicode (see above)"],
      [json, "--json"],
      [quiet, "--quiet"],
      [!isTTY, "stdout is not a terminal"],
      [ci, "CI is set"],
      [noColor, argv.includes("--no-color") ? "--no-color" : "NO_COLOR is set"],
      [agentSniff, "an agent's environment (CLAUDECODE, AGENT or ANTHROPIC_*)"],
      [narrow, `${columns} columns is under 40`],
      [isDumb, "TERM=dumb"],
      [noFox, argv.includes("--no-fox") ? "--no-fox" : "FOXDEN_NO_FOX is set"],
    ) ?? "a unicode terminal, wide enough, nothing said against it";

  return {
    caps: {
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
    },
    why: {
      interactive: whyInteractive,
      color: whyColor,
      unicode: whyUnicode,
      fox: whyFox,
      columns: input.columns === undefined ? "unknown, so 80 is assumed" : "what stdout reports",
    },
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

/** `processCapabilities`, with the reasons: what `foxden terminal` prints. */
export function processExplained(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
): ExplainedCapabilities {
  return explainCapabilities(processInput(argv, env));
}

/** One row of the "How it renders" table. */
export interface Switch {
  want: string;
  flag: string;
  env: string | null;
}

/** The switch table as data: `foxden terminal` renders it. This table only names the
 * flags; they are read above or by `motion.ts`/`banner.ts`. */
export function switchTable(): ReadonlyArray<Switch> {
  return [
    { want: "plain ASCII, no colour, no mark", flag: "--ascii", env: "FOXDEN_ASCII=1" },
    { want: "a light terminal's palette", flag: "--theme light", env: null },
    { want: "a dark terminal's palette", flag: "--theme dark", env: "COLORFGBG" },
    { want: "no colour", flag: "--no-color", env: "NO_COLOR=1" },
    { want: "colour into a pipe", flag: "--color", env: "FORCE_COLOR=1" },
    { want: "no mark", flag: "--no-fox", env: "FOXDEN_NO_FOX" },
    { want: "no motion", flag: "--no-anim", env: "FOXDEN_NO_ANIM" },
  ];
}
