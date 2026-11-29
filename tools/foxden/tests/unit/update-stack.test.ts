/**
 * `foxden update` brings a box this binary's compose files and the `.env` keys the manifest has gained, and keeps
 * everything an operator set. The box under test is laid out by the last release: the compose files and env example are
 * the bytes of `foxden-v0.1.0-rc.36` (tests/fixtures/rc36, taken from that tag with `git show`), and its `.env` is that
 * release's example with the values `foxden init` and an operator would have set. The target is this tree.
 *
 * Fennec is the case that matters: between rc.36 and main its compose file gained a service and a runtime database
 * login whose password (`FENNEC_DB_APP_PASSWORD`) compose refuses to start without, so an upgrade that moved the images
 * alone could not start. Arctic is the second layout (its own proxy config and a four-line compose change).
 *
 * Arctic's rc.36 env example is not a fixture: it names a client the public export refuses to carry, so that box has
 * no example on it, which a box staged by an older release may well not.
 */
import "../support/pin-terminal.ts";
import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";
import { run, type UpdateDeps } from "../../src/commands/update.ts";
import { applyStackSync, describeSync, hasWork, planStackSync, revertStackFiles } from "../../src/commands/update-stack.ts";
import { applySeedOps } from "../../src/env/seed.ts";
import { parseEnv, readEnvValues, serializeEnv } from "../../src/env/parse.ts";
import { calendarSyncUrl } from "../../src/commands/init/plan.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { stackFile } from "../../src/stack/files.ts";
import { classifyCopy, sha256Hex } from "../../src/stack/shipped.ts";
import { APPLY_SCRIPT, statusScript, updaterContainerName } from "../../src/updater/client.ts";
import { FakeFs, FakeRunner, type ScriptEntry } from "../support/fake-runner.ts";
import { captured, ok } from "../support/ops-box.ts";
import { ANSWERS, seedOps } from "../support/seed-ops.ts";

const fixture = (rel: string): string => readFileSync(new URL(`../fixtures/rc36/${rel}`, import.meta.url), "utf8");

const FENNEC = loadManifest("fennec");
const RECALL = loadManifest("recall");
const DIR = FENNEC.installDir;
const OLD = "c".repeat(40);
const NEW = "a".repeat(40);

/** What `foxden init` at rc.36 left in a Fennec `.env`, with an operator's own edits on top. */
const OPERATOR_VALUES: Record<string, string> = {
  POSTGRES_PASSWORD: "pg-secret-set-by-init",
  APP_SECRET: "app-secret-set-by-init",
  ACQUISITION_WORKER_SECRET: "worker-secret-set-by-init",
  APP_ORIGIN: "https://crm.example.com",
  MCP_ALLOWED_HOSTS: "crm.example.com",
  DATABASE_URL: "postgres://crm:pg-secret-set-by-init@db:5432/codefox_crm",
  SEED_OWNER_EMAIL: "ops@example.com",
  // The operator widened it after install; a re-run of init keeps it, and so must an update.
  ALLOWED_EMAIL_DOMAINS: "example.com,partner.test",
  GOOGLE_CLIENT_ID: "client-id-from-google",
  GOOGLE_CLIENT_SECRET: "client-secret-from-google",
  GOOGLE_PROVIDER: "google",
  TAG: OLD,
  COMPOSE_PROFILES: "updater",
  UPDATER_SECRET: "updater-secret-set-by-init",
  CODEFOX_APEX: "example.com",
  // Not in any manifest: an operator's own line.
  MY_OWN_SETTING: "keep-me",
};

function fennecBox(over: { env?: Record<string, string>; compose?: string; envExtra?: string } = {}): FakeFs {
  const fs = new FakeFs();
  fs.seed(`${DIR}/docker-compose.deploy.yml`, over.compose ?? fixture("fennec/docker-compose.deploy.yml"), 0o640);
  // rc.36 also staged docker-compose.foxden.yml (the recall-stt network stub). It stays on such a box, and nothing reads it now.
  fs.seed(`${DIR}/docker-compose.foxden.yml`, fixture("fennec/docker-compose.foxden.yml"), 0o640);
  fs.seed(`${DIR}/.env.example`, fixture("fennec/.env.example"), 0o640);
  const ops = Object.entries({ ...OPERATOR_VALUES, ...over.env }).map(([key, value]) => ({ key, value }));
  fs.seed(`${DIR}/.env`, serializeEnv(applySeedOps(parseEnv(fixture("fennec/.env.example")), ops)) + (over.envExtra ?? ""), 0o600);
  return fs;
}

/** Every key=value the box held, as compose would read it. */
const valuesOf = async (fs: FakeFs): Promise<Map<string, string>> => readEnvValues(await fs.readFile(`${DIR}/.env`));

describe("the layout under test is the last release's", () => {
  test("the fixtures are copies foxden shipped, which a main that moved on does not match", () => {
    const sha = sha256Hex(fixture("fennec/docker-compose.deploy.yml"));
    expect(classifyCopy("fennec", "docker-compose.deploy.yml", sha)).toMatchObject({ state: "older", release: expect.stringMatching(/^foxden-v0\.1\.0-rc\.\d+$/) });
    expect(fixture("fennec/docker-compose.deploy.yml")).not.toBe(stackFile("fennec", "docker-compose.deploy.yml"));
    expect(fixture("fennec/docker-compose.deploy.yml")).not.toContain("fennec_app");
    expect(stackFile("fennec", "docker-compose.deploy.yml")).toContain("FENNEC_DB_APP_PASSWORD");
  });
});

describe("planStackSync: an upgrade from rc.36 to this tree", () => {
  test("rewrites the compose files and the env example, adds only the new key", async () => {
    const fs = fennecBox();
    const plan = await planStackSync({ fs, manifest: FENNEC, installDir: DIR, envText: await fs.readFile(`${DIR}/.env`) });
    expect(plan.skipped).toBeNull();
    expect(plan.files).toEqual([
      { path: "docker-compose.deploy.yml", action: "write" },
      { path: ".env.example", action: "write" },
    ]);
    // FENNEC_DB_APP_PASSWORD is what compose now refuses to start without; every key an operator or init set stays out of it.
    expect(plan.addedKeys).toEqual(["FENNEC_DB_APP_PASSWORD"]);
    expect(plan.needValue).toEqual([]);
    expect(hasWork(plan)).toBe(true);
    const said = describeSync(plan).join("\n");
    expect(said).toContain("docker-compose.deploy.yml");
    expect(said).toContain("FENNEC_DB_APP_PASSWORD");
    // Names, never values.
    expect(said).not.toContain("pg-secret-set-by-init");
  });

  test("applied: the new compose file is on the box, the new secret is made, and every value that was set is exactly as it was", async () => {
    const fs = fennecBox();
    const before = await valuesOf(fs);
    const plan = await planStackSync({ fs, manifest: FENNEC, installDir: DIR, envText: await fs.readFile(`${DIR}/.env`) });
    await applyStackSync(fs, DIR, plan, FENNEC.id);

    expect(await fs.readFile(`${DIR}/docker-compose.deploy.yml`)).toBe(stackFile("fennec", "docker-compose.deploy.yml"));
    expect(await fs.readFile(`${DIR}/.env.example`)).toBe(stackFile("fennec", ".env.example"));
    // The service the rc.36 file lacked is there now.
    expect(await fs.readFile(`${DIR}/docker-compose.deploy.yml`)).toContain("codefox-library-renderer");

    const after = await valuesOf(fs);
    for (const [key, value] of before) expect(after.get(key), key).toBe(value);
    expect(after.get("FENNEC_DB_APP_PASSWORD")).toMatch(/^[0-9a-f]{64}$/);
    expect(after.get("ALLOWED_EMAIL_DOMAINS")).toBe("example.com,partner.test");
    expect(after.get("MY_OWN_SETTING")).toBe("keep-me");
    expect(after.get("TAG")).toBe(OLD);
    // The file keeps its private mode.
    expect((await fs.stat(`${DIR}/.env`)).mode & 0o777).toBe(0o600);
  });

  test("a second run finds nothing to do, and the secret it made is not made again", async () => {
    const fs = fennecBox();
    const first = await planStackSync({ fs, manifest: FENNEC, installDir: DIR, envText: await fs.readFile(`${DIR}/.env`) });
    await applyStackSync(fs, DIR, first, FENNEC.id);
    const made = (await valuesOf(fs)).get("FENNEC_DB_APP_PASSWORD");
    const again = await planStackSync({ fs, manifest: FENNEC, installDir: DIR, envText: await fs.readFile(`${DIR}/.env`) });
    expect(hasWork(again)).toBe(false);
    expect(again.files.every((f) => f.action === "unchanged")).toBe(true);
    await applyStackSync(fs, DIR, again, FENNEC.id);
    expect((await valuesOf(fs)).get("FENNEC_DB_APP_PASSWORD")).toBe(made);
  });

  test("a key an operator set, even to a value init would never choose, is never touched", async () => {
    const fs = fennecBox({ env: { FENNEC_DB_APP_PASSWORD: "operator-chose-this", APP_ORIGIN: "https://crm.elsewhere.test" } });
    const plan = await planStackSync({ fs, manifest: FENNEC, installDir: DIR, envText: await fs.readFile(`${DIR}/.env`) });
    expect(plan.addedKeys).toEqual([]);
    await applyStackSync(fs, DIR, plan, FENNEC.id);
    const after = await valuesOf(fs);
    expect(after.get("FENNEC_DB_APP_PASSWORD")).toBe("operator-chose-this");
    expect(after.get("APP_ORIGIN")).toBe("https://crm.elsewhere.test");
  });

  test("a key left blank on the box is filled, in its own line, not appended a second time", async () => {
    const fs = fennecBox({ envExtra: "FENNEC_DB_APP_PASSWORD=\n" });
    const plan = await planStackSync({ fs, manifest: FENNEC, installDir: DIR, envText: await fs.readFile(`${DIR}/.env`) });
    expect(plan.addedKeys).toEqual(["FENNEC_DB_APP_PASSWORD"]);
    await applyStackSync(fs, DIR, plan, FENNEC.id);
    const text = await fs.readFile(`${DIR}/.env`);
    expect(text.match(/^FENNEC_DB_APP_PASSWORD=/gm)).toHaveLength(1);
    expect(readEnvValues(text).get("FENNEC_DB_APP_PASSWORD")).toMatch(/^[0-9a-f]{64}$/);
  });

  test("the updater's own secret is the enable path's: a blank one is not made here", async () => {
    const fs = fennecBox({ env: { UPDATER_SECRET: "" } });
    const plan = await planStackSync({ fs, manifest: FENNEC, installDir: DIR, envText: await fs.readFile(`${DIR}/.env`) });
    expect(plan.addedKeys).not.toContain("UPDATER_SECRET");
    expect(plan.needValue).not.toContain("UPDATER_SECRET");
  });

  test("a required key only a person can give is named, not guessed", async () => {
    const fs = fennecBox({ env: { GOOGLE_CLIENT_ID: "" } });
    // Fennec's own Google client is optional (it starts without one), so a blank one is not asked for.
    const asIs = await planStackSync({ fs, manifest: FENNEC, installDir: DIR, envText: await fs.readFile(`${DIR}/.env`) });
    expect(asIs.needValue).toEqual([]);
    // The rule itself, on a manifest whose row is required.
    const required = { ...FENNEC, env: FENNEC.env.map((r) => (r.key === "GOOGLE_CLIENT_ID" && r.kind === "prompted" ? { ...r, optional: false } : r)) };
    const plan = await planStackSync({ fs, manifest: required, installDir: DIR, envText: await fs.readFile(`${DIR}/.env`) });
    expect(plan.needValue).toEqual(["GOOGLE_CLIENT_ID"]);
    expect(plan.addedKeys).not.toContain("GOOGLE_CLIENT_ID");
    expect(describeSync(plan).join("\n")).toContain("foxden config set <KEY> <value>");
  });

  test("a compose file no foxden release shipped is left alone and named; the keys are still added", async () => {
    const edited = `${fixture("fennec/docker-compose.deploy.yml")}\n# hand-tuned on this box\n`;
    const fs = fennecBox({ compose: edited });
    const plan = await planStackSync({ fs, manifest: FENNEC, installDir: DIR, envText: await fs.readFile(`${DIR}/.env`) });
    expect(plan.files.find((f) => f.path === "docker-compose.deploy.yml")).toEqual({ path: "docker-compose.deploy.yml", action: "kept" });
    expect(plan.addedKeys).toEqual(["FENNEC_DB_APP_PASSWORD"]);
    await applyStackSync(fs, DIR, plan, FENNEC.id);
    expect(await fs.readFile(`${DIR}/docker-compose.deploy.yml`)).toBe(edited);
    expect(describeSync(plan).join("\n")).toMatch(/leave docker-compose\.deploy\.yml alone/);
  });

  test("a compose file on another Postgres major than this binary's is not written, whatever its copy; the box's database stays readable", async () => {
    const onSixteen = fixture("fennec/docker-compose.deploy.yml").replace(/image: postgres@sha256:[0-9a-f]+/, "image: postgres:16-alpine");
    expect(onSixteen).not.toBe(fixture("fennec/docker-compose.deploy.yml"));
    const fs = fennecBox({ compose: onSixteen });
    const plan = await planStackSync({ fs, manifest: FENNEC, installDir: DIR, envText: await fs.readFile(`${DIR}/.env`) });
    expect(plan.files).toEqual([]);
    expect(plan.filesHeld).toContain("Postgres 16");
    expect(plan.filesHeld).toContain("17");
    expect(plan.addedKeys).toEqual(["FENNEC_DB_APP_PASSWORD"]);
    await applyStackSync(fs, DIR, plan, FENNEC.id);
    expect(await fs.readFile(`${DIR}/docker-compose.deploy.yml`)).toBe(onSixteen);
  });

  test("a directory with no compose file is not a layout foxden staged: nothing is synced", async () => {
    const fs = new FakeFs();
    fs.seed(`${DIR}/.env`, "TAG=abc\n", 0o600);
    const plan = await planStackSync({ fs, manifest: FENNEC, installDir: DIR, envText: "TAG=abc\n" });
    expect(plan.skipped).toContain("not a layout foxden staged");
    expect(hasWork(plan)).toBe(false);
  });

  test("an update that does not land puts the compose files back as they were", async () => {
    const fs = fennecBox();
    const old = await fs.readFile(`${DIR}/docker-compose.deploy.yml`);
    const plan = await planStackSync({ fs, manifest: FENNEC, installDir: DIR, envText: await fs.readFile(`${DIR}/.env`) });
    await applyStackSync(fs, DIR, plan, FENNEC.id);
    expect(await fs.readFile(`${DIR}/docker-compose.deploy.yml`)).not.toBe(old);
    await revertStackFiles(fs, DIR, plan);
    expect(await fs.readFile(`${DIR}/docker-compose.deploy.yml`)).toBe(old);
    expect(await fs.readFile(`${DIR}/.env.example`)).toBe(fixture("fennec/.env.example"));
    // The key stays: an old build ignores it, and a generated secret should not change on the next try.
    expect((await valuesOf(fs)).get("FENNEC_DB_APP_PASSWORD")).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("planStackSync: Arctic, its own proxy config and a sizing overlay", () => {
  const ARCTIC_DIR = RECALL.installDir;
  function arcticBox(): FakeFs {
    const fs = new FakeFs();
    fs.seed(`${ARCTIC_DIR}/docker-compose.yml`, fixture("recall/docker-compose.yml"), 0o640);
    fs.seed(`${ARCTIC_DIR}/infra/caddy/Caddyfile`, fixture("recall/Caddyfile"), 0o640);
    // init wrote the single-bot overlay for a small box and recorded it, as it does; the body is the one it shipped then.
    fs.seed(`${ARCTIC_DIR}/docker-compose.single-bot.yml`, "# the rc.36 single-bot overlay\n", 0o640);
    fs.seed(
      `${ARCTIC_DIR}/.env`,
      [
        "COMPOSE_PROFILES=tls,updater",
        "COMPOSE_FILE=docker-compose.yml:docker-compose.single-bot.yml",
        "ARCTIC_UPDATER_SECRET=arctic-updater-secret",
        "POSTGRES_PASSWORD=arctic-pg",
        "AUTH_SECRET=arctic-auth",
        "TAG=" + OLD,
        "",
      ].join("\n"),
      0o600,
    );
    return fs;
  }

  test("the compose file, the proxy config and the overlay the box wears are refreshed where a release shipped the old copy", async () => {
    const fs = arcticBox();
    const plan = await planStackSync({ fs, manifest: RECALL, installDir: ARCTIC_DIR, envText: await fs.readFile(`${ARCTIC_DIR}/.env`) });
    expect(plan.skipped).toBeNull();
    const byPath = Object.fromEntries(plan.files.map((f) => [f.path, f.action]));
    expect(byPath["docker-compose.yml"]).toBe("write");
    // The overlay on this box is a body no release shipped, so it is the operator's to judge.
    expect(byPath["docker-compose.single-bot.yml"]).toBe("kept");
    // The other overlays are not on the box and are not added: init writes only the one a tier selects.
    expect(byPath["docker-compose.two-bot.yml"]).toBeUndefined();
    expect(byPath["infra/caddy/Caddyfile"]).toMatch(/^(write|unchanged)$/);
    expect(byPath[".env.prod.example"]).toBe("write"); // none on the box
    await applyStackSync(fs, ARCTIC_DIR, plan, RECALL.id);
    expect(await fs.readFile(`${ARCTIC_DIR}/docker-compose.yml`)).toBe(stackFile("recall", "docker-compose.yml"));
    expect(await fs.readFile(`${ARCTIC_DIR}/docker-compose.single-bot.yml`)).toBe("# the rc.36 single-bot overlay\n");
    const after = readEnvValues(await fs.readFile(`${ARCTIC_DIR}/.env`));
    expect(after.get("COMPOSE_FILE")).toBe("docker-compose.yml:docker-compose.single-bot.yml");
    expect(after.get("ARCTIC_UPDATER_SECRET")).toBe("arctic-updater-secret");
    expect(after.get("POSTGRES_PASSWORD")).toBe("arctic-pg");
    // ARCTIC_SETUP_TOKEN is the secret rc.36's manifest did not have.
    expect(after.get("ARCTIC_SETUP_TOKEN")).toMatch(/^[0-9a-f]{64}$/);
  });
});

// Arctic's calendar-sync curl config, as `foxden init` at rc.36 wrote it on a standalone box: the public address, which
// Caddy's Basic-Auth gate answers 401, so the per-minute tick never reached the app and auto-join was dead. The bytes
// are that release's template (`git show foxden-v0.1.0-rc.36:tools/foxden/src/commands/init/plan.ts`), header and all.
const CRON_SECRET = "f".repeat(64);
const RC36_CRON_CONF = [
  "# foxden init \u2014 calendar-sync tick (app/api/cron/calendar-sync).",
  "# CRON_SECRET lives here, not in the cron line: a header on curl's",
  "# argv is readable by any local user in `ps`.",
  'url = "https://meet.example.com/api/cron/calendar-sync"',
  'request = "POST"',
  `header = "X-Cron-Secret: ${CRON_SECRET}"`,
  "silent",
  "show-error",
  "fail",
  "",
].join("\n");
const LOOPBACK_URL_LINE = 'url = "http://127.0.0.1:3000/api/cron/calendar-sync"';

describe("planStackSync: Arctic's calendar-sync cron, moved off the password-gated public address", () => {
  const ARCTIC_DIR = RECALL.installDir;
  const CONF = `${ARCTIC_DIR}/.foxden-calendar-sync.conf`;
  function rc36Arctic(conf: string | null = RC36_CRON_CONF): FakeFs {
    const fs = new FakeFs();
    fs.seed(`${ARCTIC_DIR}/docker-compose.yml`, fixture("recall/docker-compose.yml"), 0o640);
    fs.seed(`${ARCTIC_DIR}/infra/caddy/Caddyfile`, fixture("recall/Caddyfile"), 0o640);
    fs.seed(`${ARCTIC_DIR}/.env`, ["COMPOSE_PROFILES=tls,updater", "ARCTIC_UPDATER_SECRET=arctic-updater-secret", "APP_URL=https://meet.example.com", `CRON_SECRET=${CRON_SECRET}`, "TAG=" + OLD, ""].join("\n"), 0o600);
    if (conf !== null) fs.seed(CONF, conf, 0o600);
    return fs;
  }
  const plan = async (fs: FakeFs) => planStackSync({ fs, manifest: RECALL, installDir: ARCTIC_DIR, envText: await fs.readFile(`${ARCTIC_DIR}/.env`) });

  test("an rc.36 box's tick is pointed at the app's loopback address; the secret and every other line stay as they were", async () => {
    const fs = rc36Arctic();
    const p = await plan(fs);
    expect(p.cronRepair).toBe(true);
    expect(hasWork(p)).toBe(true);
    expect(describeSync(p).join("\n")).toContain("calendar-sync cron at the app's loopback address");
    // The secret is the box's, and never reaches what the plan says.
    expect(describeSync(p).join("\n")).not.toContain(CRON_SECRET);
    await applyStackSync(fs, ARCTIC_DIR, p, RECALL.id);
    const after = await fs.readFile(CONF);
    expect(after).toBe(RC36_CRON_CONF.replace('url = "https://meet.example.com/api/cron/calendar-sync"', LOOPBACK_URL_LINE));
    expect(fs.modeOf(CONF)).toBe(0o600);
  });

  test("idempotent: a second run finds the tick already on loopback and writes nothing", async () => {
    const fs = rc36Arctic();
    await applyStackSync(fs, ARCTIC_DIR, await plan(fs), RECALL.id);
    const once = await fs.readFile(CONF);
    const again = await plan(fs);
    expect(again.cronRepair).toBe(false);
    await applyStackSync(fs, ARCTIC_DIR, again, RECALL.id);
    expect(await fs.readFile(CONF)).toBe(once);
  });

  test("a tick init already wrote on loopback (the shared layout, or this tree) and a box with no tick are left alone", async () => {
    const shared = rc36Arctic(RC36_CRON_CONF.replace('url = "https://meet.example.com/api/cron/calendar-sync"', LOOPBACK_URL_LINE));
    expect((await plan(shared)).cronRepair).toBe(false);
    const none = rc36Arctic(null);
    expect((await plan(none)).cronRepair).toBe(false);
    expect(await none.exists(CONF)).toBe(false);
  });

  test("`foxden update` on a box already on the newest build still repairs the tick, once, and restarts nothing", async () => {
    const fs = rc36Arctic();
    const container = updaterContainerName(RECALL.stack.name, RECALL.updater!.container);
    const ps: ScriptEntry = {
      match: ["docker", "ps", "--filter", `name=${container}`, "--format", "{{.Names}} {{.Image}}"],
      result: ok(`${container} ghcr.io/codefox-technologies/foxden-suite/codefox-updater:${NEW}\n`),
    };
    const runOnce = async () => {
      const runner = new FakeRunner([ps]);
      const { value: code, out } = await captured(() =>
        run(["--product", "recall", "--json"], { env: {}, runner, fs, pollIntervalMs: 0, fetchImpl: world(NEW) }),
      );
      return { code, doc: JSON.parse(out.split("\n").filter(Boolean)[0]!), runner };
    };
    const first = await runOnce();
    expect(first.code).toBe(0);
    expect(first.doc).toMatchObject({ changed: false, cronRepaired: true });
    expect(await fs.readFile(CONF)).toContain(LOOPBACK_URL_LINE);
    expect(first.runner.calls.some((c) => c.argv.includes("FOXDEN_SIG"))).toBe(false);
    const second = await runOnce();
    expect(second.doc.cronRepaired).toBeUndefined();
  });

  test("the tick this tree's init writes is the address the repair writes: one source, the manifest's loopback origin", () => {
    expect(calendarSyncUrl(RECALL)).toBe("http://127.0.0.1:3000/api/cron/calendar-sync");
    expect(LOOPBACK_URL_LINE).toBe(`url = "${calendarSyncUrl(RECALL)}"`);
  });
});

// The command end to end, over a fake registry and a scripted sidecar.

const CONTAINER = updaterContainerName(FENNEC.stack.name, FENNEC.updater!.container);
const PS_ARGV = ["docker", "ps", "--filter", `name=${CONTAINER}`, "--format", "{{.Names}} {{.Image}}"];
const APPLY_ARGV = ["docker", "exec", "-i", "-e", "FOXDEN_SIG", "-e", "FOXDEN_TS", CONTAINER, "sh", "-c", APPLY_SCRIPT];
const STATUS_ARGV = ["docker", "exec", "-i", "-e", "FOXDEN_STATUS_SECRET", CONTAINER, "sh", "-c", statusScript(FENNEC.updater!.appId)];
/** The updater is running the target build already, so no enable step stands between the answer and the apply. */
const PS_ON_TARGET: ScriptEntry = { match: PS_ARGV, result: ok(`${CONTAINER} ghcr.io/codefox-technologies/foxden-suite/codefox-updater:${NEW}\n`) };
const status = (journal: Record<string, unknown>): ScriptEntry => ({ match: STATUS_ARGV, result: ok(JSON.stringify(journal)) });

/** GHCR as the resolution reads it: `:latest` and one commit tag share a digest. */
const REGISTRY = (async (url: string | URL) => {
  const u = String(url);
  if (u.includes("/token")) return new Response(JSON.stringify({ token: "t" }), { status: 200 });
  if (u.includes("/tags/list")) return new Response(JSON.stringify({ tags: [NEW] }), { status: 200 });
  if (u.includes("/manifests/")) return new Response("{}", { status: 200, headers: { "docker-content-digest": "sha256:" + "d".repeat(64) } });
  return new Response("", { status: 404 });
}) as unknown as typeof fetch;

/** A fetch that serves the registry and, for the app's health URL, the build the box runs now. */
const world = (serving: string): typeof fetch =>
  (async (url: string | URL, init?: RequestInit) => {
    if (String(url).startsWith("http://127.0.0.1")) return new Response(JSON.stringify({ ok: true, version: serving }), { status: 200 });
    return REGISTRY(url, init);
  }) as unknown as typeof fetch;

async function update(argv: string[], script: ScriptEntry[], fs: FakeFs, deps: Partial<UpdateDeps> = {}) {
  const runner = new FakeRunner(script);
  const { value: code, out, err } = await captured(() =>
    run(["--product", "fennec", ...argv], { env: {}, runner, fs, pollIntervalMs: 0, fetchImpl: world(OLD), ...deps }),
  );
  const docs = argv.includes("--json") ? out.split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { code, out, err, doc: docs[0], runner };
}

describe("foxden update, end to end, from rc.36", () => {
  test("applying the newest build first writes the new compose file and the new key, then asks the sidecar", async () => {
    const fs = fennecBox();
    const { code, doc, runner } = await update(["--yes", "--json"], [PS_ON_TARGET, status({ state: "idle" }), { match: APPLY_ARGV, result: ok('{"ok":true}') }, status({ state: "succeeded", tag: NEW })], fs);
    expect(code).toBe(0);
    expect(doc.stack).toMatchObject({
      written: ["docker-compose.deploy.yml", ".env.example"],
      unchanged: [],
      kept: [],
      keysAdded: ["FENNEC_DB_APP_PASSWORD"],
    });
    expect(await fs.readFile(`${DIR}/docker-compose.deploy.yml`)).toBe(stackFile("fennec", "docker-compose.deploy.yml"));
    expect((await valuesOf(fs)).get("FENNEC_DB_APP_PASSWORD")).toMatch(/^[0-9a-f]{64}$/);
    expect((await valuesOf(fs)).get("POSTGRES_PASSWORD")).toBe("pg-secret-set-by-init");
    expect(runner.calls.some((c) => c.argv.includes("FOXDEN_SIG"))).toBe(true);
    // The secret travels to the box's file, never to the output.
    expect(JSON.stringify(doc)).not.toMatch(/[0-9a-f]{64}/);
  });

  test("--dry-run says what would be written and writes nothing", async () => {
    const fs = fennecBox();
    const envBefore = await fs.readFile(`${DIR}/.env`);
    const { code, doc, runner } = await update(["--dry-run", "--json"], [PS_ON_TARGET], fs);
    expect(code).toBe(0);
    expect(doc).toMatchObject({ dryRun: true });
    expect(doc.stack).toMatchObject({ written: ["docker-compose.deploy.yml", ".env.example"], keysAdded: ["FENNEC_DB_APP_PASSWORD"] });
    expect(await fs.readFile(`${DIR}/.env`)).toBe(envBefore);
    expect(await fs.readFile(`${DIR}/docker-compose.deploy.yml`)).toBe(fixture("fennec/docker-compose.deploy.yml"));
    expect(runner.calls.some((c) => c.argv.includes("FOXDEN_SIG"))).toBe(false);
  });

  test("a build that is rolled back takes the old compose file back with it", async () => {
    const fs = fennecBox();
    const { code, doc } = await update(
      ["--yes", "--json"],
      [PS_ON_TARGET, status({ state: "idle" }), { match: APPLY_ARGV, result: ok('{"ok":true}') }, status({ state: "rolled-back", tag: NEW, prevTag: OLD, error: "did not become healthy" })],
      fs,
    );
    expect(code).toBe(1);
    expect(doc.ok).toBe(false);
    expect(await fs.readFile(`${DIR}/docker-compose.deploy.yml`)).toBe(fixture("fennec/docker-compose.deploy.yml"));
    expect(await fs.readFile(`${DIR}/.env.example`)).toBe(fixture("fennec/.env.example"));
  });

  test("a sidecar that refuses the request leaves the compose file as it was", async () => {
    const fs = fennecBox();
    const { code } = await update(
      ["--yes", "--json"],
      [PS_ON_TARGET, status({ state: "idle" }), { match: APPLY_ARGV, result: { code: 8, stdout: "", stderr: "wget: server returned error: HTTP/1.1 500" } }, status({ state: "idle" })],
      fs,
    );
    expect(code).toBe(1);
    expect(await fs.readFile(`${DIR}/docker-compose.deploy.yml`)).toBe(fixture("fennec/docker-compose.deploy.yml"));
  });

  test("a build the operator names with --tag is applied on the files already on the box: it may be a rollback", async () => {
    const fs = fennecBox();
    const { code, doc } = await update(["--tag", NEW, "--yes", "--json"], [PS_ON_TARGET, { match: APPLY_ARGV, result: ok('{"ok":true}') }, status({ state: "succeeded", tag: NEW })], fs);
    expect(code).toBe(0);
    expect(doc.stack).toBeUndefined();
    expect(await fs.readFile(`${DIR}/docker-compose.deploy.yml`)).toBe(fixture("fennec/docker-compose.deploy.yml"));
    expect((await valuesOf(fs)).has("FENNEC_DB_APP_PASSWORD")).toBe(false);
  });

  test("a box already on the newest build is left exactly as it is", async () => {
    const fs = fennecBox();
    const envBefore = await fs.readFile(`${DIR}/.env`);
    const { code, doc } = await update(["--json"], [PS_ON_TARGET], fs, { fetchImpl: world(NEW) });
    expect(code).toBe(0);
    expect(doc).toMatchObject({ changed: false });
    expect(await fs.readFile(`${DIR}/.env`)).toBe(envBefore);
    expect(await fs.readFile(`${DIR}/docker-compose.deploy.yml`)).toBe(fixture("fennec/docker-compose.deploy.yml"));
  });
});

describe("planStackSync: a Library box installed before H15", () => {
  const LIBRARY = loadManifest("library");
  const LIB = LIBRARY.installDir;
  const EXAMPLE = readFileSync(new URL(`../../../../${LIBRARY.envExample}`, import.meta.url), "utf8");

  /** Library as `foxden init` left it, on this tree's compose files, with `over` on top (a blank value unsets a key). */
  function libraryBox(over: Record<string, string> = {}): FakeFs {
    const fs = new FakeFs();
    for (const file of LIBRARY.stack.composeFiles) fs.seed(`${LIB}/${file}`, stackFile("library", file), 0o640);
    const made = seedOps({ manifest: LIBRARY, answers: { ...ANSWERS, domain: "library.example.com" }, fresh: true });
    const ops = [...made, ...Object.entries(over).map(([key, value]) => ({ key, value }))];
    fs.seed(`${LIB}/.env`, serializeEnv(applySeedOps(parseEnv(EXAMPLE), ops)), 0o600);
    return fs;
  }
  const plan = async (fs: FakeFs) => planStackSync({ fs, manifest: LIBRARY, installDir: LIB, envText: await fs.readFile(`${LIB}/.env`) });

  test("the Fennec pair, set by hand on a box paired before init wrote it, is neither asked for nor touched", async () => {
    const hand = "fleet-box-pair-secret-set-by-hand-0123456789abcdef";
    const fs = libraryBox({ LIBRARY_FENNEC_SECRET: hand });
    const p = await plan(fs);
    expect(p.needValue).not.toContain("LIBRARY_FENNEC_SECRET");
    expect(p.addedKeys).not.toContain("LIBRARY_FENNEC_SECRET");
    await applyStackSync(fs, LIB, p, LIBRARY.id);
    expect(readEnvValues(await fs.readFile(`${LIB}/.env`)).get("LIBRARY_FENNEC_SECRET")).toBe(hand);
  });

  test("a box that never paired them is not asked for the pair either: `foxden link set` wires it, not update", async () => {
    const p = await plan(libraryBox());
    expect(p.needValue).not.toContain("LIBRARY_FENNEC_SECRET");
    expect(p.addedKeys).not.toContain("LIBRARY_FENNEC_SECRET");
  });

  // "needs a value from you" is a derived row from the admin's address, unset on the box: update has no address to
  // derive it from. Fennec's is said when blank (every Fennec init wrote it, so only a hand edit blanks it). Library's
  // was optional until H15, so every Library installed before has it unset and already has its admin.
  test("a first owner left unset on a box installed before, whose Library has its admin, is not asked for", async () => {
    const fs = libraryBox({ SEED_OWNER_EMAIL: "" });
    const p = await plan(fs);
    expect(p.needValue).toEqual([]);
    expect(p.addedKeys).not.toContain("SEED_OWNER_EMAIL");
    expect(describeSync(p).join("\n")).not.toContain("needs a value");
    await applyStackSync(fs, LIB, p, LIBRARY.id);
    expect(readEnvValues(await fs.readFile(`${LIB}/.env`)).get("SEED_OWNER_EMAIL") ?? "").toBe("");
    // The same blank in Fennec's manifest row, which is not first-boot only, is what the message is for.
    const blank = fennecBox({ env: { SEED_OWNER_EMAIL: "" } });
    const fennec = await planStackSync({ fs: blank, manifest: FENNEC, installDir: DIR, envText: await blank.readFile(`${DIR}/.env`) });
    expect(fennec.needValue).toContain("SEED_OWNER_EMAIL");
  });

  test("init names the first owner on a fresh install, and a re-run over an installed Library leaves it as it is", () => {
    const fresh = seedOps({ manifest: LIBRARY, answers: { ...ANSWERS, domain: "library.example.com" }, fresh: true });
    expect(fresh).toContainEqual({ key: "SEED_OWNER_EMAIL", value: ANSWERS.adminEmail! });
    const rerun = seedOps({ manifest: LIBRARY, answers: { ...ANSWERS, domain: "library.example.com" }, current: { SEED_OWNER_EMAIL: "" }, fresh: false });
    expect(rerun.map((op) => op.key)).not.toContain("SEED_OWNER_EMAIL");
  });
});
