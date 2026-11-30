import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { run, type RestartDeps } from "../../src/commands/restart.ts";
import { scriptedAsk } from "../../src/term/ask.ts";
import { FakeFs, FakeRunner, type ScriptEntry } from "../support/fake-runner.ts";
import { captured, COMPOSE_ARGV, fetchSequence, INSTALL_DIR, installedFs, ok } from "../support/ops-box.ts";

const PROFILES = { COMPOSE_PROFILES: "tls,updater" };
const PS_ARGV = [...COMPOSE_ARGV, "ps", "--services"];
const ps = (stdout = "app\ncaddy\n"): ScriptEntry => ({ match: PS_ARGV, result: ok(stdout) });
const recreate = (...services: string[]) => [...COMPOSE_ARGV, "up", "-d", "--force-recreate", ...services];
const up = (...services: string[]): ScriptEntry => ({ match: recreate(...services), result: ok() });
/** "The whole stack" is what compose defines, minus the updater sidecar. */
const CONFIG_SERVICES: ScriptEntry = { match: [...COMPOSE_ARGV, "config", "--services"], result: ok("app\ncaddy\nupdater\n") };
const UP_STACK = recreate("app", "caddy");
/** Then the updater, brought up to `.env` without --force-recreate: compose recreates it only if its settings changed. */
const UP_UPDATER = [...COMPOSE_ARGV, "up", "-d", "--no-deps", "updater"];
const WHOLE = [CONFIG_SERVICES, up("app", "caddy"), { match: UP_UPDATER, result: ok() }];
const anything: ScriptEntry = { match: () => true, result: ok() };
const box = (env = "APP_URL=https://meet.example.com\nCOMPOSE_PROFILES=tls,updater\n") => installedFs(env, { compose: false });

/** One run on an installed box with both streams captured. The clock moves `tick` ms per sleep, so a health
 * gate ends deterministically; under `--json` stdout is only documents, parsed into `docs`. */
async function restart(argv: string[], script: ScriptEntry[] | FakeRunner = [], deps: Partial<RestartDeps> & { tick?: number } = {}) {
  const { tick = 3000, ...rest } = deps;
  const runner = script instanceof FakeRunner ? script : new FakeRunner(script);
  let clock = 0;
  const { value: code, out, err } = await captured(() =>
    run(argv, { env: {}, runner, fs: box(), sleep: async () => void (clock += tick), now: () => clock, ...rest }),
  );
  const docs = argv.includes("--json") ? out.split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { code, out, err, docs, doc: docs[0], runner };
}

describe("foxden restart", () => {
  test("missing saved capacity returns one actionable refusal and runs no Docker command", async () => {
    const fs = installedFs("COMPOSE_PROFILES=updater\nCOMPOSE_FILE=docker-compose.yml:docker-compose.single-bot.yml\n");
    const { code, docs, doc, runner } = await restart(["--yes", "--json"], [], { fs });
    expect(code).toBe(3);
    expect(docs).toHaveLength(1);
    expect(doc.error).toContain("capacity file");
    expect(JSON.stringify(doc.hints)).toContain("matching Foxden release");
    expect(runner.calls).toHaveLength(0);
  });

  test.each(["", "COMPOSE_PROFILES=\n", "COMPOSE_PROFILES=updater\n"])("whole-stack restart preserves external proxy configuration %s", async (record) => {
    const runner = new FakeRunner([
      { match: [...COMPOSE_ARGV, "config", "--services"], result: ok("app\nupdater\n") },
      up("app"),
      { match: UP_UPDATER, result: ok() },
    ]);
    const { code } = await restart(["--yes", "--no-wait"], runner, { fs: box(record) });
    expect(code).toBe(0);
    for (const call of runner.calls) expect(call.env?.COMPOSE_PROFILES).toBe(record.includes("updater") ? "updater" : "");
    expect(runner.calls[1]!.argv).toEqual(recreate("app"));
  });

  test("whole stack: `up -d --force-recreate` (not `restart`, which keeps the old env), then the health gate", async () => {
    // `--yes`: recreating is now confirmed like `restore` (audit 05 §2), and this test runs in a pipe. The subject is unchanged.
    const { code, out, runner } = await restart(["--yes"], WHOLE, { fetchImpl: fetchSequence([false, true]) });
    expect(code).toBe(0);
    // 6s, not 3s: the gate now ends on TWO answers in a row (audit 13 F8): fail(0s) → ok(3s) → ok(6s).
    expect(out).toMatch(/is back, healthy after 6s/);
    expect(out).toContain("serving abc123");
    expect(runner.calls.map((c) => c.argv)).toEqual([[...COMPOSE_ARGV, "config", "--services"], UP_STACK, UP_UPDATER]);
    expect(runner.calls[1]?.env).toEqual(PROFILES);
    expect(runner.calls[2]?.env).toEqual(PROFILES);
  });

  test("one service: validated against `ps --services` before it reaches an argv", async () => {
    const { code, runner } = await restart(["nope; rm -rf /"], [ps()]);
    expect(code).toBe(2);
    expect(runner.calls.length).toBe(1); // never got to `up`
  });

  test("the sizing overlay init recorded in .env (COMPOSE_FILE) rides along, so a baseline box is not recreated as the fleet", async () => {
    const fs = installedFs("APP_URL=https://meet.example.com\nCOMPOSE_FILE=docker-compose.yml:docker-compose.single-bot.yml\n");
    fs.seed(`${INSTALL_DIR}/docker-compose.single-bot.yml`, "services: {}\n");
    const argv = [...COMPOSE_ARGV, "-f", `${INSTALL_DIR}/docker-compose.single-bot.yml`];
    const { code, runner } = await restart(
      ["caddy", "--no-wait", "--yes"],
      [{ match: [...argv, "ps", "--services"], result: ok("app\ncaddy\n") }, { match: [...argv, "up", "-d", "--force-recreate", "caddy"], result: ok() }],
      { fs },
    );
    expect(code).toBe(0);
    runner.expectCall([...argv, "up", "-d", "--force-recreate", "caddy"]);
  });

  test("an overlay file that is merely present, with no COMPOSE_FILE record, is left alone", async () => {
    const fs = installedFs("APP_URL=https://meet.example.com\n");
    fs.seed(`${INSTALL_DIR}/docker-compose.single-bot.yml`, "services: {}\n");
    const { code, runner } = await restart(["caddy", "--no-wait", "--yes"], [ps(), up("caddy")], { fs });
    expect(code).toBe(0);
    runner.expectCall(recreate("caddy"));
  });

  test("one service, --no-wait: recreates just that service and skips the gate", async () => {
    let fetches = 0;
    const fetchImpl = (async () => {
      fetches++;
      return { ok: true, json: async () => ({}) } as unknown as Response;
    }) as unknown as typeof fetch;
    const { code, runner } = await restart(["caddy", "--no-wait", "--yes"], [ps(), up("caddy")], { fetchImpl });
    expect(code).toBe(0);
    expect(fetches).toBe(0);
    runner.expectCall(recreate("caddy"));
  });

  test.each([
    ["positionals", ["app", "caddy"]],
    ["--service a,b", ["--service", "app,caddy"]],
    ["--service= twice", ["--service=app", "--service=caddy"]],
  ])("several services as %s: one compose call, in the order named", async (_spelling, args) => {
    const { code, runner } = await restart([...args, "--no-wait", "--yes"], [ps("app\ncaddy\nworker\n"), up("app", "caddy")]);
    expect(code).toBe(0);
    runner.expectCall(recreate("app", "caddy"));
  });

  // `--service <name>` did not exist; only `foxden restart <service>` did, and the help line
  // `foxden restart [service]` read like a flag someone had forgotten to document. Every spelling
  // now means the same thing and validates the same way; a name given twice is one service, so
  // docker is never handed the same container twice.
  test.each([
    ["caddy caddy"],
    ["--service caddy"],
    ["--service=caddy"],
    ["caddy --service caddy"],
  ])("`restart %s` recreates exactly caddy", async (spelled) => {
    const { code, runner } = await restart([...spelled.split(" "), "--no-wait", "--yes"], [ps(), up("caddy")]);
    expect(code).toBe(0);
    runner.expectCall(recreate("caddy"));
  });

  test("every unknown name is named in one refusal, not one refusal per round-trip", async () => {
    const { code, doc, runner } = await restart(["nope", "nada", "--json", "--yes"], [ps()]);
    expect(code).toBe(2);
    expect(doc.unknown).toEqual(["nope", "nada"]);
    expect(doc.error).toContain('"nope", "nada"');
    // Nothing was recreated on the way to learning that.
    expect(runner.calls.length).toBe(1);
  });

  test("a --service nobody defines is validated against `ps --services`, exactly as the positional is", async () => {
    const { code, doc, runner } = await restart(["--service", "nope", "--json", "--yes"], [ps()], { interactive: false });
    expect(code).toBe(2);
    expect(doc).toMatchObject({ ok: false, reason: "unknown service", service: "nope" });
    expect(runner.calls.length).toBe(1); // never got to `up`
  });

  test("both spellings, different values: refused, since guessing would recreate the wrong container", async () => {
    const { code, doc, runner } = await restart(["app", "--service", "caddy", "--json", "--yes"], [], { interactive: false });
    expect(code).toBe(2);
    expect(doc).toMatchObject({ ok: false, reason: "conflicting service", positional: "app", flag: "caddy" });
    // Refused before anything was asked of docker.
    expect(runner.calls.length).toBe(0);
  });

  test("the gate gives up after the timeout and exits 1, pointing at logs", async () => {
    const { code } = await restart(["--json", "--yes"], WHOLE, { fetchImpl: fetchSequence([false]), tick: 30_000 });
    expect(code).toBe(1);
  });

  test("not installed → exit 3, nothing run", async () => {
    const { code, runner } = await restart([], [], { fs: new FakeFs() });
    expect(code).toBe(3);
    expect(runner.calls.length).toBe(0);
  });
});

describe("foxden restart: which product", () => {
  const products = (...dirs: string[]) => {
    const fs = new FakeFs();
    for (const dir of dirs) fs.seed(`/opt/${dir}/.env`, `STACK_NAME=${dir}\n`);
    return fs;
  };
  const services: ScriptEntry = { match: (a) => a.includes("--services"), result: ok("app\nworker\n") };

  test("with no --product, the product installed on the box is restarted, not the compat default", async () => {
    // Only Fennec is installed. `productOrRefuse`'s manifest is Arctic (the Phase-1 default), which used to make restart look in /opt/recall and report Arctic missing on a box that never heard of it.
    const { code, runner } = await restart(["app", "--no-wait", "--yes"], [services, anything], {
      fs: products("codefox-crm"),
      fetchImpl: fetchSequence([true]),
      interactive: false,
    });
    expect(code).toBe(0);
    const dirs = runner.calls.map((c) => c.argv).filter((a) => a[1] === "compose").map((a) => a[3]);
    expect(dirs.length).toBeGreaterThan(0);
    for (const dir of dirs) expect(dir).toBe("/opt/codefox-crm");
  });

  test("on a box with several products, a terminal is asked which one", async () => {
    // "pampas", then the recreate confirm the command now asks on a terminal.
    const ask = scriptedAsk(["pampas", true]);
    const { runner } = await restart(["app", "--no-wait"], [services, anything], {
      fs: products("codefox-crm", "pampas"),
      fetchImpl: fetchSequence([true]),
      interactive: true,
      ask,
    });
    expect(ask.asked[0]?.message).toBe("Which product?");
    expect(runner.calls.some((c) => c.argv.includes("/opt/pampas"))).toBe(true);
  });
});

describe("foxden restart: recreating is confirmed, and names the box (audit 05 §2)", () => {
  test("a pipe without --yes is refused, not silently recreated: exit 2, nothing run", async () => {
    const { code, err, runner } = await restart([], [anything], { interactive: false });
    expect(code).toBe(2);
    // Nothing was recreated, and the refusal says which box and how to proceed.
    expect(runner.calls).toHaveLength(0);
    for (const said of ["this box", "--yes", "--dry-run"]) expect(err).toContain(said);
  });

  test("--json refusal carries the document a machine caller parses", async () => {
    const { code, docs } = await restart(["--json"], [anything], { interactive: false });
    expect(code).toBe(2);
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({ ok: false, needsConfirmation: true, host: "this box" });
  });

  test("--dry-run reads the service list and recreates nothing", async () => {
    const { code, out, runner } = await restart(["--dry-run"], [ps()], { interactive: false });
    expect(code).toBe(0);
    // Read-only: `ps --services` and nothing else, no `up --force-recreate`.
    expect(runner.calls.map((c) => c.argv)).toEqual([PS_ARGV]);
    for (const said of ["this box", "app, caddy", "nothing was recreated"]) expect(out).toContain(said);
  });

  test("a named service on a terminal is confirmed once, and the confirm names the box", async () => {
    const ask = scriptedAsk([true]);
    expect((await restart(["caddy", "--no-wait"], [ps(), up("caddy")], { interactive: true, ask })).code).toBe(0);
    expect(ask.asked).toHaveLength(1);
    expect(ask.asked[0]!.message).toContain("this box");
  });

  test("declining the confirm recreates nothing", async () => {
    const { code, runner } = await restart(["caddy"], [ps()], { interactive: true, ask: scriptedAsk([false]) });
    expect(code).toBe(0);
    expect(runner.calls.map((c) => c.argv)).toEqual([PS_ARGV]);
  });

});

// The round-5 tracker recorded `restart --product <id>` as broken: `parseArgs` has
// no `--product` case, so the id was said to land in `parsed.service`. It does not:
// `productOrRefuse` strips the flag and its value first, and the parser is handed
// `product.rest`. These pin that, so a parser that stopped reading `product.rest`
// fails here rather than turning a product id into a service name.
describe("foxden restart --product does not leak its value into the service name", () => {
  test("`--product recall` recreates the whole stack, not a service called `recall`", async () => {
    const { code, out } = await restart(["--product", "recall", "--dry-run", "--yes"], [ps()], { interactive: false, platform: "linux" });
    expect(code).toBe(0);
    expect(out).toContain("recreate the Arctic stack");
    expect(out).toContain("recreates    app, caddy");
    expect(out).not.toContain("has no service");
  });

  test("and a service named after `--product` is still the service, not the product word", async () => {
    const { code, out } = await restart(["caddy", "--product", "recall", "--dry-run", "--yes"], [ps()], { interactive: false, platform: "linux" });
    expect(code).toBe(0);
    expect(out).toContain("recreates    caddy");
  });
});

describe("foxden restart: a box that accepts TCP and stalls (DoS)", () => {
  test("`ps --services` carries a 30 s timeout, so a stalled docker is a refusal rather than a hang", async () => {
    const { runner } = await restart(["nope"], [ps()]);
    expect(runner.calls[0]!.timeoutMs).toBe(30_000);
  });
});

describe("foxden restart and the updater sidecar", () => {
  const TAG = "a".repeat(40);
  const statusSays = (journal: object): ScriptEntry => ({
    match: (a: readonly string[]) => a[0] === "docker" && a[1] === "exec",
    result: ok(JSON.stringify(journal)),
  });
  const withSecret = () => box("APP_URL=https://meet.example.com\nARCTIC_UPDATER_SECRET=s3cret\n");

  test("an update in flight is not recreated under: exit 1, → foxden status, the stack untouched", async () => {
    const { code, doc, runner } = await restart(["--yes", "--json"], [statusSays({ state: "applying", tag: TAG })], {
      fs: withSecret(),
      interactive: false,
    });
    expect(code).toBe(1);
    expect(doc).toMatchObject({ ok: false, reason: "update in progress", journal: { state: "applying" } });
    expect(String(doc.error)).toContain("foxden status");
    expect(runner.calls.some((c) => c.argv.includes("up"))).toBe(false);
  });

  test("a finished update is no reason to wait", async () => {
    const { code, runner } = await restart(["--yes", "--no-wait"], [statusSays({ state: "succeeded", tag: TAG }), ...WHOLE], {
      fs: withSecret(),
      interactive: false,
    });
    expect(code).toBe(0);
    runner.expectCall(UP_STACK);
  });

  test("named, the updater is recreated like any other service", async () => {
    const { code, runner } = await restart(["updater", "--yes", "--no-wait"], [ps("app\ncaddy\nupdater\n"), up("updater")], { interactive: false });
    expect(code).toBe(0);
    runner.expectCall(recreate("updater"));
  });

  test("--dry-run leaves the updater out of the whole stack", async () => {
    const { code, doc } = await restart(["--dry-run", "--json"], [ps("app\ncaddy\nupdater\n")], { interactive: false });
    expect(code).toBe(0);
    expect(doc.services).toEqual(["app", "caddy"]);
  });

  // Recovery drill: a restore had changed UPDATER_SECRET, and `foxden restart` recreated the app on the
  // new value while the updater kept the old one, so the two stopped understanding each other.
  test("the whole stack: the updater is then brought up to .env, never force-recreated, once it is idle", async () => {
    const { code, runner } = await restart(["--yes", "--no-wait"], [statusSays({ state: "succeeded", tag: TAG }), ...WHOLE], {
      fs: withSecret(),
      interactive: false,
    });
    expect(code).toBe(0);
    const argvs = runner.calls.map((c) => c.argv);
    expect(argvs.filter((a) => a.includes("up"))).toEqual([UP_STACK, UP_UPDATER]);
    // The journal is asked again just before the updater is touched, not only before the stack.
    const at = (argv: string[]) => argvs.findIndex((a) => a.join(" ") === argv.join(" "));
    const statusAt = argvs.map((a, i) => (a[1] === "exec" ? i : -1)).filter((i) => i >= 0);
    expect(statusAt.length).toBe(2);
    expect(statusAt[1]).toBeGreaterThan(at(UP_STACK));
    expect(statusAt[1]).toBeLessThan(at(UP_UPDATER));
  });

  test("an update that started meanwhile: the updater is left as it was, and the run says so and how to apply it", async () => {
    let asked = 0;
    const isStatus = (a: readonly string[]) => a[0] === "docker" && a[1] === "exec";
    const { code, err, runner } = await restart(
      ["--yes", "--no-wait"],
      [
        { match: (a) => isStatus(a) && asked++ >= 1, result: ok(JSON.stringify({ state: "applying", tag: TAG })) },
        statusSays({ state: "succeeded", tag: TAG }),
        CONFIG_SERVICES,
        up("app", "caddy"),
      ],
      { fs: withSecret(), interactive: false },
    );
    expect(code).toBe(0);
    expect(runner.calls.some((c) => c.argv.includes("--no-deps"))).toBe(false);
    expect(err).toContain("updater was left as it was, an update started meanwhile (applying)");
    expect(err).toMatch(/foxden restart updater --product [a-z]+ {3}once/);
  });

  test("docker refuses the updater: the stack's restart still stands, and --json says what was left", async () => {
    const { code, doc } = await restart(
      ["--yes", "--no-wait", "--json"],
      [statusSays({ state: "succeeded", tag: TAG }), CONFIG_SERVICES, up("app", "caddy"), { match: UP_UPDATER, result: { code: 1, stdout: "", stderr: "pull access denied" } }],
      { fs: withSecret(), interactive: false },
    );
    expect(code).toBe(0);
    expect(doc).toMatchObject({ ok: true, healthy: null, updaterLeft: "docker could not bring it up on the current .env (exit 1)" });
  });

  test("a stack whose updater is not switched on is not given one", async () => {
    const { code, runner } = await restart(
      ["--yes", "--no-wait"],
      [{ match: [...COMPOSE_ARGV, "config", "--services"], result: ok("app\ncaddy\n") }, up("app", "caddy")],
      { interactive: false },
    );
    expect(code).toBe(0);
    expect(runner.calls.map((c) => c.argv)).toEqual([[...COMPOSE_ARGV, "config", "--services"], UP_STACK]);
  });
});
