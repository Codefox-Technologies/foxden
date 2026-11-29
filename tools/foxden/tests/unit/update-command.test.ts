import "../support/pin-terminal.ts";
import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";
import { run, type UpdateDeps } from "../../src/commands/update.ts";
import { stackFile } from "../../src/stack/files.ts";
import { classifyLoginFailure } from "../../src/commands/update-login.ts";
import { resolveCapabilities } from "../../src/term/capabilities.ts";
import { APPLY_SCRIPT, STATUS_SCRIPT } from "../../src/updater/client.ts";
import { FakeFs, FakeRunner, type ScriptEntry } from "../support/fake-runner.ts";
import { scriptedAsk } from "../../src/term/ask.ts";
import { loadManifest, MANIFEST_IDS } from "../../src/manifest/load.ts";
import { captured, COMPOSE_ARGV, CURSOR_BYTES, INSTALL_DIR, ok, SGR } from "../support/ops-box.ts";

// recall.yaml: stack.name codefox-recall, updater.container "updater", updater.secretEnv ARCTIC_UPDATER_SECRET, installDir /opt/recall.
const ENV_PATH = `${INSTALL_DIR}/.env`;
const CONTAINER = "codefox-recall-updater-1";
const TAG = "a".repeat(40);
const B = "b".repeat(40);
const OLD = "c".repeat(40);

const PS_ARGV = ["docker", "ps", "--filter", `name=${CONTAINER}`, "--format", "{{.Names}} {{.Image}}"];
const APPLY_ARGV = ["docker", "exec", "-i", "-e", "FOXDEN_SIG", "-e", "FOXDEN_TS", CONTAINER, "sh", "-c", APPLY_SCRIPT];
const STATUS_ARGV = ["docker", "exec", "-i", "-e", "FOXDEN_STATUS_SECRET", CONTAINER, "sh", "-c", STATUS_SCRIPT];
const UP_ARGV = [...COMPOSE_ARGV, "up", "-d"];
// recall.yaml images.default is ghcr.io/codefox-technologies/foxden-suite; baseEnv() carries the pull pair.
const LOGIN_ARGV = ["docker", "login", "ghcr.io", "-u", "codefox-bot", "--password-stdin"];
/** The app's health endpoint does not answer, so `current` falls back to `.env`'s TAG. */
const NO_HEALTH = (async () => new Response("", { status: 503 })) as unknown as typeof fetch;
/** The app answers with `version`: what the box actually serves. */
const serving = (version: string) =>
  (async () => new Response(JSON.stringify({ ok: true, version }), { status: 200 })) as unknown as typeof fetch;

const PS_DOWN: ScriptEntry = { match: PS_ARGV, result: ok() };
const PS_UP: ScriptEntry = { match: PS_ARGV, result: ok(`${CONTAINER}\n`) };
const psOn = (build: string): ScriptEntry => ({
  match: PS_ARGV,
  result: ok(`${CONTAINER} ghcr.io/codefox-technologies/foxden-suite/codefox-recall-updater:${build}\n`),
});
const APPLY_OK: ScriptEntry = { match: APPLY_ARGV, result: ok('{"ok":true}') };
// The sidecar rejects a concurrent apply (409); the client sees a non-zero exit and consults the status journal to explain why.
const APPLY_409: ScriptEntry = {
  match: APPLY_ARGV,
  result: { code: 8, stdout: "", stderr: "wget: server returned error: HTTP/1.1 409 Conflict" },
};
const LOGIN_OK: ScriptEntry = { match: LOGIN_ARGV, result: ok() };
const UP_UPDATER: ScriptEntry = { match: [...UP_ARGV, "updater"], result: ok() };
const status = (journal: Record<string, unknown>): ScriptEntry => ({ match: STATUS_ARGV, result: ok(JSON.stringify(journal)) });
const SUCCEEDED = status({ state: "succeeded", tag: TAG });
/** The sidecar comes up, answers idle, takes the apply and succeeds. */
const STARTED_THEN_APPLIED = [UP_UPDATER, status({ state: "idle" }), APPLY_OK, SUCCEEDED];
const ROLLED_BACK = {
  state: "rolled-back",
  tag: TAG,
  prevTag: B,
  error: "The new version did not become healthy in 200 seconds; the previous version has been restored.",
  snapshotPath: "/var/lib/arctic-updater/pre-update-bbbb-20260901T000000Z.db",
};

function baseEnv(overrides: Record<string, string> = {}): string {
  const kv: Record<string, string> = {
    COMPOSE_PROFILES: "tls,updater",
    ARCTIC_UPDATER_SECRET: "a-real-secret",
    RECALL_REGISTRY_USERNAME: "codefox-bot",
    RECALL_REGISTRY_TOKEN: "pull-token",
    ...overrides,
  };
  return Object.entries(kv)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
}

// bun's test process is not a TTY, so run() never reaches the live branch on its own: the terminal is injected through `deps.caps`, the ladder's writer through `deps.write`.
const LIVE_ARGS = ["--tag", TAG, "--yes"];
const liveCaps = (argv: string[]) =>
  resolveCapabilities({ argv, env: { TERM: "xterm-256color", LANG: "C.UTF-8" }, isTTY: true });

const applied = (runner: FakeRunner) => runner.calls.some((c) => c.argv.includes("FOXDEN_SIG"));
const startedUp = (runner: FakeRunner) => runner.calls.some((c) => c.argv.includes("up"));

/** One run against a seeded box (`dotenv: null` seeds no .env) with both streams captured. `live` pins a
 * terminal and collects the ladder's frames. Under `--json` stdout is only documents, parsed into `docs`. */
async function update(
  argv: string[],
  script: ScriptEntry[] = [],
  opts: { dotenv?: Record<string, string> | null; live?: boolean; seed?: (fs: FakeFs) => void } & Partial<UpdateDeps> = {},
) {
  const { dotenv = {}, live = false, seed, ...deps } = opts;
  const runner = new FakeRunner(script);
  const fs = new FakeFs();
  if (dotenv !== null) fs.seed(ENV_PATH, baseEnv(dotenv));
  seed?.(fs);
  const frames: string[] = [];
  const liveDeps = live ? { caps: liveCaps(argv), write: (s: string) => void frames.push(s) } : {};
  const { value: code, out, err } = await captured(() =>
    run(argv, { env: {}, runner, fs, pollIntervalMs: 0, fetchImpl: NO_HEALTH, ...liveDeps, ...deps }),
  );
  const docs = argv.includes("--json") ? out.split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { code, out, err, docs, doc: docs[0], frames, text: frames.join("").replace(SGR, ""), runner, fs };
}

describe("foxden update reads the run's environment through deps (plan §10b)", () => {
  test("FOXDEN_PRODUCT in deps.env names the product: this process's environment is not consulted", async () => {
    const r = await update(["--json"], [], { dotenv: null, env: { FOXDEN_PRODUCT: "nosuch" }, platform: "linux" });
    expect(r.code).toBe(2);
    expect(String(r.doc.error)).toContain("nosuch");
  });
});

describe("foxden update: the ladder on a live terminal", () => {
  const WALK = [
    PS_UP,
    APPLY_OK,
    status({ state: "pulling", tag: TAG }),
    status({ state: "snapshotting", tag: TAG, prevTag: B }),
    status({ state: "verifying", tag: TAG, polls: 1 }),
    status({ state: "verifying", tag: TAG, polls: 2 }),
    SUCCEEDED,
  ];

  test("pull → snapshot → apply → health as rungs; the snapshot rung names the tag it keeps, the health rung counts attempts", async () => {
    const { code, frames, text } = await update(LIVE_ARGS, WALK, { live: true });
    expect(code).toBe(0);
    expect(text).toContain(`pull ${"a".repeat(10)}`);
    expect(text).toContain(`snapshot, keeping ${"b".repeat(10)}`);
    // `applying` was skipped between two polls: the rung still settles.
    expect(text).toContain("✓ apply");
    // The attempt count rides in the rung's label, not a progress row under it.
    expect(text).toContain("waiting for health (attempt 2");
    expect(text).toContain(`${"a".repeat(10)} is running`);
    expect(text).toMatch(CURSOR_BYTES);
    expect(frames.at(-1)).toBe("\x1b[?25h");
  });

  test("a rollback ends the ladder on its ✗ rung and a spinner takes over the restore", async () => {
    const { code, frames, text, err } = await update(
      LIVE_ARGS,
      [
        PS_UP,
        APPLY_OK,
        status({ state: "verifying", tag: TAG, polls: 3 }),
        status({ state: "rolling-back", tag: TAG, prevTag: B }),
        status({ state: "rolled-back", tag: TAG, prevTag: B, error: "did not become healthy" }),
      ],
      { live: true },
    );
    expect(code).toBe(1);
    expect(text).toContain(`✗ ${"a".repeat(10)} failed the health gate, rolling back`);
    expect(text).toContain(`restoring ${"b".repeat(10)}, the previous version`);
    expect(err).toContain("rolled back (did not become healthy)");
    expect(frames.at(-1)).toBe("\x1b[?25h");
  });

  test("--no-anim: the same rungs as lines, and not one cursor byte", async () => {
    const { code, frames, text } = await update([...LIVE_ARGS, "--no-anim"], WALK, { live: true });
    expect(code).toBe(0);
    expect(frames.join("")).not.toMatch(CURSOR_BYTES);
    expect(text).toContain(`snapshot, keeping ${"b".repeat(10)} …`);
    expect(text).toContain(`✓ ${"a".repeat(10)} is running`);
  });
});

describe("foxden update: refusals", () => {
  test("missing .env exits 3 (box not ready), names the fix, and issues no docker calls", async () => {
    const { code, runner } = await update([], [], { dotenv: null });
    expect(code).toBe(3);
    expect(runner.calls).toHaveLength(0);
  });

  // The three "the sidecar is off" refusals are now the consent gate's job: a
  // pipe with no --yes still applies nothing and writes nothing, but the reason
  // is "nothing here can confirm it", not three paragraphs of shell to retype.
  test.each([
    ["COMPOSE_PROFILES without updater", { COMPOSE_PROFILES: "tls" }, PS_DOWN],
    ["a stopped updater container", {}, PS_DOWN],
    ["a blank ARCTIC_UPDATER_SECRET", { ARCTIC_UPDATER_SECRET: "" }, PS_UP],
  ] as const)("%s: a pipe without --yes exits 2, writes no .env and applies nothing", async (_gap, dotenv, ps) => {
    const { code, fs, runner } = await update(["--tag", TAG], [ps], { dotenv, interactive: false });
    expect(code).toBe(2);
    expect(fs.atomicWrites).toEqual([]);
    expect(runner.calls.some((c) => c.argv.includes("up") || c.argv.includes("FOXDEN_SIG"))).toBe(false);
  });

  test("--tag latest is refused outright, exits 2, zero apply calls", async () => {
    const { code, runner } = await update(["--tag", "latest"], [PS_UP]);
    expect(code).toBe(2);
    expect(applied(runner)).toBe(false);
  });
});

describe("foxden update: turning the updater on instead of refusing", () => {
  const loginFails: ScriptEntry = {
    match: LOGIN_ARGV,
    result: { code: 1, stdout: "", stderr: "Error response from daemon: unauthorized" },
  };
  const YES = ["--tag", TAG, "--yes"];

  // The whole point: an operator who says yes gets the strong path, not a
  // paragraph telling them to go and enable it themselves.
  test("--yes on a box with no profile, no secret and no container: seeds .env, starts the sidecar, then applies", async () => {
    const { code, fs, runner } = await update(
      YES,
      [PS_DOWN, LOGIN_OK, { match: [...UP_ARGV, "--force-recreate", "updater"], result: ok() }, ...STARTED_THEN_APPLIED.slice(1)],
      { dotenv: { COMPOSE_PROFILES: "tls", ARCTIC_UPDATER_SECRET: "" }, interactive: true },
    );
    expect(code).toBe(0);
    const written = await fs.readFile(ENV_PATH);
    expect(written).toContain("COMPOSE_PROFILES=tls,updater");
    // 32 bytes as hex, generated by the same helper init uses, never printed.
    expect(/^ARCTIC_UPDATER_SECRET=[0-9a-f]{64}$/m.test(written)).toBe(true);
    expect(applied(runner)).toBe(true);
    // The sidecar's image is private: the box is signed in first, with the
    // .env pull pair, the token on stdin and never in argv.
    expect(runner.expectCall(LOGIN_ARGV).stdin).toBe("pull-token");
    expect(runner.calls.findIndex((c) => c.argv[1] === "login")).toBeLessThan(runner.calls.findIndex((c) => c.argv.includes("up")));
  });

  test("no pull pair in .env on Codefox's registry: no login is made, and the update proceeds", async () => {
    // The pair is optional: public images pull anonymously, and the sidecar
    // (packages/updater/update.sh §1b) skips its own login when it is blank.
    const dotenv = { RECALL_REGISTRY_USERNAME: "", RECALL_REGISTRY_TOKEN: "" };
    const { code, runner } = await update(YES, [PS_DOWN, ...STARTED_THEN_APPLIED], { dotenv, interactive: true });
    expect(code).toBe(0);
    expect(runner.calls.some((c) => c.argv[1] === "login")).toBe(false);
  });

  test("no pull pair behind a mirror: the operator's call, no login, and the update proceeds", async () => {
    const { code, runner } = await update(YES, [PS_DOWN, ...STARTED_THEN_APPLIED], {
      dotenv: { RECALL_REGISTRY: "registry.example.net/codefox", RECALL_REGISTRY_USERNAME: "", RECALL_REGISTRY_TOKEN: "" },
      interactive: true,
    });
    expect(code).toBe(0);
    expect(runner.calls.some((c) => c.argv[1] === "login")).toBe(false);
  });

  test("the sidecar is started from the build being applied, not the older pin", async () => {
    const { code, runner } = await update(YES, [PS_DOWN, LOGIN_OK, ...STARTED_THEN_APPLIED], { dotenv: { TAG: B }, interactive: true });
    expect(code).toBe(0);
    expect(runner.calls.find((c) => c.argv.includes("up"))?.env?.TAG).toBe(TAG);
  });

  test("a running sidecar on another build is moved to this one before it is asked to apply it", async () => {
    // Updates never recreate the updater itself, so a fix to the sidecar would
    // otherwise never reach a box that already runs one.
    const { code, runner, fs } = await update(
      YES,
      // Asked first: moving a running sidecar must not land under an update.
      [psOn(OLD), status({ state: "succeeded", tag: OLD }), LOGIN_OK, ...STARTED_THEN_APPLIED],
      { dotenv: { TAG: OLD }, interactive: true },
    );
    expect(code).toBe(0);
    const upAt = runner.calls.findIndex((c) => c.argv.includes("up"));
    const applyAt = runner.calls.findIndex((c) => c.argv.includes("FOXDEN_SIG"));
    expect(runner.calls[upAt]?.env?.TAG).toBe(TAG);
    expect(runner.calls[upAt]?.argv).not.toContain("--force-recreate");
    expect(upAt).toBeLessThan(applyAt);
    // Nothing in .env changed: the secret and profile were already there.
    expect(await fs.readFile(ENV_PATH)).toBe(baseEnv({ TAG: OLD }));
  });

  test("--dry-run names the move among the first steps", async () => {
    const { code, doc } = await update(["--tag", TAG, "--dry-run", "--json"], [psOn("latest")]);
    expect(code).toBe(0);
    expect(doc).toMatchObject({ steps: ["move the updater container to this build"] });
  });

  test("an update already running to another build is not restarted underneath: refused at exit 1", async () => {
    const { code, doc, runner } = await update([...YES, "--json"], [psOn(OLD), status({ state: "applying", tag: B })]);
    expect(code).toBe(1);
    expect(doc).toMatchObject({ ok: false, changed: false, journal: { state: "applying" } });
    expect(String(doc.error)).toContain("is running right now");
    expect(runner.calls.some((c) => c.argv.includes("up") || c.argv.includes("FOXDEN_SIG") || c.argv[1] === "login")).toBe(false);
  });

  test("an update already running to the SAME build is followed, not refused, and nothing is recreated", async () => {
    const { code, doc, runner } = await update(
      ["--tag", TAG, "--json"],
      [psOn(OLD), status({ state: "pulling", tag: TAG, source: "auto" }), status({ state: "verifying", tag: TAG, polls: 1 }), SUCCEEDED],
    );
    // No --yes and no terminal, yet not refused: following changes nothing.
    expect(code).toBe(0);
    expect(doc).toMatchObject({ ok: true, changed: true, target: TAG, journal: { state: "succeeded" } });
    expect(runner.calls.some((c) => c.argv.includes("up") || c.argv.includes("FOXDEN_SIG"))).toBe(false);
    // The sidecar is on the OLD build and following an update does not move
    // it, so the step is reported rather than dropped: "applied" with a stale
    // updater is how a fix to the sidecar never reaches a box.
    expect(doc).toMatchObject({ stepsPending: ["move the updater container to this build"] });
  });

  test("already on the target but the updater is off: it is turned on rather than stopping at 'already running'", async () => {
    const { code, doc, runner } = await update(
      ["--yes", "--tag", TAG, "--json"],
      [PS_DOWN, LOGIN_OK, UP_UPDATER, status({ state: "idle" })],
      { dotenv: { TAG }, fetchImpl: serving(TAG) },
    );
    expect(code).toBe(0);
    expect(doc).toMatchObject({ ok: true, current: TAG, target: TAG, changed: true, steps: ["start the updater container"] });
    expect(applied(runner)).toBe(false);
  });

  test("a mirror in RECALL_REGISTRY is the host signed into, not the manifest default", async () => {
    const mirrorLogin = { match: ["docker", "login", "registry.example.net", "-u", "codefox-bot", "--password-stdin"], result: ok() };
    const { code } = await update(YES, [PS_DOWN, mirrorLogin, ...STARTED_THEN_APPLIED], {
      dotenv: { RECALL_REGISTRY: "registry.example.net/codefox" },
      interactive: true,
    });
    expect(code).toBe(0);
  });

  test("a rejected pull token fails at exit 1 before the sidecar is started, and names the key to set", async () => {
    const { code, doc, runner } = await update([...YES, "--json"], [PS_DOWN, loginFails]);
    expect(code).toBe(1);
    expect(doc).toMatchObject({ ok: false, enabled: false, changed: false });
    expect(doc.error).toContain("the registry rejected this box's pull token");
    expect(doc.error).toContain("Error response from daemon: unauthorized");
    expect(doc.hints).toEqual(["re-issue the token, `foxden config set RECALL_REGISTRY_TOKEN`, then run this again"]);
    expect(doc.error).not.toContain("pull-token");
    expect(startedUp(runner)).toBe(false);
  });

  test.each([
    'Error response from daemon: Get "https://ghcr.io/v2/": context deadline exceeded',
    'Error response from daemon: Get "https://ghcr.io/v2/": net/http: request canceled while waiting for connection (Client.Timeout exceeded while awaiting headers)',
  ])("a registry the box cannot reach is not blamed on the token: %s", async (stderr) => {
    const unreachable: ScriptEntry = { match: LOGIN_ARGV, result: { code: 1, stdout: "", stderr } };
    const { code, doc, runner } = await update([...YES, "--json"], [PS_DOWN, unreachable]);
    expect(code).toBe(1);
    expect(doc).toMatchObject({ ok: false, enabled: false, changed: false });
    expect(doc.error).toContain('this box could not reach the registry at "ghcr.io"');
    expect(doc.error).toContain("the pull token was not the problem");
    expect(doc.error).toContain(stderr);
    expect(doc.error).not.toContain("re-issue");
    expect(doc.error).not.toContain("config set");
    expect(doc.hints).toHaveLength(2);
    expect(doc.hints[0]).toStartWith("curl -sS https://ghcr.io/v2/ ");
    expect(doc.hints[1]).toStartWith("foxden update ");
    expect(startedUp(runner)).toBe(false);
  });

  test("a mirror the box cannot reach is the host the probe names", async () => {
    const unreachable: ScriptEntry = {
      match: ["docker", "login", "registry.example.net", "-u", "codefox-bot", "--password-stdin"],
      result: { code: 1, stdout: "", stderr: 'Error response from daemon: Get "https://registry.example.net/v2/": dial tcp: lookup registry.example.net: no such host' },
    };
    const { code, doc } = await update([...YES, "--json"], [PS_DOWN, unreachable], {
      dotenv: { RECALL_REGISTRY: "registry.example.net/codefox" },
    });
    expect(code).toBe(1);
    expect(doc.hints[0]).toStartWith("curl -sS https://registry.example.net/v2/ ");
  });

  test("a login that fails for any other reason says so without guessing, and shows the daemon's words", async () => {
    const stderr = 'Error response from daemon: Get "https://ghcr.io/v2/": tls: failed to verify certificate: x509: certificate signed by unknown authority';
    const other: ScriptEntry = { match: LOGIN_ARGV, result: { code: 1, stdout: "", stderr } };
    const { code, doc, runner } = await update([...YES, "--json"], [PS_DOWN, other]);
    expect(code).toBe(1);
    expect(doc).toMatchObject({ ok: false, enabled: false, changed: false });
    expect(doc.error).toContain('signing in to the registry at "ghcr.io" failed');
    expect(doc.error).toContain(stderr);
    expect(doc.error).not.toContain("rejected");
    expect(doc.error).not.toContain("could not reach");
    expect(doc.hints).toEqual(["foxden update   again once what docker said above is dealt with"]);
    expect(startedUp(runner)).toBe(false);
  });

  test("on a live terminal the status line names the cause, not the token", async () => {
    const unreachable: ScriptEntry = {
      match: LOGIN_ARGV,
      result: { code: 1, stdout: "", stderr: 'Error response from daemon: Get "https://ghcr.io/v2/": context deadline exceeded' },
    };
    const { code, text, err } = await update(YES, [PS_DOWN, unreachable], { live: true });
    expect(code).toBe(1);
    expect(text + err).toContain("the box could not reach the registry");
    expect(text + err).not.toContain("rejected the pull token");
  });

  // Compose does not hash env_file contents, so a container left in place would
  // keep authenticating on the value the new secret replaced.
  test("a new secret forces a recreate; a merely stopped container does not", async () => {
    const { code, fs, runner } = await update(YES, [PS_DOWN, LOGIN_OK, ...STARTED_THEN_APPLIED], { interactive: true });
    expect(code).toBe(0);
    // Nothing was missing from .env: only the container was down.
    expect(fs.atomicWrites).toEqual([]);
    const up = runner.expectCall((argv) => argv.includes("up"));
    expect(up.argv).not.toContain("--force-recreate");
    // The manifest's profiles, not the file's: compose must see "updater" for
    // this one call even on a box whose .env has just been corrected.
    expect(up.env?.COMPOSE_PROFILES).toContain("updater");
  });

  test("a sidecar that starts but never answers fails at exit 1 and applies nothing", async () => {
    const silent = { match: (argv: string[]) => argv.includes("FOXDEN_STATUS_SECRET"), result: { code: 1, stdout: "", stderr: "" } };
    const { code, runner } = await update(YES, [PS_DOWN, LOGIN_OK, UP_UPDATER, silent], { interactive: true });
    expect(code).toBe(1);
    expect(applied(runner)).toBe(false);
  });

  test("--dry-run names what it would enable and changes nothing", async () => {
    const { code, doc, fs, runner } = await update(["--tag", TAG, "--dry-run", "--json"], [PS_DOWN], {
      dotenv: { COMPOSE_PROFILES: "tls", ARCTIC_UPDATER_SECRET: "" },
    });
    expect(code).toBe(0);
    expect(doc.steps).toEqual([
      'add "updater" to COMPOSE_PROFILES in .env',
      "generate ARCTIC_UPDATER_SECRET (32 random bytes) in .env",
      "start the updater container",
    ]);
    expect(fs.atomicWrites).toEqual([]);
    expect(startedUp(runner)).toBe(false);
  });

  test("on a terminal the enable steps ride in the update's own question: one yes, not two", async () => {
    const ask = scriptedAsk([false]);
    const { code, fs } = await update(["--tag", TAG], [PS_DOWN], { dotenv: { ARCTIC_UPDATER_SECRET: "" }, interactive: true, ask });
    expect(code).toBe(0);
    expect(ask.asked).toHaveLength(1);
    expect(ask.asked[0]!.message).toContain("generate ARCTIC_UPDATER_SECRET");
    expect(fs.atomicWrites).toEqual([]);
  });
});

describe("foxden update: following the journal", () => {
  test("202 then status polls walking the journal to succeeded: exits 0 and renders each state", async () => {
    const states = ["starting", "pulling", "snapshotting", "applying"].map((state) => status({ state, tag: TAG }));
    const { code, err } = await update(["--tag", TAG, "--yes"], [
      PS_UP,
      APPLY_OK,
      ...states,
      status({ state: "verifying", tag: TAG, polls: 1 }),
      status({ state: "verifying", tag: TAG, polls: 2 }),
      SUCCEEDED,
    ]);
    expect(code).toBe(0);
    for (const words of ["starting", "pulling the new images", "snapshotting the database", "restarting the app", "waiting for it to report healthy", "updated to"]) expect(err).toContain(words);
  });

  test("--tag is passed straight through: no GHCR resolution call needed (no fetchImpl stubbed)", async () => {
    expect((await update(["--tag", TAG, "--yes"], [PS_UP, APPLY_OK, SUCCEEDED])).code).toBe(0);
  });

  test("--dry-run says current → target and applies nothing", async () => {
    // No APPLY_ARGV stub in this runner: if --dry-run ever reaches the apply,
    // FakeRunner throws "unstubbed command", stronger than checking what was printed.
    // TAG in .env is what the box pins today: the "current" half of the answer.
    const { code, doc } = await update(["--tag", TAG, "--dry-run", "--json"], [PS_UP, status({ state: "idle", tag: TAG })], { dotenv: { TAG: B } });
    expect(code).toBe(0);
    expect(doc).toMatchObject({ dryRun: true, product: "recall", target: TAG, current: B });
  });

  test("--dry-run does not ask, even on a terminal: there is nothing to confirm", async () => {
    // An empty script: scriptedAsk throws if anything asks, so exit 0 proves the dry run never prompted.
    const { code } = await update(["--tag", TAG, "--dry-run", "--json"], [PS_UP, status({ state: "idle", tag: TAG })], {
      interactive: true,
      ask: scriptedAsk([]),
    });
    expect(code).toBe(0);
  });

  test("a full journal walk under --json prints one JSON doc and nothing else on stdout", async () => {
    const { code, out } = await update(["--tag", TAG, "--json", "--yes"], [
      PS_UP,
      APPLY_OK,
      status({ state: "starting", tag: TAG }),
      status({ state: "pulling", tag: TAG }),
      status({ state: "verifying", tag: TAG, polls: 1 }),
      SUCCEEDED,
    ]);
    expect(code).toBe(0);
    // The family's one shape (update.ts header): who, where, from, to, whether the box moved.
    expect(out).toBe(
      `${JSON.stringify({ v: 1, ok: true, product: "recall", host: null, current: null, target: TAG, changed: true, journal: { state: "succeeded", tag: TAG } })}\n`,
    );
  });

  test("a rollback under --json still prints exactly one JSON doc, no ribbon bytes", async () => {
    const { code, docs } = await update(["--tag", TAG, "--json", "--yes"], [
      PS_UP,
      APPLY_OK,
      status({ state: "verifying", tag: TAG, polls: 40 }),
      status({ state: "rolling-back", tag: TAG, prevTag: B }),
      status(ROLLED_BACK),
    ]);
    expect(code).toBe(1);
    // One line on stdout, and it is the refusal: `error` says why, `hints` what next.
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({ v: 1, ok: false, product: "recall", host: null, target: TAG, changed: true, journal: ROLLED_BACK });
    expect(String(docs[0].error)).toContain("rolled back");
    expect(docs[0].hints).toEqual(["foxden logs updater   says what the updater did"]);
  });

  test("rolled-back path exits 1 and names the snapshot", async () => {
    const { code, err } = await update(["--tag", TAG, "--yes"], [
      PS_UP,
      APPLY_OK,
      status({ state: "verifying", tag: TAG, polls: 40 }),
      status({ state: "rolling-back", tag: TAG }),
      status(ROLLED_BACK),
    ]);
    expect(code).toBe(1);
    expect(err).toContain("rolled back");
    expect(err).toContain(ROLLED_BACK.snapshotPath);
    // Pipe path: the plain state notes, no ribbon and no second-pulse prose.
    expect(err).toContain("putting the previous version back");
    for (const absent of ["▸", "failed the health gate", "restoring"]) expect(err).not.toContain(absent);
  });
});

describe("foxden update: a 409 from the sidecar", () => {
  test.each([
    ["an in-flight journal", status({ state: "pulling", tag: B }), "pulling"],
    // The sidecar's `restoring-db` rollback step is an update in flight too.
    ["a journal in `restoring-db`", status({ state: "restoring-db", tag: B, prevTag: OLD, snapshotPath: "/var/lib/arctic-updater/pre-update.db" }), "already in progress"],
  ])("apply rejected + %s renders 'already in progress' and exits 1", async (_what, journal, also) => {
    const { code, err } = await update(["--tag", TAG, "--yes"], [PS_UP, APPLY_409, journal]);
    expect(code).toBe(1);
    expect(err).toContain("already in progress");
    expect(err).toContain(also);
  });

  test("the refused apply finds the same tag in flight and follows it to its end", async () => {
    const { code, doc } = await update(["--tag", TAG, "--yes", "--json"], [
      PS_UP,
      APPLY_409,
      status({ state: "snapshotting", tag: TAG, source: "auto" }),
      status({ state: "verifying", tag: TAG, polls: 1 }),
      SUCCEEDED,
    ]);
    expect(code).toBe(0);
    expect(doc).toMatchObject({ ok: true, changed: true, journal: { state: "succeeded", tag: TAG } });
  });

  test("a refusal under --json carries the error, the hint and the journal", async () => {
    const { code, doc } = await update(["--tag", TAG, "--yes", "--json"], [PS_UP, APPLY_409, status({ state: "pulling", tag: B })]);
    expect(code).toBe(1);
    expect(doc).toMatchObject({ ok: false, product: "recall", target: TAG, changed: false, journal: { state: "pulling" } });
    expect(doc.error).toContain("already in progress");
    expect(doc.hints).toHaveLength(1);
  });
});

describe("foxden update: :latest is resolved where the box pulls from", () => {
  test("a mirror in RECALL_REGISTRY is the registry asked, not ghcr.io", async () => {
    const seen: string[] = [];
    const DIGEST = "sha256:" + "d".repeat(64);
    const fetchImpl = (async (url: string | URL) => {
      const u = String(url);
      seen.push(u);
      if (u.includes("/token")) return new Response(JSON.stringify({ token: "b" }), { status: 200 });
      if (u.includes("/tags/list")) return new Response(JSON.stringify({ tags: [TAG] }), { status: 200 });
      if (u.includes("/manifests/")) return new Response(null, { status: 200, headers: { "docker-content-digest": DIGEST } });
      return new Response("", { status: 503 });
    }) as typeof fetch;
    const { code, doc } = await update(["--dry-run", "--json"], [PS_UP], { dotenv: { RECALL_REGISTRY: "registry.example.net/codefox" }, fetchImpl });
    expect(code).toBe(0);
    expect(doc).toMatchObject({ dryRun: true, target: TAG });
    const registryCalls = seen.filter((u) => !u.includes("127.0.0.1"));
    expect(registryCalls.length).toBeGreaterThan(0);
    expect(registryCalls.every((u) => u.startsWith("https://registry.example.net/"))).toBe(true);
  });
});

describe("foxden update: which products it drives", () => {
  // Products that still roll with their own deploy workflow, each with why.
  // Shrinking this list is the point; growing it needs a reason next to the id.
  const NO_SIDECAR_YET: Record<string, string> = {};

  test("every product ships the sidecar except the ones named here: none drifts off it silently", () => {
    // The refusal in update.ts stays for a manifest without an `updater:` block;
    // this pins WHICH manifests those are, so a new one cannot join by omission.
    for (const id of MANIFEST_IDS) {
      const manifest = loadManifest(id);
      expect({ id, updater: manifest.updater !== undefined }).toEqual({ id, updater: !(id in NO_SIDECAR_YET) });
      if (!manifest.updater) continue;
      // The sidecar's app id is part of the signature and of a header name:
      // packages/updater/config.sh refuses anything outside this alphabet.
      expect(manifest.updater.appId).toMatch(/^[a-z0-9][a-z0-9-]*$/);
    }
    const appIds = MANIFEST_IDS.flatMap((id) => loadManifest(id).updater?.appId ?? []);
    expect(new Set(appIds).size).toBe(appIds.length);
    // A stale exemption (the product gained a sidecar, or left the build) fails too.
    for (const id of Object.keys(NO_SIDECAR_YET)) expect(MANIFEST_IDS).toContain(id);
  });

  test("an unknown --product is refused with the catalog, not a crash", async () => {
    const { code, runner } = await update(["--product", "nosuch"], [], { dotenv: null });
    expect(code).toBe(2);
    expect(runner.calls).toHaveLength(0);
  });
});

describe("foxden update: asks before touching production", () => {
  test("on a terminal: shows current → target and asks; a no applies nothing", async () => {
    const ask = scriptedAsk([false]);
    const { code, err, runner } = await update(["--tag", TAG], [PS_UP], { dotenv: { TAG: B }, interactive: true, ask });
    expect(code).toBe(0);
    expect(ask.asked[0]!.kind).toBe("confirm");
    expect(ask.asked[0]!.message).toContain(`build ${"b".repeat(10)} → build ${"a".repeat(10)}`);
    expect(applied(runner)).toBe(false);
    expect(err).toContain("not applied");
  });

  test("--yes skips the question", async () => {
    const ask = scriptedAsk([]);
    const { code, runner } = await update(["--tag", TAG, "--yes"], [PS_UP, APPLY_OK, SUCCEEDED], { interactive: true, ask });
    expect(code).toBe(0);
    expect(ask.asked).toEqual([]);
    expect(applied(runner)).toBe(true);
  });

  // The bug: a pipe, CI or an agent got the update applied with no --yes at all, because "not interactive" WAS the confirmation (audit 03 §8).
  test("a pipe without --yes refuses at exit 2 and applies nothing", async () => {
    const ask = scriptedAsk([]);
    const { code, err, runner } = await update(["--tag", TAG], [PS_UP, APPLY_OK, SUCCEEDED], { interactive: false, ask });
    expect(code).toBe(2);
    expect(ask.asked).toEqual([]);
    expect(applied(runner)).toBe(false);
    expect(err).toContain("--yes");
  });

  /**
   * Six tests here gained `--yes` when the consent gate landed purely to keep passing,
   * taking the unattended path from seven tests to one. These pin the NEW contract for
   * the two journeys whose point is that the sidecar changes production: without the
   * flag nothing is applied. The runner stubs the `docker ps` probe ONLY, so an apply
   * or a status poll throws "unstubbed command" rather than passing.
   */
  test.each([
    ["the rollback journey", ["--tag", TAG, "--json"]],
    ["the 409 in-progress journey", ["--tag", TAG]],
  ])("%s without --yes refuses at exit 2 and never reaches the sidecar", async (_journey, args) => {
    const ask = scriptedAsk([]);
    const { code, err, out, docs, runner } = await update(args, [PS_UP], { interactive: false, ask });
    expect(code).toBe(2);
    expect(ask.asked).toEqual([]);
    expect(applied(runner)).toBe(false);
    // The refusal is on both channels, and under --json it is still exactly one document: the shape the applied path publishes.
    expect(err).toContain("--yes");
    if (args.includes("--json")) {
      expect(docs).toHaveLength(1);
      expect(docs[0]).toMatchObject({ v: 1, ok: false });
    } else {
      expect(out).toBe("");
    }
  });

  test("already running the target: says so and stops, with no sidecar round-trip", async () => {
    const { code, err, runner } = await update(["--tag", TAG], [PS_UP], { dotenv: { TAG } });
    expect(code).toBe(0);
    expect(err).toContain(`is up to date: build ${"a".repeat(10)}`);
    expect(applied(runner)).toBe(false);
  });

  test("current is what the app serves, not .env's TAG: a workflow-rolled box reports the build it runs", async () => {
    // .env still pins an older build; the health endpoint says the box serves TAG.
    const { code, doc } = await update(["--tag", OLD, "--dry-run", "--json"], [PS_UP], { dotenv: { TAG: B }, fetchImpl: serving(TAG) });
    expect(code).toBe(0);
    expect(doc).toMatchObject({ dryRun: true, current: TAG, pinned: B, target: OLD });
  });

  test("served already equals the target: nothing to do, and the stale pin is named", async () => {
    const { code, doc, runner } = await update(["--tag", TAG, "--json"], [PS_UP], { dotenv: { TAG: B }, fetchImpl: serving(TAG) });
    expect(code).toBe(0);
    expect(doc).toMatchObject({ ok: true, product: "recall", current: TAG, target: TAG, changed: false, pinned: B });
    expect(applied(runner)).toBe(false);
  });

  test("a version that is not a commit sha is ignored: the pin stands in", async () => {
    const { code, doc } = await update(["--tag", TAG, "--dry-run", "--json"], [PS_UP], { dotenv: { TAG: B }, fetchImpl: serving("dev\x1b[2J") });
    expect(code).toBe(0);
    expect(doc).toMatchObject({ current: B });
    expect(doc.pinned).toBeUndefined();
  });
});

describe("foxden update: the live ladder through the sidecar's `restoring-db` rollback step", () => {
  test("the rollback rung says the snapshot is going back, then the outcome", async () => {
    const snapshotPath = "/var/lib/arctic-updater/pre-update.db";
    const { code, frames, text } = await update(
      LIVE_ARGS,
      [
        PS_UP,
        APPLY_OK,
        status({ state: "verifying", tag: TAG, polls: 3 }),
        status({ state: "rolling-back", tag: TAG, prevTag: B }),
        status({ state: "restoring-db", tag: TAG, prevTag: B, snapshotPath }),
        status({ state: "rolled-back", tag: TAG, prevTag: B, error: "did not become healthy", snapshotPath }),
      ],
      { live: true },
    );
    expect(code).toBe(1);
    expect(text).toContain(`restoring ${"b".repeat(10)}, the previous version`);
    expect(text).toContain("restoring the database snapshot");
    expect(frames.at(-1)).toBe("\x1b[?25h");
  });

  test("a poll that lands on `restoring-db` without having seen `rolling-back` still ends the ladder and starts the restore", async () => {
    const { code, text } = await update(
      LIVE_ARGS,
      [
        PS_UP,
        APPLY_OK,
        status({ state: "verifying", tag: TAG, polls: 3 }),
        status({ state: "restoring-db", tag: TAG, prevTag: B }),
        status({ state: "rolled-back", tag: TAG, prevTag: B, error: "did not become healthy" }),
      ],
      { live: true },
    );
    expect(code).toBe(1);
    expect(text).toContain(`✗ ${"a".repeat(10)} failed the health gate, rolling back`);
    expect(text).toContain("restoring the database snapshot");
  });
});

describe("classifyLoginFailure reads the daemon's own words", () => {
  test.each([
    ["Error response from daemon: unauthorized", "refused"],
    ['Error response from daemon: Get "https://ghcr.io/v2/": unauthorized: incorrect username or password', "refused"],
    ['Error response from daemon: Get "https://ghcr.io/v2/": denied: denied', "refused"],
    ["Error response from daemon: login attempt to https://ghcr.io/v2/ failed with status: 401 Unauthorized", "refused"],
    ['Error response from daemon: Get "https://ghcr.io/v2/": context deadline exceeded', "unreachable"],
    ['Error response from daemon: Get "https://ghcr.io/v2/": net/http: request canceled while waiting for connection (Client.Timeout exceeded while awaiting headers)', "unreachable"],
    ['Error response from daemon: Get "https://ghcr.io/v2/": net/http: TLS handshake timeout', "unreachable"],
    ['Error response from daemon: Get "https://ghcr.io/v2/": dial tcp 140.82.121.34:443: connect: connection refused', "unreachable"],
    ['Error response from daemon: Get "https://ghcr.io/v2/": read tcp 10.0.0.2:51234->140.82.121.34:443: read: connection reset by peer', "unreachable"],
    ['Error response from daemon: Get "https://ghcr.io/v2/": dial tcp: lookup ghcr.io on 127.0.0.53:53: no such host', "unreachable"],
    ['Error response from daemon: Get "https://ghcr.io/v2/": x509: certificate signed by unknown authority', "unknown"],
    ["docker login ghcr.io exited 1", "unknown"],
    // The local daemon's socket, not the registry, though it says "denied" and "refused" too.
    ["permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock", "unknown"],
    ["Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?", "unknown"],
  ] as const)("%s → %s", (detail, kind) => {
    expect(classifyLoginFailure(detail)).toBe(kind);
  });
});

describe("foxden update names the build the way the app does", () => {
  const STAMPED = (version: string, extra: Record<string, unknown> = {}) =>
    (async () => new Response(JSON.stringify({ ok: true, version, build: 139, release: "0.2.0.139", builtAt: "2026-11-05T11:45:00", ...extra }), { status: 200 })) as unknown as typeof fetch;

  /** The first answer is the old build; every later one is the build the update landed on. */
  const rolling = (before: string, after: string, extra: Record<string, unknown>) => {
    let calls = 0;
    return (async () => {
      const stamp = calls++ === 0 ? { version: before, build: 139, release: "0.2.0.139", builtAt: "2026-11-05T11:45:00" } : { version: after, ...extra };
      return new Response(JSON.stringify({ ok: true, ...stamp }), { status: 200 });
    }) as unknown as typeof fetch;
  };

  test("--dry-run says which release is current beside its SHA", async () => {
    const r = await update(["--tag", TAG, "--dry-run"], [PS_UP, status({ state: "idle", tag: TAG })], { fetchImpl: STAMPED(B) });
    expect(r.code).toBe(0);
    expect(r.out + r.err).toMatch(/from\s+version 0\.2\.0\.139, released /);
  });

  test("already on the target: it says which release that is", async () => {
    const r = await update(["--tag", TAG], [PS_UP, status({ state: "idle", tag: TAG })], { fetchImpl: STAMPED(TAG) });
    expect(r.out + r.err).toMatch(/is up to date: version 0\.2\.0\.139, released /);
  });

  test("after a successful update it asks the new build what it is and says so", async () => {
    const fetchImpl = rolling(B, TAG, { build: 140, release: "0.2.0.140", builtAt: "2026-11-05T15:02:00" });
    const r = await update(["--tag", TAG, "--yes"], [PS_UP, APPLY_OK, SUCCEEDED], { fetchImpl });
    expect(r.code).toBe(0);
    expect(r.out + r.err).toMatch(/updated to version 0\.2\.0\.140, released /);
  });

  test("--json carries the new build's stamp beside the journal", async () => {
    const fetchImpl = rolling(B, TAG, { build: 140, release: "0.2.0.140", builtAt: "2026-11-05T15:02:00" });
    const r = await update(["--tag", TAG, "--yes", "--json"], [PS_UP, APPLY_OK, SUCCEEDED], { fetchImpl });
    expect(r.doc.served).toEqual({ release: "0.2.0.140", build: 140, builtAt: "2026-11-05T15:02:00" });
  });

  test("an unstamped image keeps the SHA wording: nothing is invented", async () => {
    let calls = 0;
    const fetchImpl = (async () => new Response(JSON.stringify({ ok: true, version: calls++ === 0 ? B : TAG }), { status: 200 })) as unknown as typeof fetch;
    const r = await update(["--tag", TAG, "--yes"], [PS_UP, APPLY_OK, SUCCEEDED], { fetchImpl });
    expect(r.code).toBe(0);
    expect(r.out + r.err).not.toContain("updated to version");
  });

  test("a stamp off the wire cannot carry terminal escapes", async () => {
    const r = await update(["--tag", TAG, "--dry-run"], [PS_UP, status({ state: "idle", tag: TAG })], { fetchImpl: STAMPED(B, { release: "0.2.0.\u001b[2J139" }) });
    expect(r.out + r.err).not.toContain("\u001b");
  });
});

describe("foxden update: stack files are not rewritten under a running update", () => {
  // The compose file an earlier release shipped, so the plan has a file to write. The updater is already on the
  // target build, so nothing here needs the updater turned on: only the stack sync could touch the box. The sync is
  // planned only for :latest (never for --tag), so the registry answers with TAG as the newest build.
  const OLD_COMPOSE = readFileSync(new URL("../fixtures/rc36/recall/docker-compose.yml", import.meta.url), "utf8");
  const COMPOSE_PATH = `${INSTALL_DIR}/docker-compose.yml`;
  const seedOldCompose = (fs: FakeFs) => fs.seed(COMPOSE_PATH, OLD_COMPOSE, 0o640);
  const DIGEST = "sha256:" + "d".repeat(64);
  const registry = (async (url: string | URL) => {
    const u = String(url);
    if (u.includes("/token")) return new Response(JSON.stringify({ token: "b" }), { status: 200 });
    if (u.includes("/tags/list")) return new Response(JSON.stringify({ tags: [TAG] }), { status: 200 });
    if (u.includes("/manifests/")) return new Response(null, { status: 200, headers: { "docker-content-digest": DIGEST } });
    return new Response("", { status: 503 });
  }) as typeof fetch;
  const opts = { seed: seedOldCompose, fetchImpl: registry };

  test("an update to another build is running: refused, and the compose files are left exactly as they are", async () => {
    const { code, doc, fs, runner } = await update(
      ["--yes", "--json"],
      [psOn(TAG), status({ state: "applying", tag: B })],
      opts,
    );
    expect(code).toBe(1);
    expect(doc).toMatchObject({ ok: false, changed: false, journal: { state: "applying" } });
    expect(String(doc.error)).toContain("is running right now");
    expect(await fs.readFile(COMPOSE_PATH)).toBe(OLD_COMPOSE);
    expect(applied(runner)).toBe(false);
  });

  test("the same build is already running: it is followed and the compose files are not touched", async () => {
    const { code, fs, runner } = await update(
      ["--yes", "--json"],
      [psOn(TAG), status({ state: "pulling", tag: TAG }), status({ state: "verifying", tag: TAG, polls: 1 }), SUCCEEDED],
      opts,
    );
    expect(code).toBe(0);
    expect(await fs.readFile(COMPOSE_PATH)).toBe(OLD_COMPOSE);
    expect(applied(runner)).toBe(false);
  });

  test("nothing is running: the files are replaced and the build is applied, as before", async () => {
    const { code, fs } = await update(
      ["--yes", "--json"],
      [psOn(TAG), status({ state: "idle" }), APPLY_OK, SUCCEEDED],
      opts,
    );
    expect(code).toBe(0);
    expect(await fs.readFile(COMPOSE_PATH)).toBe(stackFile("recall", "docker-compose.yml"));
  });
});
