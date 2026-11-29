import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * Scheduled gateway calls against real Postgres (migration
 * `0033_suite_mcp_schedules`):
 *
 * 1. The table refuses what the code never writes (an active job with no next
 *    run, an unknown schedule kind or status).
 * 2. The per-person cap holds, and cancelled jobs do not count.
 * 3. **The claim**: a row another process holds is skipped (`SKIP LOCKED`),
 *    two concurrent claims never take the same row, and a claimed job's next
 *    run has already moved on, so it is never claimed twice for one time.
 * 4. A job missed for hours runs once, not once per missed occurrence; a
 *    one-off completes.
 * 5. End to end through the real scheduler ports: a suspended creator's job is
 *    refused, recorded on `/mcp/activity`'s table and paused; a live one runs
 *    against a product and is recorded as succeeded.
 * 6. Status changes are scoped to the owner, and resume rebinds the key.
 *
 * Requires migrations already applied to TEST_DATABASE_URL.
 */

describe("suite MCP scheduled calls", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let orm: typeof import("drizzle-orm");
  let svc: typeof import("@/modules/suite-schedules/service");
  let keys: typeof import("@/modules/mcp-keys/service");

  const orgId = newId("org");
  const mo = newId("idn");
  const other = newId("idn");
  let moKey = "";
  let moKey2 = "";
  let otherKey = "";

  beforeAll(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    orm = await import("drizzle-orm");
    svc = await import("@/modules/suite-schedules/service");
    keys = await import("@/modules/mcp-keys/service");

    await db.insert(schema.orgs).values({ id: orgId, name: `Org ${orgId}`, kind: "client" });
    await db.insert(schema.identities).values([
      { id: mo, email: `${mo}@test.local`, orgId },
      { id: other, email: `${other}@test.local`, orgId },
    ]);
    await db.insert(schema.appGrants).values([
      { id: newId("grt"), identityId: mo, app: "recall", role: "member", grantedBy: mo },
      { id: newId("grt"), identityId: other, app: "recall", role: "member", grantedBy: other },
    ]);
    await db.insert(schema.appIdentities).values({ id: newId("lnk"), identityId: mo, app: "recall", externalUserId: `arc_${mo}` });
    moKey = (await keys.createSuiteKey(db, { identityId: mo, label: "laptop", actorIdentityId: mo })).row.id;
    moKey2 = (await keys.createSuiteKey(db, { identityId: mo, label: "desktop", actorIdentityId: mo })).row.id;
    otherKey = (await keys.createSuiteKey(db, { identityId: other, label: "x", actorIdentityId: other })).row.id;
  }, 30_000);

  // Every test starts with nothing of ours due, so a claim sees only what the test made.
  beforeEach(async () => {
    await db
      .update(schema.suiteMcpSchedules)
      .set({ status: "cancelled", nextRunAt: null })
      .where(orm.inArray(schema.suiteMcpSchedules.identityId, [mo, other]));
  });

  afterAll(async () => {
    const ids = [mo, other];
    const jobs = await db
      .select({ id: schema.suiteMcpSchedules.id })
      .from(schema.suiteMcpSchedules)
      .where(orm.inArray(schema.suiteMcpSchedules.identityId, ids));
    if (jobs.length) {
      await db.delete(schema.auditLog).where(orm.inArray(schema.auditLog.entityId, jobs.map((j) => j.id)));
    }
    await db.delete(schema.suiteMcpSchedules).where(orm.inArray(schema.suiteMcpSchedules.identityId, ids));
    await db.delete(schema.mcpCallEvents).where(orm.inArray(schema.mcpCallEvents.identityRef, ids));
    await db.delete(schema.auditLog).where(orm.inArray(schema.auditLog.actorIdentityId, ids));
    await db.delete(schema.mcpApiKeys).where(orm.inArray(schema.mcpApiKeys.identityId, ids));
    await db.delete(schema.appIdentities).where(orm.inArray(schema.appIdentities.identityId, ids));
    await db.delete(schema.appGrants).where(orm.inArray(schema.appGrants.identityId, ids));
    await db.delete(schema.identities).where(orm.eq(schema.identities.orgId, orgId));
    await db.delete(schema.orgs).where(orm.eq(schema.orgs.id, orgId));
  });

  const make = (over: Partial<Parameters<typeof svc.createSchedule>[1]> = {}) =>
    svc.createSchedule(db, {
      identityId: mo,
      keyId: moKey,
      tool: "arctic_search_meetings",
      arguments: { q: "acme" },
      label: null,
      schedule: { kind: "interval", everyMinutes: 15 },
      nextRunAt: new Date(Date.now() - 60_000),
      ...over,
    });

  const jobRow = async (id: string) =>
    (await db.select().from(schema.suiteMcpSchedules).where(orm.eq(schema.suiteMcpSchedules.id, id)))[0]!;

  it("refuses rows the code never writes", async () => {
    const base = {
      identityId: mo,
      keyId: moKey,
      tool: "arctic_search_meetings",
      schedule: { kind: "interval", everyMinutes: 15 },
    };
    await expect(db.insert(schema.suiteMcpSchedules).values({ ...base, id: newId("sch"), nextRunAt: null })).rejects.toThrow();
    await expect(
      db.insert(schema.suiteMcpSchedules).values({ ...base, id: newId("sch"), nextRunAt: new Date(), schedule: { kind: "cron" } }),
    ).rejects.toThrow();
    await expect(
      db.insert(schema.suiteMcpSchedules).values({ ...base, id: newId("sch"), nextRunAt: new Date(), status: "running" as never }),
    ).rejects.toThrow();
    await expect(
      db.insert(schema.suiteMcpSchedules).values({ ...base, id: newId("sch"), nextRunAt: new Date(), tool: "has space" }),
    ).rejects.toThrow();
  });

  it("holds the per-person cap, and cancelled jobs do not count against it", async () => {
    const { MAX_SCHEDULES_PER_IDENTITY } = await import("@/suite-mcp/schedule");
    const far = new Date(Date.now() + 86_400_000);
    // Racing creates: the advisory lock serialises the count.
    const results = await Promise.all(
      Array.from({ length: MAX_SCHEDULES_PER_IDENTITY + 3 }, () => make({ nextRunAt: far })),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(MAX_SCHEDULES_PER_IDENTITY);
    expect(results.filter((r) => !r.ok).every((r) => !r.ok && r.code === "limit_reached")).toBe(true);
    const one = results.find((r) => r.ok)!;
    if (!one.ok) return;
    await svc.setScheduleStatus(db, { id: one.job.id, action: "cancel", actorIdentityId: mo, ownerIdentityId: mo });
    expect((await make({ nextRunAt: far })).ok).toBe(true);
  }, 30_000);

  it("skips a row another process holds, and two concurrent claims never share one", async () => {
    const postgres = (await import("postgres")).default;
    const held = await make();
    const free = await Promise.all([make(), make(), make(), make()]);
    if (!held.ok) throw new Error("create failed");

    // A second connection holds one row's lock, as another Admin process mid-claim would.
    const other = postgres(process.env.DATABASE_URL!, { max: 1 });
    let release!: () => void;
    const holding = other.begin(async (tx) => {
      await tx`select id from suite_mcp_schedules where id = ${held.job.id} for update`;
      await new Promise<void>((resolve) => (release = resolve));
    });
    await new Promise((r) => setTimeout(r, 100));

    const now = new Date();
    const [a, b] = await Promise.all([svc.claimDueSchedules(db, now, 3), svc.claimDueSchedules(db, now, 3)]);
    const claimedIds = [...a, ...b].map((c) => c.scheduleId);
    expect(claimedIds).not.toContain(held.job.id);
    expect(new Set(claimedIds).size).toBe(claimedIds.length);
    expect(claimedIds.sort()).toEqual(free.map((f) => (f.ok ? f.job.id : "")).sort());

    release();
    await holding;
    await other.end();

    // Released, it is claimed now; and nothing claimed earlier comes back.
    const later = await svc.claimDueSchedules(db, new Date(), 10);
    expect(later.map((c) => c.scheduleId)).toEqual([held.job.id]);
    expect(await svc.claimDueSchedules(db, new Date(), 10)).toEqual([]);
  });

  it("runs a job missed for six hours once, on its grid, and completes a one-off", async () => {
    const sixHoursAgo = new Date(Date.now() - 6 * 3_600_000);
    const missed = await make({ nextRunAt: sixHoursAgo });
    const once = await make({
      schedule: { kind: "once", runAt: new Date(Date.now() - 60_000).toISOString() },
      nextRunAt: new Date(Date.now() - 60_000),
    });
    if (!missed.ok || !once.ok) throw new Error("create failed");
    const now = new Date();
    const claimed = await svc.claimDueSchedules(db, now, 10);
    expect(claimed.map((c) => c.scheduleId).sort()).toEqual([missed.job.id, once.job.id].sort());
    expect(claimed.find((c) => c.scheduleId === missed.job.id)?.dueAt.toISOString()).toBe(sixHoursAgo.toISOString());

    const m = await jobRow(missed.job.id);
    expect(m.status).toBe("active");
    expect(m.runCount).toBe(1);
    expect(m.nextRunAt!.getTime()).toBeGreaterThan(now.getTime());
    expect(m.nextRunAt!.getTime() - now.getTime()).toBeLessThanOrEqual(15 * 60_000);
    // On the 15-minute grid from the missed time, not drifted to "now + 15".
    expect((m.nextRunAt!.getTime() - sixHoursAgo.getTime()) % (15 * 60_000)).toBe(0);
    expect((await jobRow(once.job.id)).status).toBe("completed");

    // One run row each, open until finished.
    const runs = await svc.listRuns(db, missed.job.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.finishedAt).toBeNull();
    expect(await svc.claimDueSchedules(db, new Date(), 10)).toEqual([]);
  });

  it("finishing a run that found the access gone pauses the job, even a completed one-off, and audits it", async () => {
    const once = await make({
      schedule: { kind: "once", runAt: new Date(Date.now() - 60_000).toISOString() },
      nextRunAt: new Date(Date.now() - 60_000),
    });
    if (!once.ok) throw new Error("create failed");
    const [claimed] = await svc.claimDueSchedules(db, new Date(), 10);
    await svc.finishRun(db, {
      runId: claimed!.runId,
      scheduleId: claimed!.scheduleId,
      finishedAt: new Date(),
      result: { outcome: "refused", errorCode: "no_grant", bytesIn: 0, bytesOut: 0, summary: null, pauseCode: "no_grant" },
    });
    const row = await jobRow(once.job.id);
    expect(row).toMatchObject({ status: "paused", pausedReason: "access:no_grant", lastOutcome: "refused", lastErrorCode: "no_grant" });
    const [run] = await svc.listRuns(db, once.job.id);
    expect(run).toMatchObject({ outcome: "refused", errorCode: "no_grant" });
    const audit = await db
      .select({ action: schema.auditLog.action })
      .from(schema.auditLog)
      .where(orm.eq(schema.auditLog.entityId, once.job.id));
    expect(audit.map((a) => a.action).sort()).toEqual(["suite_schedule.created", "suite_schedule.paused"]);
  });

  it("closes a run a dead process left open, without running it again", async () => {
    const job = await make();
    if (!job.ok) throw new Error("create failed");
    const [claimed] = await svc.claimDueSchedules(db, new Date(), 10);
    expect(claimed?.scheduleId).toBe(job.job.id);
    await db
      .update(schema.suiteMcpScheduleRuns)
      .set({ startedAt: new Date(Date.now() - 20 * 60_000) })
      .where(orm.eq(schema.suiteMcpScheduleRuns.id, claimed!.runId));
    expect(await svc.closeAbandonedRuns(db, new Date(Date.now() - 10 * 60_000), new Date())).toBeGreaterThanOrEqual(1);
    const [run] = await svc.listRuns(db, job.job.id);
    expect(run).toMatchObject({ outcome: "failed", errorCode: "interrupted" });
  });

  it("scopes status changes to the owner, and resume rebinds the job to the resuming key", async () => {
    const job = await make({ nextRunAt: new Date(Date.now() + 3_600_000) });
    if (!job.ok) throw new Error("create failed");
    // Attack: another person cannot pause or cancel it through their own connection.
    expect(
      await svc.setScheduleStatus(db, { id: job.job.id, action: "cancel", actorIdentityId: other, ownerIdentityId: other }),
    ).toEqual({ ok: false, code: "not_found" });
    expect((await svc.setScheduleStatus(db, { id: job.job.id, action: "pause", actorIdentityId: mo, ownerIdentityId: mo })).ok).toBe(true);
    expect((await jobRow(job.job.id)).nextRunAt).toBeNull();
    expect(
      await svc.setScheduleStatus(db, { id: job.job.id, action: "pause", actorIdentityId: mo, ownerIdentityId: mo }),
    ).toMatchObject({ ok: false, code: "not_applicable", status: "paused" });
    const resumed = await svc.setScheduleStatus(db, {
      id: job.job.id,
      action: "resume",
      actorIdentityId: mo,
      ownerIdentityId: mo,
      keyId: moKey2,
    });
    expect(resumed.ok).toBe(true);
    const row = await jobRow(job.job.id);
    expect(row.status).toBe("active");
    expect(row.keyId).toBe(moKey2);
    expect(row.nextRunAt!.getTime()).toBeGreaterThan(Date.now());
    // An owner's administrative path (no ownerIdentityId) may cancel anyone's.
    expect((await svc.setScheduleStatus(db, { id: job.job.id, action: "cancel", actorIdentityId: other })).ok).toBe(true);
    expect((await jobRow(job.job.id)).status).toBe("cancelled");
  });

  describe("through the real scheduler ports", () => {
    it("attack: a revoked key's job is refused before any call, recorded, and paused", async () => {
      const { schedulerPorts } = await import("@/suite-mcp/scheduler");
      const { tick } = await import("@/suite-mcp/runner");
      const doomedKey = (await keys.createSuiteKey(db, { identityId: mo, label: "doomed", actorIdentityId: mo })).row.id;
      const job = await make({ keyId: doomedKey });
      if (!job.ok) throw new Error("create failed");
      await keys.revokeMcpKey(db, { id: doomedKey, actorIdentityId: mo });

      expect(await tick(schedulerPorts())).toBe(1);
      const row = await jobRow(job.job.id);
      expect(row).toMatchObject({ status: "paused", pausedReason: "access:key_revoked", lastOutcome: "refused" });
      const events = await db
        .select({ requestId: schema.mcpCallEvents.requestId, status: schema.mcpCallEvents.status, errorCode: schema.mcpCallEvents.errorCode })
        .from(schema.mcpCallEvents)
        .where(orm.and(orm.eq(schema.mcpCallEvents.identityRef, mo), orm.eq(schema.mcpCallEvents.keyRef, doomedKey)));
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ status: "refused", errorCode: "key_revoked" });
      expect(events[0]?.requestId).toMatch(/^smr_[a-z0-9]+:0$/);
    });

    it("attack: a suspended creator's job stops", async () => {
      const { schedulerPorts } = await import("@/suite-mcp/scheduler");
      const { tick } = await import("@/suite-mcp/runner");
      const job = await make({ identityId: other, keyId: otherKey });
      if (!job.ok) throw new Error("create failed");
      await db.update(schema.identities).set({ status: "suspended" }).where(orm.eq(schema.identities.id, other));
      try {
        await tick(schedulerPorts());
      } finally {
        await db.update(schema.identities).set({ status: "active" }).where(orm.eq(schema.identities.id, other));
      }
      expect(await jobRow(job.job.id)).toMatchObject({ status: "paused", pausedReason: "access:identity_suspended" });
    });

    it("runs a live job as its creator against the product and records it on the activity table", async () => {
      const { vi } = await import("vitest");
      const { schedulerPorts } = await import("@/suite-mcp/scheduler");
      const { tick } = await import("@/suite-mcp/runner");
      const seen: string[] = [];
      vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body)) as { method: string; params?: { name: string } };
        seen.push(`${url} ${body.method} ${body.params?.name ?? ""}`);
        const result = { content: [{ type: "text", text: "2 meetings" }] };
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { headers: { "content-type": "application/json" } });
      });
      try {
        const job = await make();
        if (!job.ok) throw new Error("create failed");
        expect(await tick(schedulerPorts())).toBe(1);
        expect(seen).toHaveLength(1);
        expect(seen[0]).toMatch(/\/api\/mcp tools\/call search_meetings$/);
        const row = await jobRow(job.job.id);
        expect(row).toMatchObject({ status: "active", lastOutcome: "succeeded", lastSummary: "2 meetings", runCount: 1 });
        const [run] = await svc.listRuns(db, job.job.id);
        expect(run).toMatchObject({ outcome: "succeeded", errorCode: null, summary: "2 meetings" });
        expect(run!.bytesOut).toBeGreaterThan(0);
        const events = await db
          .select({ requestId: schema.mcpCallEvents.requestId, tool: schema.mcpCallEvents.tool, status: schema.mcpCallEvents.status })
          .from(schema.mcpCallEvents)
          .where(orm.eq(schema.mcpCallEvents.requestId, `${run!.id}:1`));
        expect(events).toEqual([{ requestId: `${run!.id}:1`, tool: "arctic_search_meetings", status: "succeeded" }]);
      } finally {
        vi.unstubAllGlobals();
      }
    }, 30_000);

    it("the kill switch stops every run and leaves the job due", async () => {
      const { schedulerPorts } = await import("@/suite-mcp/scheduler");
      const { tick } = await import("@/suite-mcp/runner");
      const { resetEnvCacheForTests } = await import("@/config/env");
      const job = await make();
      if (!job.ok) throw new Error("create failed");
      process.env.SUITE_MCP_SCHEDULER_DISABLED = "false"; // presence-checked: even "false" stops it
      resetEnvCacheForTests();
      try {
        expect(await tick(schedulerPorts())).toBe(0);
        expect(await jobRow(job.job.id)).toMatchObject({ status: "active", runCount: 0 });
      } finally {
        delete process.env.SUITE_MCP_SCHEDULER_DISABLED;
        resetEnvCacheForTests();
      }
    });
  });
});
