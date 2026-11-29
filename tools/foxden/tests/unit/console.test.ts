/**
 * `foxden console`: the switch that lets Admin's console change a server's settings. Off on every box until an
 * operator turns it on; `on` makes the key, installs and starts the service and only then hands Admin the socket
 * and the key; `off` takes all of it back; no key is ever shown or put in argv. `serve` is the service: it refuses
 * to start without a private key, and answers through the handler it is given.
 */
import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { controlLog, controlUnit, run, type ConsoleDeps } from "../../src/commands/console.ts";
import {
  CONTROL_KEY_PATH,
  CONTROL_LOG_PATH,
  CONTROL_SOCKET_PATH,
  CONTROL_UNIT,
  CONTROL_UNIT_PATH,
  type ControlRequest,
  type ControlResponse,
} from "../../src/control/contract.ts";
import { classify } from "../../src/commands/config.ts";
import { readEnvValues } from "../../src/env/parse.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import type { FsPort } from "../../src/ports/fs.ts";
import type { CommandRunner } from "../../src/ports/runner.ts";
import { BIN, signed } from "../support/control-box.ts";
import { FakeFs } from "../support/fake-runner.ts";
import { boxRun } from "../support/surface-box.ts";

const ADMIN_DIR = "/opt/codefox-auth";
const ADMIN_COMPOSE = readFileSync(path.join(import.meta.dir, "../../../../products/admin/apps/auth/docker-compose.deploy.yml"), "utf8");
const NEW_KEY = "c0de".repeat(16);

/** A box with Admin and Fennec installed, the foxden binary where the installer puts it, and nothing of the console. */
function box(opts: { admin?: boolean; compose?: string; bin?: boolean } = {}): FakeFs {
  const fs = new FakeFs();
  if (opts.admin !== false) {
    fs.seed(`${ADMIN_DIR}/.env`, "APP_ORIGIN=https://admin.example.com\nCOMPOSE_PROFILES=updater\n", 0o600);
    fs.seed(`${ADMIN_DIR}/docker-compose.deploy.yml`, opts.compose ?? ADMIN_COMPOSE);
  }
  fs.seed("/opt/codefox-crm/.env", "APP_ORIGIN=https://crm.example.com\n", 0o600);
  if (opts.bin !== false) fs.seed(BIN, "", 0o755);
  return fs;
}

/** systemd, Docker and the box's own foxden, as far as this command asks them anything. Starting the service makes
 * its socket appear, unless the test says the service does not come up. */
function host(fs: FakeFs, opts: { comesUp?: boolean; systemd?: boolean; knowsServe?: boolean; failing?: string } = {}) {
  const calls: string[][] = [];
  let active = false;
  const runner: CommandRunner = {
    async run(argv) {
      calls.push(argv);
      const said = (code: number, stdout = "", stderr = "") => ({ code, stdout, stderr });
      if (opts.failing !== undefined && argv.join(" ").includes(opts.failing)) return said(1, "", "Failed: unit is masked.\n");
      if (argv[0] === BIN) return said(opts.knowsServe === false ? 2 : 0);
      if (argv[0] === "systemctl") {
        if (argv[1] === "--version") return said(opts.systemd === false ? 127 : 0);
        if (argv[1] === "is-active") return said(active ? 0 : 3, active ? "active\n" : "inactive\n");
        if (argv[1] === "restart") {
          active = opts.comesUp !== false;
          if (active) fs.seed(CONTROL_SOCKET_PATH, "", 0o666);
        }
        if (argv[1] === "disable") active = false;
        return said(0);
      }
      return said(0);
    },
  };
  return { runner, calls };
}

const consoleRun = (args: string[], deps: Partial<ConsoleDeps>) => boxRun<ConsoleDeps>(run, args, { randomKey: () => NEW_KEY, sleep: async () => undefined, ...deps }, { columns: 120 });

const adminEnv = async (fs: FakeFs) => readEnvValues(await fs.readFile(`${ADMIN_DIR}/.env`));

describe("off until an operator turns it on", () => {
  test("a box nobody ran `console on` on says off, and names the command that turns it on", async () => {
    const fs = box();
    const got = await consoleRun(["--json"], { fs, runner: host(fs).runner });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({
      ok: true,
      state: "off",
      service: { unit: CONTROL_UNIT, installed: false, active: false, socket: null },
      key: false,
      admin: { installed: true, wired: false, composeReady: true },
      log: CONTROL_LOG_PATH,
    });
    const prose = await consoleRun(["status"], { fs, runner: host(fs).runner });
    expect(prose.out).toContain("off");
    expect(prose.out).toContain("foxden console on");
  });

  test("Admin's stack as it ships hands the app the socket's directory read-only and the two keys by name", () => {
    expect(ADMIN_COMPOSE).toContain("- /run/foxden:/run/foxden:ro");
    expect(ADMIN_COMPOSE).toMatch(/^ {2}FOXDEN_CONTROL_SOCKET:$/m);
    expect(ADMIN_COMPOSE).toMatch(/^ {2}FOXDEN_CONTROL_KEY:$/m);
    // In Admin's contract, so `config list` names them; the key is masked like any secret.
    const admin = loadManifest("management");
    expect(admin.unmanaged).toContain("FOXDEN_CONTROL_SOCKET");
    expect(classify(admin, "FOXDEN_CONTROL_KEY")).toMatchObject({ kind: "unmanaged", secret: true });
    // And `init` never writes either: nothing in the manifest generates, derives or asks for them.
    expect(admin.env.some((row) => row.key.startsWith("FOXDEN_CONTROL_"))).toBe(false);
  });
});

describe("console on", () => {
  test("refuses plainly where Admin is not installed, and touches nothing", async () => {
    const fs = box({ admin: false });
    const h = host(fs);
    const got = await consoleRun(["on", "--yes", "--json"], { fs, runner: h.runner });
    expect(got.code).toBe(3);
    expect(got.doc).toMatchObject({ ok: false, adminInstalled: false });
    expect(got.doc!.error).toContain("Codefox Admin is not installed on this box");
    expect(got.doc!.hints).toEqual(["foxden init --products admin   install it first"]);
    expect(h.calls).toEqual([]);
    expect(await fs.exists(CONTROL_KEY_PATH)).toBe(false);
  });

  test("refuses where Admin's stack files predate the socket, where there is no systemd, and where the box has no foxden or an old one", async () => {
    const old = box({ compose: "services:\n  app:\n    image: x\n" });
    const stale = await consoleRun(["on", "--yes", "--json"], { fs: old, runner: host(old).runner });
    expect(stale.code).toBe(3);
    expect(stale.doc!.error).toContain("foxden update --product admin");

    const fs = box();
    const noSystemd = await consoleRun(["on", "--yes", "--json"], { fs, runner: host(fs, { systemd: false }).runner });
    expect(noSystemd.code).toBe(3);
    expect(noSystemd.doc!.error).toContain("has no systemd");

    const bare = box({ bin: false });
    const noBin = await consoleRun(["on", "--yes", "--json"], { fs: bare, runner: host(bare).runner });
    expect(noBin.code).toBe(3);
    expect(noBin.doc!.error).toContain(`there is no foxden at ${BIN}`);
    expect(noBin.doc!.error).toContain("curl -fsSL https://admin.codefox.ai/cli | bash");

    const oldBin = await consoleRun(["on", "--yes", "--json"], { fs, runner: host(fs, { knowsServe: false }).runner });
    expect(oldBin.code).toBe(3);
    expect(oldBin.doc!.error).toContain("foxden self-update");

    const odd = await consoleRun(["on", "--yes", "--json", "--bin", "/opt/my tools/foxden"], { fs, runner: host(fs).runner });
    expect(odd.code).toBe(3);
    expect(odd.doc!.error).toContain("not an absolute path of plain characters");
    for (const f of [old, fs, bare]) expect(await f.exists(CONTROL_KEY_PATH)).toBe(false);
  });

  test("--dry-run says the plan and changes nothing; with nobody to confirm it is refused with the plan", async () => {
    const fs = box();
    const h = host(fs);
    const dry = await consoleRun(["on", "--dry-run", "--json"], { fs, runner: h.runner });
    expect(dry.code).toBe(0);
    expect(dry.doc).toMatchObject({ dryRun: true, plan: { state: "off", bin: BIN, socket: CONTROL_SOCKET_PATH, log: CONTROL_LOG_PATH } });
    expect((dry.doc!.plan as { steps: string[] }).steps).toEqual([
      `make the control key (${CONTROL_KEY_PATH}, readable by root only)`,
      `install the service (${CONTROL_UNIT}, running ${BIN} console serve)`,
      "start the service",
      "give Admin the socket and the key (FOXDEN_CONTROL_SOCKET, FOXDEN_CONTROL_KEY in its .env)",
      "recreate Admin, so it is down for a moment",
    ]);
    const unasked = await consoleRun(["on", "--json"], { fs, runner: h.runner });
    expect(unasked.code).toBe(2);
    expect(unasked.doc).toMatchObject({ ok: false, needsConfirmation: true });
    expect(await fs.exists(CONTROL_KEY_PATH)).toBe(false);
    expect(await fs.exists(CONTROL_UNIT_PATH)).toBe(false);
    expect((await adminEnv(fs)).has("FOXDEN_CONTROL_KEY")).toBe(false);
    expect(h.calls.some((c) => c[0] === "systemctl" && ["enable", "restart", "daemon-reload"].includes(c[1]!))).toBe(false);
  });

  test("makes a private key, installs and starts the service, then gives Admin the socket and the key and recreates it", async () => {
    const fs = box();
    const h = host(fs);
    const got = await consoleRun(["on", "--yes", "--json"], { fs, runner: h.runner });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ changed: true, state: "on", key: true, service: { installed: true, active: true, socket: CONTROL_SOCKET_PATH }, admin: { wired: true } });
    // The key: 32 random bytes as hex, root only.
    expect((await fs.readFile(CONTROL_KEY_PATH)).trim()).toBe(NEW_KEY);
    expect(fs.modeOf(CONTROL_KEY_PATH)).toBe(0o600);
    // The unit runs this binary's `console serve`, as the box.
    const unit = await fs.readFile(CONTROL_UNIT_PATH);
    expect(unit).toBe(controlUnit(BIN));
    expect(unit).toContain(`ExecStart=${BIN} console serve\n`);
    expect(unit).toContain("Environment=FOXDEN_LOCAL=1\n");
    expect(unit).toContain("Environment=XDG_CONFIG_HOME=/var/lib/foxden/control\n");
    expect(unit).toContain("WantedBy=multi-user.target\n");
    // Admin holds both, in a .env that stayed private; nothing else in it moved.
    const env = await adminEnv(fs);
    expect(env.get("FOXDEN_CONTROL_SOCKET")).toBe(CONTROL_SOCKET_PATH);
    expect(env.get("FOXDEN_CONTROL_KEY")).toBe(NEW_KEY);
    expect(env.get("APP_ORIGIN")).toBe("https://admin.example.com");
    expect(fs.modeOf(`${ADMIN_DIR}/.env`)).toBe(0o600);
    // In order: the service is up before Admin is pointed at it, and only Admin is recreated.
    const steps = h.calls.filter((c) => (c[0] === "systemctl" && !["--version", "is-active"].includes(c[1]!)) || c.includes("up")).map((c) => (c[0] === "systemctl" ? c.slice(0, 3).join(" ") : `compose up ${c[3]}`));
    expect(steps).toEqual(["systemctl daemon-reload", `systemctl enable ${CONTROL_UNIT}`, `systemctl restart ${CONTROL_UNIT}`, `compose up ${ADMIN_DIR}`]);
    // The key is on no command line and in nothing printed.
    expect(`${got.out}${got.err}${h.calls.flat().join(" ")}`).not.toContain(NEW_KEY);
  });

  test("a second `on` changes nothing and restarts nothing; in prose it says what it did without the key", async () => {
    const fs = box();
    const first = await consoleRun(["on", "--yes"], { fs, runner: host(fs).runner });
    expect(first.code).toBe(0);
    expect(first.err).toContain("Let Admin's console change settings on this box:");
    expect(first.err).toContain("someone who can change settings in Admin can change them on this server");
    expect(first.err).toContain("foxden console off");
    expect(`${first.out}${first.err}`).not.toContain(NEW_KEY);
    // The same box, the service still running.
    const again = host(fs);
    await again.runner.run(["systemctl", "restart", CONTROL_UNIT]);
    again.calls.length = 0;
    const got = await consoleRun(["on", "--yes", "--json"], { fs, runner: again.runner, randomKey: () => "f".repeat(64) });
    expect(got.doc).toMatchObject({ changed: false, state: "on" });
    expect(again.calls.some((c) => c[1] === "restart" || c.includes("up"))).toBe(false);
    expect((await fs.readFile(CONTROL_KEY_PATH)).trim()).toBe(NEW_KEY);
    const prose = await consoleRun(["on", "--yes"], { fs, runner: again.runner });
    expect(prose.err).toContain("Already on");
  });

  test("an Admin that lost the key is given it again without the running service being restarted", async () => {
    const fs = box();
    const h = host(fs);
    await consoleRun(["on", "--yes", "--json"], { fs, runner: h.runner });
    fs.seed(`${ADMIN_DIR}/.env`, "APP_ORIGIN=https://admin.example.com\n", 0o600);
    h.calls.length = 0;
    const partial = await consoleRun(["--json"], { fs, runner: h.runner });
    expect(partial.doc).toMatchObject({ state: "partly on", admin: { wired: false } });
    const said = await consoleRun([], { fs, runner: h.runner });
    expect(said.out).toContain("partly on");
    expect(said.out).toContain("service  running");
    expect(said.out).toContain("key      made");
    expect(said.out).toContain("Admin    does not hold the key");
    expect(said.out).toContain("foxden console on    finish turning it on");
    expect(said.out).not.toContain(NEW_KEY);
    const got = await consoleRun(["on", "--yes", "--json"], { fs, runner: h.runner });
    expect(got.doc).toMatchObject({ changed: true, state: "on" });
    expect(h.calls.some((c) => c[1] === "restart")).toBe(false);
    expect((await adminEnv(fs)).get("FOXDEN_CONTROL_KEY")).toBe(NEW_KEY);
  });

  test("a service that does not come up, or that systemd refuses, leaves Admin as it was and says how to look", async () => {
    const fs = box();
    const down = await consoleRun(["on", "--yes", "--json"], { fs, runner: host(fs, { comesUp: false }).runner });
    expect(down.code).toBe(1);
    expect(down.doc!.error).toContain(`is not listening at ${CONTROL_SOCKET_PATH}. Admin was not changed.`);
    expect(down.doc!.error).toContain(`journalctl -u ${CONTROL_UNIT}`);
    expect((await adminEnv(fs)).has("FOXDEN_CONTROL_KEY")).toBe(false);

    const other = box();
    const refused = await consoleRun(["on", "--yes", "--json"], { fs: other, runner: host(other, { failing: "systemctl enable" }).runner });
    expect(refused.code).toBe(1);
    expect(refused.doc!.error).toContain("systemd could not enable the service (systemd said: Failed: unit is masked.). Admin was not changed.");
    expect((await adminEnv(other)).has("FOXDEN_CONTROL_KEY")).toBe(false);

    const third = box();
    const noCompose = await consoleRun(["on", "--yes", "--json"], { fs: third, runner: host(third, { failing: "up -d" }).runner });
    expect(noCompose.code).toBe(1);
    expect(noCompose.doc!.error).toContain("docker could not recreate Admin");
    expect(noCompose.doc!.hints).toEqual(["foxden console on   run it again: what is already done is left as it is"]);
  });
});

describe("console link", () => {
  const TOKEN = "ab".repeat(32);
  const withToken = () => {
    const fs = box();
    fs.seed(`${ADMIN_DIR}/.env`, `APP_ORIGIN=https://admin.example.com\nADMIN_SETUP_TOKEN=${TOKEN}\n`, 0o600);
    return fs;
  };

  test("prints Admin's setup link again, from what its .env holds, and runs nothing", async () => {
    const fs = withToken();
    const h = host(fs);
    const got = await consoleRun(["link"], { fs, runner: h.runner });
    expect(got.code).toBe(0);
    expect(got.out).toContain("Open this link to sign in to Admin as its owner:");
    expect(got.out).toContain(`https://admin.example.com/welcome?token=${TOKEN}`);
    expect(got.out).toContain("It works until someone has signed in another way (an email link, Google or Microsoft)");
    expect(h.calls).toEqual([]);
    const json = await consoleRun(["link", "--json"], { fs, runner: h.runner });
    expect(json.doc).toMatchObject({ ok: true, link: `https://admin.example.com/welcome?token=${TOKEN}` });
  });

  test("status points at it, and never prints it: the link is a secret, shown only when asked for by name", async () => {
    const fs = withToken();
    const got = await consoleRun(["status"], { fs, runner: host(fs).runner });
    expect(got.out).toContain("foxden console link");
    expect(got.out).not.toContain(TOKEN);
    const json = await consoleRun(["--json"], { fs, runner: host(fs).runner });
    expect(JSON.stringify(json.doc)).not.toContain(TOKEN);
    // A box whose Admin has no token is not pointed at a link that does not exist.
    const bare = box();
    expect((await consoleRun(["status"], { fs: bare, runner: host(bare).runner })).out).not.toContain("console link");
  });

  test("refuses plainly where Admin is not installed, and where its .env holds no token", async () => {
    const none = box({ admin: false });
    const noAdmin = await consoleRun(["link", "--json"], { fs: none, runner: host(none).runner });
    expect(noAdmin.code).toBe(3);
    expect(noAdmin.doc).toMatchObject({ ok: false, adminInstalled: false });

    const fs = box();
    const noToken = await consoleRun(["link", "--json"], { fs, runner: host(fs).runner });
    expect(noToken.code).toBe(3);
    expect(noToken.doc!.error).toContain("has no setup link: its .env holds no ADMIN_SETUP_TOKEN");
    expect(noToken.doc!.hints).toEqual(["foxden init --products admin   run again on this box: it makes the token and keeps every value already set"]);
  });

  // A standalone Arctic has no Admin: its own /signin?setup= link is the way in, and before this the operator had to
  // ssh in and read ARCTIC_SETUP_TOKEN off the .env to get past Arctic's first screen.
  test("with no Admin on the box it prints the installed product's own setup link, from the token the product checks", async () => {
    const fs = new FakeFs();
    fs.seed("/opt/recall/.env", `APP_URL=https://meet.example.com\nARCTIC_SETUP_TOKEN=${TOKEN}\n`, 0o600);
    const h = host(fs);
    const got = await consoleRun(["link"], { fs, runner: h.runner });
    expect(got.code).toBe(0);
    expect(got.out).toContain("Open this link to create Arctic's first account (you become its Owner):");
    expect(got.out).toContain(`https://meet.example.com/signin?setup=${TOKEN}`);
    expect(h.calls).toEqual([]);
    const json = await consoleRun(["link", "--json"], { fs, runner: h.runner });
    expect(json.doc).toMatchObject({ ok: true, link: `https://meet.example.com/signin?setup=${TOKEN}`, links: [{ product: "recall" }] });
  });

  test("beside Admin, a product that signs in through it points at Admin's link instead of offering its own first account", async () => {
    const fs = withToken();
    fs.seed("/opt/library/.env", `BASE_URL=https://library.example.com\nLIBRARY_SETUP_TOKEN=${TOKEN}\n`, 0o600);
    const got = await consoleRun(["link", "--product", "library"], { fs, runner: host(fs).runner });
    expect(got.code).toBe(0);
    expect(got.out).toContain("signs people in through Admin");
    expect(got.out).toContain("sign in to Admin as its owner");
    expect(got.out).not.toContain("first account");
  });

  test("--product names one product's link, even beside Admin, and refuses one that is not installed", async () => {
    const fs = withToken();
    fs.seed("/opt/recall/.env", `APP_URL=https://meet.example.com\nARCTIC_SETUP_TOKEN=${TOKEN}\n`, 0o600);
    const got = await consoleRun(["link", "--product", "recall", "--json"], { fs, runner: host(fs).runner });
    expect(got.doc).toMatchObject({ ok: true, link: `https://meet.example.com/signin?setup=${TOKEN}` });
    const missing = await consoleRun(["link", "--product", "corsac", "--json"], { fs, runner: host(fs).runner });
    expect(missing.code).toBe(3);
    expect(missing.doc!.error).toContain("corsac is not installed");
  });

});

describe("console off", () => {
  test("stops and removes the service, its socket and its key, takes both keys out of Admin's .env and recreates it", async () => {
    const fs = box();
    const h = host(fs);
    await consoleRun(["on", "--yes", "--json"], { fs, runner: h.runner });
    h.calls.length = 0;
    const dry = await consoleRun(["off", "--dry-run", "--json"], { fs, runner: h.runner });
    expect((dry.doc!.plan as { steps: string[] }).steps).toHaveLength(5);
    const unasked = await consoleRun(["off", "--json"], { fs, runner: h.runner });
    expect(unasked.code).toBe(2);
    expect(unasked.doc).toMatchObject({ needsConfirmation: true });
    expect(await fs.exists(CONTROL_KEY_PATH)).toBe(true);

    h.calls.length = 0;
    const got = await consoleRun(["off", "--yes", "--json"], { fs, runner: h.runner });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ changed: true, state: "off", key: false, service: { installed: false, active: false, socket: null }, admin: { wired: false } });
    for (const gone of [CONTROL_UNIT_PATH, CONTROL_KEY_PATH, CONTROL_SOCKET_PATH]) expect(await fs.exists(gone)).toBe(false);
    const env = await adminEnv(fs);
    expect(env.has("FOXDEN_CONTROL_SOCKET")).toBe(false);
    expect(env.has("FOXDEN_CONTROL_KEY")).toBe(false);
    expect(await fs.readFile(`${ADMIN_DIR}/.env`)).not.toContain(NEW_KEY);
    expect(h.calls.map((c) => c.slice(0, 3).join(" ")).filter((c) => c.startsWith("systemctl d"))).toEqual([`systemctl disable --now`, "systemctl daemon-reload"]);
    expect(h.calls.filter((c) => c.includes("up"))).toHaveLength(1);

    const again = await consoleRun(["off", "--yes"], { fs, runner: h.runner });
    expect(again.code).toBe(0);
    expect(again.err).toContain("Already off");
    expect((await consoleRun(["off", "--yes", "--json"], { fs, runner: h.runner })).doc).toMatchObject({ changed: false, state: "off" });
  });

  test("works where Admin is gone, and says so when Admin could not be recreated", async () => {
    const fs = box();
    const h = host(fs);
    await consoleRun(["on", "--yes", "--json"], { fs, runner: h.runner });
    await fs.unlink(`${ADMIN_DIR}/.env`);
    // No Admin to recreate, so nothing to confirm.
    const got = await consoleRun(["off"], { fs, runner: h.runner });
    expect(got.code).toBe(0);
    expect(got.err).toContain("Off. Nothing on this box lets Admin's console change its settings; the CLI still does.");
    expect(await fs.exists(CONTROL_KEY_PATH)).toBe(false);

    const other = box();
    await consoleRun(["on", "--yes", "--json"], { fs: other, runner: host(other).runner });
    const stuck = await consoleRun(["off", "--yes", "--json"], { fs: other, runner: host(other, { failing: "up -d" }).runner });
    expect(stuck.code).toBe(1);
    expect(stuck.doc!.error).toContain("the service is stopped and its key is gone, but docker could not recreate Admin");
    expect(stuck.doc!.hints).toEqual(["foxden restart --product admin   Admin drops the old key when it restarts"]);
    expect(await other.exists(CONTROL_KEY_PATH)).toBe(false);
  });
});

describe("console serve", () => {
  /** A socket that is the test: it keeps the handler and closes when told. */
  function socket(fs: FakeFs) {
    let handle: ((req: ControlRequest) => Promise<ControlResponse>) | null = null;
    let close!: () => void;
    const closed = new Promise<void>((resolve) => (close = resolve));
    let listening!: () => void;
    const up = new Promise<void>((resolve) => (listening = resolve));
    const listen: ConsoleDeps["listen"] = (at, h) => {
      fs.seed(at, "", 0o600);
      handle = h;
      listening();
      return { closed, stop: async () => close() };
    };
    return { listen, up, close, ask: (req: ControlRequest) => handle!(req) };
  }

  test("refuses over SSH, from a binary that is not foxden, without a key, and with a key others can read", async () => {
    const fs = box();
    const h = host(fs);
    const remote = await consoleRun(["serve", "--host", "deploy@203.0.113.7", "--json"], { fs, runner: h.runner, env: { FOXDEN_BIN: BIN } });
    expect(remote.code).toBe(2);
    expect(remote.doc!.error).toContain("it runs on the box, not over SSH");
    const noBin = await consoleRun(["serve", "--json"], { fs, runner: h.runner });
    expect(noBin.code).toBe(3);
    expect(noBin.doc!.error).toContain("started from the installed foxden");
    const noKey = await consoleRun(["serve", "--json"], { fs, runner: h.runner, env: { FOXDEN_BIN: BIN } });
    expect(noKey.code).toBe(3);
    expect(noKey.doc!.error).toContain(`there is no control key at ${CONTROL_KEY_PATH}`);
    expect(noKey.doc!.hints).toEqual(["foxden console on   makes the key and starts the service"]);
    fs.seed(CONTROL_KEY_PATH, "not a key\n", 0o600);
    expect((await consoleRun(["serve", "--json"], { fs, runner: h.runner, env: { FOXDEN_BIN: BIN } })).code).toBe(3);
    fs.seed(CONTROL_KEY_PATH, `${NEW_KEY}\n`, 0o644);
    const open = await consoleRun(["serve", "--json"], { fs, runner: h.runner, env: { FOXDEN_BIN: BIN } });
    expect(open.code).toBe(3);
    expect(open.doc!.error).toContain("can be read by other users on the box (mode 644)");
    expect(await fs.exists(CONTROL_SOCKET_PATH)).toBe(false);
  });

  test("listens at the socket, opens it to Admin's container, answers a signed request and writes it to the host's log", async () => {
    const fs = box();
    fs.seed(CONTROL_KEY_PATH, `${NEW_KEY}\n`, 0o600);
    // What a killed service leaves behind.
    fs.seed(CONTROL_SOCKET_PATH, "stale", 0o600);
    const s = socket(fs);
    const now = 1_800_000_000_000;
    const running = consoleRun(["serve"], { fs, runner: host(fs).runner, env: { FOXDEN_BIN: BIN }, listen: s.listen, now: () => now, newId: () => "job1" });
    await s.up;
    expect(fs.unlinked).toContain(CONTROL_SOCKET_PATH);
    // chmod is the last thing before it waits; let it land.
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(fs.modeOf(CONTROL_SOCKET_PATH)).toBe(0o666);
    for (const dir of ["/run/foxden", "/var/log/foxden", "/var/lib/foxden/control"]) expect(await fs.exists(dir)).toBe(true);

    const info = await s.ask(signed("GET", "/v1/info", undefined, { key: NEW_KEY, at: now }));
    expect(info.status).toBe(200);
    expect(info.body).toMatchObject({ ok: true, products: ["fennec", "management"] });
    expect((await s.ask({ method: "GET", path: "/v1/info", body: "", headers: {} })).status).toBe(401);
    expect((await s.ask(signed("POST", "/v1/ops/restart", { params: { product: "nope" } }, { key: NEW_KEY, at: now }))).status).toBe(400);

    s.close();
    const got = await running;
    expect(got.code).toBe(0);
    expect(got.err).toContain(`listening at ${CONTROL_SOCKET_PATH}`);
    const lines = (await fs.readFile(CONTROL_LOG_PATH)).trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines.map((l) => l.kind)).toEqual(["start", "unauthorized", "op"]);
    expect(lines[2]).toMatchObject({ op: "restart", state: "refused" });
    expect(fs.modeOf(CONTROL_LOG_PATH)).toBe(0o600);
    expect(JSON.stringify(lines)).not.toContain(NEW_KEY);
  });

  test("the log of changes is never turned over; the log of reads is, so a page that refreshes cannot fill the disk", async () => {
    const appended: Record<string, number> = {};
    const renames: Array<[string, string]> = [];
    const fs = {
      appendFile: async (target: string) => void (appended[target] = (appended[target] ?? 0) + 1),
      rename: async (from: string, to: string) => void renames.push([from, to]),
    } as unknown as FsPort;
    const log = controlLog(fs);
    for (let i = 0; i < 50_001; i++) await log({ kind: "read", read: "status" });
    await log({ kind: "op", op: "restart" });
    expect(appended).toEqual({ "/var/log/foxden/control-reads.jsonl": 50_001, [CONTROL_LOG_PATH]: 1 });
    expect(renames).toEqual([["/var/log/foxden/control-reads.jsonl", "/var/log/foxden/control-reads.jsonl.1"]]);
  });
});

describe("the words", () => {

  test("a unit file only ever names a plain absolute path", () => {
    for (const bin of ["foxden", "/usr/local/bin/foxden --host evil", "/usr/bin/foxden\nExecStartPost=/bin/sh", "/opt/$(id)/foxden"]) {
      expect(() => controlUnit(bin)).toThrow("not a path foxden will put in a unit file");
    }
    expect(controlUnit("/opt/foxden/bin/foxden")).toContain("ExecStart=/opt/foxden/bin/foxden console serve");
  });
});
