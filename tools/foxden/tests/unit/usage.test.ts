import { describe, expect, test } from "bun:test";
import { checkFlags } from "../../src/term/usage.ts";
import { foldHelp } from "../../src/term/json.ts";

describe("checkFlags", () => {
  const spec = { boolean: ["--follow"], valued: ["--tail"] };

  test("clean argv passes", () => {
    expect(checkFlags("foxden logs", ["app", "--follow", "--tail", "50"], spec)).toBeNull();
    expect(checkFlags("foxden logs", ["--tail=50", "--json"], spec)).toBeNull();
  });

  test("an unknown flag is refused, with the near spelling", () => {
    const message = checkFlags("foxden logs", ["--folow"], spec);
    expect(message).toContain('unknown option "--folow"');
    expect(message).toContain("--follow");
  });

  // Why this module exists: `init --dryrun` installed for real, unknown flags ignored.
  test("a near-miss on a safety flag is refused rather than ignored", () => {
    expect(checkFlags("foxden init", ["--dryrun"], { boolean: ["--dry-run"] })).toContain("--dry-run");
  });

  test("a valued flag with nothing after it is refused, not silently dropped", () => {
    expect(checkFlags("foxden status", ["--host"])).toContain("--host needs a value");
    expect(checkFlags("foxden status", ["--host", "--json"])).toContain("--host needs a value");
  });

  test("a bare `-` is a value (stdin), not a flag that swallowed the real one", () => {
    expect(checkFlags("foxden init", ["--env-file", "-"], { valued: ["--env-file"] })).toBeNull();
    expect(checkFlags("foxden config", ["import", "-", "--json"])).toBeNull();
  });

  test("a boolean flag given a value is refused", () => {
    expect(checkFlags("foxden status", ["--json=true"])).toContain("takes no value");
  });

  test("global flags are known to every command", () => {
    expect(checkFlags("foxden logs", ["--json", "--quiet", "-y", "--product", "fennec"], spec)).toBeNull();
  });

  test("`--` ends flag parsing", () => {
    expect(checkFlags("foxden logs", ["--", "--whatever"], spec)).toBeNull();
  });

  test("positionals and a bare dash are not flags", () => {
    expect(checkFlags("foxden logs", ["app", "-"], spec)).toBeNull();
  });
});

describe("the global flags every command tolerates", () => {
  // `--offline` is the documented escape hatch for a restricted-egress box
  // (`src/network.ts`); every command but support-bundle refused it.
  test("--offline is accepted anywhere, not just by support-bundle", () => {
    expect(checkFlags("foxden list", ["--offline"])).toBeNull();
    expect(checkFlags("foxden status", ["--offline", "--json"])).toBeNull();
  });

  // NO_COLOR/TERM=dumb were honoured, but the flag spelling everyone types was refused.
  test("the presentation flags are accepted: --no-color/--color, --ascii, --theme <name>", () => {
    expect(checkFlags("foxden list", ["--no-color"])).toBeNull();
    expect(checkFlags("foxden list", ["--color"])).toBeNull();
    expect(checkFlags("foxden list", ["--ascii"])).toBeNull();
    expect(checkFlags("foxden list", ["--theme", "light"])).toBeNull();
    expect(checkFlags("foxden list", ["--theme"])).toContain("--theme needs a value");
  });
});

describe("positionals: one word too many is a usage error", () => {
  const spec = { boolean: ["--follow"], valued: ["--tail"], positionals: 1 };

  test("the declared number passes; the next one is refused, and named", () => {
    expect(checkFlags("foxden logs", ["app", "--follow"], spec)).toBeNull();
    expect(checkFlags("foxden logs", ["app", "--tail", "50"], spec)).toBeNull();
    const message = checkFlags("foxden logs", ["app", "junk"], spec);
    expect(message).toContain('unexpected extra argument "junk"');
    expect(message).toContain("→");
  });

  test("a valued flag's value is not a positional, and `--` does not hide one", () => {
    expect(checkFlags("foxden logs", ["--tail", "50", "app"], spec)).toBeNull();
    expect(checkFlags("foxden logs", ["--product", "arctic", "app"], spec)).toBeNull();
    expect(checkFlags("foxden logs", ["app", "--", "junk"], spec)).toContain("unexpected extra argument");
  });

  test("a command that declares nothing keeps its own verb grammar", () => {
    expect(checkFlags("foxden config", ["set", "KEY", "value"])).toBeNull();
  });
});

describe("help folded to the terminal", () => {
  // Soft-launch test: fifteen commands' --help ran past an 80-column terminal.
  test("a long row goes on under its description column, and nothing passes the width", () => {
    const row = "  foxden update --dry-run       say what would change and stop; nothing is pulled, nothing restarts at all";
    const folded = foldHelp(row, 80).split("\n");
    expect(folded.length).toBeGreaterThan(1);
    for (const line of folded) expect(line.length).toBeLessThanOrEqual(80);
    expect(folded[1]!.search(/\S/)).toBe(row.indexOf("say"));
  });

  test("a row that fits is left alone", () => {
    expect(foldHelp("  foxden doctor   check this box", 80)).toBe("  foxden doctor   check this box");
  });
});
