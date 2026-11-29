import { describe, expect, it } from "vitest";
import { ToolCache, type CallRecord, type GatewayDeps } from "./gateway";
import {
  ABANDONED_RUN_MS,
  runClaimed,
  SCHEDULER_BATCH,
  SCHEDULER_CONCURRENCY,
  tick,
  type CallerCheck,
  type ClaimedRunLike,
  type RunnerPorts,
  type RunResult,
} from "./runner";

/**
 * The scheduler's loop over fake ports: no database, no timers. The claim
 * itself (SKIP LOCKED, advancing the next run) is proven against Postgres in
 * `tests/integration/suite-schedules.test.ts`.
 */

const FENNEC = "https://crm.test/mcp";

const json = (value: unknown) =>
  new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });

function run(over: Partial<ClaimedRunLike> = {}): ClaimedRunLike {
  return {
    runId: "smr_1",
    scheduleId: "sch_1",
    identityId: "idn_mo",
    keyId: "mck_1",
    tool: "fennec_list_deals",
    arguments: { q: "acme" },
    dueAt: new Date(0),
    ...over,
  };
}

function ports(over: {
  claimed?: ClaimedRunLike[];
  caller?: CallerCheck<string> | (() => Promise<CallerCheck<string>>);
  deps?: Partial<GatewayDeps>;
  fetch?: (body: { method: string; params?: { name?: string } }) => Promise<Response>;
  disabled?: boolean;
}) {
  const finished: Array<{ run: ClaimedRunLike; result: RunResult }> = [];
  const refusals: Array<{ code: string }> = [];
  const forwarded: string[] = [];
  const records: CallRecord[] = [];
  let claims = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  const p: RunnerPorts<string> = {
    disabled: () => over.disabled ?? false,
    claim: async (_now, limit) => {
      claims++;
      return (over.claimed ?? [run()]).slice(0, limit);
    },
    resolveCaller: async () =>
      typeof over.caller === "function" ? over.caller() : (over.caller ?? { ok: true, caller: "idn_mo" }),
    depsFor: (_caller, _run, observe) => ({
      identityId: "idn_mo",
      reach: async () => ({ upstreams: [{ app: "fennec", prefix: "fennec", url: FENNEC }], skipped: [], admin: null }),
      mint: async () => ({ ok: true, token: "t" }),
      cache: new ToolCache(),
      callTimeoutMs: 50,
      fetchImpl: (async (_url: string, init: RequestInit) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        const body = JSON.parse(String(init.body));
        forwarded.push(body.params?.name ?? body.method);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
        return over.fetch ? over.fetch(body) : json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "3 deals" }] } });
      }) as unknown as typeof fetch,
      onCall: async (r) => {
        observe(r);
        records.push(r);
      },
      ...over.deps,
    }),
    recordRefusal: async (_run, code) => {
      refusals.push({ code });
    },
    finish: async (r, result) => {
      finished.push({ run: r, result });
    },
    closeAbandoned: async () => 0,
    now: () => 1_000_000,
    log: () => {},
  };
  return { p, finished, refusals, forwarded, records, claims: () => claims, maxInFlight: () => maxInFlight };
}

describe("runClaimed", () => {
  it("runs the call as its creator and records it like a live call", async () => {
    const t = ports({});
    const result = await runClaimed(run(), t.p);
    expect(result).toMatchObject({ outcome: "succeeded", errorCode: null, summary: "3 deals", pauseCode: null });
    expect(t.forwarded).toEqual(["list_deals"]);
    // The same onCall record a live call writes: that is what puts it on /mcp/activity.
    expect(t.records).toMatchObject([{ app: "fennec", tool: "fennec_list_deals", outcome: "succeeded" }]);
    expect(result.bytesOut).toBeGreaterThan(0);
  });

  it("attack: a job whose creator was suspended is refused before anything is sent, recorded, and paused", async () => {
    const t = ports({ caller: { ok: false, code: "identity_suspended" } });
    const result = await runClaimed(run(), t.p);
    expect(result).toMatchObject({ outcome: "refused", errorCode: "identity_suspended", pauseCode: "identity_suspended" });
    expect(t.forwarded).toEqual([]);
    expect(t.refusals).toEqual([{ code: "identity_suspended" }]);
  });

  it("attack: a job created with a key that was since revoked does not keep acting", async () => {
    const t = ports({ caller: { ok: false, code: "key_revoked" } });
    const result = await runClaimed(run(), t.p);
    expect(result.pauseCode).toBe("key_revoked");
    expect(t.forwarded).toEqual([]);
  });

  it("attack: a grant revoked after scheduling is refused by the gateway's own reach, and pauses the job", async () => {
    const t = ports({
      deps: { reach: async () => ({ upstreams: [], skipped: [{ app: "fennec", prefix: "fennec", reason: "no_grant" }], admin: null }) },
    });
    const result = await runClaimed(run(), t.p);
    expect(result).toMatchObject({ outcome: "refused", errorCode: "no_grant", pauseCode: "no_grant" });
    expect(t.forwarded).toEqual([]);
  });

  it("attack: a parked key (fleet directive) is refused, and pauses the job", async () => {
    const t = ports({ deps: { enforce: async () => "key_disabled" } });
    const result = await runClaimed(run(), t.p);
    expect(result).toMatchObject({ outcome: "refused", errorCode: "key_disabled", pauseCode: "key_disabled" });
    expect(t.forwarded).toEqual([]);
  });

  it("the daily ceiling refuses this run without pausing the job", async () => {
    const t = ports({ deps: { enforce: async () => "tool_call_limit_exceeded" } });
    const result = await runClaimed(run(), t.p);
    expect(result).toMatchObject({ outcome: "refused", pauseCode: null });
  });

  it("a product failure fails the run and keeps the schedule", async () => {
    const t = ports({ fetch: async () => new Response("x", { status: 502 }) });
    const result = await runClaimed(run(), t.p);
    expect(result).toMatchObject({ outcome: "failed", errorCode: "upstream_http", pauseCode: null });
  });

  it("a product answering 403 to the call made as them pauses it", async () => {
    const t = ports({ fetch: async () => new Response("no", { status: 403 }) });
    expect((await runClaimed(run(), t.p)).pauseCode).toBe("upstream_403");
  });

  it("a scheduled batch runs every entry through the same path", async () => {
    const t = ports({});
    const result = await runClaimed(
      run({ tool: "foxden_batch", arguments: { calls: [{ tool: "fennec_list_deals" }, { tool: "fennec_get_deal", arguments: { id: "d1" } }] } }),
      t.p,
    );
    expect(result.outcome).toBe("succeeded");
    expect(t.forwarded.sort()).toEqual(["get_deal", "list_deals"]);
    expect(t.records).toHaveLength(2);
  });

  it("refuses any other gateway tool at run time, even one stored by hand", async () => {
    const t = ports({});
    const result = await runClaimed(run({ tool: "foxden_schedule" }), t.p);
    expect(result.outcome).toBe("failed");
    expect(t.forwarded).toEqual([]);
  });

  it("an access check that cannot answer fails the run but never pauses on a guess", async () => {
    const t = ports({ caller: async () => Promise.reject(new Error("db down")) });
    expect(await runClaimed(run(), t.p)).toMatchObject({ outcome: "failed", errorCode: "access_check_failed", pauseCode: null });
  });
});

describe("tick", () => {
  it("does nothing at all with the kill switch on: nothing claimed, nothing advanced", async () => {
    const t = ports({ disabled: true });
    expect(await tick(t.p)).toBe(0);
    expect(t.claims()).toBe(0);
    expect(t.forwarded).toEqual([]);
  });

  it(`claims at most ${SCHEDULER_BATCH}, runs ${SCHEDULER_CONCURRENCY} at a time, stores every result`, async () => {
    const claimed = Array.from({ length: 20 }, (_, i) => run({ runId: `smr_${i}`, scheduleId: `sch_${i}` }));
    const t = ports({ claimed });
    expect(await tick(t.p)).toBe(SCHEDULER_BATCH);
    expect(t.finished).toHaveLength(SCHEDULER_BATCH);
    expect(t.maxInFlight()).toBeLessThanOrEqual(SCHEDULER_CONCURRENCY);
    expect(t.maxInFlight()).toBeGreaterThan(1);
  });

  it("closes runs left open longer than any run can take", async () => {
    const seen: Date[] = [];
    const t = ports({ claimed: [] });
    t.p.closeAbandoned = async (olderThan) => {
      seen.push(olderThan);
      return 1;
    };
    await tick(t.p);
    expect(seen[0]?.getTime()).toBe(1_000_000 - ABANDONED_RUN_MS);
  });

  it("a result that cannot be stored does not stop the others", async () => {
    const t = ports({ claimed: [run({ runId: "a" }), run({ runId: "b" })] });
    const stored: string[] = [];
    t.p.finish = async (r) => {
      if (r.runId === "a") throw new Error("db");
      stored.push(r.runId);
    };
    await tick(t.p);
    expect(stored).toEqual(["b"]);
  });
});
