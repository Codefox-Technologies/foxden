// Plan §7 parity: `nav.ts` held to `main.ts`'s command map — every command in
// exactly one hub leaf, every leaf a command, every declared key handled and
// none clack owns. Plus menu.ts's state shaping, as rows.
import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { ALIASES, FOLDED_VERBS, CLACK_KEYS, FIX_EDGE, FIX_ROW, HUBS, NAV_KEYS, helpCommandsBlock, hubFor, hubRows, keyLegend, keyTable, leafFor, leaves, rootRows, type MenuState, type Verdicts } from "../../src/commands/nav.ts";
import type { DoctorSummary } from "../../src/last-verdict.ts";
import { COMMAND_NAMES } from "../../src/main.ts";
import { visibleWidth } from "../../src/term/render.ts";

/** A Linux box, signed out, nothing connected — unless said otherwise. */
function state(over: Partial<MenuState> = {}): MenuState {
  return { installed: false, signedIn: null, host: null, localIsServer: true, ...over };
}

/** A hub by id — the tests read the doors by name, not by position. */
const hub = (id: string) => HUBS.find((h) => h.id === id)!;

const unicode = { unicode: true };

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** A doctor verdict two days old with `warn` warnings and `fail` failures. */
function doctorSaid(warn: number, fail = 0, ageMs = 2 * DAY): Verdicts["doctor"] {
  const summary: DoctorSummary = { pass: 10, warn, fail, failing: [], warning: [], verdictWord: "" };
  return { summary, ageMs };
}

describe("parity: the tree and the command map are the same set", () => {
  test("every command name is in exactly one leaf, and every leaf is a command", () => {
    const all = leaves().map((l) => l.command);
    // An alias is a command word no leaf owns: it routes to its new spelling, a verb of a leaf (or a flag).
    const current = COMMAND_NAMES.filter((n) => !Object.hasOwn(ALIASES, n));
    expect([...all].sort()).toEqual([...current].sort());
    for (const name of Object.keys(ALIASES)) {
      expect(COMMAND_NAMES).toContain(name);
      expect(leafFor(name)).toBeNull();
    }
    for (const [command, verbsOf] of Object.entries(FOLDED_VERBS)) {
      for (const [verb, target] of Object.entries(verbsOf)) {
        expect(leafFor(command)?.subcommands).toContain(verb);
        expect(ALIASES[target]).toBe(`${command} ${verb}`);
      }
    }
    for (const name of current) {
      expect(all.filter((c) => c === name)).toHaveLength(1);
      expect(leafFor(name)?.command).toBe(name);
      expect(HUBS.filter((h) => h.leaves.some((l) => l.command === name))).toHaveLength(1);
      expect(hubFor(name)?.leaves.some((l) => l.command === name)).toBe(true);
    }
    expect(leafFor("help")).toBeNull(); // documented in --help, never a row
    expect(hubFor("nope")).toBeNull();
  });

  test("four doors, the next step first, no hub over seven rows (the back row included)", () => {
    expect(HUBS.map((h) => h.id)).toEqual(["setup", "check", "manage", "account"]);
    for (const h of HUBS) expect(h.leaves.filter((l) => l.inMenu).length + 1).toBeLessThanOrEqual(7);
    expect(rootRows(state()).length).toBe(5); // four doors and quit
  });

  test("no row says what another row already does: the parts of checkup, and the rarely picked, are typed only", () => {
    const rows = new Set(HUBS.flatMap((h) => h.leaves.filter((l) => l.inMenu).map((l) => l.command)));
    for (const name of ["doctor", "status", "support-bundle", "list", "services", "terminal"]) {
      expect(rows.has(name)).toBe(false);
      // Still a command, still in --help, still one `/` away.
      expect(leafFor(name)).not.toBeNull();
      expect(helpCommandsBlock()).toContain(`  ${name}`);
    }
    expect(rows.has("checkup")).toBe(true);
    // One job, one word: switching and forgetting a box are connect's verbs, restoring is backup's.
    for (const name of Object.keys(ALIASES)) {
      expect(rows.has(name)).toBe(false);
      expect(helpCommandsBlock()).not.toMatch(new RegExp(`^ {2}${name} `, "m"));
    }
    expect(helpCommandsBlock()).toContain(`Older words still run: ${Object.keys(ALIASES).join(", ")}`);
  });

  test("every hub row in every state is a leaf, quit or back — a row does or opens, never both", () => {
    const hubIds = new Set(HUBS.map((h) => h.id));
    for (const signedIn of [null, "ty@codefox.ai"]) {
      for (const host of [null, "deploy@h"]) {
        for (const installed of [true, false, null]) {
          for (const localIsServer of [true, false]) {
            const st = state({ signedIn, host, installed, localIsServer });
            for (const row of rootRows(st)) expect(hubIds.has(row.value) || row.value === "quit").toBe(true);
            // Cached warnings add the fix row and nothing else.
            const warned = rootRows({ ...st, verdicts: { doctor: doctorSaid(2), status: null } });
            expect(warned[0]!.value).toBe(FIX_ROW);
            expect(warned.slice(1)).toEqual(rootRows(st));
            for (const hub of HUBS) {
              const rows = hubRows(hub, st);
              expect(rows.at(-1)!.value).toBe("back");
              for (const row of rows.slice(0, -1)) expect(leafFor(row.value)).not.toBeNull();
              expect(new Set(rows.map((r) => r.value)).size).toBe(rows.length);
            }
          }
        }
      }
    }
  });

  test("every declared key is handled, and none is one clack owns", () => {
    const declared = [...NAV_KEYS.map((k) => k.key), ...leaves().flatMap((l) => l.nextEdges.map((e) => e.key))];
    for (const key of declared) {
      expect(key).toHaveLength(1);
      expect(CLACK_KEYS.has(key)).toBe(false);
      expect(["enter", "esc", "^C", "\r", "\n", "\x1b", "\x03", " "]).not.toContain(key);
      // clack's own vim aliases move the cursor; a key of ours must not.
      expect("hjkl").not.toContain(key);
    }
    // Footer and overlay both render from NAV_KEYS, so neither can drift.
    const legend = keyLegend(unicode, false);
    for (const k of NAV_KEYS) {
      expect(keyTable(unicode).some(([key]) => key === k.key)).toBe(true);
      if (!k.atRoot) expect(legend).toContain(k.key + " ");
    }
    // Every leaf offers "run again"; doctor alone adds the fix-it `f` (plan §5).
    for (const l of leaves()) {
      expect(l.nextEdges.map((e) => e.key)).toEqual(l.command === "doctor" ? ["r", "f"] : ["r"]);
      expect(l.badge?.(state())).toBeNull();
    }
    expect(FIX_EDGE).toEqual({ key: "f", label: "fix the first warning" });
    expect(leafFor("doctor")!.nextEdges).toContain(FIX_EDGE);
    expect(NAV_KEYS.some((k) => k.key === "f")).toBe(false);
    expect(leaves().filter((l) => l.nextEdges.some((e) => e.key === "f")).map((l) => l.command)).toEqual(["doctor"]);
  });

  test("labels are one lowercase word at the hub level; no hint is over 60 visible characters", () => {
    for (const hub of HUBS) {
      expect(hub.id).toMatch(/^[a-z]+$/);
      expect(visibleWidth(hub.hint)).toBeLessThanOrEqual(60);
      for (const l of hub.leaves) {
        expect(visibleWidth(l.hint)).toBeLessThanOrEqual(60);
        expect(l.hint).not.toContain("Arctic"); // product-neutral
      }
    }
  });
});
