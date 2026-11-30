/**
 * `foxden try` describes the playground that is there today: one shared, made-up company behind "Enter the demo",
 * no sign-up, wiped every night, and the line that connects an agent. It once described the retired per-person
 * playground (Google sign-in, two apps, deleted after 14 days) for ten days after that one was gone.
 */
import { describe, expect, test } from "bun:test";
import { PLAYGROUND_MCP_URL, PLAYGROUND_URL, run } from "../../src/commands/try.ts";
import { captureJson } from "../../src/term/json.ts";
import { readUsage } from "../../src/term/usage.ts";
import { FakeRunner } from "../support/fake-runner.ts";
import { CAPS_INTERACTIVE, CAPS_NON_INTERACTIVE } from "../support/init-caps.ts";

const RETIRED = /Google|14 days|space of your own|two apps|Arctic and Corsac/;

async function printed(args: string[], caps = CAPS_NON_INTERACTIVE, env: Record<string, string> = {}) {
  let out = "";
  const runner = new FakeRunner();
  const code = await run(args, { caps, env, runner, write: (s) => (out += s) });
  return { code, out, runner };
}

describe("foxden try", () => {
  test("prints the playground as it is: Enter the demo, the made-up company, the nightly wipe, the agent's line", async () => {
    const { code, out } = await printed([]);
    expect(code).toBe(0);
    expect(out).toContain(PLAYGROUND_URL);
    expect(out).toContain("Press Enter the demo. No sign-up");
    expect(out).toContain("Larkmoor Supply Co.");
    expect(out).toContain("fresh every night");
    expect(out).toContain("Allow access");
    expect(out).not.toMatch(RETIRED);
    expect(out).not.toMatch(/[\u2013\u2014]/);
  });

  test("the agent's line is the one that connects, and a shell takes the two halves back together", async () => {
    const { out } = await printed([]);
    expect(PLAYGROUND_MCP_URL).toBe("https://admin.playground.codefox.ai/api/suite/mcp");
    const joined = out.replace(/ \\\n\s+/g, " ");
    expect(joined).toContain(`claude mcp add --transport http foxden-playground ${PLAYGROUND_MCP_URL}`);
  });

  test("--json carries the page and the agent's address", async () => {
    const [code, docs] = await captureJson(() => run(["--json"], { caps: { ...CAPS_NON_INTERACTIVE, json: true } }));
    expect(code).toBe(0);
    expect(docs).toEqual([{ v: 1, ok: true, url: PLAYGROUND_URL, mcp: PLAYGROUND_MCP_URL }]);
  });

  test("--help says the same, Arctic's calls included, and nothing of the retired playground", async () => {
    const help = (await readUsage(() => run(["--help"], { caps: CAPS_NON_INTERACTIVE }))) ?? "";
    expect(help).toContain("Enter the demo");
    expect(help).toContain("wiped and seeded again");
    expect(help).toContain("Meet, Zoom and Teams");
    expect(help).toContain(PLAYGROUND_MCP_URL);
    expect(help).not.toMatch(RETIRED);
  });

  test("opens the page on a desktop, and never on a server or with --no-browser", async () => {
    const mac = { ...CAPS_INTERACTIVE, platform: "darwin" as const };
    expect((await printed([], mac)).runner.calls.map((c) => c.argv)).toEqual([["open", "--", PLAYGROUND_URL]]);
    expect((await printed(["--no-browser"], mac)).runner.calls).toEqual([]);
    expect((await printed([], CAPS_INTERACTIVE)).runner.calls).toEqual([]);
  });
});
