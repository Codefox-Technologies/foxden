import { describe, expect, test } from "bun:test";
import { confirmApply } from "../../src/commands/init/apply.ts";
import { resolveCapabilities } from "../../src/term/capabilities.ts";
import { withStderr } from "../support/stderr.ts";
import { PIPE_CAPS as pipe, TTY_CAPS as tty } from "../support/caps.ts";

const parsed = { dryRun: false, json: false, force: false, resetFirewall: false, resume: false, noIpLookup: false };
const yes = resolveCapabilities({ argv: ["--yes"], env: {}, isTTY: true });
const forced = resolveCapabilities({ argv: ["--interactive"], env: { CLAUDECODE: "1" }, isTTY: true });

describe("the one confirmation in the wizard — before apply", () => {
  test("on a terminal it asks, naming the box; yes proceeds, no stops without touching anything", async () => {
    const asked: string[] = [];
    const ask = (answer: boolean) => async (message: string) => {
      asked.push(message);
      return answer;
    };
    expect(await confirmApply(tty, parsed, "deploy@203.0.113.7", ask(true))).toBeNull();
    expect(asked).toEqual(["Apply this plan to deploy@203.0.113.7?"]);

    const [stopped, said] = await withStderr(() => confirmApply(tty, parsed, "this box", ask(false)));
    expect(stopped).toBe(0);
    expect(said).toContain("not applied; nothing has been written");
  });

  test("--yes is consent on a terminal: no question asked", async () => {
    let asked = 0;
    expect(
      await confirmApply(yes, parsed, "h", async () => {
        asked++;
        return false;
      }),
    ).toBeNull();
    expect(asked).toBe(0);
  });

  test("non-interactive never asks — flags are already consent — and --json never prompts", async () => {
    let asked = 0;
    const count = async () => {
      asked++;
      return false;
    };
    expect(await confirmApply(pipe, parsed, "h", count)).toBeNull();
    expect(await confirmApply(tty, { ...parsed, json: true }, "h", count)).toBeNull();
    expect(asked).toBe(0);
  });

  test("--interactive inside an agent's terminal brings the question back", async () => {
    let asked = 0;
    expect(
      await confirmApply(forced, parsed, "h", async () => {
        asked++;
        return true;
      }),
    ).toBeNull();
    expect(asked).toBe(1);
  });
});
