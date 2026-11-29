import { eq, inArray } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { jobOutbox } from "@/lib/db/schema";
import {
  completeJob,
  enqueueJob,
  failJob,
  leaseJobs,
  listJobs,
  reapStuckJobs,
  retryJob,
} from "./service";
import { processBatch } from "./worker";

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

describe("job outbox", () => {
  beforeAll(async () => {
    // Only this file touches job_outbox; clear leftovers so fixed
    // idempotency keys stay deterministic across re-runs.
    await db.delete(jobOutbox);
  });

  it("enqueue → lease → complete", async () => {
    const id = await enqueueJob(db, "email.send", { to: "a@x.com" });
    expect(id).toBeTruthy();
    const leased = await leaseJobs(db, "w1", 10);
    expect(leased.map((j) => j.id)).toContain(id);
    const again = await leaseJobs(db, "w2", 10);
    expect(again.map((j) => j.id)).not.toContain(id); // leased rows are invisible
    const mine = leased.find((j) => j.id === id)!;
    expect(await completeJob(db, mine)).toBe(true);
  });

  it("idempotency key dedupes", async () => {
    const a = await enqueueJob(db, "reminder.sweep", {}, { idempotencyKey: "sweep:bucket9" });
    const b = await enqueueJob(db, "reminder.sweep", {}, { idempotencyKey: "sweep:bucket9" });
    expect(a).toBeTruthy();
    expect(b).toBeNull();
  });

  it("failJob backs off then deads out", async () => {
    const id = (await enqueueJob(db, "email.send", {}, { maxAttempts: 1 }))!;
    const leased = await leaseJobs(db, "w1", 10);
    const mine = leased.find((j) => j.id === id)!;
    await failJob(db, mine, "boom");
    const released = await leaseJobs(db, "w1", 10);
    expect(released.map((j) => j.id)).not.toContain(id); // dead, not retried
  });

  it("reap returns expired leases to pending", async () => {
    const id = (await enqueueJob(db, "email.send", { n: 2 }))!;
    // simulate a crashed worker: backdate the lease
    await db
      .update(jobOutbox)
      .set({ status: "running", leaseExpiresAt: new Date(Date.now() - 60_000) })
      .where(eq(jobOutbox.id, id));
    await reapStuckJobs(db);
    const leased = await leaseJobs(db, "w3", 10);
    expect(leased.map((j) => j.id)).toContain(id);
  });

  it("stale worker cannot complete a re-leased job", async () => {
    const id = (await enqueueJob(db, "email.send", { stale: true }))!;
    const w1Row = (await leaseJobs(db, "w1", 10)).find((j) => j.id === id)!;
    // w1 "crashes": its lease expires, the reaper frees the job, w2 re-leases it
    await db
      .update(jobOutbox)
      .set({ leaseExpiresAt: new Date(Date.now() - 60_000) })
      .where(eq(jobOutbox.id, id));
    await reapStuckJobs(db);
    const w2Rows = await leaseJobs(db, "w2", 10);
    expect(w2Rows.map((j) => j.id)).toContain(id);
    // w1's stale completion is a guarded no-op — the job stays w2's
    expect(await completeJob(db, w1Row)).toBe(false);
    const [row] = await db.select().from(jobOutbox).where(eq(jobOutbox.id, id));
    expect(row.status).toBe("running");
    expect(row.lockedBy).toBe("w2");
  });

  it(
    "batch heartbeat renews every leased job, not just the running one",
    { timeout: 20_000 },
    async () => {
      // Earlier tests leave leased/pending leftovers; clear so the w2 steal
      // check below can assert on the whole table.
      await db.delete(jobOutbox);

      // Short 2s lease with a 500ms heartbeat: the slow handler (3.5s)
      // outlives the ORIGINAL lease of both jobs, so only batch-wide renewal
      // keeps the queued second job from being reaped and double-dispatched.
      const leaseSeconds = 2;
      const idSlow = (await enqueueJob(db, "email.send", { which: "slow" }))!;
      const idFast = (await enqueueJob(db, "email.send", { which: "fast" }))!;
      const leased = await leaseJobs(db, "w1", 10, leaseSeconds);
      const slow = leased.find((j) => j.id === idSlow)!;
      const fast = leased.find((j) => j.id === idFast)!;
      expect(slow).toBeTruthy();
      expect(fast).toBeTruthy();

      const dispatched: string[] = [];
      const batchDone = processBatch(db, [slow, fast], {
        heartbeatMs: 500,
        leaseSeconds,
        dispatch: async (job) => {
          dispatched.push(job.id);
          if (job.id === idSlow) await sleep(3_500);
        },
      });

      // 3s in: both original 2s leases would have expired without the batch
      // heartbeat. The reaper must find nothing, and a second worker must
      // not be able to steal the queued job.
      await sleep(3_000);
      expect(await reapStuckJobs(db)).toBe(0);
      const stolen = await leaseJobs(db, "w2", 10, leaseSeconds);
      expect(stolen).toHaveLength(0);

      await batchDone;
      // Each job dispatched exactly once (no double dispatch), both completed.
      expect(dispatched).toEqual([idSlow, idFast]);
      const rows = await db
        .select({ id: jobOutbox.id, status: jobOutbox.status })
        .from(jobOutbox)
        .where(inArray(jobOutbox.id, [idSlow, idFast]));
      expect(rows.map((r) => r.status)).toEqual(["done", "done"]);
    },
  );

  it("reap deads a job whose attempts are exhausted (poison pill)", async () => {
    const id = await enqueueJob(db, "email.send", {}, { maxAttempts: 2 });
    // Simulate two crash cycles: lease (attempts→1, →2), expire, reap.
    for (let i = 0; i < 2; i++) {
      const [job] = await leaseJobs(db, "w1", 1, -1); // already-expired lease
      expect(job.id).toBe(id);
      await reapStuckJobs(db);
    }
    const [row] = await db.select().from(jobOutbox).where(eq(jobOutbox.id, id!));
    expect(row.status).toBe("dead"); // was: pending forever
  });

  it("retryJob makes a dead job leasable again", async () => {
    const id = (await enqueueJob(db, "email.send", { retry: true }, { maxAttempts: 1 }))!;
    const mine = (await leaseJobs(db, "w1", 10)).find((j) => j.id === id)!;
    await failJob(db, mine, "boom"); // attempts 1 >= maxAttempts 1 → dead
    expect(await retryJob(db, id)).toBe(true);
    const [row] = await db.select().from(jobOutbox).where(eq(jobOutbox.id, id));
    expect(row.status).toBe("pending");
    expect(row.attempts).toBe(0);
    expect(row.lastError).toBeNull();
    const leased = await leaseJobs(db, "w1", 10);
    expect(leased.map((j) => j.id)).toContain(id);
  });

  it("retryJob refuses a done job and leaves it untouched", async () => {
    const id = (await enqueueJob(db, "email.send", { done: true }))!;
    const mine = (await leaseJobs(db, "w1", 10)).find((j) => j.id === id)!;
    expect(await completeJob(db, mine)).toBe(true);
    expect(await retryJob(db, id)).toBe(false);
    const [row] = await db.select().from(jobOutbox).where(eq(jobOutbox.id, id));
    expect(row.status).toBe("done");
    expect(row.attempts).toBe(1);
    expect(row.doneAt).not.toBeNull();
  });

  it("listJobs filters by status", async () => {
    const id = (await enqueueJob(db, "email.send", { list: true }))!;
    await db.update(jobOutbox).set({ status: "dead" }).where(eq(jobOutbox.id, id));
    const dead = await listJobs(db, { status: "dead" });
    expect(dead.map((j) => j.id)).toContain(id);
    expect(dead.every((j) => j.status === "dead")).toBe(true);
    const all = await listJobs(db);
    expect(all.map((j) => j.id)).toContain(id);
    expect(all.some((j) => j.status !== "dead")).toBe(true); // unfiltered sees the rest
  });
});
