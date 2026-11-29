/** `commands/fixit.ts` — the fix-it loop's data side (plan §5). The property under test
 * is a refusal: a `fix` string never becomes a command, and a `fixCommand` runs only
 * through the command map. The last block reads COMMAND_NAMES from main.ts — a TEST
 * may import main.ts; src may not. */
import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { COMMAND_NAMES } from "../../src/main.ts";
import { checkMcpConnected, checkRoot, type CheckResult } from "../../src/commands/doctor/checks.ts";
import type { Facts } from "../../src/commands/doctor/facts.ts";
import { dispatchFix, fixGuards, runnableFixes } from "../../src/commands/fixit.ts";
import { fixArmed } from "../../src/commands/menu.ts";
import { resolveCapabilities } from "../../src/term/capabilities.ts";
import { TTY_CAPS as tty } from "../support/caps.ts";

const MCP_FIX = { argv: ["mcp", "install", "--all"], idempotent: true } as const;

const results: CheckResult[] = [
  { id: "root", status: "pass", observed: "root" },
  { id: "planted", status: "fail", observed: "x", fix: "rm -rf / # $(id)" },
  { id: "mcp-connected", status: "warn", observed: "drift", fix: "foxden mcp install --all", fixCommand: MCP_FIX },
  // A pass row carrying a fixCommand is not runnable: there is nothing to fix.
  { id: "passing-with-fix", status: "pass", observed: "ok", fixCommand: MCP_FIX },
  { id: "no-prose", status: "fail", observed: "y", fixCommand: MCP_FIX },
];

describe("runnableFixes", () => {
  test("only non-pass rows with a fixCommand; prose rides along untouched, never parsed", () => {
    expect(runnableFixes(results)).toEqual([
      { id: "mcp-connected", argv: ["mcp", "install", "--all"], prose: "foxden mcp install --all" },
      { id: "no-prose", argv: ["mcp", "install", "--all"] },
    ]);
  });

  test("the planted prose fix yields nothing to run", () => {
    expect(runnableFixes([results[1]!])).toEqual([]);
    expect(runnableFixes([])).toEqual([]);
  });
});

describe("dispatchFix", () => {
  const names: ReadonlySet<string> = new Set(["doctor", "mcp", "backup"]);
  const recorder = () => {
    const calls: Array<{ name: string; args: string[] }> = [];
    const run = async (name: string, args: string[]) => {
      calls.push({ name, args });
      return 7;
    };
    return { calls, run };
  };

  test("accepts a command-map word and hands run() the exact argv, split at the first word", async () => {
    const { calls, run } = recorder();
    expect(await dispatchFix({ argv: ["mcp", "install", "--all"] }, names, run)).toEqual({ ok: true, code: 7 });
    expect(calls).toEqual([{ name: "mcp", args: ["install", "--all"] }]);
  });

  test("refuses an argv[0] outside the command map — the planted rm never reaches run()", async () => {
    const { calls, run } = recorder();
    const r = await dispatchFix({ argv: ["rm", "-rf", "/"] }, names, run);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.why).toContain("rm");
    expect(calls).toEqual([]);
  });

  test("refuses an empty argv, a NUL, a newline, a carriage return and a non-string", async () => {
    const { calls, run } = recorder();
    const refused = await Promise.all([
      dispatchFix({ argv: [] }, names, run),
      dispatchFix({ argv: ["mcp", "install\0--all"] }, names, run),
      dispatchFix({ argv: ["mcp", "install\n--all"] }, names, run),
      dispatchFix({ argv: ["mcp\r", "install"] }, names, run),
      dispatchFix({ argv: ["mcp", 42 as unknown as string] }, names, run),
    ]);
    for (const r of refused) expect(r.ok).toBe(false);
    expect(calls).toEqual([]);
  });

  test("refuses a tail element that would retarget the box: --host, --identity, with or without =", async () => {
    // A fixCommand runs against the box doctor read; `--host` would retarget it.
    const { calls, run } = recorder();
    for (const tail of [["--host", "evil.example"], ["--host=evil.example"], ["--identity", "/k"], ["--identity=/k"], ["install", "--hostile"]]) {
      const r = await dispatchFix({ argv: ["mcp", ...tail] }, names, run);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.why).toContain("retarget");
    }
    expect(calls).toEqual([]);
    // A value that merely contains the word is not a flag.
    expect((await dispatchFix({ argv: ["mcp", "install", "ghost"] }, names, run)).ok).toBe(true);
  });

  test("the command word itself is checked before anything runs, even when it looks like a command", async () => {
    const { calls, run } = recorder();
    expect((await dispatchFix({ argv: ["doctor\n"] }, names, run)).ok).toBe(false);
    expect((await dispatchFix({ argv: ["Doctor"] }, names, run)).ok).toBe(false);
    expect(calls).toEqual([]);
  });
});

describe("fixGuards", () => {
  const table: Array<[string, Parameters<typeof fixGuards>[0], { yes: boolean; connected: boolean }, string | null]> = [
    ["interactive, connected, no flags → arms", tty, { yes: false, connected: true }, null],
    ["--json never arms", resolveCapabilities({ argv: ["--json"], env: {}, isTTY: true }), { yes: false, connected: true }, "--json"],
    ["--yes never arms — a fix is a value, not a confirmation", tty, { yes: true, connected: true }, "--yes"],
    ["a pipe has nobody to press f", resolveCapabilities({ argv: [], env: {}, isTTY: false }), { yes: false, connected: true }, "terminal"],
    ["not connected to a box", tty, { yes: false, connected: false }, "not connected"],
  ];
  for (const [name, caps, ctx, expected] of table) {
    test(name, () => {
      const why = fixGuards(caps, ctx);
      if (expected === null) expect(why).toBeNull();
      else expect(why).toContain(expected);
    });
  }

  test("--json wins over every other reason, so the loop is silent in a document", () => {
    const json = resolveCapabilities({ argv: ["--json"], env: {}, isTTY: false });
    expect(fixGuards(json, { yes: true, connected: false })).toContain("--json");
  });

  test("the pause's `f` arms exactly where the guards allow — the same table, read as a key", () => {
    const ids = ["mcp-connected"];
    for (const [, caps, ctx, expected] of table) {
      const host = ctx.connected ? "deploy@box" : null;
      expect(fixArmed(caps, { command: "doctor", code: 0, yes: ctx.yes, host, ids })).toBe(expected === null);
    }
    // And never for another command, a doctor that did not run, or an empty cache.
    const ok = { command: "doctor", code: 0, yes: false, host: "deploy@box", ids };
    expect(fixArmed(tty, ok)).toBe(true);
    expect(fixArmed(tty, { ...ok, code: 1 })).toBe(true);
    expect(fixArmed(tty, { ...ok, command: "status" })).toBe(false);
    expect(fixArmed(tty, { ...ok, code: 2 })).toBe(false);
    expect(fixArmed(tty, { ...ok, code: 130 })).toBe(false);
    expect(fixArmed(tty, { ...ok, ids: [] })).toBe(false);
    // The launcher's sense of connected: a box operating itself has no host.
    expect(fixArmed(tty, { ...ok, host: null })).toBe(false);
    expect(fixArmed(tty, { ...ok, host: null, localIsServer: true })).toBe(true);
    expect(fixArmed(tty, { ...ok, host: null, localIsServer: false })).toBe(false);
  });
});

describe("every fixCommand in checks.ts is a foxden command", () => {
  const source = readFileSync(join(import.meta.dir, "../../src/commands/doctor/checks.ts"), "utf8");
  const names = new Set(COMMAND_NAMES);

  test("each literal argv in the source starts with a command-map word", () => {
    const literals = [...source.matchAll(/argv:\s*\[([^\]]*)\]/g)].map((m) => m[1]!.split(",").map((w) => w.trim().replace(/^["']|["']$/g, "")));
    expect(literals.length).toBeGreaterThan(0);
    for (const argv of literals) {
      expect(names.has(argv[0]!)).toBe(true);
      // The literal is the words after `foxden`, never the binary itself.
      expect(argv[0]).not.toBe("foxden");
    }
    // The three ways a fix could be composed from prose are absent.
    expect(source).not.toMatch(/\.fix\.(split|match|replace)/);
  });

  test("mcp-connected carries the same literal on every warn branch, and none on pass", () => {
    const gateway = { name: "codefox", url: "https://admin.example.com/api/suite/mcp" };
    const facts = (mcp: Parameters<typeof checkMcpConnected>[0]["mcp"]) => ({ mcp }) as Parameters<typeof checkMcpConnected>[0];
    const none = checkMcpConnected(facts({ registered: {}, gateway }))!;
    const drift = checkMcpConnected(facts({ registered: { codefox: "https://old.example.com/api/suite/mcp" }, gateway }))!;
    const missing = checkMcpConnected(facts({ registered: { playwright: null }, gateway }))!;
    for (const r of [none, drift, missing]) {
      expect(r.fixCommand).toEqual({ argv: ["mcp", "install"], idempotent: true });
      expect(names.has(r.fixCommand!.argv[0]!)).toBe(true);
    }
    const pass = checkMcpConnected(facts({ registered: { codefox: gateway.url }, gateway }))!;
    expect(pass.status).toBe("pass");
    expect("fixCommand" in pass).toBe(false);
  });

  test("--json's checks[] shape is additive: a row without a fixCommand has exactly the keys it always had", () => {
    const rows = [
      checkRoot({ isRoot: true } as Facts),
      checkRoot({ isRoot: false } as Facts),
      checkMcpConnected({ mcp: { registered: { codefox: "https://a.example.com/api/suite/mcp" }, gateway: { name: "codefox", url: null } } } as unknown as Facts)!,
    ];
    for (const r of rows) {
      expect("fixCommand" in r).toBe(false);
      expect(Object.keys(r).every((k) => ["id", "status", "observed", "fix"].includes(k))).toBe(true);
    }
  });
});
