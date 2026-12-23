/**
 * The suite container's process supervisor: every product's processes in one container, each still its own product.
 *
 * `packages/shared/src/jobs/app-launcher.mjs` runs one product's processes so they live and die together, and a
 * container restart brings them back. Here eight products share one container, so a restart of the container would
 * take every product down for one product's crash. This supervisor keeps each program on its own instead:
 *
 * - A program that exits on its own is started again after a backoff (1 s, doubling to 30 s, back to 1 s once it has
 *   stayed up a minute). Only that program restarts; every other product keeps serving.
 * - A program's `before` steps (a product's migrations) run to completion first, as the product's `migrate` service
 *   did, and are tried again with the same backoff until they succeed. The program never starts on a schema it
 *   has not migrated.
 * - Each program runs as its product's own user (`user`, from /etc/passwd), so one product cannot read another's
 *   files, and gets only its own environment: the environment its product image declared (`imageEnv`), its env
 *   files (`envFiles`, read here as root, never readable by another product's user) and its own `env`. Nothing of
 *   the supervisor's environment passes through except the few keys in PASS_THROUGH.
 * - Keys named `MIGRATE_<KEY>` in a program's environment belong to its `before` steps alone: a step sees each as
 *   `<KEY>` (the migration's owner login as DATABASE_URL), and the program itself never sees them, so a product's
 *   running app holds its own narrower login and never its schema owner's, as with the separate `migrate` service.
 * - `requires` names a file the program needs (its product's env file): without it the program is not run, so a box
 *   runs exactly the products it has env files for. `owns` names directories handed to the program's user before
 *   its first start (what a product's `docker-entrypoint.sh` chown did), so a volume made by an older image or by
 *   root is the product's own.
 * - A program marked `once` runs to completion: exit 0 and it is done (and counts as ready), anything else and it
 *   is tried again. For a step that waits on other programs (a demo's seed that needs a product's web server up).
 * - The table's own `env` (beside `programs`) is laid under every program's env files and `env`: what every product
 *   reads the same, such as a demo's organisation and person.
 * - `heapMb` caps the program's V8 heap (`--max-old-space-size`, prepended to NODE_OPTIONS), so one product's leak
 *   meets its own ceiling and restarts, instead of growing until the kernel kills the container. Under the
 *   container's own memory limit the kernel's OOM killer picks a process, never the container: every program gets
 *   oom_score_adj +500 (raising a score needs no privilege; lowering one would need CAP_SYS_RESOURCE, which Docker
 *   does not grant), so the kernel kills the product that grew, never the supervisor, which starts it again.
 *   The table's `budget` says what every program may hold at its ceiling (`memoryBudget`); at start the supervisor
 *   says that total against the container's own limit, and warns when the caps no longer fit inside it.
 * - SIGTERM or SIGINT stops every program (SIGTERM, then SIGKILL after its `grace`), and the supervisor exits 0
 *   once all have gone. A program is signalled once the programs that wait on it (`after`) have stopped, so a worker
 *   draining its last job keeps the web app and Admin it calls; none waits more than a minute for its dependents.
 * - Each program leads its own process group, so a signal reaches every process it started (a `sh -c` or `npm`
 *   wrapper's children too), and whatever a program leaves running when it exits is killed with it. A program that
 *   cannot start, however spawn fails, is that program's failure: it backs off and the others keep running.
 *   Docker's `init: true` is PID 1 and reaps strays.
 * - A program's `health` is an http(s) address that must answer 2xx, or `tcp://host:port`, which is ready once a
 *   TCP connection succeeds (a database, which speaks no HTTP). `after` makes a program wait until the programs it
 *   names are ready, and stop before them, so a product and its `before` migrations start only once its database
 *   answers.
 * - Every line a program writes is prefixed with its name, so `docker logs` still says which product spoke.
 * - Products call each other over loopback. A row's `publicOrigin` names the env key holding that product's public
 *   origin (APP_ORIGIN, BASE_URL), read from its own env files, with `publicPath` when nginx sends only that path of
 *   the origin to this program (a base path in the origin itself counts), `loopbackPort` when it listens elsewhere
 *   than PORT, and `privatePaths` for paths nginx keeps to itself, which stay on the public way. With the table's `loopback`
 *   on, every program gets those routes (SUITE_LOOPBACK_ORIGINS) and `loopback.module` preloaded
 *   (loopback-fetch.mjs), so one product's `fetch` to another stays inside the container.
 * - Ports are held. Every program listens above 1024 as an ordinary user, so without this any of them could take a
 *   neighbour's port in the seconds that one restarts, and receive its visitors, their cookies and the other
 *   products' signed calls. The ports of a row's `listens` are opened here, before any program runs, and stay open
 *   for the container's life; a program is handed its own (held-port.mjs), never another's. Node cannot keep a
 *   listening socket without also accepting on it, so the process Docker starts opens them, hands them to a second
 *   copy of itself, which is the supervisor, and only passes signals on. `listens` is for a Node program that `command`
 *   starts directly.
 * - One program can be restarted on request, its neighbours untouched: `node supervisor.mjs restart <program>`
 *   (what `foxden restart` runs through `docker exec`) drops `restart.<program>` in the control directory
 *   (CONTROL_DIR) and sends the supervisor SIGHUP. On SIGHUP the supervisor takes every such file: a running program
 *   is stopped (SIGTERM, SIGKILL after its `grace`) and started again at once, its `before` steps first; one waiting
 *   out a backoff starts now. The status file carries the supervisor's pid for this.
 * - The status file counts `failures` in a row, a failed `before` step included, which `restarts` leaves out: roll.sh
 *   gives up on a new build by it. It also carries each running program's pid and start time beside its restart count, so
 *   `node supervisor.mjs report` (and healthcheck.mjs) can say, read-only, how much memory each program holds now:
 *   the resident memory of every process in the program's group, read from /proc (Linux only; elsewhere unknown).
 *
 * The program table is JSON (`programs.json` in this directory is the production table; a deployment can mount its
 * own). Strings in it may name the container's environment as `${VAR}` or `${VAR:-default}`, resolved once at start;
 * a program whose `enabled` resolves to "0", "false", "off" or "" is skipped.
 *
 * Plain Node, built-ins only: it runs with bare `node` before any product's code loads.
 */
import { spawn } from "node:child_process";
import { connect, createServer } from "node:net";
import { readFileSync, writeFileSync, mkdirSync, renameSync, readdirSync, unlinkSync } from "node:fs";

import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseHeld } from "./held-port.mjs";

/** Sets a process's OOM score adjustment; quietly does nothing where it may not (not root, no /proc). */
export function setOomScore(pid, score) {
  try {
    writeFileSync(`/proc/${pid}/oom_score_adj`, String(score));
    return true;
  } catch {
    return false;
  }
}
/** The keys of the supervisor's own environment every program inherits; everything else comes from the table. */
export const PASS_THROUGH = ["PATH", "TZ", "LANG", "LC_ALL"];

/** Every program's oom_score_adj: above the supervisor's 0, so memory pressure ends a product, not the supervisor. */
export const PROGRAM_OOM_SCORE = 500;

/** What a program whose port is held loads to listen on it. */
export const HELD_PORT_MODULE = fileURLToPath(new URL("./held-port.mjs", import.meta.url));

/** The first descriptor a held socket gets in a process that is handed some: after stdin, stdout and stderr. */
const FIRST_HELD_FD = 3;

/** Where a restart request is left for the supervisor to take on SIGHUP. */
export const CONTROL_DIR = "/run/foxden-suite/control";

/** The status file the supervisor keeps and healthcheck.mjs reads. */
export const STATUS_FILE = "/run/foxden-suite/status.json";

/** A program name a request may carry: the table's own spelling, nothing that could be a path. */
const PROGRAM_NAME = /^[a-z0-9][a-z0-9-]*$/;

/** The prefix of the keys only a program's `before` steps see (as the key without it). */
export const MIGRATE_PREFIX = "MIGRATE_";

const BACKOFF_START_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;
/** A program that ran at least this long before exiting starts its next backoff from the beginning. */
const STABLE_AFTER_MS = 60_000;

/** `${VAR}` and `${VAR:-default}` in `text`, from `env`. A `${VAR}` with no value and no default is an error. */
export function interpolate(text, env) {
  return text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(:-([^}]*))?\}/g, (_, name, hasDefault, fallback) => {
    const value = env[name];
    if (value !== undefined && value !== "") return value;
    if (hasDefault !== undefined) return fallback;
    throw new Error(`\${${name}} has no value and no default`);
  });
}

/** Every string inside `value` (objects and arrays included) interpolated from `env`. */
export function interpolateDeep(value, env) {
  if (typeof value === "string") return interpolate(value, env);
  if (Array.isArray(value)) return value.map((v) => interpolateDeep(v, env));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, interpolateDeep(v, env)]));
  }
  return value;
}

/**
 * A `.env` file as Compose reads one: `KEY=value` per line, `#` comments, an optional `export `, single quotes
 * literal, double quotes with `\n`, `\t`, `\"` and `\\` escapes, and an unquoted value cut at ` #`.
 */
export function parseEnvFile(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const [, key, rest] = m;
    let value;
    if (rest.startsWith("'")) {
      const end = rest.indexOf("'", 1);
      value = end === -1 ? rest.slice(1) : rest.slice(1, end);
    } else if (rest.startsWith('"')) {
      let i = 1;
      value = "";
      for (; i < rest.length && rest[i] !== '"'; i++) {
        if (rest[i] === "\\" && i + 1 < rest.length) {
          const next = rest[++i];
          value += next === "n" ? "\n" : next === "t" ? "\t" : next;
        } else {
          value += rest[i];
        }
      }
    } else {
      value = rest.replace(/\s+#.*$/, "").trim();
    }
    out[key] = value;
  }
  return out;
}

/** The uid, gid and home of `user` from a passwd file's text, or null. */
export function lookupUser(passwdText, user) {
  for (const line of passwdText.split("\n")) {
    const f = line.split(":");
    if (f.length >= 7 && f[0] === user) return { uid: Number(f[2]), gid: Number(f[3]), home: f[5] };
  }
  return null;
}

/** NODE_OPTIONS with the heap cap in front, unless the options already set one. */
export function withHeapCap(nodeOptions, heapMb) {
  const current = (nodeOptions ?? "").trim();
  if (!heapMb || /--max-old-space-size[= ]/.test(current)) return current;
  return `--max-old-space-size=${heapMb}${current ? " " + current : ""}`;
}

/** NODE_OPTIONS with `module` preloaded (`--import`), once. */
export function withImport(nodeOptions, module) {
  const current = (nodeOptions ?? "").trim();
  if (!module || current.includes(`--import=${module}`)) return current;
  return `${current ? current + " " : ""}--import=${module}`;
}

/**
 * Opens every port and resolves to `{ port, fd, close }` for each. The sockets listen, so nothing else can bind their
 * ports, and stay so for as long as any process holds a copy of the descriptor.
 */
export async function openPorts(ports, host = "0.0.0.0") {
  const open = [];
  for (const port of ports) {
    const server = createServer((socket) => socket.destroy());
    await new Promise((done, fail) => {
      server.once("error", fail);
      server.listen({ port, host }, done);
    });
    open.push({ port, fd: server._handle.fd, close: () => server.close() });
  }
  return open;
}

/** `<port>=<fd>` for each port, as a process handed their sockets in this order finds them (held-port.mjs reads it). */
const heldEnv = (ports) => ports.map((port, i) => `${port}=${FIRST_HELD_FD + i}`).join(",");

/** True once a TCP connection to `host`:`port` succeeds within `timeoutMs`. `connectImpl` is the tests' seam. */
export function tcpReady(host, port, { connectImpl = connect, timeoutMs = 5_000 } = {}) {
  return new Promise((done) => {
    let socket;
    try {
      socket = connectImpl({ host, port, timeout: timeoutMs });
    } catch {
      return done(false);
    }
    const end = (ok) => {
      socket.destroy();
      done(ok);
    };
    socket.once("connect", () => end(true));
    socket.once("timeout", () => end(false));
    socket.once("error", () => end(false));
  });
}

/**
 * The table's memory budget in MB (the owner's ruling): what its programs may hold at once with each at its ceiling. A program
 * counts its heap cap (`heapMb`, none for a program that is not Node) plus the table's `budget.programMb`, what a
 * Node process holds outside its old-space cap (young space, code, native buffers, Node itself); a program's
 * `budget.children` add what the children it starts may hold (Library's document readers: how many at once, and
 * each one's data limit); the supervisor adds `budget.supervisorMb`. Disabled programs count nothing, and with
 * `running` only the programs named in it count. Strings are read from `env` as the supervisor reads them.
 */
export function memoryBudget(table, { env = {}, running } = {}) {
  const spec = interpolateDeep(table, env);
  const budget = spec.budget ?? {};
  const programMb = Number(budget.programMb ?? 0);
  const children = new Map();
  for (const c of budget.children ?? []) children.set(c.program, (children.get(c.program) ?? 0) + Number(c.count) * Number(c.eachMb));
  const rows = [];
  for (const p of spec.programs ?? []) {
    if (isOff(p.enabled) || (running && !running.has(p.name))) continue;
    const heapMb = p.heapMb === undefined || p.heapMb === "" ? 0 : Number(p.heapMb);
    const childrenMb = children.get(p.name) ?? 0;
    rows.push({ name: p.name, heapMb, programMb, childrenMb, totalMb: heapMb + programMb + childrenMb });
  }
  const supervisorMb = Number(budget.supervisorMb ?? 0);
  return { rows, supervisorMb, totalMb: supervisorMb + rows.reduce((sum, r) => sum + r.totalMb, 0) };
}

/** Megabytes from a Compose memory size (`6g`, `5632m`, `512k`, bytes when bare), or null when it is not one. */
export function composeSizeMb(text) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([bkmg]?)b?\s*$/i.exec(String(text ?? ""));
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2].toLowerCase();
  return Math.floor(unit === "g" ? n * 1024 : unit === "m" ? n : unit === "k" ? n / 1024 : n / 1024 / 1024);
}

/** The container's memory limit in MB from its cgroup (v2, then v1), or null when it has none or none is readable. */
export function containerLimitMb(read) {
  for (const path of ["/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"]) {
    const text = read(path)?.trim();
    if (!text || text === "max") continue;
    const bytes = Number(text);
    // cgroup v1 says "no limit" with a number near 2^63.
    if (Number.isFinite(bytes) && bytes > 0 && bytes < 2 ** 50) return Math.floor(bytes / 1024 / 1024);
  }
  return null;
}

/** The startup line about the budget: what the programs may hold, against the container's limit where it has one. */
export function budgetLine(budget, limitMb) {
  const heap = budget.rows.reduce((sum, r) => sum + r.heapMb, 0);
  const children = budget.rows.reduce((sum, r) => sum + r.childrenMb, 0);
  const parts = `heap caps ${heap} MB, ${budget.rows.length} x ${budget.rows[0]?.programMb ?? 0} MB beside them, children ${children} MB, supervisor ${budget.supervisorMb} MB`;
  if (limitMb === null) return `memory: ${budget.totalMb} MB at every ceiling (${parts}); the container has no limit`;
  if (budget.totalMb <= limitMb) return `memory: ${budget.totalMb} MB at every ceiling (${parts}), inside the container's ${limitMb} MB`;
  return `memory: ${budget.totalMb} MB at every ceiling (${parts}) is over the container's ${limitMb} MB: the kernel will end a program before it meets its own cap. Lower a SUITE_<PROGRAM>_HEAP_MB or raise SUITE_MEMORY`;
}

/** Whether a program's `health` answers: `tcp://host:port` by a connection, anything else by a 2xx fetch. */
export async function probeHealth(health, { fetchImpl, connectImpl }) {
  if (health.startsWith("tcp://")) {
    const url = new URL(health);
    return tcpReady(url.hostname.replace(/^\[|\]$/g, ""), Number(url.port), { connectImpl });
  }
  if (!fetchImpl) return true;
  const r = await fetchImpl(health, { signal: AbortSignal.timeout(5_000) });
  return r.ok;
}

/** The delay before restart number `attempt` (0-based). */
export function backoffMs(attempt) {
  return Math.min(BACKOFF_MAX_MS, BACKOFF_START_MS * 2 ** Math.max(0, attempt));
}

function isOff(value) {
  return value === undefined ? false : ["0", "false", "off", "no", ""].includes(String(value).trim().toLowerCase());
}

/**
 * The table as it will run: interpolated, disabled programs dropped, each program's environment and identity
 * resolved. `read` reads a file (null when it does not exist); `env` is the supervisor's environment.
 */
export function resolvePrograms(table, { env, read, log = () => {} }) {
  const spec = interpolateDeep(table, env);
  const passwd = read("/etc/passwd") ?? "";
  const names = new Set();
  const programs = [];
  for (const p of spec.programs ?? []) {
    if (!p.name || !p.command) throw new Error(`a program needs a name and a command: ${JSON.stringify(p)}`);
    if (names.has(p.name)) throw new Error(`two programs are named ${p.name}`);
    names.add(p.name);
    if (isOff(p.enabled)) continue;
    if (p.requires && read(p.requires) === null) {
      log(`${p.name} is not run: ${p.requires} is missing`);
      continue;
    }

    let identity = null;
    if (p.user) {
      identity = lookupUser(passwd, p.user);
      if (!identity) throw new Error(`${p.name}: no user ${p.user} in /etc/passwd`);
    }

    const base = {};
    for (const key of PASS_THROUGH) if (env[key] !== undefined) base[key] = env[key];
    if (p.imageEnv) {
      const text = read(p.imageEnv);
      if (text === null) throw new Error(`${p.name}: ${p.imageEnv} is missing`);
      Object.assign(base, JSON.parse(text));
    }
    Object.assign(base, spec.env ?? {});
    for (const file of p.envFiles ?? []) {
      const optional = file.startsWith("?");
      const path = optional ? file.slice(1) : file;
      const text = read(path);
      if (text === null) {
        if (optional) continue;
        throw new Error(`${p.name}: env file ${path} is missing`);
      }
      Object.assign(base, parseEnvFile(text));
    }
    Object.assign(base, p.env ?? {});
    if (identity) {
      base.HOME = identity.home;
      base.USER = p.user;
    }
    const heapMb = p.heapMb === undefined || p.heapMb === "" ? undefined : Number(p.heapMb);
    if (heapMb !== undefined && !(Number.isInteger(heapMb) && heapMb > 0)) throw new Error(`${p.name}: heapMb must be a whole number of MB, not ${p.heapMb}`);
    const nodeOptions = withHeapCap(base.NODE_OPTIONS, heapMb);
    if (nodeOptions) base.NODE_OPTIONS = nodeOptions;

    const listens = (p.listens ?? []).map(Number);
    for (const port of listens) {
      if (!(Number.isInteger(port) && port > 0 && port < 65536)) throw new Error(`${p.name}: listens must name ports, not ${JSON.stringify(p.listens)}`);
      if (programs.some((q) => q.listens.includes(port))) throw new Error(`${p.name}: port ${port} is another program's`);
    }

    // The migration's own keys: out of the program's environment, into its steps' under their plain names.
    const own = {};
    const migrate = {};
    for (const [key, value] of Object.entries(base)) {
      if (key.startsWith(MIGRATE_PREFIX) && key.length > MIGRATE_PREFIX.length) migrate[key.slice(MIGRATE_PREFIX.length)] = value;
      else own[key] = value;
    }

    const step = (s, i) => ({
      name: `${p.name}:${s.name ?? `before-${i + 1}`}`,
      command: s.command,
      args: s.args ?? [],
      cwd: s.cwd ?? p.cwd,
      env: { ...own, ...migrate, ...(s.env ?? {}) },
      identity,
    });
    // Where other products reach this program from: its public origin (plus the path nginx sends here, if only
    // part of the origin is this program's) and the port it listens on.
    let route = null;
    const privateRoutes = [];
    if (p.publicOrigin) {
      const port = String(p.loopbackPort ?? own.PORT ?? "");
      const trim = (path) => String(path).replace(/^\/+|\/+$/g, "");
      try {
        const url = own[p.publicOrigin] ? new URL(own[p.publicOrigin]) : null;
        if (url) {
          // A product served under a path of a shared origin (a base path) owns that path only, never the origin.
          const path = trim(p.publicPath ?? url.pathname);
          if (/^[1-9][0-9]*$/.test(port)) route = { from: `${url.origin}${path ? `/${path}` : ""}`, to: `http://127.0.0.1:${port}` };
          // Paths nginx keeps to itself (`allow 127.0.0.1; deny all`) go the public way, so nginx still decides them.
          for (const hidden of p.privatePaths ?? []) privateRoutes.push(`${url.origin}/${trim(hidden)}`);
        }
      } catch {
        log(`${p.name}: ${p.publicOrigin} is not a URL, so other products reach it the long way`);
      }
    }
    programs.push({
      name: p.name,
      command: p.command,
      args: p.args ?? [],
      cwd: p.cwd,
      env: own,
      identity,
      owns: p.owns ?? [],
      listens,
      grace: Number(p.grace ?? 25_000),
      before: (p.before ?? []).map(step),
      after: p.after ?? [],
      health: p.health ?? null,
      once: p.once === true || p.once === "true",
      route,
      privateRoutes,
    });
  }
  const loopback = spec.loopback ?? {};
  if (loopback.module && !isOff(loopback.enabled)) {
    const map = {};
    const ports = new Map();
    for (const { route } of programs) {
      if (!route) continue;
      if (ports.has(route.from) && ports.get(route.from) !== route.to) {
        log(`${route.from} is two programs' public address, so neither is reached over loopback`);
        ports.set(route.from, null);
        continue;
      }
      ports.set(route.from, route.to);
    }
    for (const [from, to] of ports) if (to) map[from] = to;
    for (const { privateRoutes } of programs) for (const from of privateRoutes) map[from] = null;
    if (Object.values(map).some((to) => to !== null)) {
      const json = JSON.stringify(map);
      for (const p of programs) {
        for (const env of [p.env, ...p.before.map((s) => s.env)]) {
          env.SUITE_LOOPBACK_ORIGINS = json;
          env.NODE_OPTIONS = withImport(env.NODE_OPTIONS, loopback.module);
        }
      }
    }
  }
  for (const p of programs) {
    for (const dep of p.after) {
      if (!programs.some((q) => q.name === dep)) throw new Error(`${p.name} waits for ${dep}, which is not running`);
    }
  }
  return programs;
}

/** Writes every complete line of a stream with `prefix` in front. */
function prefixLines(stream, prefix, out) {
  let partial = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    const text = partial + chunk;
    const lines = text.split("\n");
    partial = lines.pop();
    for (const line of lines) out.write(`${prefix}${line}\n`);
  });
  stream.on("end", () => {
    if (partial) out.write(`${prefix}${partial}\n`);
    partial = "";
  });
}

/**
 * Runs `programs` (from `resolvePrograms`) until a signal stops them, and resolves to the exit code to leave with.
 * `spawnImpl`, `signalsFrom`, `log`, `stdout`, `stderr`, `now`, `setTimer`, `fetchImpl` and `connectImpl` are the seams the tests use.
 */
export function supervise(programs, opts = {}) {
  const {
    spawnImpl = spawn,
    signalsFrom = process,
    log = (line) => process.stdout.write(`suite | ${line}\n`),
    stdout = process.stdout,
    stderr = process.stderr,
    now = () => Date.now(),
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (t) => clearTimeout(t),
    fetchImpl = globalThis.fetch,
    connectImpl = connect,
    statusFile = null,
    controlDir = null,
    pid = process.pid,
    healthPollMs = 2_000,
    oomScore = () => {},
    killImpl = (pid, sig) => process.kill(pid, sig),
    drainMs = 2_000,
    stopOrderCapMs = 60_000,
    held = new Map(),
  } = opts;
  const width = Math.max(...programs.map((p) => p.name.length), 5);
  const label = (name) => `${name.split(":")[0].padEnd(width)} | `;

  return new Promise((resolve) => {
    let stopping = false;
    const state = new Map(
      programs.map((p) => [p.name, { phase: "waiting", restarts: 0, attempt: 0, ready: false, proc: null, timer: null, healthTimer: null }]),
    );
    const live = new Set();

    const writeStatus = () => {
      if (!statusFile) return;
      const doc = { pid, programs: Object.fromEntries([...state].map(([name, s]) => [name, { phase: s.phase, restarts: s.restarts, failures: s.attempt, ready: s.ready, pid: s.proc?.pid ?? null, startedAt: s.startedAt ?? null }])) };
      try {
        mkdirSync(dirname(statusFile), { recursive: true });
        writeFileSync(`${statusFile}.tmp`, JSON.stringify(doc));
        renameSync(`${statusFile}.tmp`, statusFile);
      } catch (err) {
        log(`could not write ${statusFile}: ${err.message}`);
      }
    };

    /**
     * Signals every process a program started, not only the one it spawned: each program leads its own process
     * group (`detached`), so a `sh -c` or `npm` wrapper's children get the signal too. True while any is alive.
     */
    const signalGroup = (proc, sig) => {
      if (proc.pid === undefined) return false;
      try {
        killImpl(-proc.pid, sig);
        return true;
      } catch (err) {
        if (err.code === "ESRCH") return false;
        try {
          proc.kill(sig);
          return true;
        } catch {
          return false;
        }
      }
    };

    /**
     * Starts `spec` and calls `onEnd(code, signal)` exactly once: when it has exited and its output is drained
     * (or `drainMs` after it exited, when something it left behind still holds its output open), or when it could
     * not start at all, whether spawn threw or reported an `error` with no exit after it.
     */
    const launch = (spec, onEnd) => {
      const options = { cwd: spec.cwd, env: spec.env, stdio: ["ignore", "pipe", "pipe"], detached: true };
      if (spec.identity) {
        options.uid = spec.identity.uid;
        options.gid = spec.identity.gid;
      }
      // Its own held ports, and nobody else's: every other descriptor here is closed in the program.
      const ports = (spec.listens ?? []).filter((port) => held.has(port));
      if (ports.length > 0) {
        options.stdio.push(...ports.map((port) => held.get(port)));
        options.env = { ...spec.env, SUITE_PORT_FDS: heldEnv(ports), NODE_OPTIONS: withImport(spec.env.NODE_OPTIONS, HELD_PORT_MODULE) };
      }
      let proc;
      try {
        proc = spawnImpl(spec.command, spec.args, options);
      } catch (err) {
        // Some failures (ENOTDIR, E2BIG, EPERM, ...) throw instead of emitting `error`: one product's bad cwd or
        // oversized env value is that product's failure, never the supervisor's.
        log(`${spec.name} could not start: ${err.message}`);
        const never = { pid: undefined, exitCode: 127, signalCode: null, kill: () => false };
        queueMicrotask(() => onEnd(127, null));
        return never;
      }
      live.add(proc);
      // The kernel's choice under memory pressure is a product, never the supervisor that restarts it.
      if (proc.pid !== undefined) oomScore(proc.pid, PROGRAM_OOM_SCORE);
      let ended = false;
      let drain = null;
      const end = (code, signal) => {
        if (ended) return;
        ended = true;
        if (drain) clearTimer(drain);
        live.delete(proc);
        onEnd(code, signal);
      };
      proc.on("error", (err) => {
        log(`${spec.name} could not start: ${err.message}`);
        // A process that never started emits no exit; one that did is ended by its own `exit`.
        if (proc.pid === undefined) end(127, null);
      });
      proc.on("exit", (code, signal) => {
        // The program is over. Anything it left running (a wrapper's child) would hold its port and its output:
        // the group goes with it, and the end waits for the output to drain only so long.
        signalGroup(proc, "SIGKILL");
        drain = setTimer(() => end(code, signal), drainMs);
      });
      proc.on("close", (code, signal) => end(code, signal));
      if (proc.stdout) prefixLines(proc.stdout, label(spec.name), stdout);
      if (proc.stderr) prefixLines(proc.stderr, label(spec.name), stderr);
      return proc;
    };

    /** Runs one step to its end: resolves to its exit code (non-zero when it could not start or was signalled). */
    const runStep = (spec) =>
      new Promise((done) => {
        launch(spec, (code, signal) => done(code === 0 ? 0 : (code ?? (signal ? 128 : 1))));
      });

    const finishIfDone = () => {
      if (stopping) signalReady();
      if (!stopping || live.size > 0) return;
      for (const s of state.values()) {
        if (s.timer) clearTimer(s.timer);
        if (s.healthTimer) clearTimer(s.healthTimer);
      }
      for (const [sig, fn] of handlers) signalsFrom.off(sig, fn);
      writeStatus();
      resolve(0);
    };

    const schedule = (p, s, why) => {
      const delay = backoffMs(s.attempt);
      s.attempt += 1;
      s.phase = "backoff";
      writeStatus();
      log(`${p.name} ${why}; starting again in ${Math.round(delay / 1000)}s`);
      s.timer = setTimer(() => {
        s.timer = null;
        start(p);
      }, delay);
    };

    const pollHealth = (p, s, proc) => {
      if (!p.health || (!fetchImpl && !p.health.startsWith("tcp://"))) {
        s.ready = true;
        writeStatus();
        return;
      }
      const tick = async () => {
        if (stopping || s.proc !== proc) return;
        let ok = false;
        try {
          ok = await probeHealth(p.health, { fetchImpl, connectImpl });
        } catch {
          ok = false;
        }
        if (stopping || s.proc !== proc) return;
        if (ok !== s.ready) {
          s.ready = ok;
          log(`${p.name} ${ok ? "is ready" : "stopped answering its health check"}`);
          writeStatus();
        }
        s.healthTimer = setTimer(tick, healthPollMs);
      };
      s.healthTimer = setTimer(tick, healthPollMs);
    };

    const waitFor = (p) =>
      new Promise((done) => {
        const check = () => {
          if (stopping) return done(false);
          if (p.after.every((dep) => state.get(dep)?.ready)) return done(true);
          setTimer(check, 500);
        };
        check();
      });

    const start = async (p) => {
      const s = state.get(p.name);
      if (stopping) return;
      if (p.after.length > 0 && !(await waitFor(p))) return;
      if (!s.owned && p.identity && p.owns?.length) {
        // As root, once: every path under each directory that is not the program's user's becomes theirs.
        const { uid, gid } = p.identity;
        for (const dir of p.owns) {
          try {
            mkdirSync(dir, { recursive: true });
          } catch (err) {
            log(`${p.name}: cannot make ${dir}: ${err.message}`);
          }
          const code = await runStep({
            name: `${p.name}:own`,
            command: "find",
            args: [dir, "!", "(", "-user", String(uid), "-group", String(gid), ")", "-exec", "chown", "-h", `${uid}:${gid}`, "{}", "+"],
            cwd: "/",
            env: { PATH: p.env.PATH ?? "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" },
            identity: null,
          });
          if (stopping) return finishIfDone();
          if (code !== 0) return schedule(p, s, `handing ${dir} to its user failed (${code})`);
        }
        s.owned = true;
      }
      for (const step of p.before) {
        if (stopping) return;
        s.phase = "preparing";
        writeStatus();
        const code = await runStep(step);
        if (stopping) return finishIfDone();
        if (code !== 0) return schedule(p, s, `${step.name} failed (${code})`);
      }
      if (stopping) return finishIfDone();
      const startedAt = now();
      const proc = launch(p, (code, signal) => {
        if (s.proc === proc) {
          s.proc = null;
          s.startedAt = null;
        }
        if (s.killTimer) {
          clearTimer(s.killTimer);
          s.killTimer = null;
        }
        if (s.healthTimer) {
          clearTimer(s.healthTimer);
          s.healthTimer = null;
        }
        s.ready = false;
        if (stopping) {
          s.phase = "stopped";
          return finishIfDone();
        }
        if (p.once && code === 0) {
          s.phase = "done";
          s.ready = true;
          log(`${p.name} finished`);
          return writeStatus();
        }
        if (s.restartRequested) {
          // Asked for: back at once, from the start of its backoff, and counted like any other restart.
          s.restartRequested = false;
          s.attempt = 0;
          s.restarts += 1;
          log(`${p.name} stopped (${signal ?? code}); starting again as asked`);
          return start(p);
        }
        if (now() - startedAt >= STABLE_AFTER_MS) s.attempt = 0;
        s.restarts += 1;
        // Only `before` steps run again when the program comes back: a restart migrates again, which is a no-op
        // on a migrated schema and the right thing after a rollback swapped the image.
        schedule(p, s, `exited (${signal ?? code})`);
      });
      s.proc = proc;
      s.startedAt = new Date(startedAt).toISOString();
      s.phase = "running";
      s.ready = false;
      writeStatus();
      if (!p.once) pollHealth(p, s, proc);
    };

    /** Restarts one program on request; every other program keeps running. */
    const restartProgram = (name) => {
      const p = programs.find((q) => q.name === name);
      if (!p) return log(`restart of ${name} refused: no such program is running here`);
      const s = state.get(name);
      if (s.proc && s.proc.exitCode === null && s.proc.signalCode === null) {
        if (s.restartRequested) return;
        s.restartRequested = true;
        log(`restarting ${name} as asked`);
        const proc = s.proc;
        signalGroup(proc, "SIGTERM");
        s.killTimer = setTimer(() => {
          s.killTimer = null;
          if (proc.exitCode === null && proc.signalCode === null) signalGroup(proc, "SIGKILL");
        }, p.grace);
        return;
      }
      if (s.timer) {
        clearTimer(s.timer);
        s.timer = null;
        s.attempt = 0;
        log(`starting ${name} now, as asked`);
        return start(p);
      }
      if (p.once && s.phase === "done") {
        log(`running ${name} again, as asked`);
        return start(p);
      }
      log(`restart of ${name} not needed: it is ${s.phase}`);
    };

    /** Takes every request waiting in the control directory (on SIGHUP). */
    const takeRequests = () => {
      if (stopping || !controlDir) return;
      let names = [];
      try {
        names = readdirSync(controlDir);
      } catch {
        return;
      }
      for (const file of names) {
        const m = /^restart\.(.+)$/.exec(file);
        if (!m) continue;
        try {
          unlinkSync(`${controlDir}/${file}`);
        } catch {
          continue;
        }
        if (PROGRAM_NAME.test(m[1])) restartProgram(m[1]);
      }
    };

    /** SIGTERM to a program's group, then SIGKILL to whatever of it is left after `grace`. */
    const terminate = (proc, grace) => {
      if (!signalGroup(proc, "SIGTERM")) return;
      const t = setTimeout(() => signalGroup(proc, "SIGKILL"), grace);
      t.unref?.();
    };

    // While stopping: the programs not yet sent SIGTERM. A program waits until every program that waits on it
    // (`after`) has stopped, so a worker draining its last job still has the services it calls; none waits longer
    // than `stopOrderCapMs`.
    const unsignalled = new Set();
    const signalReady = () => {
      for (const p of programs.filter((q) => unsignalled.has(q.name))) {
        const dependents = programs.filter((q) => q.after.includes(p.name) && unsignalled.has(q.name));
        const running = programs.filter((q) => q.after.includes(p.name) && state.get(q.name).proc);
        if (dependents.length > 0 || running.length > 0) continue;
        unsignalled.delete(p.name);
        const s = state.get(p.name);
        if (s.proc) terminate(s.proc, p.grace);
      }
    };

    const stop = (why) => {
      if (stopping) return;
      stopping = true;
      log(`stopping every program (${why})`);
      for (const s of state.values()) {
        for (const key of ["timer", "healthTimer", "killTimer"]) {
          if (s[key]) {
            clearTimer(s[key]);
            s[key] = null;
          }
        }
        s.phase = "stopping";
      }
      for (const p of programs) unsignalled.add(p.name);
      // Dependents first, then what they waited on; past the cap, everything left.
      signalReady();
      const cap = setTimeout(() => {
        for (const name of unsignalled) {
          const s = state.get(name);
          if (s.proc) terminate(s.proc, programs.find((p) => p.name === name).grace);
        }
        unsignalled.clear();
      }, stopOrderCapMs);
      cap.unref?.();
      // A `before` step in flight (a migration) gets SIGTERM too, and the longest grace before SIGKILL.
      const longest = Math.max(0, ...programs.map((p) => p.grace));
      for (const proc of live) {
        if (programs.some((p) => state.get(p.name).proc === proc)) continue;
        terminate(proc, longest);
      }
      writeStatus();
      finishIfDone();
    };

    const handlers = [...["SIGTERM", "SIGINT"].map((sig) => [sig, () => stop(sig)]), ["SIGHUP", () => takeRequests()]];
    for (const [sig, fn] of handlers) signalsFrom.on(sig, fn);

    // With nothing enabled the supervisor still stays up (a signal ends it), so the container does not crash-loop.
    if (programs.length === 0) log("no program is enabled; nothing to run");
    writeStatus();
    for (const p of programs) start(p);
  });
}

/** Resident memory in kB from a `/proc/<pid>/status` text (its `VmRSS` line), or null where it has none (a zombie). */
export function parseVmRssKb(statusText) {
  const m = /^VmRSS:\s*(\d+)\s*kB\s*$/m.exec(statusText ?? "");
  return m ? Number(m[1]) : null;
}

/** The process group of a `/proc/<pid>/stat` text, or null. The command name sits in parentheses and may hold any. */
export function parseStatPgrp(statText) {
  const close = (statText ?? "").lastIndexOf(")");
  if (close === -1) return null;
  // After the name: state, ppid, pgrp.
  const fields = statText.slice(close + 2).split(" ");
  const pgrp = Number(fields[2]);
  return Number.isInteger(pgrp) && pgrp > 0 ? pgrp : null;
}

/**
 * The resident memory, in kB, of every process in the groups led by `leaders` (each program leads its own), as
 * a Map of leader to kB. A leader whose group cannot be read is absent. `list` and `read` are the tests' seams over
 * /proc; null where /proc is not there to read (not Linux).
 */
export function groupRssKb(leaders, { list = () => readdirSync("/proc"), read = (path) => readFileSync(path, "utf8") } = {}) {
  let entries;
  try {
    entries = list();
  } catch {
    return null;
  }
  const wanted = new Set(leaders);
  const out = new Map();
  for (const entry of entries) {
    if (!/^[0-9]+$/.test(entry)) continue;
    try {
      const pgrp = parseStatPgrp(read(`/proc/${entry}/stat`));
      if (!wanted.has(pgrp)) continue;
      const kb = parseVmRssKb(read(`/proc/${entry}/status`));
      if (kb !== null) out.set(pgrp, (out.get(pgrp) ?? 0) + kb);
    } catch {
      // A process that ended between the listing and the read.
    }
  }
  return out;
}

/**
 * One row per program from the status document: phase, readiness, restarts, start time, seconds up and resident
 * memory in MB (null when unknown: not running, or no /proc). Read-only; `now` and the /proc seams are the tests'.
 */
export function memoryReport(doc, { now = Date.now(), proc } = {}) {
  const entries = Object.entries(doc?.programs ?? {});
  const leaders = entries.map(([, s]) => s.pid).filter((pid) => Number.isInteger(pid) && pid > 0);
  const rss = leaders.length > 0 ? groupRssKb(leaders, proc) : null;
  return entries.map(([name, s]) => {
    const started = s.startedAt ? Date.parse(s.startedAt) : NaN;
    const kb = rss && Number.isInteger(s.pid) ? rss.get(s.pid) : undefined;
    return {
      name,
      phase: s.phase,
      ready: Boolean(s.ready),
      restarts: s.restarts ?? 0,
      startedAt: s.startedAt ?? null,
      upSeconds: Number.isFinite(started) ? Math.max(0, Math.round((now - started) / 1000)) : null,
      rssMb: kb === undefined ? null : Math.round(kb / 1024),
    };
  });
}

/** The report as lines a person reads: one per program, and the total of what is known. */
export function formatReport(rows) {
  const width = Math.max(5, ...rows.map((r) => r.name.length));
  const lines = rows.map((r) => {
    const rss = r.rssMb === null ? "?" : `${r.rssMb} MB`;
    const up = r.upSeconds === null ? "-" : `${r.upSeconds}s`;
    return `${r.name.padEnd(width)}  ${r.phase.padEnd(9)} rss ${rss.padStart(7)}  up ${up.padStart(8)}  restarts ${r.restarts}`;
  });
  const known = rows.filter((r) => r.rssMb !== null);
  lines.push(`${"total".padEnd(width)}  rss ${known.reduce((sum, r) => sum + r.rssMb, 0)} MB over ${known.length} of ${rows.length} programs`);
  return lines;
}

/**
 * `node supervisor.mjs restart <program>`: leaves the request and wakes the supervisor. Returns the exit code and the
 * line to print. `kill` and the paths are the tests' seams.
 */
export function requestRestart(program, { statusFile = STATUS_FILE, controlDir = CONTROL_DIR, kill = (p, sig) => process.kill(p, sig) } = {}) {
  if (!program || !PROGRAM_NAME.test(program)) return { code: 2, line: `suite | restart needs a program name, not "${program ?? ""}"` };
  let doc;
  try {
    doc = JSON.parse(readFileSync(statusFile, "utf8"));
  } catch (err) {
    return { code: 1, line: `suite | the supervisor has not written ${statusFile} yet (${err.message})` };
  }
  const known = Object.keys(doc.programs ?? {});
  if (!known.includes(program)) {
    return { code: 2, line: `suite | no program ${program} runs here; these do: ${known.join(", ") || "none"}` };
  }
  if (!Number.isInteger(doc.pid) || doc.pid <= 0) return { code: 1, line: `suite | ${statusFile} names no supervisor pid` };
  try {
    mkdirSync(controlDir, { recursive: true, mode: 0o700 });
    writeFileSync(`${controlDir}/restart.${program}`, "");
    kill(doc.pid, "SIGHUP");
  } catch (err) {
    return { code: 1, line: `suite | could not ask the supervisor to restart ${program}: ${err.message}` };
  }
  return { code: 0, line: `suite | asked the supervisor to restart ${program}` };
}

function readOrNull(path) {
  try {
    return readFileSync(path, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === "report") {
  // `node supervisor.mjs report [--json]`: each program's memory, start time and restarts, read-only.
  const file = process.env.SUITE_STATUS_FILE ?? STATUS_FILE;
  let doc;
  try {
    doc = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    process.stderr.write(`suite | the supervisor has not written ${file} yet (${err.message})\n`);
    process.exit(1);
  }
  const rows = memoryReport(doc);
  process.stdout.write(process.argv[3] === "--json" ? `${JSON.stringify(rows)}\n` : `${formatReport(rows).join("\n")}\n`);
  process.exit(0);
} else if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === "restart") {
  const { code, line } = requestRestart(process.argv[3], { statusFile: process.env.SUITE_STATUS_FILE ?? STATUS_FILE });
  (code === 0 ? process.stdout : process.stderr).write(`${line}\n`);
  process.exit(code);
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const tablePath = process.argv[2] ?? process.env.SUITE_PROGRAMS ?? "/etc/foxden-suite/programs.json";
  let programs;
  try {
    programs = resolvePrograms(JSON.parse(readFileSync(tablePath, "utf8")), {
      env: process.env,
      read: readOrNull,
      log: (line) => process.stdout.write(`suite | ${line}\n`),
    });
  } catch (err) {
    process.stderr.write(`suite | cannot read the program table ${tablePath}: ${err.message}\n`);
    process.exit(2);
  }
  const ports = programs.flatMap((p) => p.listens);
  if (ports.length > 0 && process.env.SUITE_HELD_PORTS === undefined) {
    // The process Docker started: open the ports, hand them to the supervisor, and be its messenger from here on.
    let open;
    try {
      open = await openPorts(ports);
    } catch (err) {
      process.stderr.write(`suite | cannot open the programs' ports: ${err.message}\n`);
      process.exit(2);
    }
    const supervisor = spawn(process.execPath, process.argv.slice(1), {
      env: { ...process.env, SUITE_HELD_PORTS: heldEnv(ports) },
      stdio: ["inherit", "inherit", "inherit", ...open.map((o) => o.fd)],
    });
    for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, () => supervisor.kill(sig));
    for (const o of open) o.close();
    process.exit(await new Promise((done) => {
      supervisor.on("error", () => done(1));
      supervisor.on("exit", (code) => done(code ?? 1));
    }));
  }
  const held = parseHeld(process.env.SUITE_HELD_PORTS);
  process.stdout.write(`suite | running ${programs.map((p) => p.name).join(", ") || "nothing"}\n`);
  const budget = memoryBudget(JSON.parse(readFileSync(tablePath, "utf8")), { env: process.env, running: new Set(programs.map((p) => p.name)) });
  process.stdout.write(`suite | ${budgetLine(budget, containerLimitMb(readOrNull))}\n`);
  const code = await supervise(programs, { statusFile: process.env.SUITE_STATUS_FILE ?? STATUS_FILE, controlDir: CONTROL_DIR, oomScore: setOomScore, held });
  process.exit(code);
}
