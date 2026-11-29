import { beforeEach, describe, expect, it } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  mcpCallOut,
  mcpDirectiveCursor,
  mcpDisabledIdentities,
  mcpDisabledKeys,
  mcpDisabledTools,
  mcpToolCallLimits,
} from "@/lib/db/schema";
import { enqueueMcpCallOut, mcpAuditRail, shouldRefuseCorsacMcpCall } from "./directives";

/**
 * The audit rail against a real Postgres.
 *
 * The rail's logic lives in `@codefox/shared/mcp/audit-rail.ts`, shared with
 * Pampas, and it drives the six tables through a deliberately opaque column
 * type — the compiler cannot see that a column named there exists in the
 * migration here. Its unit tests cover the branching with a fake database;
 * this covers the half they cannot: that the SQL those branches emit runs, on
 * this product's schema, with this product's driver.
 *
 * Corsac's integration job is where it lives because this job is the one with
 * a Postgres attached. Pampas carries the identical schema, which makes it
 * evidence about Pampas too.
 */

const KEY = "k_int_rail";
const IDENTITY = "u_int_rail";
const TOOL = "int_rail_tool";

async function clean(): Promise<void> {
  await db.delete(mcpDisabledKeys).where(inArray(mcpDisabledKeys.keyRef, [KEY, "foxden_gateway", "codefox_gateway", "suite-gateway"]));
  await db.delete(mcpDisabledIdentities).where(eq(mcpDisabledIdentities.identityRef, IDENTITY));
  await db.delete(mcpDisabledTools).where(eq(mcpDisabledTools.tool, TOOL));
  await db.delete(mcpToolCallLimits).where(eq(mcpToolCallLimits.tool, TOOL));
  // The outbox too: the ceiling is counted over a rolling 24h window, so a row
  // this file enqueued on an earlier run against the same database is still
  // inside it and is legitimately counted. CI never sees that — each job gets a
  // fresh Postgres — but a second local run used to fail with a count that grew
  // by two each time.
  await db.delete(mcpCallOut).where(sql`${mcpCallOut.payload} ->> 'tool' = ${TOOL}`);
}

function call(status: "succeeded" | "refused") {
  return {
    v: 1,
    app: "corsac",
    requestId: `int_${Math.random().toString(16).slice(2)}`,
    keyRef: KEY,
    identityRef: IDENTITY,
    tool: TOOL,
    status,
    startedAt: new Date().toISOString(),
    durationMs: 3,
  } as never;
}

describe("the MCP audit rail on real Postgres", () => {
  beforeEach(clean);

  it("re-applies a disable without failing on the unique key", async () => {
    // Admin publishes desired state and re-asserts it on every poll, so the
    // second arrival of the same directive must be a no-op, not a 23505.
    await mcpAuditRail.applyDirective({ kind: "key.disable", keyRef: KEY, reason: "leaked" } as never);
    await mcpAuditRail.applyDirective({ kind: "key.disable", keyRef: KEY, reason: "still leaked" } as never);

    const rows = await db.select().from(mcpDisabledKeys).where(eq(mcpDisabledKeys.keyRef, KEY));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.reason).toBe("still leaked");

    expect((await shouldRefuseCorsacMcpCall({ keyRef: KEY, identityRef: IDENTITY, tool: TOOL })).refuse).toBe(true);

    await mcpAuditRail.applyDirective({ kind: "key.enable", keyRef: KEY } as never);
    expect((await shouldRefuseCorsacMcpCall({ keyRef: KEY, identityRef: IDENTITY, tool: TOOL })).refuse).toBe(false);
  });

  it("still parks the gateway from a row written under its old spelling, and either enable clears it", async () => {
    // Corsac stamped the gateway `suite-gateway` earlier, and `codefox_gateway` until the rename
    // a park from then must hold under the current `foxden_gateway` spelling.
    await mcpAuditRail.applyDirective({ kind: "key.disable", keyRef: "suite-gateway" } as never);
    expect((await shouldRefuseCorsacMcpCall({ keyRef: "foxden_gateway", identityRef: IDENTITY, tool: TOOL })).refuse).toBe(true);
    expect((await shouldRefuseCorsacMcpCall({ keyRef: "codefox_gateway", identityRef: IDENTITY, tool: TOOL })).refuse).toBe(true);
    expect((await shouldRefuseCorsacMcpCall({ keyRef: KEY, identityRef: IDENTITY, tool: TOOL })).refuse).toBe(false);

    await mcpAuditRail.applyDirective({ kind: "key.enable", keyRef: "foxden_gateway" } as never);
    expect(await db.select().from(mcpDisabledKeys).where(eq(mcpDisabledKeys.keyRef, "suite-gateway"))).toEqual([]);
    expect((await shouldRefuseCorsacMcpCall({ keyRef: "foxden_gateway", identityRef: IDENTITY, tool: TOOL })).refuse).toBe(false);
    expect((await shouldRefuseCorsacMcpCall({ keyRef: "codefox_gateway", identityRef: IDENTITY, tool: TOOL })).refuse).toBe(false);
  });

  it("counts a ceiling out of the outbox, and does not count refusals", async () => {
    // The windowed count is the one query in the rail that reads JSON out of
    // the payload; a refused call must not consume the ceiling, or being over
    // the limit becomes self-sustaining.
    await enqueueMcpCallOut(call("succeeded"));
    await enqueueMcpCallOut(call("succeeded"));
    await enqueueMcpCallOut(call("refused"));
    await mcpAuditRail.applyDirective({ kind: "app.limit.set", tool: TOOL, callsPerDay: 3 } as never);

    const state = await mcpAuditRail.readDirectiveState({ keyRef: KEY, identityRef: IDENTITY, tool: TOOL });
    expect(state.toolCallLimit).toBe(3);
    expect(state.toolCallsToday).toBe(2);

    // A null ceiling is an unset: the row goes, and the read says "no limit".
    await mcpAuditRail.applyDirective({ kind: "app.limit.set", tool: TOOL, callsPerDay: null } as never);
    expect((await mcpAuditRail.readDirectiveState({ keyRef: KEY, identityRef: IDENTITY, tool: TOOL })).toolCallLimit).toBeNull();
  });

  it("round-trips the directive cursor through its singleton row", async () => {
    await mcpAuditRail.saveCursor("00000000000000000042");
    expect(await mcpAuditRail.loadCursor()).toBe("00000000000000000042");

    // Singleton by construction: a second save updates rather than inserts.
    await mcpAuditRail.saveCursor("00000000000000000043");
    expect(await db.select().from(mcpDirectiveCursor)).toHaveLength(1);
    expect(await mcpAuditRail.loadCursor()).toBe("00000000000000000043");
  });

  it("writes an outbox row per call, unposted", async () => {
    const { id } = await enqueueMcpCallOut(call("succeeded"));
    const row = (await db.select().from(mcpCallOut).where(eq(mcpCallOut.id, id)))[0];
    expect(row?.postedAt).toBeNull();
    expect(row?.attempts).toBe(0);
  });
});
