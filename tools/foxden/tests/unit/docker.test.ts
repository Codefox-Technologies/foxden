import { describe, expect, test } from "bun:test";
import { composePs, composeProjectOf, dockerVersion, parseComposePs, psNames } from "../../src/adapters/docker.ts";
import type { CommandRunner, RunOptions, RunResult } from "../../src/ports/runner.ts";
import { ok } from "../support/ops-box.ts";

/** A runner that never settles — a wedged Docker daemon (WARNING-3); without a timeout the probe hangs forever. */
class HangingRunner implements CommandRunner {
  run(_argv: string[], _opts?: RunOptions): Promise<RunResult> {
    return new Promise<RunResult>(() => {});
  }
}

describe("docker probes have a bounded timeout (WARNING-3)", () => {
  test("dockerVersion resolves to null within the timeout when the daemon hangs", async () => {
    const started = Date.now();
    const result = await dockerVersion(new HangingRunner(), 50);
    expect(result).toBeNull();
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test("psNames resolves to [] within the timeout when the daemon hangs", async () => {
    const started = Date.now();
    const result = await psNames(new HangingRunner(), 50);
    expect(result).toEqual([]);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe("composeProjectOf identifies the stack by where it was brought up from", () => {
  // doctor read `bot-service` off an unrelated container and reported a STACK_NAME
  // disagreement with no install; `project.config_files` ties one to an install dir.
  const runner = (stdout: string): CommandRunner => ({
    run: async () => ({ code: 0, stdout, stderr: "" }),
  });

  const line = (project: string, configFiles: string) => `${project}\t${configFiles}\n`;

  test("the project of the container brought up from the install dir", async () => {
    const out =
      line("bot-service", "/home/dev/bot/docker-compose.yml") +
      line("codefox-recall", "/opt/recall/docker-compose.yml,/opt/recall/docker-compose.prod.yml");
    expect(await composeProjectOf(runner(out), ["x"], "/opt/recall")).toBe("codefox-recall");
  });

  test("containers from anywhere else are not this stack, whatever they are called", async () => {
    expect(await composeProjectOf(runner(line("bot-service", "/home/dev/bot/docker-compose.yml")), ["x"], "/opt/recall")).toBeNull();
  });

  test("a prefix match is a path segment, not a string prefix", async () => {
    expect(await composeProjectOf(runner(line("other", "/opt/recall-staging/docker-compose.yml")), ["x"], "/opt/recall")).toBeNull();
  });

  test("nothing running: no docker call at all", async () => {
    let called = false;
    const spy: CommandRunner = {
      run: async () => {
        called = true;
        return ok();
      },
    };
    expect(await composeProjectOf(spy, [], "/opt/recall")).toBeNull();
    expect(called).toBe(false);
  });
});

/**
 * 18.15. `composePs` parsed `ps --format json` as NDJSON only, but real compose
 * emits a JSON ARRAY on plenty of versions, so a fully-running box reported one
 * nameless service or none at all in the support bundle. One parser now, `status`'s.
 */
describe("18.15 — compose ps is parsed the same way everywhere", () => {
  const ROWS = [
    { Service: "app", State: "running", Health: "healthy", Status: "Up 2 hours (healthy)" },
    { Service: "caddy", State: "running", Health: "", Status: "Up 2 hours" },
  ];

  const ndjson = ROWS.map((r) => JSON.stringify(r)).join("\n") + "\n";
  const oneLineArray = JSON.stringify(ROWS);
  const prettyArray = JSON.stringify(ROWS, null, 2);

  for (const [shape, stdout] of [
    ["NDJSON, one object per line", ndjson],
    ["a JSON array on one line", oneLineArray],
    ["a pretty-printed JSON array", prettyArray],
  ] as const) {
    test(`parseComposePs reads ${shape}`, () => {
      expect(parseComposePs(stdout)).toEqual(ROWS);
    });

    test(`composePs sees the running services when compose emits ${shape}`, async () => {
      const runner: CommandRunner = { run: async () => ({ code: 0, stdout, stderr: "" }) };
      expect(await composePs(runner, "/opt/recall", ["docker-compose.yml"], [])).toEqual([
        { name: "app", state: "running" },
        { name: "caddy", state: "running" },
      ]);
    });
  }

  test("a single bare object (not an array) is still one service", () => {
    expect(parseComposePs(JSON.stringify(ROWS[0]))).toEqual([ROWS[0]!]);
  });

  test("one malformed NDJSON line does not drop the rest", () => {
    expect(parseComposePs(`{"Service":"app","State":"running"}\nnot json\n`)).toEqual([
      { Service: "app", State: "running" },
    ]);
  });

  test("empty output is no services, not a thrown SyntaxError", () => {
    expect(parseComposePs("   \n")).toEqual([]);
  });

  test("escapes in the box's own cells are stripped at this boundary", () => {
    // These cells print straight into the operator's terminal: a container named
    // after an OSC 52 rewrites their clipboard — why `term/untrusted.ts` exists.
    const [row] = parseComposePs(
      JSON.stringify([{ Service: "\u001b]52;c;cm0gLXJmIC8=\u0007app", State: "\u001b]0;pwned\u0007running" }]),
    );
    expect(row).toEqual({ Service: "app", State: "running" });
  });

  test("a compose that names only the container still yields a named service", () => {
    const runner: CommandRunner = {
      run: async () => ({ code: 0, stdout: JSON.stringify([{ Name: "recall-app-1", State: "running" }]), stderr: "" }),
    };
    return expect(composePs(runner, "/opt/recall", [], [])).resolves.toEqual([
      { name: "recall-app-1", state: "running" },
    ]);
  });

  test("a non-zero exit is no services, and no parse attempt", async () => {
    const runner: CommandRunner = { run: async () => ({ code: 1, stdout: "garbage", stderr: "" }) };
    expect(await composePs(runner, "/opt/recall", [], [])).toEqual([]);
  });
});
