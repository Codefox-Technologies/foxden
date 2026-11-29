import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";
import type { LeasedJob } from "@/modules/jobs/service";

/**
 * The durable job outbox is the crash-safety guarantee every automation,
 * sequence email, SLA task, and acquisition score rides through. These
 * tests pin the behaviour a refactor must never silently break:
 *   - idempotent enqueue (same key never double-enqueues),
 *   - the lease-ownership guard on complete/fail/renew that prevents a
 *     reaped-then-reassigned job from being double-dispatched,
 *   - the exponential backoff schedule and dead-letter threshold,
 *   - the stuck-job reaper only touching expired running rows.
 */
describe("job outbox integration", () => {
  let db: typeof import("@/db/client").db;
  let jobOutbox: typeof import("@/db/schema").jobOutbox;
  let jobs: typeof import("@/modules/jobs/service");
  let eq: typeof import("drizzle-orm").eq;

  beforeEach(async () => {
    ({ db } = await import("@/db/client"));
    ({ jobOutbox } = await import("@/db/schema"));
    jobs = await import("@/modules/jobs/service");
    ({ eq } = await import("drizzle-orm"));
    // Hermetic lease assertions: leaseJobs picks up ANY due row, so start clean.
    await db.delete(jobOutbox);
  });

  afterAll(async () => {
    await db.delete(jobOutbox);
  });

  async function row(id: string) {
    const r = await db.select().from(jobOutbox).where(eq(jobOutbox.id, id)).limit(1);
    if (!r[0]) throw new Error(`job ${id} not found`);
    return r[0];
  }

  async function leaseOne(worker = "worker-a"): Promise<LeasedJob> {
    const [leased] = await jobs.leaseJobs(db, worker, 10);
    if (!leased) throw new Error("expected exactly one leasable job");
    return leased;
  }

  it("enqueues idempotently — a duplicate idempotency key never double-enqueues", async () => {
    const key = `test-idem-${newId("k")}`;
    const first = await db.transaction((tx) => jobs.enqueueJob(tx, "email.send", { n: 1 }, { idempotencyKey: key }));
    const second = await db.transaction((tx) => jobs.enqueueJob(tx, "email.send", { n: 2 }, { idempotencyKey: key }));

    expect(first).not.toBeNull();
    expect(second).toBeNull(); // duplicate → already enqueued
    const all = await db.select().from(jobOutbox);
    expect(all).toHaveLength(1);
    expect(all[0]?.payload).toEqual({ n: 1 }); // original wins, not overwritten
  });

  it("leaseJobs marks running, increments attempts + lease generation, and stamps the worker", async () => {
    await db.transaction((tx) => jobs.enqueueJob(tx, "email.send", {}));
    const leased = await leaseOne();

    expect(leased).toBeTruthy();
    expect(leased.lockedBy).toBe("worker-a");
    expect(leased.attempts).toBe(1);
    expect(leased.leaseGeneration).toBe(1);
    const persisted = await row(leased.id);
    expect(persisted.status).toBe("running");
    expect(persisted.lockedBy).toBe("worker-a");
    expect(persisted.leaseExpiresAt).not.toBeNull();
  });

  it("does not lease jobs whose runAt is still in the future", async () => {
    await db.transaction((tx) => jobs.enqueueJob(tx, "email.send", {}, { runAt: new Date(Date.now() + 60_000) }));
    const leased = await jobs.leaseJobs(db, "worker-a", 10);
    expect(leased).toHaveLength(0);
  });

  it("completeJob succeeds for the lease holder and moves the job to done", async () => {
    await db.transaction((tx) => jobs.enqueueJob(tx, "email.send", {}));
    const leased = await leaseOne();

    expect(await jobs.completeJob(db, leased)).toBe(true);
    const persisted = await row(leased.id);
    expect(persisted.status).toBe("done");
    expect(persisted.doneAt).not.toBeNull();
    expect(persisted.lockedBy).toBeNull();
  });

  it("completeJob returns false once the lease has been reassigned (no double-dispatch)", async () => {
    await db.transaction((tx) => jobs.enqueueJob(tx, "email.send", {}));
    const leased = await leaseOne();

    // Simulate a reaper + re-lease by another worker (new generation, new owner).
    await db
      .update(jobOutbox)
      .set({
        lockedBy: "worker-b",
        leaseGeneration: leased.leaseGeneration + 1,
      })
      .where(eq(jobOutbox.id, leased.id));

    // worker-a's stale handle must NOT be able to complete or fail the job.
    expect(await jobs.completeJob(db, leased)).toBe(false);
    expect(await jobs.failJob(db, leased, new Error("stale"))).toBe(false);
    expect(await jobs.renewJobLease(db, leased)).toBe(false);
    expect((await row(leased.id)).status).toBe("running"); // untouched
  });

  it("failJob reschedules with quadratic backoff (1m, 4m, 9m) while attempts remain", async () => {
    await db.transaction((tx) => jobs.enqueueJob(tx, "email.send", {}, { maxAttempts: 5 }));

    for (const [attempt, expectedMinutes] of [
      [1, 1],
      [2, 4],
      [3, 9],
    ] as const) {
      const leased = await leaseOne();
      expect(leased.attempts).toBe(attempt);
      const before = Date.now();
      expect(await jobs.failJob(db, leased, new Error(`boom ${attempt}`))).toBe(true);

      const persisted = await row(leased.id);
      expect(persisted.status).toBe("failed");
      expect(persisted.lastError).toContain(`boom ${attempt}`);
      const delayMs = persisted.runAt.getTime() - before;
      expect(delayMs).toBeGreaterThanOrEqual(expectedMinutes * 60_000 - 3_000);
      expect(delayMs).toBeLessThanOrEqual(expectedMinutes * 60_000 + 5_000);

      // Make it due again so the next iteration can re-lease it.
      await db.update(jobOutbox).set({ runAt: new Date() }).where(eq(jobOutbox.id, leased.id));
    }
  });

  it("failJob caps backoff at 60 minutes", async () => {
    // attempts=20 → 20²*60000 = 400 min, must clamp to 60.
    const id = newId("job");
    await db.insert(jobOutbox).values({
      id,
      kind: "email.send",
      status: "running",
      attempts: 20,
      maxAttempts: 100,
      lockedBy: "worker-a",
      leaseGeneration: 1,
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });
    const job: LeasedJob = {
      id,
      kind: "email.send",
      payload: {},
      attempts: 20,
      maxAttempts: 100,
      lockedBy: "worker-a",
      leaseGeneration: 1,
      leaseExpiresAt: new Date(),
    };
    const before = Date.now();
    expect(await jobs.failJob(db, job, new Error("cap"))).toBe(true);
    const delayMs = (await row(id)).runAt.getTime() - before;
    expect(delayMs).toBeGreaterThanOrEqual(60 * 60_000 - 3_000);
    expect(delayMs).toBeLessThanOrEqual(60 * 60_000 + 5_000);
  });

  it("failJob dead-letters once attempts reach maxAttempts", async () => {
    await db.transaction((tx) => jobs.enqueueJob(tx, "email.send", {}, { maxAttempts: 1 }));
    const leased = await leaseOne();
    expect(leased.attempts).toBe(1);
    expect(leased.maxAttempts).toBe(1);

    expect(await jobs.failJob(db, leased, new Error("fatal"))).toBe(true);
    const persisted = await row(leased.id);
    expect(persisted.status).toBe("dead"); // no more retries
  });

  it("retries a dead Pulse event without changing its identity or payload", async () => {
    const eventId = newId("evt");
    const idempotencyKey = `pulse-qualified:${newId("dl")}`;
    const id = await db.transaction((tx) =>
      jobs.enqueueJob(
        tx,
        "pulse.opportunity_qualified",
        {
          eventId,
          eventType: "opportunity.qualified",
          version: 1,
          data: { marker: "original" },
        },
        { idempotencyKey, maxAttempts: 1 },
      ),
    );
    if (!id) throw new Error("expected Pulse job");
    const leased = await leaseOne();
    await jobs.failJob(db, leased, new Error("Pulse unavailable"));
    const dead = await row(id);

    const retried = await jobs.retryJob(db, id);
    expect(retried.payload).toEqual(dead.payload);
    const pending = await row(id);
    expect(pending).toMatchObject({
      id,
      status: "pending",
      attempts: 0,
      idempotencyKey,
      lastError: null,
      payload: dead.payload,
    });
    expect(pending.leaseGeneration).toBe(dead.leaseGeneration + 1);
    expect(pending.payload.eventId).toBe(eventId);

    const replay = await leaseOne("worker-replay");
    expect(replay.id).toBe(id);
    expect(replay.payload.eventId).toBe(eventId);
  });

  it("refuses a job that has not failed, whatever its kind", async () => {
    // The status is what makes a requeue safe, so both of these are still
    // refused — they are pending, not failed.
    const emailId = await db.transaction((tx) => jobs.enqueueJob(tx, "email.send", {}));
    const pulseId = await db.transaction((tx) =>
      jobs.enqueueJob(tx, "pulse.opportunity_qualified", {
        eventId: newId("evt"),
      }),
    );
    await expect(jobs.retryJob(db, emailId!)).rejects.toThrow("Only failed or dead jobs can be retried");
    await expect(jobs.retryJob(db, pulseId!)).rejects.toThrow("Only failed or dead jobs can be retried");
  });

  it("retries a failed job that is not a Pulse event", async () => {
    // The kind predicate used to be part of the WHERE, so the Job queue page
    // listed a dead call.transcribe and had no button for it. Only the status
    // gates it now.
    const id = await db.transaction((tx) =>
      jobs.enqueueJob(tx, "call.transcribe", { callId: newId("call") }, { maxAttempts: 1 }),
    );
    const leased = await leaseOne();
    await jobs.failJob(db, leased, new Error("STT unavailable"));
    expect((await row(id!)).status).toBe("dead");

    const retried = await jobs.retryJob(db, id!);
    expect(retried.kind).toBe("call.transcribe");
    expect(await row(id!)).toMatchObject({ status: "pending", attempts: 0, lastError: null });
  });

  it("reapStuckJobs only fails running jobs whose lease has expired", async () => {
    const expired = newId("job");
    const fresh = newId("job");
    const pending = newId("job");
    await db.insert(jobOutbox).values([
      {
        id: expired,
        kind: "email.send",
        status: "running",
        lockedBy: "dead-worker",
        leaseGeneration: 1,
        leaseExpiresAt: new Date(Date.now() - 60_000), // past → reap
      },
      {
        id: fresh,
        kind: "email.send",
        status: "running",
        lockedBy: "live-worker",
        leaseGeneration: 1,
        leaseExpiresAt: new Date(Date.now() + 60_000), // future → keep
      },
      { id: pending, kind: "email.send", status: "pending" }, // never touched
    ]);

    const reaped = await jobs.reapStuckJobs(db);
    expect(reaped).toBe(1);
    expect((await row(expired)).status).toBe("failed");
    expect((await row(expired)).lockedBy).toBeNull();
    // Backed off like a throw (attempts 0 reads as the first failure: a minute),
    // so a job that hangs is not re-leased on the very next poll.
    expect((await row(expired)).runAt.getTime()).toBeGreaterThan(Date.now() + 50_000);
    expect((await row(fresh)).status).toBe("running");
    expect((await row(pending)).status).toBe("pending");
  });
});
