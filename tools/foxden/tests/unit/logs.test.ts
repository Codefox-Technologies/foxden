import { describe, expect, test } from "bun:test";
import { run, type LogsDeps } from "../../src/commands/logs.ts";
import { FakeFs, FakeRunner, type ScriptEntry } from "../support/fake-runner.ts";
import { captureStderr } from "../support/capture.ts";
import { captured, COMPOSE_ARGV as BASE_ARGV, installedFs as recallFs, ok, SGR } from "../support/ops-box.ts";

// recall.yaml: installDir /opt/recall, composeFiles [docker-compose.yml], profiles [tls, updater].
const SERVICES = ["app", "bot-service", "bot-service-2", "bot-service-3", "bot-service-4", "caddy", "stt", "updater"];
const PS: ScriptEntry = { match: [...BASE_ARGV, "ps", "--services"], result: ok(SERVICES.join("\n")) };
const logsCall = (tail: string[], stdout = ""): ScriptEntry => ({ match: [...BASE_ARGV, "logs", ...tail], result: ok(stdout) });

/** A box with Arctic installed: logs refuses before docker without the `.env`. */
const installedFs = () => recallFs("TAG=abc123\nCOMPOSE_PROFILES=tls,updater\n", { compose: false });

/** One run, both streams captured, the frame's colour stripped (it is prose: colour and unicode vary with the terminal). */
async function logs(argv: string[], script: ScriptEntry[] = [], deps: Partial<LogsDeps> = {}) {
  const runner = new FakeRunner(script);
  const { value: code, out, err } = await captured(() => run(argv, { runner, fs: installedFs(), ...deps }));
  return { code, out: out.replace(SGR, ""), rawOut: out, err: err.replace(SGR, ""), rawErr: err, runner };
}

describe("foxden logs", () => {
  test("an external proxy's profile selection is retained for ps and logs", async () => {
    const { code, runner } = await logs(["app"], [PS, logsCall(["--tail", "200", "app"])], {
      fs: recallFs("COMPOSE_PROFILES=updater\n"),
    });
    expect(code).toBe(0);
    for (const call of runner.calls) expect(call.env?.COMPOSE_PROFILES).toBe("updater");
  });

  test("plain `logs app`: exact argv for the ps validation call and the logs call", async () => {
    const { code, runner } = await logs(["app"], [PS, logsCall(["--tail", "200", "app"], "log line\n")]);
    expect(code).toBe(0);
    expect(runner.calls[0]?.argv).toEqual([...BASE_ARGV, "ps", "--services"]);
    expect(runner.calls[1]?.argv).toEqual([...BASE_ARGV, "logs", "--tail", "200", "app"]);
    // COMPOSE_PROFILES comes from the installed box.
    expect(runner.calls[0]?.env).toEqual({ COMPOSE_PROFILES: "tls,updater" });
    expect(runner.calls[1]?.env).toEqual({ COMPOSE_PROFILES: "tls,updater" });
  });

  test("--tail and --since land in the logs argv, in order, before the service", async () => {
    const tail = ["--tail", "50", "--since", "10m", "app"];
    const { code, runner } = await logs(["app", "--tail", "50", "--since", "10m"], [PS, logsCall(tail)]);
    expect(code).toBe(0);
    runner.expectCall([...BASE_ARGV, "logs", ...tail]);
  });

  test("unknown service exits 2, lists the valid services, and never issues a logs call", async () => {
    const { code, runner } = await logs(["nonexistent-service"], [PS]);
    expect(code).toBe(2);
    expect(runner.calls.map((c) => c.argv)).toEqual([[...BASE_ARGV, "ps", "--services"]]);
  });

  test("an unknown service still prints nothing above its error", async () => {
    const err = captureStderr();
    try {
      await run(["nonexistent-service"], { runner: new FakeRunner([PS]), fs: installedFs() });
    } finally {
      err.restore();
    }
    expect(err.chunks).toHaveLength(1);
    expect(err.chunks.join("").replace(SGR, "")).toContain('unknown service "nonexistent-service"');
  });

  test("the service name is always its own argv element, never interpolated", async () => {
    const { runner } = await logs(["bot-service"], [PS, { match: (argv) => argv[0] === "docker" && argv.includes("logs"), result: ok() }]);
    const call = runner.calls.find((c) => c.argv.includes("logs"));
    expect(call?.argv.at(-1)).toBe("bot-service");
    expect(call?.argv).not.toContain("bot-service; rm -rf /");
  });

  test("no service off a terminal is every service: no name reaches the logs argv", async () => {
    const { code, err, runner } = await logs([], [PS, logsCall(["--tail", "200"], "app-1  | up\n")]);
    expect(code).toBe(0);
    expect(runner.calls[1]?.argv).toEqual([...BASE_ARGV, "logs", "--tail", "200"]);
    expect(err).toContain("every service");
  });

  test("the header names service, install dir, tail cap and window, on stderr only", async () => {
    const { err, rawOut } = await logs(["app", "--since", "10m"], [PS, logsCall(["--tail", "200", "--since", "10m", "app"], "log line\n")]);
    const header = err.split("\n")[0] ?? "";
    for (const said of ["app", "/opt/recall", "last 200 lines", "since 10m"]) expect(header).toContain(said);
    expect(rawOut).toBe("log line\n");
  });

  test("no --since means no fabricated window segment, and output earns the --follow trailer", async () => {
    const { err } = await logs(["app"], [PS, logsCall(["--tail", "200", "app"], "log line\n")]);
    expect(err).not.toContain("since");
    // `Next:` → `→` (audit 12 §H2): one affordance grammar, the one the top-level help teaches.
    expect(err).toContain("→ foxden logs app --follow");
  });

  test("an empty window says so instead of leaving a blank terminal", async () => {
    const { err } = await logs(["stt", "--since", "5m"], [PS, logsCall(["--tail", "200", "--since", "5m", "stt"])]);
    expect(err).toContain("no log lines in that window.");
    expect(err).toContain("→ foxden status");
  });

  // `--json` used to be here beside `--quiet`; it is now a usage error (audit 03 §9), so `--quiet` is the only frame suppressor.
  test("--quiet suppresses the frame and leaves stdout byte-identical", async () => {
    const script = () => [PS, { match: (argv: string[]) => argv.includes("logs"), result: ok("log line\n") }];
    const plainRun = await logs(["app"], script());
    const quietRun = await logs(["app", "--quiet"], script());
    expect(quietRun.rawOut).toBe(plainRun.rawOut);
    expect(quietRun.rawErr).toBe("");
  });

  test("--install-dir overrides the manifest's installDir in every argv", async () => {
    const customBase = ["docker", "compose", "--project-directory", "/srv/arctic", "-f", "/srv/arctic/docker-compose.yml"];
    const fs = new FakeFs();
    fs.seed("/srv/arctic/.env", "TAG=abc123\n", 0o600);
    const { code } = await logs(
      ["app", "--install-dir", "/srv/arctic"],
      [{ match: [...customBase, "ps", "--services"], result: ok("app\n") }, { match: [...customBase, "logs", "--tail", "200", "app"], result: ok() }],
      { fs },
    );
    expect(code).toBe(0);
  });
});

describe("foxden logs: product resolution", () => {
  test("an unknown --product is refused before any docker call", async () => {
    const { code, runner } = await logs(["app", "--product", "nosuch"], [], { fs: new FakeFs() });
    expect(code).toBe(2);
    expect(runner.calls).toHaveLength(0);
  });

  test("--product's value is never mistaken for the service argument", async () => {
    // No service given: every service, and "recall" must not have been consumed as one (it is no service, so that would be refused).
    const { code, runner } = await logs(["--product", "recall"], [PS, logsCall(["--tail", "200"])]);
    expect(code).toBe(0);
    expect(runner.calls[1]?.argv).toEqual([...BASE_ARGV, "logs", "--tail", "200"]);
  });
});

describe("foxden logs: refusals before docker", () => {
  // `foxden logs app junk` used to answer confidently about `app` and exit 0, the silently-wrong shape, the one most likely to reach a script.
  // Several services are allowed now, so every one is checked: `junk` is refused by name, and docker is never asked for logs.
  test("a second service word is checked like the first, not dropped", async () => {
    const { code, err, runner } = await logs(["app", "junk"], [PS], { platform: "linux" });
    expect(code).toBe(2);
    expect(err).toContain('unknown service "junk"');
    expect(runner.calls).toHaveLength(1);
  });

  // `--json` is a global every command tolerates, and logs is the one command that
  // neither implements nor advertises it with --follow (audit 03 §9): it used to be
  // accepted and ignored, so a script asking for a document got docker's prose and exit 0.
  test("--json with --follow is refused rather than accepted and ignored", async () => {
    const { code, err, rawOut, runner } = await logs(["app", "--json", "--follow"], [PS], { platform: "linux" });
    expect(code).toBe(2);
    expect(err).toContain("--json with --follow is not a thing this command can do");
    // Still one parseable document, because the caller asked for one.
    const doc = JSON.parse(rawOut.trim());
    expect(doc.ok).toBe(false);
    expect(doc.error).toContain("--json");
    expect(runner.calls).toHaveLength(0);
  });

  test("`--tail x` is a usage error (2) in foxden's words, before any docker call: it used to reach docker unchecked", async () => {
    const { code, err, runner } = await logs(["app", "--tail", "x"]);
    expect(code).toBe(2);
    expect(runner.calls).toHaveLength(0);
    expect(err).toContain('foxden logs: --tail takes a line count, not "x".');
    expect(err).toContain("→ foxden logs app --tail 200");
  });

  test.each(["all", "0"])("`--tail %s` is docker's own spelling and goes through", async (tail) => {
    expect((await logs(["app", "--tail", tail], [PS, logsCall(["--tail", tail, "app"])])).code).toBe(0);
  });

  test("not installed: exit 3 with the init hint, and docker is never asked; it used to be docker's 'no such file' on exit 1", async () => {
    const { code, err, runner } = await logs(["app"], [], { fs: new FakeFs() });
    expect(code).toBe(3);
    expect(runner.calls).toHaveLength(0);
    expect(err).toContain("foxden logs: Arctic is not installed on this box; there is no /opt/recall/.env.");
    expect(err).toContain("→ foxden init --products arctic   install it");
  });
});
