// The suite supervisor (../supervisor.mjs), with real child processes: `node --test packages/suite/tests/`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createServer } from "node:net";
import { Writable } from "node:stream";
import { readdirSync, readFileSync } from "node:fs";
import {
  backoffMs,
  budgetLine,
  composeSizeMb,
  containerLimitMb,
  formatReport,
  groupRssKb,
  interpolate,
  memoryReport,
  parseStatPgrp,
  parseVmRssKb,
  lookupUser,
  memoryBudget,
  parseEnvFile,
  PASS_THROUGH,
  requestRestart,
  resolvePrograms,
  supervise,
  tcpReady,
  withHeapCap,
  withImport,
} from "../supervisor.mjs";
import { healthyLine } from "../healthcheck.mjs";

const NODE = process.execPath;

function sink() {
  const lines = [];
  let partial = "";
  const stream = new Writable({
    write(chunk, _enc, cb) {
      const parts = (partial + chunk.toString()).split("\n");
      partial = parts.pop();
      lines.push(...parts);
      cb();
    },
  });
  return { stream, lines };
}

const until = async (fn, ms = 10_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("timed out waiting");
};

async function freePort() {
  return await new Promise((resolve) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

/** A program spec as resolvePrograms returns it, running `code` under node. */
function prog(name, code, extra = {}) {
  return { name, command: NODE, args: ["-e", code], cwd: process.cwd(), env: { PATH: process.env.PATH }, identity: null, grace: 2_000, before: [], after: [], health: null, ...extra };
}

test("interpolate takes a value, then the default, and refuses a name with neither", () => {
  assert.equal(interpolate("${A}/${B:-b}", { A: "a" }), "a/b");
  assert.equal(interpolate("${A:-x}", { A: "" }), "x");
  assert.equal(interpolate("no names", {}), "no names");
  assert.throws(() => interpolate("${MISSING}", {}), /MISSING/);
});

test("parseEnvFile reads a .env as Compose does", () => {
  const env = parseEnvFile(
    [
      "# a comment",
      "",
      "PLAIN=value",
      "export EXPORTED=1",
      "SPACED = padded ",
      "CUT=keep # comment",
      "HASH=a#b",
      "SINGLE='lit $ \\n # x'",
      'DOUBLE="line\\nnext \\"q\\" # in"',
      "EMPTY=",
      "not a line",
    ].join("\n"),
  );
  assert.deepEqual(env, {
    PLAIN: "value",
    EXPORTED: "1",
    SPACED: "padded",
    CUT: "keep",
    HASH: "a#b",
    SINGLE: "lit $ \\n # x",
    DOUBLE: 'line\nnext "q" # in',
    EMPTY: "",
  });
});

test("withHeapCap puts the cap first and never overrides one already set", () => {
  assert.equal(withHeapCap(undefined, 512), "--max-old-space-size=512");
  assert.equal(withHeapCap("--enable-source-maps", 256), "--max-old-space-size=256 --enable-source-maps");
  assert.equal(withHeapCap("--max-old-space-size=900", 256), "--max-old-space-size=900");
  assert.equal(withHeapCap("--trace-gc", undefined), "--trace-gc");
});

test("backoff doubles from one second to thirty", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map(backoffMs), [1000, 2000, 4000, 8000, 16000, 30000, 30000]);
});

test("lookupUser reads uid, gid and home", () => {
  const passwd = "root:x:0:0:root:/root:/bin/sh\nfennec:x:10410:10410::/home/fennec:/sbin/nologin\n";
  assert.deepEqual(lookupUser(passwd, "fennec"), { uid: 10410, gid: 10410, home: "/home/fennec" });
  assert.equal(lookupUser(passwd, "nobody"), null);
});

test("resolvePrograms layers the environment and passes nothing else of the supervisor's", () => {
  const files = {
    "/etc/passwd": "fennec:x:10410:10410::/home/fennec:/sbin/nologin\n",
    "/img/fennec.json": JSON.stringify({ NODE_ENV: "production", PORT: "3000", FROM_IMAGE: "1" }),
    "/env/shared.env": "SHARED=1\nPORT=1111\n",
    "/env/fennec.env": "SECRET=fennec-only\nPORT=2222\n",
  };
  const table = {
    programs: [
      {
        name: "fennec",
        user: "fennec",
        cwd: "/app",
        command: "node",
        args: ["server.js"],
        imageEnv: "/img/fennec.json",
        envFiles: ["/env/shared.env", "/env/fennec.env", "?/env/missing.env"],
        env: { PORT: "${FENNEC_PORT:-3010}" },
        heapMb: 384,
        before: [{ name: "migrate", command: "node", args: ["migrate.mjs"], env: { STEP: "1" } }],
      },
      { name: "off", command: "node", enabled: "${OFF_ENABLED:-0}" },
    ],
  };
  const env = { PATH: "/usr/bin", TZ: "UTC", SUPERVISOR_SECRET: "never-passed", FENNEC_PORT: "3010" };
  const [p, ...rest] = resolvePrograms(table, { env, read: (f) => files[f] ?? null });
  assert.equal(rest.length, 0, "a program whose enabled is 0 does not run");
  assert.deepEqual(p.identity, { uid: 10410, gid: 10410, home: "/home/fennec" });
  assert.equal(p.env.PATH, "/usr/bin");
  assert.equal(p.env.TZ, "UTC");
  assert.equal(p.env.SUPERVISOR_SECRET, undefined, "the supervisor's own environment stays its own");
  assert.equal(p.env.FROM_IMAGE, "1");
  assert.equal(p.env.SHARED, "1");
  assert.equal(p.env.SECRET, "fennec-only");
  assert.equal(p.env.PORT, "3010", "the table's env outranks the files, which outrank the image");
  assert.equal(p.env.HOME, "/home/fennec");
  assert.equal(p.env.NODE_OPTIONS, "--max-old-space-size=384");
  assert.equal(p.before[0].name, "fennec:migrate");
  assert.equal(p.before[0].cwd, "/app");
  assert.equal(p.before[0].env.SECRET, "fennec-only");
  assert.equal(p.before[0].env.STEP, "1");
  assert.ok(PASS_THROUGH.includes("PATH"));
});

test("MIGRATE_ keys reach the before steps under their plain names, and never the program", () => {
  const files = {
    "/etc/passwd": "",
    "/env/cape.env": "DATABASE_URL=postgres://cape_app@db/cape\nMIGRATE_DATABASE_URL=postgres://cape@db/cape\nMIGRATE_PGPASSWORD=owner\n",
  };
  const table = {
    programs: [{ name: "cape", command: "node", envFiles: ["/env/cape.env"], before: [{ name: "migrate", command: "node" }] }],
  };
  const [p] = resolvePrograms(table, { env: {}, read: (f) => files[f] ?? null });
  assert.equal(p.env.DATABASE_URL, "postgres://cape_app@db/cape");
  assert.equal(p.env.MIGRATE_DATABASE_URL, undefined);
  assert.equal(p.env.PGPASSWORD, undefined);
  assert.equal(p.before[0].env.DATABASE_URL, "postgres://cape@db/cape");
  assert.equal(p.before[0].env.PGPASSWORD, "owner");
  assert.equal(p.before[0].env.MIGRATE_DATABASE_URL, undefined);
});

test("a program whose required file is missing is not run, and says so", () => {
  const files = { "/etc/passwd": "", "/env/fennec.env": "A=1\n" };
  const said = [];
  const table = {
    programs: [
      { name: "fennec", command: "node", requires: "/env/fennec.env" },
      { name: "pampas", command: "node", requires: "/env/pampas.env" },
    ],
  };
  const programs = resolvePrograms(table, { env: {}, read: (f) => files[f] ?? null, log: (l) => said.push(l) });
  assert.deepEqual(programs.map((p) => p.name), ["fennec"]);
  assert.deepEqual(said, ["pampas is not run: /env/pampas.env is missing"]);
});

test("heapMb comes from the environment as text and must be a whole number", () => {
  const read = (f) => (f === "/etc/passwd" ? "" : null);
  const [p] = resolvePrograms({ programs: [{ name: "a", command: "x", heapMb: "${A_HEAP:-640}" }] }, { env: {}, read });
  assert.equal(p.env.NODE_OPTIONS, "--max-old-space-size=640");
  assert.throws(() => resolvePrograms({ programs: [{ name: "a", command: "x", heapMb: "lots" }] }, { env: {}, read }), /whole number/);
});

test("resolvePrograms refuses a table it cannot run as written", () => {
  const read = (f) => (f === "/etc/passwd" ? "" : null);
  assert.throws(() => resolvePrograms({ programs: [{ name: "a" }] }, { env: {}, read }), /command/);
  assert.throws(() => resolvePrograms({ programs: [{ name: "a", command: "x" }, { name: "a", command: "y" }] }, { env: {}, read }), /two programs/);
  assert.throws(() => resolvePrograms({ programs: [{ name: "a", command: "x", user: "ghost" }] }, { env: {}, read }), /ghost/);
  assert.throws(() => resolvePrograms({ programs: [{ name: "a", command: "x", envFiles: ["/nope.env"] }] }, { env: {}, read }), /nope/);
  assert.throws(() => resolvePrograms({ programs: [{ name: "a", command: "x", after: ["b"] }] }, { env: {}, read }), /waits for b/);
});

test("a program that dies is started again on its own; its neighbour keeps running", async (t) => {
  const signals = new EventEmitter();
  // Whatever an assertion does, nothing this test started outlives it.
  t.after(() => signals.emit("SIGTERM"));
  const out = sink();
  const programs = [
    prog("steady", "console.log('pid', process.pid); setInterval(() => {}, 1000)"),
    prog("flaky", "console.log('up'); setTimeout(() => process.exit(3), 50)"),
  ];
  const done = supervise(programs, { signalsFrom: signals, stdout: out.stream, stderr: out.stream, log: (l) => out.lines.push(`suite | ${l}`) });
  await until(() => out.lines.filter((l) => /^flaky\s+\| up$/.test(l)).length >= 2);
  const steadyPids = out.lines.filter((l) => l.startsWith("steady")).map((l) => l.split(" ").pop());
  assert.equal(new Set(steadyPids).size, 1, "steady started once and was never restarted");
  assert.ok(out.lines.some((l) => /flaky exited \(3\); starting again in 1s/.test(l)));
  signals.emit("SIGTERM");
  assert.equal(await done, 0);
});

test("before steps run first, a failed one is tried again, and the program waits for it", async (t) => {
  const signals = new EventEmitter();
  // Whatever an assertion does, nothing this test started outlives it.
  t.after(() => signals.emit("SIGTERM"));
  const out = sink();
  const marker = `${process.env.TMPDIR ?? "/tmp"}/suite-test-${process.pid}-${Date.now()}`;
  // Fails the first time (no marker yet), succeeds the second.
  const migrate = `const fs=require('fs'); if (!fs.existsSync(${JSON.stringify(marker)})) { fs.writeFileSync(${JSON.stringify(marker)}, ''); console.log('migrate failed'); process.exit(1) } console.log('migrated')`;
  const p = prog("app", "console.log('serving'); setInterval(() => {}, 1000)", {
    before: [{ name: "app:migrate", command: NODE, args: ["-e", migrate], cwd: process.cwd(), env: { PATH: process.env.PATH }, identity: null }],
  });
  const done = supervise([p], { signalsFrom: signals, stdout: out.stream, stderr: out.stream, log: (l) => out.lines.push(`suite | ${l}`), statusFile: `${marker}.json` });
  await until(() => out.lines.some((l) => l.endsWith("| serving")));
  const order = out.lines.filter((l) => /^app\s+\| (migrate failed|migrated|serving)$/.test(l)).map((l) => l.split("| ").pop());
  assert.deepEqual(order, ["migrate failed", "migrated", "serving"]);
  // Counted, so a roll sees a migration that keeps failing (roll.sh gives up on it).
  const { app } = JSON.parse(readFileSync(`${marker}.json`, "utf8")).programs;
  assert.deepEqual([app.failures, app.restarts], [1, 0]);
  signals.emit("SIGINT");
  assert.equal(await done, 0);
  (await import("node:fs")).rmSync(marker, { force: true });
  (await import("node:fs")).rmSync(`${marker}.json`, { force: true });
});

test("a program that waits for another starts once that one answers its health check", async (t) => {
  const signals = new EventEmitter();
  // Whatever an assertion does, nothing this test started outlives it.
  t.after(() => signals.emit("SIGTERM"));
  const out = sink();
  const port = await freePort();
  const server = `setTimeout(() => require('http').createServer((q, r) => r.end('ok')).listen(${port}, '127.0.0.1', () => console.log('listening')), 300)`;
  const programs = [
    prog("admin", server, { health: `http://127.0.0.1:${port}/` }),
    prog("product", "console.log('started'); setInterval(() => {}, 1000)", { after: ["admin"] }),
  ];
  const done = supervise(programs, { signalsFrom: signals, stdout: out.stream, stderr: out.stream, log: (l) => out.lines.push(`suite | ${l}`), healthPollMs: 50 });
  await until(() => out.lines.some((l) => l.endsWith("| started")));
  const iListening = out.lines.findIndex((l) => l.endsWith("| listening"));
  const iReady = out.lines.findIndex((l) => l.includes("admin is ready"));
  const iStarted = out.lines.findIndex((l) => l.endsWith("| started"));
  assert.ok(iListening !== -1 && iListening < iReady && iReady < iStarted, out.lines.join("\n"));
  signals.emit("SIGTERM");
  assert.equal(await done, 0);
});

test("tcpReady is true while something listens and false once nothing does", async () => {
  const server = createServer((c) => c.end());
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  assert.equal(await tcpReady("127.0.0.1", port), true);
  await new Promise((r) => server.close(r));
  assert.equal(await tcpReady("127.0.0.1", port), false);
});

test("a tcp:// health check makes a program that waits on it start only once the port accepts connections", async (t) => {
  const signals = new EventEmitter();
  t.after(() => signals.emit("SIGTERM"));
  const out = sink();
  const port = await freePort();
  const server = `setTimeout(() => require('net').createServer((c) => c.end()).listen(${port}, '127.0.0.1', () => console.log('listening')), 300)`;
  const programs = [
    prog("db", server, { health: `tcp://127.0.0.1:${port}` }),
    prog("product", "console.log('started'); setInterval(() => {}, 1000)", { after: ["db"] }),
  ];
  const done = supervise(programs, { signalsFrom: signals, stdout: out.stream, stderr: out.stream, log: (l) => out.lines.push(`suite | ${l}`), healthPollMs: 50 });
  await until(() => out.lines.some((l) => l.endsWith("| started")));
  const iListening = out.lines.findIndex((l) => l.endsWith("| listening"));
  const iReady = out.lines.findIndex((l) => l.includes("db is ready"));
  const iStarted = out.lines.findIndex((l) => l.endsWith("| started"));
  assert.ok(iListening !== -1 && iListening < iReady && iReady < iStarted, out.lines.join("\n"));
  signals.emit("SIGTERM");
  assert.equal(await done, 0);
});

test("SIGTERM reaches every program, and one that ignores it is killed after its grace", async (t) => {
  const signals = new EventEmitter();
  // Whatever an assertion does, nothing this test started outlives it.
  t.after(() => signals.emit("SIGTERM"));
  const out = sink();
  const programs = [
    prog("polite", "process.on('SIGTERM', () => { console.log('bye'); process.exit(0) }); console.log('up'); setInterval(() => {}, 1000)"),
    prog("stubborn", "process.on('SIGTERM', () => console.log('ignoring')); console.log('up'); setInterval(() => {}, 1000)", { grace: 300 }),
  ];
  const done = supervise(programs, { signalsFrom: signals, stdout: out.stream, stderr: out.stream, log: (l) => out.lines.push(`suite | ${l}`) });
  await until(() => out.lines.filter((l) => l.endsWith("| up")).length === 2);
  const t0 = Date.now();
  signals.emit("SIGTERM");
  assert.equal(await done, 0);
  assert.ok(Date.now() - t0 < 2_000, "the stubborn one was killed at its own grace, not the polite one's");
  assert.ok(out.lines.some((l) => /^polite\s+\| bye$/.test(l)));
  assert.ok(out.lines.some((l) => /^stubborn\s+\| ignoring$/.test(l)));
  assert.ok(!out.lines.some((l) => /starting again/.test(l)), "nothing restarts while stopping");
});

test("a once program is retried until it succeeds, then stays done", async (t) => {
  const signals = new EventEmitter();
  t.after(() => signals.emit("SIGTERM"));
  const out = sink();
  const marker = `${process.env.TMPDIR ?? "/tmp"}/suite-once-${process.pid}-${Date.now()}`;
  const code = `const fs=require('fs'); if (!fs.existsSync(${JSON.stringify(marker)})) { fs.writeFileSync(${JSON.stringify(marker)}, ''); console.log('not yet'); process.exit(1) } console.log('seeded')`;
  const done = supervise([prog("seed", code, { once: true })], { signalsFrom: signals, stdout: out.stream, stderr: out.stream, log: (l) => out.lines.push(`suite | ${l}`) });
  await until(() => out.lines.some((l) => l === "suite | seed finished"));
  await new Promise((r) => setTimeout(r, 1_300));
  assert.equal(out.lines.filter((l) => l.endsWith("| seeded")).length, 1, "a finished once program is not started again");
  signals.emit("SIGTERM");
  assert.equal(await done, 0);
  (await import("node:fs")).rmSync(marker, { force: true });
});

test("the table's env is laid under each program's files and env", () => {
  const files = { "/etc/passwd": "", "/img.json": JSON.stringify({ A: "image", B: "image", C: "image" }), "/p.env": "C=file\n" };
  const table = { env: { B: "table", C: "table", ORG: "${ORG:-Larkmoor}" }, programs: [{ name: "p", command: "x", imageEnv: "/img.json", envFiles: ["/p.env"], env: { D: "own" } }] };
  const [p] = resolvePrograms(table, { env: {}, read: (f) => files[f] ?? null });
  assert.deepEqual([p.env.A, p.env.B, p.env.C, p.env.D, p.env.ORG], ["image", "table", "file", "own", "Larkmoor"]);
});

test("health: running and answering, or a once program done, is healthy", async () => {
  const { unhealthy } = await import("../healthcheck.mjs");
  assert.deepEqual(
    unhealthy({ programs: { a: { phase: "running", ready: true }, b: { phase: "done", ready: true }, c: { phase: "running", ready: false }, d: { phase: "backoff", ready: false } } }),
    ["c (running, not answering)", "d (backoff)"],
  );
});

test("every program, and every before step, is offered to the OOM killer ahead of the supervisor", async (t) => {
  const signals = new EventEmitter();
  t.after(() => signals.emit("SIGTERM"));
  const out = sink();
  const scored = [];
  const p = prog("app", "setInterval(() => {}, 1000)", {
    before: [{ name: "app:migrate", command: NODE, args: ["-e", "0"], cwd: process.cwd(), env: { PATH: process.env.PATH }, identity: null }],
  });
  const done = supervise([p], { signalsFrom: signals, stdout: out.stream, stderr: out.stream, log: () => {}, oomScore: (pid, score) => scored.push([typeof pid, score]) });
  await until(() => scored.length === 2);
  assert.deepEqual(scored, [["number", 500], ["number", 500]]);
  signals.emit("SIGTERM");
  assert.equal(await done, 0);
});

test("a command that cannot start is retried, and does not stop the others", async (t) => {
  const signals = new EventEmitter();
  // Whatever an assertion does, nothing this test started outlives it.
  t.after(() => signals.emit("SIGTERM"));
  const out = sink();
  const programs = [
    prog("fine", "console.log('up'); setInterval(() => {}, 1000)"),
    { ...prog("broken", ""), command: "/nonexistent/binary", args: [] },
  ];
  const done = supervise(programs, { signalsFrom: signals, stdout: out.stream, stderr: out.stream, log: (l) => out.lines.push(`suite | ${l}`) });
  await until(() => out.lines.some((l) => /broken exited \(127\); starting again/.test(l)) && out.lines.some((l) => /^fine\s+\| up$/.test(l)));
  signals.emit("SIGTERM");
  assert.equal(await done, 0);
});

test("a restart request restarts that program alone, at once, and is counted", async (t) => {
  const { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } = await import("node:fs");
  const dir = mkdtempSync(`${process.env.TMPDIR ?? "/tmp"}/suite-ctl-`);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const signals = new EventEmitter();
  t.after(() => signals.emit("SIGTERM"));
  const out = sink();
  const statusFile = `${dir}/status.json`;
  const controlDir = `${dir}/control`;
  const programs = [
    prog("steady", "console.log('pid', process.pid); setInterval(() => {}, 1000)"),
    prog("target", "console.log('pid', process.pid); setInterval(() => {}, 1000)"),
  ];
  const done = supervise(programs, { signalsFrom: signals, stdout: out.stream, stderr: out.stream, log: (l) => out.lines.push(`suite | ${l}`), statusFile, controlDir, pid: 4242 });
  await until(() => out.lines.filter((l) => / \| pid /.test(l)).length === 2);
  assert.equal(JSON.parse(readFileSync(statusFile, "utf8")).pid, 4242, "the status file names the supervisor");

  const sent = [];
  const asked = requestRestart("target", { statusFile, controlDir, kill: (pid, sig) => sent.push([pid, sig]) });
  assert.deepEqual(asked, { code: 0, line: "suite | asked the supervisor to restart target" });
  assert.deepEqual(sent, [[4242, "SIGHUP"]]);
  assert.ok(existsSync(`${controlDir}/restart.target`));
  signals.emit("SIGHUP");
  await until(() => out.lines.filter((l) => /^target\s+\| pid /.test(l)).length === 2);
  assert.ok(!existsSync(`${controlDir}/restart.target`), "the request is taken once");
  assert.equal(new Set(out.lines.filter((l) => l.startsWith("steady")).map((l) => l.split(" ").pop())).size, 1, "steady was never touched");
  assert.ok(out.lines.some((l) => /target stopped \(SIGTERM\); starting again as asked/.test(l)));
  assert.ok(!out.lines.some((l) => /starting again in/.test(l)), "no backoff for a restart that was asked for");
  await until(() => JSON.parse(readFileSync(statusFile, "utf8")).programs.target.restarts === 1);
  signals.emit("SIGTERM");
  assert.equal(await done, 0);
});

test("requestRestart refuses a name that is not a program, a path, or a missing status file", async (t) => {
  const { mkdtempSync, writeFileSync, existsSync, rmSync } = await import("node:fs");
  const dir = mkdtempSync(`${process.env.TMPDIR ?? "/tmp"}/suite-ctl-`);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const statusFile = `${dir}/status.json`;
  const controlDir = `${dir}/control`;
  const kill = () => assert.fail("nothing is signalled for a refused request");
  assert.equal(requestRestart("fennec", { statusFile, controlDir, kill }).code, 1);
  writeFileSync(statusFile, JSON.stringify({ pid: 7, programs: { fennec: { phase: "running" } } }));
  assert.equal(requestRestart("../etc", { statusFile, controlDir, kill }).code, 2);
  assert.equal(requestRestart(undefined, { statusFile, controlDir, kill }).code, 2);
  const unknown = requestRestart("corsac", { statusFile, controlDir, kill });
  assert.equal(unknown.code, 2);
  assert.match(unknown.line, /these do: fennec/);
  assert.ok(!existsSync(controlDir));
});

test("withImport preloads a module once, after whatever NODE_OPTIONS already holds", () => {
  assert.equal(withImport("", "/x.mjs"), "--import=/x.mjs");
  assert.equal(withImport("--max-old-space-size=256", "/x.mjs"), "--max-old-space-size=256 --import=/x.mjs");
  assert.equal(withImport("--import=/x.mjs", "/x.mjs"), "--import=/x.mjs");
  assert.equal(withImport("--trace-warnings", undefined), "--trace-warnings");
});

test("loopback: every program learns each product's public origin and port, and preloads the module", () => {
  const files = {
    "/env/admin.env": "APP_ORIGIN=https://admin.example.com\n",
    "/env/corsac.env": "BASE_URL=https://sign.example.com/\n",
  };
  const table = {
    loopback: { enabled: "${SUITE_LOOPBACK:-1}", module: "/opt/loopback-fetch.mjs" },
    programs: [
      { name: "admin", command: "node", envFiles: ["/env/admin.env"], env: { PORT: "3020" }, publicOrigin: "APP_ORIGIN", heapMb: 256 },
      { name: "corsac", command: "node", envFiles: ["/env/corsac.env"], env: { PORT: "3400" }, publicOrigin: "BASE_URL", before: [{ name: "migrate", command: "node" }] },
      { name: "corsac-worker", command: "node", envFiles: ["/env/corsac.env"], publicOrigin: "BASE_URL", publicPath: "/mcp/", loopbackPort: "3401" },
      { name: "no-port", command: "node", env: { BASE_URL: "https://nowhere.example.com" }, publicOrigin: "BASE_URL" },
    ],
  };
  const programs = resolvePrograms(table, { env: {}, read: (f) => files[f] ?? null });
  const expected = {
    "https://admin.example.com": "http://127.0.0.1:3020",
    "https://sign.example.com": "http://127.0.0.1:3400",
    "https://sign.example.com/mcp": "http://127.0.0.1:3401",
  };
  for (const p of programs) {
    assert.deepEqual(JSON.parse(p.env.SUITE_LOOPBACK_ORIGINS), expected, `${p.name} gets the whole map, and a row with no PORT is left out`);
    assert.match(p.env.NODE_OPTIONS, /--import=\/opt\/loopback-fetch\.mjs$/);
  }
  assert.equal(programs[0].env.NODE_OPTIONS, "--max-old-space-size=256 --import=/opt/loopback-fetch.mjs");
  assert.equal(JSON.parse(programs[1].before[0].env.SUITE_LOOPBACK_ORIGINS)["https://admin.example.com"], "http://127.0.0.1:3020");

  const off = resolvePrograms(table, { env: { SUITE_LOOPBACK: "0" }, read: (f) => files[f] ?? null });
  for (const p of off) {
    assert.equal(p.env.SUITE_LOOPBACK_ORIGINS, undefined, "SUITE_LOOPBACK=0 turns it off");
    assert.ok(!(p.env.NODE_OPTIONS ?? "").includes("--import"));
  }
});

test("loopback: an origin two programs claim is reached the long way, and says so", () => {
  const logs = [];
  const table = {
    loopback: { module: "/opt/loopback-fetch.mjs" },
    programs: [
      { name: "a", command: "node", env: { PORT: "1", BASE_URL: "https://same.example.com" }, publicOrigin: "BASE_URL" },
      { name: "b", command: "node", env: { PORT: "2", BASE_URL: "https://same.example.com/" }, publicOrigin: "BASE_URL" },
    ],
  };
  const programs = resolvePrograms(table, { env: {}, read: () => null, log: (l) => logs.push(l) });
  for (const p of programs) assert.equal(p.env.SUITE_LOOPBACK_ORIGINS, undefined);
  assert.ok(logs.some((l) => l.includes("https://same.example.com is two programs' public address")));
});

test("a spawn that throws (a cwd that is a file) backs that program off and keeps the others running", async (t) => {
  const signals = new EventEmitter();
  t.after(() => signals.emit("SIGTERM"));
  const out = sink();
  const programs = [
    prog("broken", "console.log('never')", { cwd: "/etc/passwd" }),
    prog("fine", "console.log('up'); setInterval(() => {}, 1000)"),
  ];
  const done = supervise(programs, { signalsFrom: signals, stdout: out.stream, stderr: out.stream, log: (l) => out.lines.push(`suite | ${l}`) });
  await until(() => out.lines.some((l) => /^fine\s+\| up$/.test(l)));
  await until(() => out.lines.some((l) => /broken exited \(127\); starting again/.test(l)));
  assert.ok(out.lines.some((l) => /broken could not start/.test(l)));
  signals.emit("SIGTERM");
  assert.equal(await done, 0);
});

test("stopping reaches a wrapper's children, and its grace holds even when the wrapper itself exits at once", async (t) => {
  const signals = new EventEmitter();
  t.after(() => signals.emit("SIGTERM"));
  const out = sink();
  // `sh` runs `sleep` as a child that holds the output pipe; SIGTERM ends the shell but `sleep 30` would live on.
  const programs = [{ ...prog("wrapped", ""), command: "sh", args: ["-c", "echo up; sleep 30; :"], grace: 500 }];
  const done = supervise(programs, { signalsFrom: signals, stdout: out.stream, stderr: out.stream, log: (l) => out.lines.push(`suite | ${l}`) });
  await until(() => out.lines.some((l) => /^wrapped\s+\| up$/.test(l)));
  const t0 = Date.now();
  signals.emit("SIGTERM");
  assert.equal(await done, 0);
  assert.ok(Date.now() - t0 < 4_000, `stopped in ${Date.now() - t0} ms, not when sleep 30 ended`);
});

test("a program that exits leaving a child behind restarts; the child does not hold it", async (t) => {
  const signals = new EventEmitter();
  t.after(() => signals.emit("SIGTERM"));
  const out = sink();
  const programs = [{ ...prog("leaver", ""), command: "sh", args: ["-c", "echo started; sleep 30 & exit 3"] }];
  const done = supervise(programs, { signalsFrom: signals, stdout: out.stream, stderr: out.stream, log: (l) => out.lines.push(`suite | ${l}`), drainMs: 200 });
  await until(() => out.lines.some((l) => /leaver exited \(3\); starting again/.test(l)), 5_000);
  signals.emit("SIGTERM");
  assert.equal(await done, 0);
});

test("on stop, a program that others wait on is signalled only once they have stopped", async (t) => {
  const signals = new EventEmitter();
  t.after(() => signals.emit("SIGTERM"));
  const out = sink();
  const programs = [
    prog("web", "process.on('SIGTERM', () => { console.log('web stops'); process.exit(0) }); console.log('up'); setInterval(() => {}, 1000)"),
    prog(
      "worker",
      "process.on('SIGTERM', () => { console.log('worker drains'); setTimeout(() => { console.log('worker done'); process.exit(0) }, 400) }); console.log('up'); setInterval(() => {}, 1000)",
      { after: ["web"] },
    ),
  ];
  const done = supervise(programs, { signalsFrom: signals, stdout: out.stream, stderr: out.stream, log: (l) => out.lines.push(`suite | ${l}`) });
  await until(() => out.lines.filter((l) => l.endsWith("| up")).length === 2);
  signals.emit("SIGTERM");
  assert.equal(await done, 0);
  const at = (re) => out.lines.findIndex((l) => re.test(l));
  assert.ok(at(/worker done/) >= 0 && at(/web stops/) > at(/worker done/), out.lines.join("\n"));
});

test("the stop order gives up waiting after its cap", async (t) => {
  const signals = new EventEmitter();
  t.after(() => signals.emit("SIGTERM"));
  const out = sink();
  const programs = [
    prog("web", "process.on('SIGTERM', () => { console.log('web stops'); process.exit(0) }); console.log('up'); setInterval(() => {}, 1000)"),
    prog("slow", "process.on('SIGTERM', () => console.log('slow ignores')); console.log('up'); setInterval(() => {}, 1000)", { after: ["web"], grace: 1_500 }),
  ];
  const done = supervise(programs, { signalsFrom: signals, stdout: out.stream, stderr: out.stream, log: (l) => out.lines.push(`suite | ${l}`), stopOrderCapMs: 300 });
  await until(() => out.lines.filter((l) => l.endsWith("| up")).length === 2);
  signals.emit("SIGTERM");
  await until(() => out.lines.some((l) => /web stops/.test(l)), 1_200);
  assert.ok(!out.lines.some((l) => /slow\b.*exited/.test(l)), "web was stopped while slow still ran");
  assert.equal(await done, 0);
});

test("loopback: a base path in the public origin is the route's path, and private paths stay public", () => {
  const table = {
    loopback: { module: "/opt/loopback-fetch.mjs" },
    programs: [
      { name: "sign", command: "node", env: { PORT: "3400", BASE_URL: "https://play.example.com/sign/" }, publicOrigin: "BASE_URL" },
      { name: "library", command: "node", env: { PORT: "3480", BASE_URL: "https://docs.example.com" }, publicOrigin: "BASE_URL", privatePaths: ["/api/ops/"] },
    ],
  };
  const [p] = resolvePrograms(table, { env: {}, read: () => null });
  assert.deepEqual(JSON.parse(p.env.SUITE_LOOPBACK_ORIGINS), {
    "https://play.example.com/sign": "http://127.0.0.1:3400",
    "https://docs.example.com": "http://127.0.0.1:3480",
    "https://docs.example.com/api/ops": null,
  });
});

// The memory report: read-only, from the status file and /proc.

const STATUS_TEXT = "Name:\tnode\nUmask:\t0022\nState:\tS (sleeping)\nVmPeak:\t 1200000 kB\nVmRSS:\t  204800 kB\nRssAnon:\t  150000 kB\n";

test("parseVmRssKb reads VmRSS in kB, and null where a process has none", () => {
  assert.equal(parseVmRssKb(STATUS_TEXT), 204800);
  assert.equal(parseVmRssKb("Name:\tzombie\nState:\tZ (zombie)\n"), null);
  assert.equal(parseVmRssKb(""), null);
  assert.equal(parseVmRssKb(undefined), null);
});

test("parseStatPgrp finds the process group after a command name holding spaces and parentheses", () => {
  assert.equal(parseStatPgrp("123 (node) S 1 123 123 0 -1 4194560"), 123);
  assert.equal(parseStatPgrp("456 (my (odd) name) R 123 123 123 0"), 123);
  assert.equal(parseStatPgrp("garbage"), null);
});

/** A fake /proc: pid to [pgrp, VmRSS kB or null]. */
function fakeProc(table) {
  return {
    list: () => [...Object.keys(table), "self", "meminfo"],
    read: (path) => {
      const [, pid, file] = /^\/proc\/(\d+)\/(stat|status)$/.exec(path) ?? [];
      const row = table[pid];
      if (!row) throw Object.assign(new Error("gone"), { code: "ENOENT" });
      if (file === "stat") return `${pid} (n o)de) S 1 ${row[0]} ${row[0]} 0`;
      return row[1] === null ? "State:\tZ\n" : `VmRSS:\t${row[1]} kB\n`;
    },
  };
}

test("groupRssKb sums every process in each program's group, and is null without /proc", () => {
  const proc = fakeProc({ 100: [100, 1024], 101: [100, 2048], 102: [100, null], 200: [200, 4096], 300: [300, 9999] });
  const rss = groupRssKb([100, 200, 400], proc);
  assert.deepEqual([...rss].sort(), [[100, 3072], [200, 4096]]);
  assert.equal(groupRssKb([1], { list: () => { throw new Error("no /proc"); } }), null);
});

test("memoryReport gives each program its memory, start time, time up and restarts", () => {
  const doc = {
    pid: 1,
    programs: {
      admin: { phase: "running", ready: true, restarts: 2, pid: 100, startedAt: "2026-12-15T10:00:00.000Z" },
      fennec: { phase: "backoff", ready: false, restarts: 5, pid: null, startedAt: null },
      seed: { phase: "done", ready: true, restarts: 0 },
    },
  };
  const proc = fakeProc({ 100: [100, 300 * 1024], 101: [100, 100 * 1024] });
  const rows = memoryReport(doc, { now: Date.parse("2026-12-15T10:01:30.000Z"), proc });
  assert.deepEqual(rows, [
    { name: "admin", phase: "running", ready: true, restarts: 2, startedAt: "2026-12-15T10:00:00.000Z", upSeconds: 90, rssMb: 400 },
    { name: "fennec", phase: "backoff", ready: false, restarts: 5, startedAt: null, upSeconds: null, rssMb: null },
    { name: "seed", phase: "done", ready: true, restarts: 0, startedAt: null, upSeconds: null, rssMb: null },
  ]);
  const lines = formatReport(rows);
  assert.match(lines[0], /^admin\s+running\s+rss\s+400 MB\s+up\s+90s\s+restarts 2$/);
  assert.match(lines[1], /^fennec\s+backoff\s+rss\s+\?/);
  assert.match(lines.at(-1), /^total\s+rss 400 MB over 1 of 3 programs$/);
  // Without /proc the report still answers, with memory unknown.
  const blind = memoryReport(doc, { proc: { list: () => { throw new Error("no /proc"); } } });
  assert.deepEqual(blind.map((r) => r.rssMb), [null, null, null]);
});

test("the healthy answer names each program's memory, and never fails for want of it", () => {
  const doc = { programs: { admin: {}, fennec: {} } };
  assert.equal(healthyLine(doc, () => [{ name: "admin", rssMb: 210 }, { name: "fennec", rssMb: null }]), "suite health: 2 programs up, rss 210 MB (admin 210)");
  assert.equal(healthyLine(doc, () => [{ name: "admin", rssMb: null }]), "suite health: 2 programs up");
  assert.equal(healthyLine(doc, () => { throw new Error("no /proc"); }), "suite health: 2 programs up");
});

// Linux only: the test reads this process's own /proc entries. The CI box runs it.
test("memoryReport reads a real running program's memory from /proc", { skip: process.platform !== "linux" && "needs /proc (Linux)" }, async (t) => {
  const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
  const dir = mkdtempSync(`${process.env.TMPDIR ?? "/tmp"}/suite-mem-`);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const signals = new EventEmitter();
  t.after(() => signals.emit("SIGTERM"));
  const out = sink();
  const statusFile = `${dir}/status.json`;
  const done = supervise([prog("holder", "globalThis.keep = Buffer.alloc(32 * 1024 * 1024, 1); console.log('held'); setInterval(() => {}, 1000)")], {
    signalsFrom: signals, stdout: out.stream, stderr: out.stream, log: (l) => out.lines.push(`suite | ${l}`), statusFile,
  });
  await until(() => out.lines.some((l) => / \| held/.test(l)));
  const doc = JSON.parse(readFileSync(statusFile, "utf8"));
  assert.ok(Number.isInteger(doc.programs.holder.pid), "the status file names the program's pid");
  assert.ok(!Number.isNaN(Date.parse(doc.programs.holder.startedAt)), "and when it started");
  const [row] = memoryReport(doc);
  assert.ok(row.rssMb >= 32, `holder holds its 32 MB buffer (${row.rssMb} MB)`);
  signals.emit("SIGTERM");
  assert.equal(await done, 0);
  const after = JSON.parse(readFileSync(statusFile, "utf8")).programs.holder;
  assert.equal(after.pid, null, "a stopped program has no pid");
  assert.equal(after.startedAt, null);
});

// The suite's memory budget (owner): the suite's programs, each at its heap cap with what it holds beside it and the
// children it starts, fit inside the container's documented default (7g, owner). Raising a cap means
// lowering another, or a box that sets SUITE_MEMORY higher; the default moves only by the owner's ruling.
const table = JSON.parse(readFileSync(new URL("../programs.json", import.meta.url), "utf8"));
const suiteMemoryDefault = /mem_limit: \$\{SUITE_MEMORY:-([^}]+)\}/.exec(readFileSync(new URL("../box/compose.yml", import.meta.url), "utf8"))?.[1];

test("every program's heap cap, its allowance and its children fit inside SUITE_MEMORY's default", () => {
  assert.equal(suiteMemoryDefault, "7g", "box/compose.yml's default is what this budget is held to; it moves only by the owner's ruling");
  const budget = memoryBudget(table);
  assert.equal(budget.rows.length, table.programs.length, "every program counts at the defaults");
  for (const row of budget.rows) assert.ok(row.heapMb > 0, `${row.name} has a heap cap`);
  assert.ok(budget.totalMb <= composeSizeMb(suiteMemoryDefault), budgetLine(budget, composeSizeMb(suiteMemoryDefault)));
});

test("memoryBudget counts caps, the allowance per program, the children a program starts and the supervisor", () => {
  const t = {
    budget: { programMb: 100, supervisorMb: 50, children: [{ program: "b", count: "${N:-2}", eachMb: 10 }] },
    programs: [
      { name: "a", command: "x", heapMb: "${A_HEAP:-200}" },
      { name: "b", command: "x" },
      { name: "c", command: "x", heapMb: 300, enabled: "${C_ON:-0}" },
    ],
  };
  assert.deepEqual(memoryBudget(t), {
    rows: [
      { name: "a", heapMb: 200, programMb: 100, childrenMb: 0, totalMb: 300 },
      { name: "b", heapMb: 0, programMb: 100, childrenMb: 20, totalMb: 120 },
    ],
    supervisorMb: 50,
    totalMb: 470,
  });
  assert.equal(memoryBudget(t, { env: { A_HEAP: "100", N: "3", C_ON: "1" } }).totalMb, 50 + 200 + 130 + 400);
  assert.equal(memoryBudget(t, { running: new Set(["a"]) }).totalMb, 350);
  assert.match(budgetLine(memoryBudget(t), 470), /inside the container's 470 MB/);
  assert.match(budgetLine(memoryBudget(t), 469), /over the container's 469 MB/);
  assert.match(budgetLine(memoryBudget(t), null), /no limit/);
});

test("composeSizeMb and containerLimitMb read Compose's sizes and the cgroup's limit", () => {
  assert.equal(composeSizeMb("6g"), 6144);
  assert.equal(composeSizeMb("5632m"), 5632);
  assert.equal(composeSizeMb("1.5g"), 1536);
  assert.equal(composeSizeMb("lots"), null);
  const files = (map) => (path) => map[path] ?? null;
  assert.equal(containerLimitMb(files({ "/sys/fs/cgroup/memory.max": "6442450944\n" })), 6144);
  assert.equal(containerLimitMb(files({ "/sys/fs/cgroup/memory.max": "max\n" })), null);
  assert.equal(containerLimitMb(files({ "/sys/fs/cgroup/memory/memory.limit_in_bytes": "9223372036854771712" })), null);
  assert.equal(containerLimitMb(files({ "/sys/fs/cgroup/memory/memory.limit_in_bytes": "1073741824" })), 1024);
  assert.equal(containerLimitMb(files({})), null);
});

// Each child the budget counts is a document reader or a shell script, whose size is the memory ceiling its caller gives it.
test("each process the budget counts is the size its caller says it is", () => {
  const source = (path) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
  const number = (path, name) => Number(new RegExp(`const ${name} = (\\d+);`).exec(source(path))?.[1]);
  const gateway = "products/admin/apps/auth/src/suite-mcp";
  assert.deepEqual(
    table.budget.children.map((c) => [c.program, c.eachMb]),
    [
      ["library-extractor", number("products/library/lib/files/extract.ts", "READ_MEMORY_MB")],
      ["admin", number(`${gateway}/file-content.ts`, "READ_MEMORY_MB")],
      ["admin", number(`${gateway}/shell/process.ts`, "SHELL_MEMORY_MB")],
    ],
  );
  assert.equal(table.budget.children[2].count, number(`${gateway}/shell/slots.ts`, "SHELLS_AT_ONCE"));
});

test("every product image that reads documents carries the reader at the same path, built from the suite image's Rust", () => {
  const source = (path) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
  const rust = /^ARG RUST_IMAGE=(\S+)$/m.exec(source("packages/suite/Dockerfile"))?.[1];
  const path = /const DEFAULT_BINARY = "([^"]+)";/.exec(source("packages/shared/src/files/read-document.ts"))?.[1];
  for (const file of ["admin/apps/auth", "crm", "library", "pampas", "communications"].map((p) => `products/${p}/Dockerfile`)) {
    const text = source(file);
    assert.ok(text.includes(`\nFROM ${rust} AS reader\n`), `${file} builds the reader with the suite's Rust`);
    assert.ok(text.includes(`\nCOPY --from=reader /crate/target/release/foxden-doc-reader ${path}\n`), `${file} carries it at ${path}`);
  }
});

test("the image carries the Rust reader where the shared reader looks for it, and each workflow that builds the image hands it the crate", () => {
  const source = (path) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
  const expected = /const DEFAULT_BINARY = "([^"]+)";/.exec(source("packages/shared/src/files/read-document.ts"))?.[1];
  const copies = source("packages/suite/Dockerfile").split("\n").filter((line) => line.startsWith("COPY --from=reader ") && line.endsWith(` ${expected}`));
  assert.equal(copies.length, 1, `the image copies the binary once, to the reader's default path, ${expected}: ${copies.join("; ")}`);
  // The crate comes in as a second build context, so a build without it fails: every workflow that builds the image
  // passes it, and so does the demo's compose file.
  assert.match(source("demo/compose.yml"), /^ {8}doc-reader: \.\.\/packages\/doc-reader-rs$/m);
  const workflows = readdirSync(new URL("../../../.github/workflows", import.meta.url)).filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"));
  for (const file of workflows) {
    const text = source(`.github/workflows/${file}`);
    for (const build of text.matchAll(/^ +context: packages\/suite\n/gm)) {
      assert.match(text.slice(build.index, build.index + 400), /build-contexts: \|\n +doc-reader=packages\/doc-reader-rs\n/, `${file} builds the suite image: it hands the build the crate`);
    }
  }
});

