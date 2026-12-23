// A program's port is held by the supervisor (../held-port.mjs), run as the container runs it: `node --test packages/suite/tests/`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SUPERVISOR = fileURLToPath(new URL("../supervisor.mjs", import.meta.url));

const freePort = () =>
  new Promise((done) => {
    const s = createServer();
    s.listen(0, "0.0.0.0", () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });

const until = async (fn, ms = 10_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("timed out waiting");
};

test("a neighbour never gets a program's port, not even while that program restarts, and visitors wait for it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "held-port-"));
  const port = await freePort();
  // Next listens as `listen(port, host)`. Every start takes half a second, so a restart leaves a real gap.
  const admin = `const http = require("node:http");
    setTimeout(() => http.createServer((q, r) => r.end("admin " + process.pid)).listen(${port}, "0.0.0.0", () => console.log("up on " + ${port})), 500);
    process.on("SIGTERM", () => process.exit(0));`;
  // Pampas, broken into: it asks for Admin's port all day long, on every address it could have.
  const thief = `const http = require("node:http");
    console.log("sees " + (process.env.SUITE_PORT_FDS ?? "nothing") + " " + (process.env.SUITE_HELD_PORTS ?? "nothing"));
    setInterval(() => { for (const host of ["0.0.0.0", "127.0.0.1"]) http.createServer((q, r) => r.end("stolen")).on("error", () => {}).listen(${port}, host, () => console.log("STOLEN")); }, 5);`;
  const table = join(dir, "programs.json");
  const status = join(dir, "status.json");
  writeFileSync(
    table,
    JSON.stringify({
      programs: [
        { name: "pampas", command: process.execPath, args: ["-e", thief] },
        { name: "admin", command: process.execPath, args: ["-e", admin], listens: [port], health: `http://127.0.0.1:${port}/` },
      ],
    }),
  );
  const suite = spawn(process.execPath, [SUPERVISOR, table], { env: { PATH: process.env.PATH, SUITE_STATUS_FILE: status } });
  let out = "";
  suite.stdout.on("data", (d) => (out += d));
  suite.stderr.on("data", (d) => (out += d));
  const ended = new Promise((done) => suite.on("exit", (code) => done(code)));
  const program = () => JSON.parse(readFileSync(status, "utf8")).programs.admin;
  try {
    await until(() => {
      try {
        return program().ready;
      } catch {
        return false;
      }
    });
    const first = program().pid;
    process.kill(first, "SIGKILL");
    // Asked while nothing serves the port: the connection waits, and the new Admin answers it.
    const answer = await (await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(9_000) })).text();
    assert.match(answer, /^admin \d+$/);
    assert.notEqual(answer, `admin ${first}`);
    assert.doesNotMatch(out, /STOLEN/);
    assert.match(out, /pampas\s+\| sees nothing nothing/);
  } finally {
    suite.kill("SIGTERM");
  }
  assert.equal(await ended, 0, out);
  rmSync(dir, { recursive: true, force: true });
});

test("every program of the suite that serves a port has it held", () => {
  const { programs } = JSON.parse(readFileSync(new URL("../programs.json", import.meta.url), "utf8"));
  for (const p of programs) {
    const serves = p.loopbackPort ?? p.env?.PORT;
    assert.deepEqual(p.listens ?? [], serves ? [Number(serves)] : [], p.name);
  }
});
