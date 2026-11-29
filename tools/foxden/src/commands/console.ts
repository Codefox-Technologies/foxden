/**
 * `foxden console`: whether Codefox Admin's console may change this server's settings, and the switch for it.
 *
 * Every server setting can be changed in two places, and both are the same thing: the CLI, and Admin's console,
 * which asks a small service on the box to run this same binary's commands from a fixed list
 * (`src/control/`). The files on the box stay the one truth. This command is the switch:
 *
 *   console          which it is
 *   console on       make the control key, install and start the service, give Admin the socket and the key
 *   console off      stop the service, remove its unit and its key, take both keys out of Admin's `.env`
 *   console serve    the service itself: what the systemd unit runs, never a person
 *   console link     the setup link again: Admin's (it signs the first owner in), or, with no Admin on the box,
 *                    each product's own (the address that creates its first account); --product names one
 *
 * It is off until an operator turns it on; no install and no update turns it on. On, Admin's app holds the control
 * key, so whoever takes over Admin can ask for whatever the service offers: what that is, and what it never is, is
 * `control/ops.ts` and `control/web-keys.ts`.
 *
 * Every side effect crosses the runner or the box's `FsPort` as argv; listening is `adapters/control-socket.ts`.
 * No key is printed or put in argv.
 */
import { randomBytes } from "node:crypto";
import { listenUnix, type ListenUnix } from "../adapters/control-socket.ts";
import {
  ADMIN_KEY_KEY,
  ADMIN_SOCKET_KEY,
  CONTROL_CONFIG_HOME,
  CONTROL_KEY_PATH,
  CONTROL_KEY_SHAPE,
  CONTROL_LOG_DIR,
  CONTROL_LOG_PATH,
  CONTROL_RUN_DIR,
  CONTROL_SOCKET_PATH,
  CONTROL_UNIT,
  CONTROL_UNIT_PATH,
} from "../control/contract.ts";
import { createControlService } from "../control/handler.ts";
import { effectiveValue } from "../env/parse.ts";
import { publicOriginKey } from "../manifest/keys.ts";
import { seedEnv, writeEnv } from "../env/seed.ts";
import type { FsPort } from "../ports/fs.ts";
import { QUICK_TIMEOUT_MS, type CommandRunner } from "../ports/runner.ts";
import { productOrRefuse } from "../product.ts";
import { splitProduct } from "../product-flag.ts";
import { presentComposeFiles } from "../stack/compose.ts";
import { clackAsk, confirmGate } from "../term/ask.ts";
import { processCapabilities, type Capabilities, type Env } from "../term/capabilities.ts";
import { emitJson, failJson, help, note } from "../term/json.ts";
import { paint } from "../term/render.ts";
import { sleep as defaultSleep } from "../term/sleep.ts";
import { emitHelp, flagFailure, truncateArg, wantsHelp } from "../term/usage.ts";
import { VERSION } from "../version.ts";
import type { OperateDeps } from "./deps.ts";
import { installedOn, recreateAll, type Installed } from "./domain.ts";
import { refuseOnLaptop } from "./laptop.ts";
import { withRunnerGuard } from "./runner-failure.ts";
import { isFoxdenBinary } from "./self-update.ts";
import { adminHinted } from "./init/select-products.ts";

const USAGE = [
  "foxden console: usage: foxden console [on | off | status | link] [--bin <path>] [--yes] [--dry-run] [--verbose] [--json]",
  "  foxden console        whether server actions from Admin are on (--verbose adds the service, key and Admin lines)",
  "  foxden console on     let it: a small service on the box runs foxden's own commands, from a fixed list, when Admin asks",
  "  foxden console off    stop that service and take its key away from Admin",
  "  foxden console serve  the service itself; systemd runs it, a person does not",
  "  foxden console link   the setup link again: Admin's, which signs the first owner in, or with no Admin on the box",
  "                        the product's own, which creates its first account (--product <id> names one)",
  "",
  "  Off until you turn it on. While it is on, Admin's app holds a key to the service, so someone who can change",
  "  settings in Admin can change them on this server. It never restores a backup, installs a product, replaces",
  "  this binary or reads a secret; database passwords, session secrets and the updater's keys stay CLI only.",
  `  Every request is written to ${CONTROL_LOG_PATH} on the box. --bin names the foxden on the box, if it is not`,
  "  /usr/local/bin/foxden.",
].join("\n");

/** The one product the control service exists for; doctor's `admin-control` row reads it too. */
export const ADMIN_ID = "management";
const DEFAULT_BIN = "/usr/local/bin/foxden";
/** What may stand in a unit file's `ExecStart`: an absolute path of plain characters, no space to split on. */
const BIN_SHAPE = /^\/[A-Za-z0-9._/-]+$/;
/** The log of reads is the busy one (a page that refreshes asks every few seconds), so it alone is turned over. */
const READS_LOG_PATH = `${CONTROL_LOG_DIR}/control-reads.jsonl`;
const READS_LOG_LINES = 50_000;
/** Mode of the socket file. Admin's app runs as its own user inside its container, so the file must be open to
 * connect to; the signature on each request is the gate, not the file's permission. */
const SOCKET_MODE = 0o666;

export interface ConsoleDeps extends OperateDeps {
  /** Test seam: the control key `on` makes. */
  randomKey?: () => string;
  /** Test seam: the socket `serve` listens on. */
  listen?: ListenUnix;
  /** Test seam: the wait between looks for the socket after the service starts. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  newId?: () => string;
}

/** The unit systemd runs. `KillMode=process`: stopping or restarting the service ends the service, not a change it
 * started, so an update that is half way through is left to finish rather than cut off mid-recreate. */
export function controlUnit(bin: string): string {
  if (!BIN_SHAPE.test(bin)) throw new Error(`"${bin}" is not a path foxden will put in a unit file`);
  return [
    "[Unit]",
    "Description=foxden control service: lets Codefox Admin's console change this server's settings",
    "After=network.target docker.service",
    "",
    "[Service]",
    "Type=simple",
    `ExecStart=${bin} console serve`,
    "Environment=HOME=/root",
    "Environment=FOXDEN_LOCAL=1",
    // Its own config home: a box root once pointed at another server with `foxden connect` must not have that
    // connection folded into the service's own command line.
    `Environment=XDG_CONFIG_HOME=${CONTROL_CONFIG_HOME}`,
    "Restart=on-failure",
    "RestartSec=5",
    "KillMode=process",
    "",
    "[Install]",
    "WantedBy=multi-user.target",
    "",
  ].join("\n");
}

export async function run(args: string[], deps: ConsoleDeps): Promise<number> {
  return withRunnerGuard("foxden console", args, deps.caps ?? processCapabilities(args, deps.env ?? {}), () => runConsole(args, deps));
}

interface Ctx {
  caps: Capabilities;
  env: Env;
  json: boolean;
  fs: FsPort;
  runner: CommandRunner;
  deps: ConsoleDeps;
  host: string | null;
  args: readonly string[];
}

function flagValue(args: readonly string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

async function runConsole(args: string[], deps: ConsoleDeps): Promise<number> {
  const env: Env = deps.env ?? {};
  const caps: Capabilities = deps.caps ?? processCapabilities(args, env);
  if (wantsHelp(args)) return emitHelp(args, "console", USAGE, caps);
  const badFlag = flagFailure("foxden console", args, caps, { boolean: ["--dry-run", "--yes", "-y", "--verbose"], valued: ["--bin"], positionals: () => 1 });
  if (badFlag !== null) return badFlag;
  const json = args.includes("--json");
  const product = productOrRefuse(args, caps, env);
  if (!product) return 2;
  const verb = product.rest.find((a, i) => !a.startsWith("-") && product.rest[i - 1] !== "--bin");
  if (verb !== undefined && !["on", "off", "status", "serve", "link"].includes(verb)) {
    return failJson(json, `foxden console: unknown verb "${truncateArg(verb)}": on, off, status or link.\n  → foxden console --help   what each does`, { caps });
  }
  const refused = refuseOnLaptop({
    command: "foxden console",
    verb: "lets the console change the settings of",
    target: product.target,
    injectedRunner: deps.runner !== undefined,
    json,
    platform: deps.platform ?? caps.platform,
    caps,
    env,
  });
  if (refused !== null) return refused;
  const ctx: Ctx = { caps, env, json, fs: deps.fs ?? product.target.fs, runner: deps.runner ?? product.target.runner, deps, host: product.target.host, args };
  if (verb === "serve") return serve(ctx);
  if (verb === "on") return on(ctx);
  if (verb === "off") return off(ctx);
  if (verb === "link") return link(ctx);
  return status(ctx);
}

async function readKey(fs: FsPort): Promise<string | null> {
  if (!(await fs.exists(CONTROL_KEY_PATH))) return null;
  const key = (await fs.readFile(CONTROL_KEY_PATH)).trim();
  return CONTROL_KEY_SHAPE.test(key) ? key : null;
}

interface State {
  admin: Installed | null;
  /** Admin's compose file on the box mounts the socket and passes the two keys. */
  composeReady: boolean;
  key: string | null;
  unitInstalled: boolean;
  active: boolean;
  socket: boolean;
  /** Admin's `.env` names the socket and holds this box's key. */
  wired: boolean;
  /** Admin's `.env` holds either key at all: what `off` has to take out. */
  held: boolean;
}

async function readState(ctx: Pick<Ctx, "fs" | "runner">): Promise<State> {
  const { fs, runner } = ctx;
  const installed = await installedOn(fs);
  const admin = installed.find((p) => p.manifest.id === ADMIN_ID) ?? null;
  let composeReady = false;
  if (admin !== null) {
    const files = await presentComposeFiles(fs, admin.manifest.installDir, admin.manifest);
    for (const file of files.present) {
      if ((await fs.readFile(`${admin.manifest.installDir}/${file}`)).includes(ADMIN_SOCKET_KEY)) composeReady = true;
    }
  }
  const key = await readKey(fs);
  const unitInstalled = await fs.exists(CONTROL_UNIT_PATH);
  const isActive = unitInstalled ? await runner.run(["systemctl", "is-active", CONTROL_UNIT], { timeoutMs: QUICK_TIMEOUT_MS }).catch(() => null) : null;
  const socketValue = effectiveValue(admin?.env.get(ADMIN_SOCKET_KEY) ?? "").trim();
  const keyValue = effectiveValue(admin?.env.get(ADMIN_KEY_KEY) ?? "").trim();
  return {
    admin,
    composeReady,
    key,
    unitInstalled,
    active: isActive !== null && isActive.code === 0 && isActive.stdout.trim() === "active",
    socket: await fs.exists(CONTROL_SOCKET_PATH),
    wired: key !== null && socketValue === CONTROL_SOCKET_PATH && keyValue === key,
    held: socketValue !== "" || keyValue !== "",
  };
}

type Word = "on" | "off" | "partly on";

function stateWord(s: State): Word {
  if (s.active && s.wired && s.socket) return "on";
  return s.unitInstalled || s.key !== null || s.held ? "partly on" : "off";
}

function stateJson(s: State): Record<string, unknown> {
  return {
    state: stateWord(s),
    service: { unit: CONTROL_UNIT, installed: s.unitInstalled, active: s.active, socket: s.socket ? CONTROL_SOCKET_PATH : null },
    key: s.key !== null,
    admin: { installed: s.admin !== null, wired: s.wired, composeReady: s.composeReady },
    log: CONTROL_LOG_PATH,
  };
}

async function status(ctx: Ctx): Promise<number> {
  const { caps, json } = ctx;
  const s = await readState(ctx);
  const word = stateWord(s);
  if (json) {
    emitJson(stateJson(s));
    return 0;
  }
  const lines = [`  Server actions from Admin: ${paint(caps, word, word === "on" ? "ok" : word === "off" ? "dim" : "warn")}`];
  // The service, key and Admin lines are reference detail: drawn when something is half done (a person acts on them) or asked for.
  if (word === "partly on" || (word !== "off" && ctx.args.includes("--verbose"))) {
    lines.push(
      `  service  ${s.unitInstalled ? (s.active ? "running" : "installed, not running") : "not installed"}${s.socket ? "" : ", no socket yet"}`,
      `  key      ${s.key !== null ? "made" : "none"}`,
      `  Admin    ${s.admin === null ? "not installed on this box" : s.wired ? "holds the key" : "does not hold the key"}`,
    );
  }
  lines.push(
    "",
    word === "on"
      ? "  → foxden console off   stop it, and take the key away from Admin"
      : word === "off"
        ? "  → foxden console on    let Admin's console change settings here"
        : "  → foxden console on    finish turning it on (or `foxden console off` to undo what is there)",
    ...(s.admin !== null && adminSetupLink(s.admin) !== null ? ["  → foxden console link  Admin's setup link again: it signs the first owner in"] : []),
  );
  help(lines.join("\n"), caps);
  return 0;
}

/** A product's setup link, from what its `.env` on the box holds: its public origin and the token `init` made (the
 * very value the product checks). Null when either is missing (installed before setup links, or a blank origin). */
export function setupLinkOf(product: Installed): string | null {
  const setup = product.manifest.setupLink;
  const originKey = publicOriginKey(product.manifest);
  if (setup === undefined || originKey === null) return null;
  const origin = effectiveValue(product.env.get(originKey) ?? "").trim().replace(/\/+$/, "");
  const token = effectiveValue(product.env.get(setup.tokenKey) ?? "").trim();
  return origin === "" || token === "" ? null : `${origin}${setup.path}${token}`;
}

/** Admin's setup link (`setupLinkOf` for Admin); doctor and status point at it. */
export function adminSetupLink(admin: Installed): string | null {
  return setupLinkOf(admin);
}

/** Was a product named (`--product` or FOXDEN_PRODUCT), rather than left to the default? */
function productNamed(args: readonly string[], env: Env): boolean {
  return args.some((a) => a === "--product" || a.startsWith("--product=")) || Boolean(env.FOXDEN_PRODUCT);
}

/** The link the hand-over printed, again. It carries a secret, so it is printed only when asked for by name, never as
 * part of `status`, and never written anywhere. With Admin on the box it is Admin's (it signs the owner in, and every
 * product signs in through it); without Admin it is each installed product's own (a standalone Arctic's
 * `/signin?setup=`); `--product <id>` names one. */
async function link(ctx: Ctx): Promise<number> {
  const { caps, json, fs } = ctx;
  const where = ctx.host ?? "this box";
  const installed = await installedOn(fs);
  const admin = installed.find((p) => p.manifest.id === ADMIN_ID) ?? null;
  if (productNamed(ctx.args, ctx.env)) {
    const flagged = ctx.args.some((a) => a === "--product" || a.startsWith("--product="));
    const id = flagged ? splitProduct(ctx.args).id : ctx.env.FOXDEN_PRODUCT!;
    const product = installed.find((p) => p.manifest.id === id) ?? null;
    if (product === null) {
      return failJson(json, `foxden console: ${id} is not installed on ${where}, so it has no setup link.`, { caps, code: 3 });
    }
    // Beside Admin a product signs people in through it, and its own setup link only asks for that sign-in: Admin's
    // link is the one that starts everything (Library's offered to "create its first account").
    if (admin !== null && product !== admin && adminHinted(product.manifest.id) && !json) {
      help(`  ${product.manifest.name} signs people in through Admin, so its first manager is whoever signs in first as the Owner.`, caps);
      return printLinks(ctx, [admin]);
    }
    return printLinks(ctx, [product]);
  }
  if (admin !== null) return printLinks(ctx, [admin]);
  const own = installed.filter((p) => p.manifest.setupLink !== undefined);
  if (own.length === 0) {
    return failJson(json, `foxden console: Codefox Admin is not installed on ${where}, and no product here has a setup link.
  → foxden init --products admin   install it first`, {
      caps,
      code: 3,
      extra: { adminInstalled: false },
    });
  }
  return printLinks(ctx, own);
}

async function printLinks(ctx: Ctx, products: readonly Installed[]): Promise<number> {
  const { caps, json } = ctx;
  const where = ctx.host ?? "this box";
  const found = products.map((p) => ({ product: p, url: setupLinkOf(p) }));
  const missing = found.find((f) => f.url === null);
  if (missing !== undefined) {
    const m = missing.product.manifest;
    const isAdmin = m.id === ADMIN_ID;
    const flag = isAdmin ? "admin" : m.id;
    return failJson(
      json,
      `foxden console: ${isAdmin ? "Admin" : m.name} on ${where} has no setup link: its .env holds no ${m.setupLink?.tokenKey ?? "setup token"}.\n` +
        `  → foxden init --products ${flag}   run again on this box: it makes the token and keeps every value already set`,
      { caps, code: 3, extra: { adminInstalled: isAdmin || undefined } },
    );
  }
  const links = found.map((f) => ({ product: f.product.manifest.id, link: f.url! }));
  if (json) {
    emitJson({ link: links[0]!.link, ...(links.length > 1 || links[0]!.product !== ADMIN_ID ? { links } : {}) });
    return 0;
  }
  const lines: string[] = [];
  for (const { product, url } of found) {
    if (product.manifest.id === ADMIN_ID) {
      lines.push(
        "  Open this link to sign in to Admin as its owner:",
        `      ${paint(caps, url!, "accent")}`,
        paint(caps, "      Keep it private. It works until someone has signed in another way (an email link, Google or Microsoft); after that, sign in on Admin's own page.", "dim"),
      );
    } else {
      lines.push(
        `  Open this link to create ${product.manifest.name}'s first account (you become its Owner):`,
        `      ${paint(caps, url!, "accent")}`,
        paint(caps, `      Keep it private (${product.manifest.setupLink!.tokenKey} in its .env). Once someone can manage it, it opens nothing.`, "dim"),
      );
    }
  }
  help(lines.join("\n"), caps);
  return 0;
}

/** The foxden on the box, for the unit to run: the one named, this one when it is the box's own, else the place the
 * installer puts it. Null when there is none. */
async function binOnBox(ctx: Ctx): Promise<{ bin: string } | { error: string }> {
  const named = flagValue(ctx.args, "--bin");
  const own = ctx.host === null && ctx.caps.execPath !== undefined && isFoxdenBinary(ctx.caps.execPath) ? ctx.caps.execPath : undefined;
  const bin = named ?? own ?? DEFAULT_BIN;
  if (!BIN_SHAPE.test(bin)) return { error: `foxden console: --bin "${truncateArg(bin)}" is not an absolute path of plain characters.` };
  if (!(await ctx.fs.exists(bin))) {
    return {
      error:
        `foxden console: there is no foxden at ${bin} on ${ctx.host ?? "this box"}. The service runs on the box itself, so the box needs its own copy.\n` +
        "  → on the box: curl -fsSL https://admin.codefox.ai/cli | bash   then run this again\n" +
        "  → foxden console on --bin <path>   if it is installed somewhere else",
    };
  }
  // An older foxden has no `console serve`: the unit would start and fail every five seconds.
  const knows = await ctx.runner.run([bin, "console", "serve", "--help"], { timeoutMs: QUICK_TIMEOUT_MS });
  if (knows.code !== 0) {
    return {
      error:
        `foxden console: the foxden at ${bin} on ${ctx.host ?? "this box"} is older than this one and has no control service.\n` +
        "  → on the box: foxden self-update   then run this again",
    };
  }
  return { bin };
}

async function on(ctx: Ctx): Promise<number> {
  const { caps, json, fs, runner, deps } = ctx;
  const where = ctx.host ?? "this box";
  const dryRun = ctx.args.includes("--dry-run");
  const before = await readState(ctx);
  if (before.admin === null) {
    return failJson(
      json,
      `foxden console: Codefox Admin is not installed on ${where}, and the console is Admin's.\n  → foxden init --products admin   install it first`,
      { caps, code: 3, extra: { adminInstalled: false } },
    );
  }
  const admin = before.admin;
  if (!before.composeReady) {
    return failJson(
      json,
      `foxden console: Admin's stack files on ${where} are from before the console could reach the box: they do not hand it the socket.\n  → foxden update --product admin   brings the files that do, then run this again`,
      { caps, code: 3, extra: { composeReady: false } },
    );
  }
  const systemd = await runner.run(["systemctl", "--version"], { timeoutMs: QUICK_TIMEOUT_MS }).catch(() => null);
  if (systemd === null || systemd.code !== 0) {
    return failJson(json, `foxden console: ${where} has no systemd, which is what keeps the service running.`, { caps, code: 3 });
  }
  const found = await binOnBox(ctx);
  if ("error" in found) return failJson(json, found.error, { caps, code: 3 });
  const unit = controlUnit(found.bin);
  const unitChanged = !before.unitInstalled || (await fs.readFile(CONTROL_UNIT_PATH)) !== unit;
  const needsStart = !before.active || !before.socket || unitChanged || before.key === null;
  const steps = [
    ...(before.key === null ? [`make the control key (${CONTROL_KEY_PATH}, readable by root only)`] : []),
    ...(unitChanged ? [`install the service (${CONTROL_UNIT}, running ${found.bin} console serve)`] : []),
    ...(needsStart ? ["start the service"] : []),
    ...(!before.wired ? [`give Admin the socket and the key (${ADMIN_SOCKET_KEY}, ${ADMIN_KEY_KEY} in its .env)`, "recreate Admin, so it is down for a moment"] : []),
  ];
  const plan = { state: stateWord(before), steps, bin: found.bin, socket: CONTROL_SOCKET_PATH, log: CONTROL_LOG_PATH };
  if (steps.length === 0) {
    if (json) emitJson({ changed: false, ...stateJson(before) });
    else note(`Already on: Admin's console can change settings on ${where}.`, undefined, caps);
    return 0;
  }
  if (!json) {
    note("", undefined, caps);
    note(`Let Admin's console change settings on ${where}:`, undefined, caps);
    for (const step of steps) note(`  ${step}`, undefined, caps);
    note(paint(caps, "  From then on, someone who can change settings in Admin can change them on this server.", "dim"), undefined, caps);
    note(paint(caps, `  Every request is written to ${CONTROL_LOG_PATH}. Undo it with: foxden console off`, "dim"), undefined, caps);
  }
  if (dryRun) {
    if (json) emitJson({ dryRun: true, plan });
    else note("foxden console: dry run: nothing was changed.", undefined, caps);
    return 0;
  }
  if (!caps.yes) {
    const gate = await confirmGate({
      canAsk: caps.interactive && !json,
      ask: deps.ask ?? clackAsk,
      question: "Turn it on?",
      initialValue: false,
      declined: "foxden console: nothing was changed.",
      json,
      caps,
      refusal: `foxden console: this lets Admin's console change settings on ${where}, and recreates Admin`,
      extra: { plan },
    });
    if (gate !== "go") return gate;
  }

  // The key first: the service refuses to start without one.
  let key = before.key;
  if (key === null) {
    key = (deps.randomKey ?? (() => randomBytes(32).toString("hex")))();
    const dir = CONTROL_KEY_PATH.slice(0, CONTROL_KEY_PATH.lastIndexOf("/"));
    await fs.mkdir(dir, 0o700);
    await fs.writeFileAtomic(CONTROL_KEY_PATH, `${key}\n`, 0o600);
  }
  // A service that is already running on this unit and this key is left running: restarting it would forget a
  // change it is in the middle of.
  if (needsStart) {
    try {
      if (unitChanged) {
        await fs.writeFileAtomic(CONTROL_UNIT_PATH, unit, 0o644);
        await must(runner, ["systemctl", "daemon-reload"], "systemd could not read the new unit");
      }
      await must(runner, ["systemctl", "enable", CONTROL_UNIT], "systemd could not enable the service");
      await must(runner, ["systemctl", "restart", CONTROL_UNIT], "the service could not be started");
    } catch (err) {
      if (!(err instanceof ConsoleError)) throw err;
      return failJson(json, `foxden console: ${err.message}. Admin was not changed.\n  → foxden console off   undo what was installed`, { caps, code: 1, extra: { changed: true } });
    }
  }
  // The socket is the service saying it is up: Admin is only pointed at it once it is there.
  const sleep = deps.sleep ?? defaultSleep;
  let listening = false;
  for (let i = 0; i < 20 && !listening; i++) {
    listening = await fs.exists(CONTROL_SOCKET_PATH);
    if (!listening) await sleep(250);
  }
  if (!listening) {
    return failJson(
      json,
      `foxden console: the service was started but is not listening at ${CONTROL_SOCKET_PATH}. Admin was not changed.\n` +
        `  → on the box: journalctl -u ${CONTROL_UNIT} -n 30   says why\n` +
        "  → foxden console off   undo what was installed",
      { caps, code: 1, extra: { changed: true } },
    );
  }
  if (!before.wired) {
    await seedEnv(fs, `${admin.manifest.installDir}/.env`, [
      { key: ADMIN_SOCKET_KEY, value: CONTROL_SOCKET_PATH },
      { key: ADMIN_KEY_KEY, value: key },
    ]);
    try {
      await recreateAll(runner, fs, [admin.manifest]);
    } catch (err) {
      return failJson(json, `foxden console: ${(err as Error).message}.\n  → foxden console on   run it again: what is already done is left as it is`, { caps, code: 1, extra: { changed: true } });
    }
  }
  const after = await readState(ctx);
  if (json) {
    emitJson({ changed: true, ...stateJson(after) });
    return 0;
  }
  note("", undefined, caps);
  note(`On. Admin's console can now change settings on ${where}; the key was not shown or copied anywhere else.`, undefined, caps);
  note("  → foxden console off   stop it, and take the key away from Admin", undefined, caps);
  return 0;
}

async function must(runner: CommandRunner, argv: string[], what: string): Promise<void> {
  const res = await runner.run(argv, { timeoutMs: QUICK_TIMEOUT_MS * 2 });
  if (res.code !== 0) {
    const said = (res.stderr || res.stdout).trim().split("\n").slice(-2).join(" ");
    throw new ConsoleError(said ? `${what} (systemd said: ${said})` : what);
  }
}

class ConsoleError extends Error {}

async function off(ctx: Ctx): Promise<number> {
  const { caps, json, fs, runner, deps } = ctx;
  const where = ctx.host ?? "this box";
  const dryRun = ctx.args.includes("--dry-run");
  const before = await readState(ctx);
  const steps = [
    ...(before.unitInstalled ? [`stop and remove the service (${CONTROL_UNIT})`] : []),
    ...(before.socket ? ["remove its socket"] : []),
    ...(before.key !== null || (await fs.exists(CONTROL_KEY_PATH)) ? [`remove the control key (${CONTROL_KEY_PATH})`] : []),
    ...(before.held && before.admin !== null ? [`take ${ADMIN_SOCKET_KEY} and ${ADMIN_KEY_KEY} out of Admin's .env`, "recreate Admin, so it is down for a moment"] : []),
  ];
  const plan = { state: stateWord(before), steps };
  if (steps.length === 0) {
    if (json) emitJson({ changed: false, ...stateJson(before) });
    else note(`Already off: nothing on ${where} lets Admin's console change its settings.`, undefined, caps);
    return 0;
  }
  if (!json) {
    note("", undefined, caps);
    note(`Stop Admin's console changing settings on ${where}:`, undefined, caps);
    for (const step of steps) note(`  ${step}`, undefined, caps);
    note(paint(caps, `  The log of what was asked stays at ${CONTROL_LOG_PATH}.`, "dim"), undefined, caps);
  }
  if (dryRun) {
    if (json) emitJson({ dryRun: true, plan });
    else note("foxden console: dry run: nothing was changed.", undefined, caps);
    return 0;
  }
  const recreates = before.held && before.admin !== null;
  if (recreates && !caps.yes) {
    const gate = await confirmGate({
      canAsk: caps.interactive && !json,
      ask: deps.ask ?? clackAsk,
      question: "Turn it off?",
      initialValue: true,
      declined: "foxden console: nothing was changed.",
      json,
      caps,
      refusal: `foxden console: this recreates Admin on ${where}`,
      extra: { plan },
    });
    if (gate !== "go") return gate;
  }
  // The service first, so nothing answers while the rest is taken apart. A box where it never ran has nothing to
  // stop, and that is not a failure.
  if (before.unitInstalled) {
    await runner.run(["systemctl", "disable", "--now", CONTROL_UNIT], { timeoutMs: QUICK_TIMEOUT_MS * 2 }).catch(() => null);
    await fs.unlink(CONTROL_UNIT_PATH);
    await runner.run(["systemctl", "daemon-reload"], { timeoutMs: QUICK_TIMEOUT_MS * 2 }).catch(() => null);
  }
  await fs.unlink(CONTROL_SOCKET_PATH);
  await fs.unlink(CONTROL_KEY_PATH);
  if (recreates) {
    const admin = before.admin!;
    await writeEnv(fs, `${admin.manifest.installDir}/.env`, [], [ADMIN_SOCKET_KEY, ADMIN_KEY_KEY]);
    try {
      await recreateAll(runner, fs, [admin.manifest]);
    } catch (err) {
      return failJson(
        json,
        `foxden console: the service is stopped and its key is gone, but ${(err as Error).message}.\n  → foxden restart --product admin   Admin drops the old key when it restarts`,
        { caps, code: 1, extra: { changed: true } },
      );
    }
  }
  const after = await readState(ctx);
  if (json) {
    emitJson({ changed: true, ...stateJson(after) });
    return 0;
  }
  note("", undefined, caps);
  note(`Off. Nothing on ${where} lets Admin's console change its settings; the CLI still does.`, undefined, caps);
  return 0;
}

/** One line onto the end of a log. A filesystem with no append (a test's, or a box reached over SSH) reads and
 * rewrites. */
async function appendLine(fs: FsPort, path: string, line: string): Promise<void> {
  if (fs.appendFile) return fs.appendFile(path, line, 0o600);
  const before = (await fs.exists(path)) ? await fs.readFile(path) : "";
  await fs.writeFile(path, before + line, 0o600);
}

/** The host's log: changes, refusals and strangers in one file that is never turned over; reads in a second that
 * is, so a page that refreshes cannot fill the disk or push a change out of the record. */
export function controlLog(fs: FsPort): (line: Record<string, unknown>) => Promise<void> {
  let reads = 0;
  return async (line) => {
    const text = `${JSON.stringify(line)}\n`;
    if (line.kind !== "read") return appendLine(fs, CONTROL_LOG_PATH, text);
    if (reads >= READS_LOG_LINES) {
      await fs.rename(READS_LOG_PATH, `${READS_LOG_PATH}.1`);
      reads = 0;
    }
    reads++;
    return appendLine(fs, READS_LOG_PATH, text);
  };
}

async function serve(ctx: Ctx): Promise<number> {
  const { caps, env, json, fs, runner, deps } = ctx;
  if (ctx.host !== null) {
    return failJson(json, "foxden console: serve is the service itself, and it runs on the box, not over SSH.\n  → foxden console on   installs and starts it there", { caps });
  }
  const bin = caps.execPath !== undefined && isFoxdenBinary(caps.execPath) ? caps.execPath : env.FOXDEN_BIN;
  if (bin === undefined || bin === "") {
    return failJson(json, "foxden console: serve runs foxden's own commands, so it has to be started from the installed foxden.", { caps, code: 3 });
  }
  const key = await readKey(fs);
  if (key === null) {
    return failJson(json, `foxden console: there is no control key at ${CONTROL_KEY_PATH}, so the service has nobody to answer.\n  → foxden console on   makes the key and starts the service`, { caps, code: 3 });
  }
  // Root only, or the key is anyone's on the box.
  const mode = (await fs.stat(CONTROL_KEY_PATH)).mode & 0o777;
  if ((mode & 0o077) !== 0) {
    return failJson(json, `foxden console: ${CONTROL_KEY_PATH} can be read by other users on the box (mode ${mode.toString(8)}), so it is not a secret.\n  → chmod 600 ${CONTROL_KEY_PATH}`, { caps, code: 3 });
  }
  await fs.mkdir(CONTROL_RUN_DIR, 0o755);
  await fs.mkdir(CONTROL_LOG_DIR, 0o700);
  await fs.mkdir(CONTROL_CONFIG_HOME, 0o700);
  // What a killed service leaves behind: a socket file nothing listens on, which the next listen would trip over.
  await fs.unlink(CONTROL_SOCKET_PATH);
  const log = controlLog(fs);
  const service = createControlService({
    key,
    bin,
    version: VERSION,
    runner,
    fs,
    now: deps.now ?? Date.now,
    newId: deps.newId ?? (() => randomBytes(12).toString("hex")),
    log,
  });
  const server = (deps.listen ?? listenUnix)(CONTROL_SOCKET_PATH, service.handle);
  await fs.chmod(CONTROL_SOCKET_PATH, SOCKET_MODE);
  await log({ at: new Date((deps.now ?? Date.now)()).toISOString(), kind: "start", version: VERSION }).catch(() => undefined);
  note(`foxden console: listening at ${CONTROL_SOCKET_PATH}`, undefined, caps);
  await server.closed;
  return 0;
}
