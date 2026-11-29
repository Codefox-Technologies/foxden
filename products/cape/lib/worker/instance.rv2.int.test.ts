import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, connect, type Socket } from "node:net";
import { afterAll, describe, expect, it, vi } from "vitest";
import { sql } from "@/lib/db/client";
import { ownerSql } from "@/lib/test/db";
import { parseInstanceIdentity, processInstanceTerminated, STOP_PROOF_QUIET_MS } from "./instance";

/**
 * Adversarial review of F2 C1 (RV2). FX-3 proof 2 must mean "the previous engine can send nothing more". The witness
 * proves "its database session has ended", and the code claims the two coincide because a live engine whose session
 * ends exits at once, and "a frozen process keeps its session, so it is never proven stopped: the proof fails closed".
 * Each test below ends a frozen (or deaf) engine's session by a route the engine does not control, and asks the proof.
 *
 * Adapted for the fixes (review F2/RV2; the reviewer's original is in EC-build/full-review/fixes/): the proof is now
 * asked as takeover asks it, with the old engine's last executor heartbeat, here the moment it froze (or went deaf).
 * P2 now expects the session to survive the role's timeout, P3 the engine to be told and exit within the watch's
 * deadline, and P4 pins what still proves a stop and the residual that remains.
 */
afterAll(async () => { await sql.end(); });

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function engine(databaseUrl = process.env.DATABASE_URL!) {
  const proc = spawn(process.execPath, ["--import", "tsx", "-e",
    `import("./lib/worker/instance.ts").then(async m => { console.log(await m.instanceIdentity()); setInterval(() => {}, 1000); })`],
  { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: databaseUrl }, stdio: ["ignore", "pipe", "inherit"] });
  const exited = once(proc, "exit");
  let out = "";
  proc.stdout.on("data", chunk => { out += chunk.toString(); });
  await vi.waitFor(() => { if (!out.includes("\n")) throw new Error("no identity yet"); }, { timeout: 15_000, interval: 50 });
  const id = out.trim();
  const [classId, key] = (parseInstanceIdentity(id) as { witness: string }).witness.split(":").map(Number);
  const lockFree = async () => (await sql`SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND objsubid = 2 AND granted
    AND classid::bigint = ${classId} AND objid::bigint = ${key}`).length === 0;
  const terminate = () => sql`SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype = 'advisory' AND objsubid = 2
    AND classid::bigint = ${classId} AND objid::bigint = ${key}`;
  const end = async () => { if (alive(proc.pid!)) { proc.kill("SIGKILL"); await exited; } };
  return { id, pid: proc.pid!, proc, exited, lockFree, terminate, end };
}

describe("RV2: the witness proves a session ended, not that the engine stopped", () => {
  it("P1: a frozen engine (SIGSTOP / docker pause) whose session is ended (pg_terminate_backend, a Postgres restart) is still alive — the proof must not say stopped", async () => {
    const a = await engine();
    try {
      a.proc.kill("SIGSTOP");
      const frozeAt = new Date(); // its tick renewed the lease about now, for the last time
      await a.terminate();
      await vi.waitFor(async () => { expect(await a.lockFree()).toBe(true); }, { timeout: 5000, interval: 100 });
      expect(alive(a.pid)).toBe(true); // frozen, mid-send for all anyone knows; it sends on SIGCONT
      expect(await processInstanceTerminated(a.id, frozeAt)).toBe(false); // was true: a successor took over now
      expect(await processInstanceTerminated(a.id)).toBe(false); // and never without a heartbeat to judge
    } finally { a.proc.kill("SIGCONT"); await a.end(); }
  }, 30_000);

  it("P2: a role- or cluster-level idle_session_timeout no longer ends a frozen engine's witness (the witness turns it off)", async () => {
    // The role is the test's own (merge gate: nothing else made it, so a fresh cluster — CI's — refused the
    // login and P2 failed before it asked anything). Made through the owner, since the suite may run as cape_app.
    await ownerSql.unsafe(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cape_rv2_idle') THEN CREATE ROLE cape_rv2_idle LOGIN PASSWORD 'test'; END IF;
    END $$`);
    await ownerSql`ALTER ROLE cape_rv2_idle SET idle_session_timeout = '500ms'`;
    // The database is closed to PUBLIC (packages/shared/src/db/roles.mjs), so a login reaches it only by a grant.
    await ownerSql.unsafe(`DO $$ BEGIN EXECUTE format('GRANT CONNECT ON DATABASE %I TO cape_rv2_idle', current_database()); END $$`);
    const url = new URL(process.env.DATABASE_URL!);
    url.username = "cape_rv2_idle"; url.password = "test";
    const a = await engine(url.toString());
    try {
      a.proc.kill("SIGSTOP");
      const frozeAt = new Date();
      await new Promise(r => setTimeout(r, 1500)); // the role's 500 ms, three times over
      expect(await a.lockFree()).toBe(false); // was: freed by the role's timeout
      expect(alive(a.pid)).toBe(true);
      expect(await processInstanceTerminated(a.id, frozeAt)).toBe(false);
    } finally { a.proc.kill("SIGCONT"); await a.end(); }
  }, 30_000);

  it("P3: a live, unfrozen engine on a half-open witness connection is not proven stopped, and is told within the watch's deadline", async () => {
    // A TCP relay standing in for the network path; it stops forwarding (a partition, a lost FIN, a dead conntrack entry).
    const target = new URL(process.env.DATABASE_URL!);
    let blackhole = false;
    const pairs: Socket[] = [];
    const relay = createServer(client => {
      const upstream = connect(Number(target.port || 5432), target.hostname);
      pairs.push(client, upstream);
      client.on("data", d => { if (!blackhole) upstream.write(d); });
      upstream.on("data", d => { if (!blackhole) client.write(d); });
      client.on("error", () => {}); upstream.on("error", () => {});
      upstream.on("close", () => { if (!blackhole) client.destroy(); }); // a half-open link never carries the close
    });
    await new Promise<void>(r => relay.listen(0, "127.0.0.1", r));
    const via = new URL(target.toString()); via.hostname = "127.0.0.1"; via.port = String((relay.address() as { port: number }).port);
    const a = await engine(via.toString());
    try {
      blackhole = true;
      const deafAt = new Date(); // a running engine keeps heartbeating on its own pool; this is the most generous case
      await a.terminate(); // or the server's own keepalive/tcp_user_timeout giving up on it
      await vi.waitFor(async () => { expect(await a.lockFree()).toBe(true); }, { timeout: 5000, interval: 100 });
      expect(alive(a.pid)).toBe(true); // running, untold yet, its lock free
      expect(await processInstanceTerminated(a.id, deafAt)).toBe(false); // was true
      // Its watch's probe gets no answer, and within the deadline (5 s, probed every second) it exits.
      const [code] = await Promise.race([a.exited, new Promise<[string]>(r => setTimeout(() => r(["still running"]), 10_000))]);
      expect(code).toBe(1);
    } finally { await a.end(); for (const s of pairs) s.destroy(); relay.close(); }
  }, 40_000);

  it("P4: what still proves a stop — a killed engine once quiet past the window — and the residual that remains", async () => {
    const quietSince = () => new Date(Date.now() - STOP_PROOF_QUIET_MS - 1000);
    const a = await engine();
    a.proc.kill("SIGKILL"); await a.exited;
    await vi.waitFor(async () => { expect(await a.lockFree()).toBe(true); }, { timeout: 5000, interval: 100 });
    expect(await processInstanceTerminated(a.id, new Date())).toBe(false); // killed a moment ago: not yet quiet
    expect(await processInstanceTerminated(a.id, quietSince())).toBe(true);
    // The residual, stated: frozen longer than the window AND its session ended under it. The comment in instance.ts
    // and the runbook say what that costs and how not to cause it.
    const b = await engine();
    try {
      b.proc.kill("SIGSTOP");
      await b.terminate();
      await vi.waitFor(async () => { expect(await b.lockFree()).toBe(true); }, { timeout: 5000, interval: 100 });
      expect(await processInstanceTerminated(b.id, quietSince())).toBe(true);
    } finally { b.proc.kill("SIGCONT"); await b.end(); }
  }, 40_000);
});
