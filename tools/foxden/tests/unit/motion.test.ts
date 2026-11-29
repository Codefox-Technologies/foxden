/** `term/motion.ts` — the one predicate, the one timing table, and the sweep keeping it
 * the only reader of `--no-anim` / `FOXDEN_NO_ANIM`. `list`, `doctor` and the launcher
 * each spelled the pair out inline and doctor's first spelling forgot it (tui-width's
 * LOW); a second reader is how the next one drifts, so the sweep fails on code shape. */
import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveCapabilities } from "../../src/term/capabilities.ts";
import { liveTier, MOTION, motion } from "../../src/term/motion.ts";
import { bannerLayout } from "../../src/term/banner.ts";
import { SPIN_FRAMES } from "../../src/fox/spin.ts";
import { renderHuman } from "../../src/commands/doctor.ts";
import type { CheckResult } from "../../src/commands/doctor/checks.ts";

const tty = resolveCapabilities({ argv: [], env: {}, isTTY: true });
const pipe = resolveCapabilities({ argv: [], env: {}, isTTY: false });

describe("liveTier(): the one rung predicate for the spinner, the bars and the ladder", () => {
  const rung = (input: Parameters<typeof resolveCapabilities>[0]) => liveTier(resolveCapabilities(input));
  const table: Array<[string, Parameters<typeof resolveCapabilities>[0], ReturnType<typeof liveTier>]> = [
    ["an interactive colour terminal", { argv: [], env: {}, isTTY: true }, "live"],
    ["stdout a terminal, stderr a file", { argv: [], env: {}, isTTY: true, stderrIsTTY: false }, "static"],
    ["a pipe", { argv: [], env: {}, isTTY: false }, "static"],
    ["NO_COLOR", { argv: [], env: { NO_COLOR: "1" }, isTTY: true }, "static"],
    ["--ascii (colour off)", { argv: ["--ascii"], env: {}, isTTY: true }, "static"],
    ["CI", { argv: [], env: { CI: "1" }, isTTY: true }, "static"],
    ["--non-interactive", { argv: ["--non-interactive"], env: {}, isTTY: true }, "static"],
    ["--json", { argv: ["--json"], env: {}, isTTY: true }, "silent"],
    ["--quiet", { argv: ["--quiet"], env: {}, isTTY: true }, "silent"],
    ["--quiet on a pipe", { argv: ["--quiet"], env: {}, isTTY: false }, "silent"],
  ];
  for (const [name, input, expected] of table) {
    test(`${name} → ${expected}`, () => {
      expect(rung(input)).toBe(expected);
    });
  }

  test("`--no-anim` is invisible to it by design: the primitives take motion() as a dep", () => {
    expect(liveTier(tty)).toBe("live");
    expect(motion(tty, ["--no-anim"], {})).toBe(false);
  });
});

describe("motion(): may anything move this run?", () => {
  test("yes on an interactive colour terminal with nothing said against it", () => {
    expect(motion(tty, [], {})).toBe(true);
  });

  test("`--no-anim` and `FOXDEN_NO_ANIM` each say no, whatever the terminal", () => {
    expect(motion(tty, ["--no-anim"], {})).toBe(false);
    expect(motion(tty, [], { FOXDEN_NO_ANIM: "1" })).toBe(false);
    // Set-but-empty still counts as set, the NO_COLOR convention.
    expect(motion(tty, [], { FOXDEN_NO_ANIM: "" })).toBe(false);
  });

  test("no motion where there is nobody to watch it or no colour to draw it in", () => {
    expect(motion(pipe, [], {})).toBe(false);
    expect(motion(resolveCapabilities({ argv: [], env: { NO_COLOR: "1" }, isTTY: true }), [], {})).toBe(false);
    expect(motion(resolveCapabilities({ argv: [], env: { TERM: "dumb" }, isTTY: true }), [], {})).toBe(false);
    expect(motion(resolveCapabilities({ argv: ["--json"], env: {}, isTTY: true }), [], {})).toBe(false);
    expect(motion(resolveCapabilities({ argv: ["--quiet"], env: {}, isTTY: true }), [], {})).toBe(false);
  });
});

describe("the intro fits its own budget", () => {
  // `MOTION.introMaxMs` states the plan's ≤ 1 s intro (ux-plan §4) and, until
  // this test, nothing read it: the intro's real length is the sum of four
  // constants, so a spin frame or a longer hold could add half a second with
  // every gate still green. The banner is the one animation every launch pays
  // for, so the budget is the point.
  test("spin + reveal + blink stay under MOTION.introMaxMs", () => {
    const { lines, foxStart, foxHeight } = bannerLayout(tty, "dark", "1.0.0");
    const revealed = foxStart >= 0 ? lines.length - foxStart - foxHeight : lines.length;
    const spin = (SPIN_FRAMES + 1) * MOTION.bannerSpinMs;
    const reveal = revealed * MOTION.bannerRevealMs;
    const blink = MOTION.bannerBlinkHoldMs + MOTION.bannerBlinkShutMs;
    expect(spin + reveal + blink).toBeLessThanOrEqual(MOTION.introMaxMs);
  });
});

describe("the reveal never outlasts the cap", () => {
  test("doctor's reveal shares the cap across its rows — 60 rows stay under it", async () => {
    const results: CheckResult[] = Array.from({ length: 60 }, (_, i) => ({
      id: `check-${i}`,
      status: "pass" as const,
      observed: `finding ${i}`,
    }));
    const interactive = resolveCapabilities({ argv: [], env: {}, isTTY: true });
    const log = console.log;
    console.log = () => {};
    try {
      let total = 0;
      const slept: number[] = [];
      await renderHuman(results, interactive, {
        motion: true,
        sleep: async (ms) => {
          slept.push(ms);
          total += ms;
        },
      });
      expect(slept.length).toBe(60);
      expect(new Set(slept)).toEqual(new Set([Math.floor(MOTION.revealCapMs / 60)]));
      expect(total).toBeLessThanOrEqual(MOTION.revealCapMs);
    } finally {
      console.log = log;
    }
  });
});

describe("the sweep: motion.ts is the only reader of the switch", () => {
  // Code shapes, not bare words: help text may name the flag; only a read counts.
  const READS_FLAG = /\.includes\(\s*["'`]--no-anim["'`]\s*\)/;
  const READS_ENV = /FOXDEN_NO_ANIM\s*(===|!==|==|!=)/;

  test("the patterns catch the shapes the old readers used", () => {
    expect(READS_FLAG.test('!args.includes("--no-anim")')).toBe(true);
    expect(READS_ENV.test("env.FOXDEN_NO_ANIM === undefined")).toBe(true);
    expect(READS_ENV.test("process.env.FOXDEN_NO_ANIM !== undefined")).toBe(true);
    // And leave the operator-facing copy alone.
    expect(READS_FLAG.test('"--no-anim            Keep the mascot, drop the motion (FOXDEN_NO_ANIM)"')).toBe(false);
    expect(READS_ENV.test("drop the motion (FOXDEN_NO_ANIM)")).toBe(false);
    expect(READS_FLAG.test('a !== "--no-anim"')).toBe(false);
  });

  test("no module under src/ other than term/motion.ts reads --no-anim or FOXDEN_NO_ANIM", () => {
    const root = join(import.meta.dir, "../../src");
    const only = join(root, "term", "motion.ts");
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.name.endsWith(".ts") && path !== only) {
          // Comments stripped first: a header may quote the old shape.
          const source = readFileSync(path, "utf8")
            .replace(/\/\*[\s\S]*?\*\//g, "")
            .replace(/^\s*\/\/.*$/gm, "");
          if (READS_FLAG.test(source) || READS_ENV.test(source)) offenders.push(path.slice(root.length + 1));
        }
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});
