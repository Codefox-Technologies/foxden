/** The degradation ladder (plan §2 rule 5, §7): under `--no-anim`, `NO_COLOR`,
 * `TERM=dumb` or a pipe a primitive may colour a glyph but never move, hide or erase.
 * `--no-anim` is invisible to caps by design (`term/motion.ts`), so the spinner takes
 * the caller's `motion()` as a dep and the blinker (no caps) only starts behind it. */
import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { resolveCapabilities, type Capabilities } from "../../src/term/capabilities.ts";
import { startBlinking } from "../../src/term/blinker.ts";
import { statusLine } from "../../src/term/live.ts";
import { meter } from "../../src/term/meter.ts";
import { motion } from "../../src/term/motion.ts";

interface Scenario {
  name: string;
  argv: string[];
  env: Record<string, string | undefined>;
  isTTY: boolean;
}

const SCENARIOS: Scenario[] = [
  { name: "--no-anim", argv: ["--no-anim"], env: {}, isTTY: true },
  { name: "NO_COLOR=1", argv: [], env: { NO_COLOR: "1" }, isTTY: true },
  { name: "TERM=dumb", argv: [], env: { TERM: "dumb" }, isTTY: true },
  { name: "a non-TTY stdout", argv: [], env: {}, isTTY: false },
];

const caps = (s: Scenario): Capabilities => resolveCapabilities({ argv: s.argv, env: s.env, isTTY: s.isTTY });

/** Every CSI sequence that is not SGR: cursor moves, erase, hide/show, DECSC/DECRC. */
const NON_SGR_CSI = /\x1b\[(?![0-9;]*m)/;
const CURSOR_SAVE_RESTORE = /\x1b[78]/;

function expectNoControl(written: string, where: string): void {
  expect(written, `${where}: ${JSON.stringify(written)}`).not.toMatch(NON_SGR_CSI);
  expect(written, `${where}: ${JSON.stringify(written)}`).not.toMatch(CURSOR_SAVE_RESTORE);
}

const OPEN = ["ears", "eyes-open", "nose"].join("\n");
const SHUT = ["ears", "eyes-shut", "nose"].join("\n");

for (const s of SCENARIOS) {
  describe(`under ${s.name}`, () => {
    const c = caps(s);
    const allowed = motion(c, s.argv, s.env);

    test("motion() says no", () => {
      expect(allowed).toBe(false);
    });

    test("statusLine writes no cursor-control bytes across its whole life", () => {
      const out: string[] = [];
      const timer: { tick: (() => void) | null } = { tick: null };
      const line = statusLine(c, "examining this box", {
        write: (chunk) => out.push(chunk),
        now: () => 0,
        setIntervalImpl: (fn) => {
          timer.tick = fn;
          return 0 as unknown as ReturnType<typeof setInterval>;
        },
        clearIntervalImpl: () => {},
        motion: allowed,
      });
      line.update("still examining");
      timer.tick?.();
      line.done("examined");
      const second = statusLine(c, "one more", { write: (chunk) => out.push(chunk), motion: allowed });
      second.fail("no");
      const third = statusLine(c, "and stopped", { write: (chunk) => out.push(chunk), motion: allowed });
      third.stop();
      expectNoControl(out.join(""), "statusLine");
      // The interval is what redraws in place; without motion there is none.
      expect(timer.tick).toBeNull();
      expect(out.join("")).not.toContain("\r");
    });

    test("meter is SGR-only at every fill", () => {
      for (const fraction of [0, 0.03, 0.5, 0.78, 1, 1.04, Number.NaN]) {
        for (const role of ["ok", "warn", "error", "accent", "dim"] as const) {
          expectNoControl(meter(c, fraction, role), `meter ${fraction} ${role}`);
        }
      }
    });

    test("the blinker never starts, so the screen is never repainted", () => {
      const out: string[] = [];
      const timer: { fire: (() => void) | null } = { fire: null };
      const blinker = allowed
        ? startBlinking(
            { open: OPEN, shut: SHUT, row: 5 },
            {
              write: (chunk) => out.push(chunk),
              setTimeoutImpl: (fn) => {
                timer.fire = fn;
                return 0 as unknown as ReturnType<typeof setTimeout>;
              },
              clearTimeoutImpl: () => {},
              random: () => 0,
            },
          )
        : null;
      timer.fire?.();
      timer.fire?.();
      blinker?.stop();
      expect(blinker).toBeNull();
      expect(out).toEqual([]);
    });
  });
}

describe("the control: on a live terminal the same primitives do move", () => {
  // Proves the sweep bites: it would pass trivially on a primitive writing nothing.
  const live = resolveCapabilities({ argv: [], env: {}, isTTY: true });

  test("statusLine hides the cursor and erases in place when motion is allowed", () => {
    const out: string[] = [];
    const line = statusLine(live, "examining", {
      write: (chunk) => out.push(chunk),
      setIntervalImpl: () => 0 as unknown as ReturnType<typeof setInterval>,
      clearIntervalImpl: () => {},
      motion: motion(live, [], {}),
    });
    line.stop();
    expect(out.join("")).toMatch(NON_SGR_CSI);
  });

  test("and the blinker jumps to an absolute row", () => {
    const out: string[] = [];
    const timer: { fire: (() => void) | null } = { fire: null };
    startBlinking(
      { open: OPEN, shut: SHUT, row: 5 },
      {
        write: (chunk) => out.push(chunk),
        setTimeoutImpl: (fn) => {
          timer.fire = fn;
          return 0 as unknown as ReturnType<typeof setTimeout>;
        },
        random: () => 0,
      },
    );
    timer.fire?.();
    expect(out.join("")).toMatch(NON_SGR_CSI);
  });
});
