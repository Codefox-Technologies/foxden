import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { shouldRefuseMcpCall } from "@codefox/shared/contracts/mcp-events-client.ts";
import type { McpCallEvent, McpDirective } from "@codefox/shared/contracts/mcp-events-client.ts";
import { createTestDatabase } from "../tests/pg";
import { SUITE_GATEWAY_KEY_REF } from "@codefox/shared/mcp/gateway-key.ts";

vi.mock("server-only", () => ({}));

// A fresh scratch database. Every test in this file targets the outbox +
// directive tables, not the meeting store, so we can share one database across
// the suite and clear the audit rows in beforeEach.
const testDb = await createTestDatabase();

const { applySchema, getDb } = await import("./db");
const {
  applyDirective,
  enqueueMcpCallOut,
  readDirectiveCursor,
  readDirectiveState,
  shouldRefuseArcticMcpCall,
  _readOutboxForTest,
  _resetPollCacheForTest,
} = await import("./mcp-directives");

await applySchema();

afterAll(() => testDb.drop());

beforeEach(async () => {
  const db = getDb();
  if (!db) throw new Error("test database not open");
  await db`delete from mcp_call_out`;
  await db`delete from mcp_disabled_connections`;
  await db`delete from mcp_disabled_identities`;
  await db`delete from mcp_disabled_tools`;
  await db`delete from mcp_tool_call_limits`;
  await db`update mcp_directive_cursor set cursor = '00000000000000000000' where id = 'singleton'`;
  _resetPollCacheForTest();
});

function event(overrides: Partial<McpCallEvent> = {}): McpCallEvent {
  return {
    v: 1,
    app: "recall",
    requestId: `arc_${Math.random().toString(36).slice(2)}`,
    keyRef: "mct_conn_1",
    identityRef: "usr_1",
    tool: "list_meetings",
    status: "succeeded",
    errorCode: null,
    bytesIn: 42,
    bytesOut: 200,
    startedAt: new Date(1_800_000_000_000).toISOString(),
    finishedAt: new Date(1_800_000_000_050).toISOString(),
    ...overrides,
  };
}

describe("outbox enqueue → read", () => {
  it("writes one row per enqueue and hands it back FIFO with parsed payload", async () => {
    await enqueueMcpCallOut(event({ requestId: "req_a" }), 1_800_000_000_000);
    await enqueueMcpCallOut(event({ requestId: "req_b" }), 1_800_000_000_100);
    await enqueueMcpCallOut(event({ requestId: "req_c" }), 1_800_000_000_200);

    const rows = await _readOutboxForTest(10);
    expect(rows.map((r) => r.event.requestId)).toEqual(["req_a", "req_b", "req_c"]);
    expect(rows.every((r) => r.event.app === "recall")).toBe(true);
    // Fresh rows have never been attempted.
    expect(rows.every((r) => r.attempts === 0)).toBe(true);
  });

  it("respects the read limit", async () => {
    for (let i = 0; i < 5; i++) {
      await enqueueMcpCallOut(event({ requestId: `req_${i}` }), 1_800_000_000_000 + i);
    }
    const rows = await _readOutboxForTest(2);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.event.requestId)).toEqual(["req_0", "req_1"]);
  });
});

describe("applyDirective → readDirectiveState", () => {
  it("key.disable parks the key, and key.enable lets it back", async () => {
    const d: McpDirective = {
      kind: "key.disable",
      cursor: "00000000000000000001",
      app: "recall",
      keyRef: "mct_conn_1",
      reason: "compromised",
    };
    await applyDirective(d, 1_800_000_000_000);

    const state = await readDirectiveState({
      keyRef: "mct_conn_1",
      identityRef: "usr_1",
      tool: "list_meetings",
    });
    expect(state.keyDisabled).toBe(true);

    // Reversing with key.enable clears it.
    await applyDirective({
      kind: "key.enable",
      cursor: "00000000000000000002",
      app: "recall",
      keyRef: "mct_conn_1",
    });
    const after = await readDirectiveState({
      keyRef: "mct_conn_1",
      identityRef: "usr_1",
      tool: "list_meetings",
    });
    expect(after.keyDisabled).toBe(false);
  });

  it("the gateway parked under its old name stays parked under the new one, and enabling it clears both", async () => {
    // A row Admin parked before the rename, read by a call under today's gateway keyRef.
    await applyDirective({ kind: "key.disable", cursor: "00000000000000000003", app: "recall", keyRef: "codefox_gateway" }, 1_800_000_000_000);
    const read = () => readDirectiveState({ keyRef: SUITE_GATEWAY_KEY_REF, identityRef: "usr_1", tool: "list_meetings" });
    expect((await read()).keyDisabled).toBe(true);

    await applyDirective({ kind: "key.enable", cursor: "00000000000000000004", app: "recall", keyRef: SUITE_GATEWAY_KEY_REF });
    expect((await read()).keyDisabled).toBe(false);
  });

  it("identity.disable and tool.disable populate their axes independently", async () => {
    await applyDirective({
      kind: "identity.disable",
      cursor: "00000000000000000010",
      app: "recall",
      identityRef: "usr_alice",
    });
    await applyDirective({
      kind: "tool.disable",
      cursor: "00000000000000000011",
      app: "recall",
      tool: "delete_meeting",
    });

    const forAliceOnDelete = await readDirectiveState({
      keyRef: "mct_x",
      identityRef: "usr_alice",
      tool: "delete_meeting",
    });
    expect(forAliceOnDelete).toMatchObject({
      keyDisabled: false,
      identityDisabled: true,
      toolDisabled: true,
      toolCallLimit: null,
    });

    // A different identity on a different tool sees a clean slate.
    const clean = await readDirectiveState({
      keyRef: "mct_x",
      identityRef: "usr_bob",
      tool: "list_meetings",
    });
    expect(clean).toMatchObject({
      keyDisabled: false,
      identityDisabled: false,
      toolDisabled: false,
      toolCallLimit: null,
      toolCallsToday: 0,
    });
  });

  it("app.limit.set with a count that meets the ceiling refuses via shouldRefuseMcpCall", async () => {
    // Set a ceiling of 2 per rolling day for the tool.
    await applyDirective({
      kind: "app.limit.set",
      cursor: "00000000000000000020",
      app: "recall",
      tool: "search_meetings",
      callsPerDay: 2,
    });

    const nowMs = 1_800_000_000_000;
    // Two prior calls by the same identity land inside the window.
    await enqueueMcpCallOut(
      event({
        requestId: "r1",
        tool: "search_meetings",
        identityRef: "usr_alice",
      }),
      nowMs - 1000
    );
    await enqueueMcpCallOut(
      event({
        requestId: "r2",
        tool: "search_meetings",
        identityRef: "usr_alice",
      }),
      nowMs - 500
    );

    const decisionAtCap = await shouldRefuseArcticMcpCall({
      keyRef: "mct_x",
      identityRef: "usr_alice",
      tool: "search_meetings",
      nowMs,
    });
    expect(decisionAtCap).toEqual({ refuse: true, code: "tool_call_limit_exceeded" });

    // A different identity is not near the ceiling.
    const decisionForBob = await shouldRefuseArcticMcpCall({
      keyRef: "mct_x",
      identityRef: "usr_bob",
      tool: "search_meetings",
      nowMs,
    });
    expect(decisionForBob).toEqual({ refuse: false });

    // Unsetting the limit (callsPerDay: null) lifts the refusal for alice too.
    await applyDirective({
      kind: "app.limit.set",
      cursor: "00000000000000000021",
      app: "recall",
      tool: "search_meetings",
      callsPerDay: null,
    });
    const lifted = await shouldRefuseArcticMcpCall({
      keyRef: "mct_x",
      identityRef: "usr_alice",
      tool: "search_meetings",
      nowMs,
    });
    expect(lifted).toEqual({ refuse: false });
  });

  it("readDirectiveState feeds shouldRefuseMcpCall — narrowest reason wins", async () => {
    // key + identity + tool all disabled at once. shouldRefuseMcpCall's order
    // is documented (key → identity → tool → ceiling); key must win.
    await applyDirective({
      kind: "identity.disable",
      cursor: "00000000000000000030",
      app: "recall",
      identityRef: "usr_1",
    });
    await applyDirective({
      kind: "tool.disable",
      cursor: "00000000000000000031",
      app: "recall",
      tool: "list_meetings",
    });
    // Insert a raw disabled-connections row: the audit table alone drives keyDisabled.
    const db = getDb()!;
    await db`
      insert into mcp_disabled_connections (key_ref, reason, applied_at)
      values ('mct_conn_1', null, 1800000000)`;

    const state = await readDirectiveState({
      keyRef: "mct_conn_1",
      identityRef: "usr_1",
      tool: "list_meetings",
    });
    expect(shouldRefuseMcpCall(state)).toEqual({ refuse: true, code: "key_disabled" });
  });
});

describe("directive cursor", () => {
  it("defaults to the start sentinel on a fresh install", async () => {
    expect(await readDirectiveCursor()).toBe("00000000000000000000");
  });
});
