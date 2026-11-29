/** The welcome banner bare `foxden` shows on an interactive terminal: the fox over one line of who-we-are.
 * Pure: returns the string, prints nothing. */
import type { Capabilities } from "./capabilities.ts";
import { foxBlinkBlock, foxBlock, foxSpinBlocks } from "../fox/index.ts";
import type { Theme } from "../fox/emit.ts";
import { claimCursor } from "./cursor.ts";
import { MOTION } from "./motion.ts";
import type { Key } from "./pause.ts";
import { dot, paint } from "./render.ts";
import { defaultStreams } from "./streams.ts";

/** `--theme dark|light` in either spelling, else null. `--light` is the older alias and stays. */
export function themeFlag(argv: readonly string[]): Theme | null {
  if (argv.includes("--light")) return "light";
  for (const [i, arg] of argv.entries()) {
    const value = arg === "--theme" ? argv[i + 1] : arg.startsWith("--theme=") ? arg.slice(8) : undefined;
    if (value === "light" || value === "dark") return value;
  }
  return null;
}

/** The theme: `--theme`, else COLORFGBG's background, else dark. Cheap and non-hanging (no OSC 11 query). */
export function bannerTheme(argv: string[], env: Record<string, string | undefined>): Theme {
  const asked = themeFlag(argv);
  if (asked) return asked;
  const fg = env.COLORFGBG;
  if (fg) {
    const bg = Number(fg.split(";").pop());
    if (bg === 7 || bg === 15) return "light";
  }
  return "dark";
}

/** The one URL the CLI shows: the suite's home. */
export const SITE_URL = "https://codefox.ai";

export interface BannerLayout {
  /** Every printed line, in order. */
  lines: string[];
  /** 0-based index of the mark's first line, -1 when there is none: the ambient blinker finds the eyes with it. */
  foxStart: number;
  /** How many lines the mark occupies (0 when there is none). */
  foxHeight: number;
}

/** Which box the last line's second command is about: `this` machine, a `named` one, or `none`, a laptop with
 * nothing connected, where `doctor` would only refuse. */
export type BannerBox = "this" | "named" | "none";

/** The banner in parts, so a caller repainting the mark knows where it sits. `banner()` is this, joined. */
export function bannerLayout(caps: Capabilities, theme: Theme, version: string, box: BannerBox = "this"): BannerLayout {
  const lines: string[] = [];
  const fox = foxBlock(caps, theme);
  let foxStart = -1;
  let foxHeight = 0;
  if (fox) {
    lines.push("");
    foxStart = lines.length;
    const foxLines = fox.split("\n");
    foxHeight = foxLines.length;
    lines.push(...foxLines);
  }
  lines.push("");
  lines.push(
    "  " + paint(caps, "Welcome to foxden", "accent") + paint(caps, `  v${version}`, "dim"),
  );
  lines.push("  " + paint(caps, "install, configure and operate Foxden", "dim"));
  // The only place the CLI names the site, under the mark it belongs to (§9.8 rule 3: never above the information).
  lines.push("  " + paint(caps, SITE_URL, "url"));
  // The next real step. With no box named `doctor` refuses (commands/laptop.ts), so the greeting recommended a sure failure.
  const [next, why] =
    box === "none" ? ["foxden init", " to get started"] : ["foxden doctor", box === "named" ? " to check the box" : " to check this box"];
  lines.push(
    "  " +
      paint(caps, "foxden --help", "dim") +
      paint(caps, ` for every command ${dot(caps)} `, "dim") +
      paint(caps, next, "dim") +
      paint(caps, why, "dim"),
  );
  return { lines, foxStart, foxHeight };
}

export function banner(caps: Capabilities, theme: Theme, version: string, box: BannerBox = "this"): string {
  return bannerLayout(caps, theme, version, box).lines.join("\n");
}

/** The one-line header every launcher screen after the first wears: the fox and the greeting are said once a run,
 * not redrawn on every door and every return from a command. */
export function compactBanner(caps: Capabilities, version: string): string {
  return "  " + paint(caps, "foxden", "accent") + paint(caps, `  v${version}`, "dim");
}

export interface PlayOptions {
  /** Per-line reveal delay; injected in tests so nothing waits. */
  sleep?: (ms: number) => Promise<void>;
  /** Force the static (no-animation) path even when the fox is on. */
  animate?: boolean;
  /** Where to write: defaults to stdout (`term/streams.ts`). */
  write?: (s: string) => void;
  /** 1-based absolute row of the banner's first line, when the caller asked the terminal (term/cursor-position.ts).
   * The launcher passes it only when it will repaint the mark and nothing will scroll; nothing is ever cleared to make a row true. */
  startRow?: number | null;
  /** Terminal height (0 = unknown). Spin and blink move the cursor up by the mark's height; on a shorter terminal
   * those land wrong, so the banner prints static. */
  rows?: number;
  /** Which box the last line points at (`BannerBox`). */
  box?: BannerBox;
  /** Play the intro's closing blink. False when an ambient blinker takes the
   * mark the moment the intro ends (the launcher's owned screen): the blink is
   * then motion the operator is about to see anyway, and its hold + shut is
   * ~310 ms of nothing between a legible greeting and the menu it delays. */
  blink?: boolean;
  /** A key wait armed for the intro (`armKeyWait("", "any")`, which drains pending stdin so a paste never counts).
   * Its promise settling ends the intro on the next frame (§2 rule 3). `null` is ^C, reported as `interrupted`.
   * Absent = not armed: a pipe pretending to be a terminal would answer at once. */
  skip?: () => { promise: Promise<Key | null>; cancel(): void };
}

/** Where the mark ended up. `foxRow` is a 1-based absolute row, meaningful only when `startRow` was given; -1 otherwise. */
export interface PlayResult {
  foxRow: number;
  foxHeight: number;
  /** The intro was ended by ^C: the caller leaves with 130. */
  interrupted: boolean;
}

/** Print the banner. With the fox on and animation allowed: the mark turns to face you (fox/spin.ts, painted in place),
 * the greeting wipes in a line per tick, then one blink: the whole one-shot intro §9.8 permits. Otherwise one write.
 * Motion is skipped wherever the fox is (pipe/CI/NO_COLOR/--no-fox/narrow), so it never blocks a script. */
export async function playBanner(
  caps: Capabilities,
  theme: Theme,
  version: string,
  opts: PlayOptions = {},
): Promise<PlayResult> {
  const write = opts.write ?? defaultStreams().out;
  const layout = bannerLayout(caps, theme, version, opts.box ?? "this");
  const { lines, foxStart, foxHeight } = layout;
  // Banner start row + the mark's offset in it; -1 when the start is unknown.
  const startRow = opts.startRow ?? null;
  const result: PlayResult = {
    foxRow: startRow !== null && foxStart >= 0 ? startRow + foxStart : -1,
    foxHeight,
    interrupted: false,
  };

  const rows = opts.rows ?? 0;
  const tall = rows === 0 || rows >= lines.length + 2;
  const animate = (opts.animate ?? true) && caps.fox && tall;
  if (!animate) {
    write(lines.join("\n") + "\n");
    return result;
  }
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  // The skip: raced against each frame's sleep rather than polled, so a key lands within one frame.
  const wait = opts.skip?.() ?? null;
  let skipped = false;
  // Cancelling the wait settles it null too: which must not read as ^C on a result already returned.
  let over = false;
  const skipping = wait
    ? wait.promise.then((key) => {
        if (over) return;
        skipped = true;
        if (key === null) result.interrupted = true;
      })
    : null;
  const pace = (ms: number): Promise<void> => (skipped ? Promise.resolve() : skipping ? Promise.race([sleep(ms), skipping]) : sleep(ms));

  const fox = foxBlock(caps, theme);
  const blink = foxBlinkBlock(caps, theme);

  const showCursor = claimCursor(write);
  try {
    // Every frame has the mark's height, so each paints over the last by moving up. The final frame IS the mark.
    const spin = foxSpinBlocks(caps, theme);
    let printedFox = false;
    if (spin.length > 0 && foxStart >= 0) {
      for (const line of lines.slice(0, foxStart)) write(line + "\n");
      let i = 0;
      for (; i < spin.length && !skipped; i++) {
        if (i > 0) write(`\x1b[${foxHeight}A`);
        write(spin[i] + "\n");
        await pace(MOTION.bannerSpinMs);
      }
      // Skipped mid-turn: land on the mark, over whichever frame was up.
      if (i < spin.length) {
        write(`\x1b[${foxHeight}A`);
        write(fox + "\n");
      }
      printedFox = true;
    }
    const remaining = printedFox ? lines.slice(foxStart + foxHeight) : lines;
    for (const line of remaining) {
      write(line + "\n");
      await pace(MOTION.bannerRevealMs);
    }

    // First blink: repaint the mark in place (`tail` lines above the cursor), shut then open; both frames share a
    // grid so line counts match. Not after a skip: the operator asked for the menu.
    if ((opts.blink ?? true) && blink && foxHeight > 0 && !skipped) {
      const tail = lines.length - foxStart - foxHeight;
      const up = (n: number) => write(`\x1b[${n}A`);
      const down = (n: number) => {
        if (n > 0) write(`\x1b[${n}B`);
      };
      await pace(MOTION.bannerBlinkHoldMs);
      up(foxHeight + tail);
      write(blink + "\n");
      down(tail);
      await pace(MOTION.bannerBlinkShutMs);
      up(foxHeight + tail);
      write(fox + "\n");
      down(tail);
    }
  } finally {
    over = true;
    wait?.cancel();
    showCursor();
  }
  return result;
}
