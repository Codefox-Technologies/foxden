import { describe, expect, it } from "vitest";
import type { JobRow } from "../src/jobs/outbox.ts";
import { createJobRegistry, createJobWorker } from "../src/jobs/worker.ts";

/**
 * The registry and the batch processor, without Postgres. Moved from Corsac's
 * `lib/jobs/handlers.test.ts` when the queue became shared; the SQL — leasing,
 * ownership, backoff, reaping — stays covered by Corsac's
 * `lib/jobs/service.int.test.ts` against a real database.
 */

function job(kind: string, id = "job_test0000000001"): JobRow {
  return {
    id,
    kind,
    payload: { hello: "world" },
    attempts: 1,
    maxAttempts: 5,
    lockedBy: "w1",
    leaseGeneration: 1,
    leaseExpiresAt: new Date(),
  };
}

describe("job dispatch", () => {
  it("routes to the registered handler with the job payload", async () => {
    const { registerHandler, dispatchJob } = createJobRegistry<string>();
    const seen: unknown[] = [];
    registerHandler("email.send", async (payload) => {
      seen.push(payload);
    });
    await dispatchJob(job("email.send"));
    expect(seen).toEqual([{ hello: "world" }]);
  });

  it("passes the leased job row through as the second argument", async () => {
    const { registerHandler, dispatchJob } = createJobRegistry<string>();
    const rows: JobRow[] = [];
    registerHandler("seal.timestamp", async (_payload, row) => {
      rows.push(row);
    });
    const leased = job("seal.timestamp");
    await dispatchJob(leased);
    expect(rows).toEqual([leased]); // attempts/maxAttempts reach retry-aware handlers
  });

  it("throws on unknown kind", async () => {
    const { dispatchJob } = createJobRegistry<string>();
    await expect(dispatchJob(job("no.such.kind"))).rejects.toThrow(/no handler for job kind/);
  });
});

describe("processBatch", () => {
  function fakeOutbox(owned: boolean) {
    const calls: string[] = [];
    const outbox = {
      leaseJobs: async () => [],
      renewJobLease: async () => owned,
      completeJob: async (_db: unknown, j: Pick<JobRow, "id">) => {
        calls.push(`complete ${j.id}`);
        return owned;
      },
      failJob: async (_db: unknown, j: Pick<JobRow, "id">, err: string) => {
        calls.push(`fail ${j.id} ${err}`);
        return owned;
      },
      reapStuckJobs: async () => 0,
    };
    return { outbox, calls };
  }

  it("completes a job whose handler resolves and fails one whose handler throws", async () => {
    const { outbox, calls } = fakeOutbox(true);
    const worker = createJobWorker<null>({
      outbox,
      dispatch: async (j) => {
        if (j.kind === "bad") throw new Error("boom");
      },
    });
    await worker.processBatch(null, [job("good", "a"), job("bad", "b")]);
    expect(calls).toEqual(["complete a", "fail b boom"]);
  });

  it("drops a queued job whose lease renewal failed instead of dispatching it", async () => {
    const { outbox, calls } = fakeOutbox(false);
    const dispatched: string[] = [];
    const worker = createJobWorker<null>({ outbox, dispatch: async () => undefined });
    await worker.processBatch(null, [job("slow", "a"), job("queued", "b")], {
      heartbeatMs: 5,
      dispatch: async (j) => {
        dispatched.push(j.id);
        if (j.id === "a") await new Promise((r) => setTimeout(r, 40)); // outlives a heartbeat
      },
    });
    expect(dispatched).toEqual(["a"]);
    expect(calls).toEqual(["complete a"]);
  });
});

describe("processBatch, when recording the outcome fails", () => {
  function outboxWith(over: { complete?: () => Promise<boolean>; fail?: () => Promise<boolean> }) {
    const calls: string[] = [];
    const outbox = {
      leaseJobs: async () => [],
      renewJobLease: async () => true,
      completeJob: async (_db: unknown, j: Pick<JobRow, "id">) => {
        calls.push(`complete ${j.id}`);
        return over.complete ? over.complete() : true;
      },
      failJob: async (_db: unknown, j: Pick<JobRow, "id">, err: string) => {
        calls.push(`fail ${j.id} ${err}`);
        return over.fail ? over.fail() : true;
      },
      reapStuckJobs: async () => 0,
    };
    return { outbox, calls };
  }

  it("does not file a job whose handler succeeded as failed when completing it throws, and still runs the rest of the batch", async () => {
    const { outbox, calls } = outboxWith({
      complete: async () => {
        if (calls.filter((c) => c.startsWith("complete")).length === 1) throw new Error("connection reset");
        return true;
      },
    });
    const dispatched: string[] = [];
    const worker = createJobWorker<null>({ outbox, dispatch: async (j) => void dispatched.push(j.id) });
    await worker.processBatch(null, [job("a", "a"), job("b", "b")]);
    expect(dispatched).toEqual(["a", "b"]);
    // "a" ran fine: a failed completion is not a handler failure, so failJob is never called for it.
    expect(calls).toEqual(["complete a", "complete b"]);
  });

  it("keeps working through the batch when recording a failure throws", async () => {
    const { outbox, calls } = outboxWith({
      fail: async () => {
        throw new Error("connection reset");
      },
    });
    const dispatched: string[] = [];
    const worker = createJobWorker<null>({
      outbox,
      dispatch: async (j) => {
        dispatched.push(j.id);
        if (j.id === "a") throw new Error("boom");
      },
    });
    await expect(worker.processBatch(null, [job("a", "a"), job("b", "b")])).resolves.toBeUndefined();
    expect(dispatched).toEqual(["a", "b"]);
    expect(calls).toEqual(["fail a boom", "complete b"]);
  });
});

describe("processBatch, the options products pass", () => {
  it("survives a renewal that rejects, rather than an unhandled rejection", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (err: unknown) => unhandled.push(err);
    process.on("unhandledRejection", onUnhandled);
    try {
      const calls: string[] = [];
      const worker = createJobWorker<null>({
        outbox: {
          leaseJobs: async () => [],
          renewJobLease: async () => {
            throw new Error("connection reset");
          },
          completeJob: async (_db, j) => (calls.push(`complete ${j.id}`), true),
          failJob: async () => true,
          reapStuckJobs: async () => 0,
        },
        dispatch: () => new Promise((r) => setTimeout(r, 30)),
        heartbeatMs: 5,
      });
      await worker.processBatch(null, [job("slow", "a")]);
      await new Promise((r) => setTimeout(r, 5));
      expect(calls).toEqual(["complete a"]);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("hands a thrown Retry-After to failJob, and the worker's lease to renewals", async () => {
    const seen: unknown[] = [];
    const worker = createJobWorker<null>({
      outbox: {
        leaseJobs: async () => [],
        renewJobLease: async (_db, _j, _now, leaseSeconds) => (seen.push(`renew ${leaseSeconds}`), true),
        completeJob: async () => true,
        failJob: async (_db, _j, _err, opts) => (seen.push(opts), true),
        reapStuckJobs: async () => 0,
      },
      dispatch: async (j) => {
        await new Promise((r) => setTimeout(r, 15));
        if (j.id === "a") throw Object.assign(new Error("429"), { retryAfterMs: 30_000 });
        throw new Error("plain");
      },
      heartbeatMs: 5,
      leaseSeconds: 600,
    });
    await worker.processBatch(null, [job("x", "a"), job("x", "b")]);
    expect(seen).toContainEqual({ retryAfterMs: 30_000 });
    expect(seen).toContainEqual({ retryAfterMs: undefined });
    expect(seen).toContain("renew 600");
  });
});

describe("loop", () => {
  it("runs beforeCycle each cycle, reaps at most every reapEveryMs, and leases with the worker's lease", async () => {
    const events: string[] = [];
    let cycles = 0;
    const worker = createJobWorker<null>({
      outbox: {
        leaseJobs: async (_db, _w, _b, leaseSeconds) => {
          events.push(`lease ${leaseSeconds}`);
          if (++cycles >= 3) worker.stop();
          return [];
        },
        renewJobLease: async () => true,
        completeJob: async () => true,
        failJob: async () => true,
        reapStuckJobs: async () => (events.push("reap"), 0),
      },
      dispatch: async () => undefined,
      leaseSeconds: 600,
      reapEveryMs: 60_000,
      beforeCycle: async () => void events.push("before"),
    });
    const realSetTimeout = globalThis.setTimeout;
    // The idle poll is five seconds; run it at once here.
    globalThis.setTimeout = ((fn: () => void) => realSetTimeout(fn, 0)) as typeof setTimeout;
    try {
      await worker.loop(null, "w1");
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
    expect(events).toEqual(["before", "reap", "lease 600", "before", "lease 600", "before", "lease 600"]);
  });
});
