/**
 * `foxden terminal`: how this terminal draws, and why (plan §9 M5, the
 * foxden hub's "how it renders" row).
 * Usage: foxden terminal [--json]
 * The struct `capabilities.ts` resolved for THIS session, plus `motion.ts`'s
 * answer and the banner's theme, each with the flag, variable or tty fact that
 * decided it, then the switch table. Nothing here decides anything: every
 * reason comes from the deciding module (`explainCapabilities`,
 * `motionDecision`) and the table is `switchTable()`, so this page cannot
 * describe a rule the code no longer applies.
 * The one page that says why a terminal drew plain, for a support thread.
 */
import { bannerTheme, themeFlag } from "../term/banner.ts";
import { processExplained, switchTable, type Env, type ExplainedCapabilities } from "../term/capabilities.ts";
import { defaultStreams } from "../term/streams.ts";
import { emitJson } from "../term/json.ts";
import { motionDecision } from "../term/motion.ts";
import { asciify, columns, paint } from "../term/render.ts";
import { emitHelp, flagFailure, wantsHelp, wantsJson } from "../term/usage.ts";

const USAGE = [
  "foxden terminal: usage: foxden terminal [--json]",
  "  foxden terminal         what this terminal gets (colour, unicode, motion) and why",
  "  foxden terminal --json  the same, as one JSON document",
  "",
  "Send this with a support thread when foxden draws plain, or draws wrong.",
].join("\n");

export interface TerminalDeps {
  /** The resolved terminal with its reasons. Defaults to this process's. */
  explained?: ExplainedCapabilities;
  /** The environment the switches are read from. Threaded from `main`;
   * never read from the process here (plan §10b). */
  env: Env;
  /** Where the page is written. Defaults to stdout. */
  write?: (s: string) => void;
}

/** Yes / no, in the operator's words. */
function yesNo(value: boolean): string {
  return value ? "yes" : "no";
}

export async function run(args: string[], deps: TerminalDeps): Promise<number> {
  const env = deps.env;
  const { caps, why } = deps.explained ?? processExplained(args, env);
  if (wantsHelp(args)) return emitHelp(args, "terminal", USAGE, caps);
  const badFlag = flagFailure("foxden terminal", args, caps, { positionals: 0 });
  if (badFlag !== null) return badFlag;

  const motion = motionDecision(caps, args, env);
  const theme = bannerTheme(args, env);
  const themeWhy =
    themeFlag(args) !== null
      ? args.includes("--light") ? "--light" : "--theme"
      : env.COLORFGBG ? `COLORFGBG=${env.COLORFGBG}` : "no --theme and no COLORFGBG, so dark";
  const switches = switchTable();

  if (wantsJson(args)) {
    emitJson({
      capabilities: caps,
      why,
      motion,
      theme: { value: theme, why: themeWhy },
      switches,
    });
    return 0;
  }

  const write = deps.write ?? defaultStreams().out;
  const line = (s: string): void => write(`${asciify(caps, s)}\n`);

  line(paint(caps, `How this terminal draws, and why`, "heading"));
  const colour = caps.color === "none" ? "none" : caps.color === "16" ? "16 colours" : caps.color === "256" ? "256 colours" : "truecolor";
  const rows: string[][] = [
    ["  interactive", yesNo(caps.interactive), why.interactive],
    ["  colour", colour, why.color],
    ["  unicode", yesNo(caps.unicode), why.unicode],
    ["  mark", yesNo(caps.fox), why.fox],
    ["  columns", String(caps.columns), why.columns],
    ["  motion", yesNo(motion.allowed), motion.why],
    ["  theme", theme, themeWhy],
  ];
  // Colour on the value column only, so a page of "no" is not a page of red.
  for (const row of columns(rows.map(([k, v, r]) => [k!, paint(caps, v!, v === "no" || v === "none" ? "dim" : "ok"), r!]), Math.max(40, caps.columns - 2))) {
    line(row);
  }

  line("");
  line(paint(caps, `Switches: what you want, and how to say it`, "heading"));
  for (const row of columns(switches.map((s) => [`  ${s.want}`, s.flag, s.env ?? ""]), Math.max(40, caps.columns - 2))) {
    line(row);
  }
  line("");
  line(paint(caps, "Every row is honoured everywhere; the flag is for one run, the variable for every run.", "dim"));
  return 0;
}
