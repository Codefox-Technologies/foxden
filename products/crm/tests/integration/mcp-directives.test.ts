import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";
import {
  applyDirective,
  enqueueMcpCall,
  loadCursor,
  markOutboxPosted,
  readDirectiveState,
  readOutboxPending,
  recordOutboxFailure,
  saveCursor,
} from "@/modules/mcp-directives/service";
import { shouldRefuseMcpCall } from "@codefox/shared/contracts/mcp-events-client";
import type { McpCallEvent, McpDirective } from "@codefox/shared/contracts/mcp-events";

/**
 * The Fennec producer half of the fleet-wide MCP audit rail. Two loops the
 * request handler and worker share pin here:
 *
 *   - Outbox lifecycle: enqueue → readPending returns it → markPosted →
 *     readPending returns nothing. This is the contract admin's producer
 *     helper drives; a regression here silently drops audit events.
 *
 *   - Directive lifecycle: applyDirective reconciles state → readDirectiveState
 *     surfaces it → shouldRefuseMcpCall answers with the narrowest code.
 *     The enable-directive counterpart clears state. `applyDirective` is
 *     idempotent (a second identical directive is a no-op).
 */
describe("mcp audit rail integration", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let userId: string;
  let keyRef: string;
  const tool = "list_leads";

  function event(status: McpCallEvent["status"], overrides: Partial<McpCallEvent> = {}): McpCallEvent {
    const now = new Date().toISOString();
    return {
      v: 1,
      app: "fennec",
      requestId: newId("mcr"),
      keyRef,
      identityRef: userId,
      tool,
      status,
      errorCode: status === "succeeded" ? null : "test_reason",
      bytesIn: 10,
      bytesOut: status === "succeeded" ? 200 : 0,
      startedAt: now,
      finishedAt: now,
      ...overrides,
    };
  }

  beforeEach(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    // Hermetic — the audit tables are tiny and shared across tests here.
    await db.delete(schema.mcpCallOut);
    await db.delete(schema.mcpDisabledKeys);
    await db.delete(schema.mcpDisabledIdentities);
    await db.delete(schema.mcpDisabledTools);
    await db.delete(schema.mcpToolCallLimits);
    userId = `usr_${newId("t").slice(2)}`;
    keyRef = `mck_${newId("t").slice(2)}`;
  });

  afterAll(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    await db.delete(schema.mcpCallOut);
    await db.delete(schema.mcpDisabledKeys);
    await db.delete(schema.mcpDisabledIdentities);
    await db.delete(schema.mcpDisabledTools);
    await db.delete(schema.mcpToolCallLimits);
  });

  it("outbox: enqueue → readPending → markPosted → gone", async () => {
    const e1 = event("succeeded");
    const e2 = event("failed", { errorCode: "boom" });
    const { id: id1 } = await enqueueMcpCall(db, e1);
    const { id: id2 } = await enqueueMcpCall(db, e2);

    const pending = await readOutboxPending(db, 100);
    expect(pending.map((r) => r.id).sort()).toEqual([id1, id2].sort());
    expect(pending[0]?.event.tool).toBe(tool);
    expect(pending[0]?.attempts).toBe(0);

    // Mark only the first — the second stays pending until its turn.
    await markOutboxPosted(db, [id1]);
    const stillPending = await readOutboxPending(db, 100);
    expect(stillPending.map((r) => r.id)).toEqual([id2]);

    // Record a failure on the remaining row; attempts must increment (the
    // shared producer's caller uses this to bound backoff).
    await recordOutboxFailure(db, [id2], "admin returned 500");
    const bumped = await readOutboxPending(db, 100);
    expect(bumped[0]?.attempts).toBe(1);

    // Finish the second — the outbox reads empty.
    await markOutboxPosted(db, [id2]);
    expect(await readOutboxPending(db, 100)).toEqual([]);
  });

  it("directive apply → state read → shouldRefuseMcpCall reports the narrowest reason", async () => {
    // Base state: nothing disabled → not refused.
    const before = await readDirectiveState(db, { keyRef, identityRef: userId, tool });
    expect(before).toEqual({
      keyDisabled: false,
      identityDisabled: false,
      toolDisabled: false,
      toolCallLimit: null,
      toolCallsToday: 0,
    });
    expect(shouldRefuseMcpCall(before)).toEqual({ refuse: false });

    // Disable the tool → refused with tool_disabled.
    const toolOff: McpDirective = {
      kind: "tool.disable",
      cursor: "00000000000000000001",
      app: "fennec",
      tool,
      reason: "hotfix",
    };
    await applyDirective(db, toolOff);
    const withToolOff = await readDirectiveState(db, { keyRef, identityRef: userId, tool });
    expect(withToolOff.toolDisabled).toBe(true);
    expect(shouldRefuseMcpCall(withToolOff)).toEqual({ refuse: true, code: "tool_disabled" });

    // Also disable the identity — the narrower `identity_disabled` beats
    // the wider `tool_disabled` per shouldRefuseMcpCall's ordering.
    await applyDirective(db, {
      kind: "identity.disable",
      cursor: "00000000000000000002",
      app: "fennec",
      identityRef: userId,
    });
    const withIdentityOff = await readDirectiveState(db, { keyRef, identityRef: userId, tool });
    expect(shouldRefuseMcpCall(withIdentityOff)).toEqual({
      refuse: true,
      code: "identity_disabled",
    });

    // Disable the key — the narrowest reason wins.
    await applyDirective(db, {
      kind: "key.disable",
      cursor: "00000000000000000003",
      app: "fennec",
      keyRef,
    });
    const withKeyOff = await readDirectiveState(db, { keyRef, identityRef: userId, tool });
    expect(shouldRefuseMcpCall(withKeyOff)).toEqual({ refuse: true, code: "key_disabled" });

    // Apply is idempotent — reapplying key.disable does not error or fork.
    await applyDirective(db, {
      kind: "key.disable",
      cursor: "00000000000000000004",
      app: "fennec",
      keyRef,
    });

    // Enable the key → key_disabled clears; identity_disabled surfaces again.
    await applyDirective(db, {
      kind: "key.enable",
      cursor: "00000000000000000005",
      app: "fennec",
      keyRef,
    });
    const afterKeyOn = await readDirectiveState(db, { keyRef, identityRef: userId, tool });
    expect(afterKeyOn.keyDisabled).toBe(false);
    expect(shouldRefuseMcpCall(afterKeyOn)).toEqual({ refuse: true, code: "identity_disabled" });

    // Set a per-tool ceiling with no counted calls today → still not the
    // reason (identity_disabled remains narrower); after clearing identity
    // and stuffing the outbox above the ceiling, the ceiling refuses.
    await applyDirective(db, {
      kind: "app.limit.set",
      cursor: "00000000000000000006",
      app: "fennec",
      tool,
      callsPerDay: 1,
    });
    await applyDirective(db, {
      kind: "identity.enable",
      cursor: "00000000000000000007",
      app: "fennec",
      identityRef: userId,
    });
    // Also re-enable the tool so only the ceiling can bite.
    await applyDirective(db, {
      kind: "tool.enable",
      cursor: "00000000000000000008",
      app: "fennec",
      tool,
    });
    // No calls counted yet ⇒ not refused.
    const withLimitOnly = await readDirectiveState(db, { keyRef, identityRef: userId, tool });
    expect(withLimitOnly.toolCallLimit).toBe(1);
    expect(shouldRefuseMcpCall(withLimitOnly)).toEqual({ refuse: false });

    // Landing a succeeded call in the outbox counts toward the ceiling.
    await enqueueMcpCall(db, event("succeeded"));
    const withCallCounted = await readDirectiveState(db, { keyRef, identityRef: userId, tool });
    expect(withCallCounted.toolCallsToday).toBe(1);
    expect(shouldRefuseMcpCall(withCallCounted)).toEqual({
      refuse: true,
      code: "tool_call_limit_exceeded",
    });

    // A refused call does NOT count toward the ceiling.
    await enqueueMcpCall(db, event("refused", { errorCode: "tool_call_limit_exceeded" }));
    const withRefusedIgnored = await readDirectiveState(db, { keyRef, identityRef: userId, tool });
    expect(withRefusedIgnored.toolCallsToday).toBe(1);
  });

  it("a gateway park under an old spelling (`suite-gateway`, `codefox_gateway`) still parks `foxden_gateway`, and either enable clears it", async () => {
    // Earlier Fennec stamped the gateway as `suite-gateway`, and every product wrote
    // `codefox_gateway` until the rename; a row parked under either must still hold.
    await applyDirective(db, { kind: "key.disable", cursor: "00000000000000000101", app: "fennec", keyRef: "suite-gateway" });
    const parked = await readDirectiveState(db, { keyRef: "foxden_gateway", identityRef: userId, tool });
    expect(shouldRefuseMcpCall(parked)).toEqual({ refuse: true, code: "key_disabled" });
    // An ordinary key is not widened.
    expect((await readDirectiveState(db, { keyRef, identityRef: userId, tool })).keyDisabled).toBe(false);

    await applyDirective(db, { kind: "key.enable", cursor: "00000000000000000102", app: "fennec", keyRef: "codefox_gateway" });
    expect((await readDirectiveState(db, { keyRef: "foxden_gateway", identityRef: userId, tool })).keyDisabled).toBe(false);
    expect((await readDirectiveState(db, { keyRef: "codefox_gateway", identityRef: userId, tool })).keyDisabled).toBe(false);
    expect((await readDirectiveState(db, { keyRef: "suite-gateway", identityRef: userId, tool })).keyDisabled).toBe(false);
  });

  it("cursor: load returns start when empty, save round-trips", async () => {
    const start = await loadCursor(db);
    expect(start).toBe("00000000000000000000");
    await saveCursor(db, "00000000000000000042");
    expect(await loadCursor(db)).toBe("00000000000000000042");
    await saveCursor(db, "00000000000000000043");
    expect(await loadCursor(db)).toBe("00000000000000000043");
  });
});
