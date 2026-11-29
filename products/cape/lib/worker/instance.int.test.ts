import { spawn } from "node:child_process";
import { once } from "node:events";
import { afterAll, describe, expect, it, vi } from "vitest";
import { sql } from "@/lib/db/client";
import { instanceIdentity, parseInstanceIdentity, pidIdentity, processInstanceTerminated, STOP_PROOF_QUIET_MS } from "./instance";
import { EXECUTOR_LEASE_MS } from "@/lib/executor/lease";
import { TELNYX_SEND_BUDGETS } from "@/lib/driver/telnyx/executor";
import { TWILIO_SEND_BUDGETS } from "@/lib/driver/twilio/executor";

/**
 * Review F2 C1: the engine no longer runs in the host's PID namespace (`pid: host` let it read every other product's
 * secrets on the shared box), so FX-3's stop proof cannot read another container's /proc. The witness is a database
 * session instead: each engine holds a session-level advisory lock on its own connection for its whole life. The lock
 * is free only when that session has ended — the process exited, was killed, or lost the session (and then exits on
 * its own, below) — which no PID namespace hides.
 */
const lost: string[] = [];
/** The last executor heartbeat of an engine quiet past the window (review F2/RV2: the proof's second fact). */
const quiet = () => new Date(Date.now() - STOP_PROOF_QUIET_MS - 1000);
const held: string[] = [];
afterAll(async () => { await sql.end(); });

async function child(): Promise<{ id: string; exited: Promise<unknown>; kill: (signal: NodeJS.Signals) => void }> {
  const proc = spawn(process.execPath, ["--import", "tsx", "-e",
    `import("./lib/worker/instance.ts").then(async m => { console.log(await m.instanceIdentity()); setInterval(() => {}, 1000); })`],
  { cwd: process.cwd(), env: process.env, stdio: ["ignore", "pipe", "inherit"] });
  const exited = once(proc, "exit");
  let out = "";
  proc.stdout.on("data", chunk => { out += chunk.toString(); });
  await vi.waitFor(() => { if (!out.includes("\n")) throw new Error("no identity yet"); }, { timeout: 15_000, interval: 50 });
  return { id: out.trim(), exited, kill: signal => { proc.kill(signal); } };
}

describe("review F2 C1: FX-3's stop proof is a database session, not a PID namespace", () => {
  it("names a witness and no host facts, so it needs neither the host's PID namespace nor /etc/machine-id", async () => {
    const id = await instanceIdentity({ onLost: why => lost.push(why) });
    held.push(id);
    const parsed = parseInstanceIdentity(id);
    expect(parsed).toMatchObject({ witness: expect.stringMatching(/^\d+:\d+$/), pid: process.pid });
    expect(parsed).not.toHaveProperty("machine");
  });

  it("a living holder is never proven stopped, even from another session", async () => {
    expect(await processInstanceTerminated(held[0], quiet())).toBe(false);
    expect(await processInstanceTerminated(held[0], quiet())).toBe(false); // the check takes nothing it keeps
  });

  it("two holders never share a witness", async () => {
    const second = await instanceIdentity({ onLost: why => lost.push(why) });
    held.push(second);
    const witness = (id: string) => (parseInstanceIdentity(id) as { witness: string }).witness;
    expect(witness(second)).not.toBe(witness(held[0]));
    expect(await processInstanceTerminated(second, quiet())).toBe(false);
  });

  it("proves a SIGKILLed process stopped once it has been quiet past the window (its session ends with it)", async () => {
    const c = await child();
    expect(await processInstanceTerminated(c.id, quiet())).toBe(false);
    c.kill("SIGKILL"); await c.exited;
    await vi.waitFor(async () => { expect(await processInstanceTerminated(c.id, quiet())).toBe(true); }, { timeout: 5000, interval: 100 });
    expect(await processInstanceTerminated(c.id, new Date())).toBe(false); // heartbeat too recent: not yet
    expect(await processInstanceTerminated(c.id)).toBe(false); // no heartbeat to judge: never
  }, 30_000);

  it("the witness never keeps a process alive: an engine refused after taking it (engine_lease_held) exits", async () => {
    const proc = spawn(process.execPath, ["--import", "tsx", "-e",
      `import("./lib/worker/instance.ts").then(async m => { await m.instanceIdentity(); console.log("held"); })`],
    { cwd: process.cwd(), env: process.env, stdio: ["ignore", "pipe", "inherit"] });
    const exited = once(proc, "exit");
    const code = await Promise.race([exited.then(([c]) => c), new Promise(r => setTimeout(() => r("still running"), 15_000))]);
    if (code === "still running") { proc.kill("SIGKILL"); await exited; }
    expect(code).toBe(0);
  }, 30_000);

  // M4: what this proves is that a RUNNING holder is told (and so exits); a frozen one is instance.rv2.int.test.ts's.
  it("a running holder whose session is ended under it is told at once; the proof still wants the quiet window", async () => {
    const before = lost.length;
    const { witness } = parseInstanceIdentity(held[1]) as { witness: string };
    const [classId, key] = witness.split(":").map(Number);
    await sql`SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype = 'advisory' AND objsubid = 2
      AND classid::bigint = ${classId} AND objid::bigint = ${key}`;
    await vi.waitFor(() => { expect(lost.length).toBeGreaterThan(before); }, { timeout: 5000, interval: 50 });
    expect(await processInstanceTerminated(held[1], new Date())).toBe(false);
    expect(await processInstanceTerminated(held[1], quiet())).toBe(true);
    expect(await processInstanceTerminated(held[0], quiet())).toBe(false); // the other holder is untouched
  });

  it("an identity made before the witness (the spike's last lease row) keeps the kernel proof", async () => {
    const legacy = await pidIdentity();
    expect(parseInstanceIdentity(legacy)).toMatchObject({ pid: process.pid, machine: expect.any(String) });
    expect(await processInstanceTerminated(legacy)).toBe(false);
  });

  it("the quiet window covers the executor lease and every driver's longest send", () => {
    const longest = Math.max(...Object.values(TELNYX_SEND_BUDGETS), ...Object.values(TWILIO_SEND_BUDGETS));
    expect(STOP_PROOF_QUIET_MS).toBeGreaterThanOrEqual(EXECUTOR_LEASE_MS + longest);
  });
  it("M1: every identity carries its own nonce", async () => {
    const id = parseInstanceIdentity(held[0]) as { nonce?: string };
    expect(id.nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(id.nonce).not.toBe((parseInstanceIdentity(held[1]) as { nonce?: string }).nonce);
  });
  it("refuses a witness that is not one", async () => {
    expect(() => parseInstanceIdentity(JSON.stringify({ witness: "1:x", pid: 1 }))).toThrow();
    expect(await processInstanceTerminated(JSON.stringify({ witness: "nope", pid: 1 }))).toBe(false);
  });
});
