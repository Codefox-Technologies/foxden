import { describe, expect, it } from "vitest";
import {
  BATCH_TOOL_NAME,
  CANCEL_SCHEDULED_TOOL_NAME,
  handleSuiteMessage,
  LIST_SCHEDULED_TOOL_NAME,
  SCHEDULE_TOOL_NAME,
  STATUS_TOOL_NAME,
  ToolCache,
  type GatewayDeps,
  type ScheduleStore,
} from "./gateway";
import { MAX_SCHEDULES_PER_IDENTITY, type ScheduledJobView } from "./schedule";

/**
 * The gateway's three scheduling tools against a fake store and a fake
 * Fennec: what is accepted, what is refused before anything is stored, the
 * kill switch, the cap and the cancel confirm. Running a stored job is
 * `runner.test.ts`; the rows are `tests/integration/suite-schedules.test.ts`.
 */

const FENNEC = "https://crm.test/mcp";
const NOW = Date.parse("2026-10-27T10:00:00Z"); // a Tuesday

const fennec = (async (_url: string, init: RequestInit) => {
  const body = JSON.parse(String(init.body)) as { method: string };
  const result =
    body.method === "tools/list"
      ? { tools: ["list_deals", "delete_deal", "add_document"].map((name) => ({ name, inputSchema: { type: "object" } })) }
      : { content: [] };
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { headers: { "content-type": "application/json" } });
}) as unknown as typeof fetch;

type Answer = {
  result: { isError?: boolean; content: Array<{ text: string }>; structuredContent?: { job?: ScheduledJobView } };
};

function store(over: Partial<ScheduleStore> = {}) {
  const created: Array<Parameters<ScheduleStore["create"]>[0]> = [];
  const statusCalls: Array<[string, string]> = [];
  const view = (tool: string, nextRunAt: Date, id = "sch_1"): ScheduledJobView => ({
    id,
    tool,
    label: null,
    schedule: "x",
    status: "active",
    nextRunAt: nextRunAt.toISOString(),
    pausedReason: null,
    runCount: 0,
    lastRunAt: null,
    lastOutcome: null,
    lastErrorCode: null,
    lastSummary: null,
    createdAt: new Date(0).toISOString(),
  });
  const s: ScheduleStore = {
    disabled: false,
    create: async (input) => {
      created.push(input);
      return { ok: true, job: view(input.tool, input.nextRunAt) };
    },
    list: async () => [],
    setStatus: async (id, action) => {
      statusCalls.push([id, action]);
      return { ok: true, job: view("fennec_list_deals", new Date(NOW), id) };
    },
    ...over,
  };
  return { s, created, statusCalls };
}

function deps(schedules?: ScheduleStore): GatewayDeps {
  return {
    identityId: "idn_mo",
    reach: async () => ({
      upstreams: [{ app: "fennec", prefix: "fennec", url: FENNEC }],
      skipped: [{ app: "pampas", prefix: "pampas", reason: "no_grant" }],
      admin: null,
    }),
    mint: async () => ({ ok: true, token: "t" }),
    fetchImpl: fennec,
    cache: new ToolCache(),
    now: () => NOW,
    ...(schedules ? { schedules } : {}),
  };
}

const call = (d: GatewayDeps, name: string, args: Record<string, unknown> = {}) =>
  handleSuiteMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, d) as unknown as Promise<Answer>;

describe("foxden_schedule", () => {
  it("stores a weekday-at-9 job for a tool the person can reach, with its first run", async () => {
    const { s, created } = store();
    const res = await call(deps(s), SCHEDULE_TOOL_NAME, {
      tool: "fennec_list_deals",
      arguments: { q: "acme" },
      repeat: { at: "09:00", days: ["weekdays"], timezone: "Europe/London" },
      label: "morning deals",
    });
    expect(res.result.isError).toBeUndefined();
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ tool: "fennec_list_deals", arguments: { q: "acme" }, label: "morning deals" });
    // 09:00 London on Wednesday is 09:00 UTC (the clocks went back on the 25th).
    expect(created[0]?.nextRunAt.toISOString()).toBe("2026-10-28T09:00:00.000Z");
    expect(res.result.content[0]?.text).toContain("sch_1");
  });

  it("attack: refuses scheduling a gateway tool other than foxden_batch, or a read of a file's bytes", async () => {
    const { s, created } = store();
    for (const tool of [SCHEDULE_TOOL_NAME, STATUS_TOOL_NAME, CANCEL_SCHEDULED_TOOL_NAME]) {
      const res = await call(deps(s), SCHEDULE_TOOL_NAME, { tool, runAt: "2026-10-28T09:00:00Z" });
      expect(res.result.isError).toBe(true);
    }
    const bytes = await call(deps(s), SCHEDULE_TOOL_NAME, { tool: "library_read_page", arguments: { page_id: "pg_1", as: "file" }, runAt: "2026-10-28T09:00:00Z" });
    expect(bytes.result.isError).toBe(true);
    expect(bytes.result.content[0]?.text).toMatch(/file's bytes/);
    expect(created).toEqual([]);
  });

  it("schedules a small upload like any other call: the gate is the request's size, not the tool's name", async () => {
    const { s, created } = store();
    const res = await call(deps(s), SCHEDULE_TOOL_NAME, {
      tool: "fennec_add_document",
      arguments: { companyId: "cmp_1", fileName: "note.txt", fileBase64: "QUJD" },
      runAt: "2026-10-28T09:00:00Z",
    });
    expect(res.result.isError).toBeUndefined();
    expect(created.map((c) => c.tool)).toEqual(["fennec_add_document"]);
  });

  it("attack: refuses a batch that smuggles a gateway tool inside it", async () => {
    const { s, created } = store();
    const res = await call(deps(s), SCHEDULE_TOOL_NAME, {
      tool: BATCH_TOOL_NAME,
      arguments: { calls: [{ tool: "fennec_list_deals" }, { tool: SCHEDULE_TOOL_NAME }] },
      runAt: "2026-10-28T09:00:00Z",
    });
    expect(res.result.isError).toBe(true);
    expect(created).toEqual([]);
  });

  it("accepts a batch of reachable tools, writes keeping their own confirm", async () => {
    const { s, created } = store();
    const res = await call(deps(s), SCHEDULE_TOOL_NAME, {
      tool: BATCH_TOOL_NAME,
      arguments: { calls: [{ tool: "fennec_list_deals" }, { tool: "fennec_delete_deal", arguments: { id: "d1", confirm: "d1" } }] },
      repeat: { everyMinutes: 60 },
    });
    expect(res.result.isError).toBeUndefined();
    expect(created[0]?.arguments).toEqual({
      calls: [{ tool: "fennec_list_deals" }, { tool: "fennec_delete_deal", arguments: { id: "d1", confirm: "d1" } }],
    });
  });

  it("refuses a product the person cannot reach, and a tool the product does not list", async () => {
    const { s, created } = store();
    const noGrant = await call(deps(s), SCHEDULE_TOOL_NAME, { tool: "pampas_list_forms", runAt: "2026-10-28T09:00:00Z" });
    expect(noGrant.result.isError).toBe(true);
    expect(noGrant.result.content[0]?.text).toContain("access to Pampas");
    const typo = await call(deps(s), SCHEDULE_TOOL_NAME, { tool: "fennec_list_deal", runAt: "2026-10-28T09:00:00Z" });
    expect(typo.result.isError).toBe(true);
    expect(created).toEqual([]);
  });

  it("refuses a schedule tighter than the minimum interval, and oversized arguments", async () => {
    const { s, created } = store();
    expect((await call(deps(s), SCHEDULE_TOOL_NAME, { tool: "fennec_list_deals", repeat: { everyMinutes: 1 } })).result.isError).toBe(true);
    const big = await call(deps(s), SCHEDULE_TOOL_NAME, {
      tool: "fennec_list_deals",
      arguments: { q: "x".repeat(40_000) },
      repeat: { everyMinutes: 60 },
    });
    expect(big.result.isError).toBe(true);
    expect(created).toEqual([]);
  });

  it("says the cap when the person already holds the most jobs allowed", async () => {
    const { s } = store({ create: async () => ({ ok: false, code: "limit_reached" }) });
    const res = await call(deps(s), SCHEDULE_TOOL_NAME, { tool: "fennec_list_deals", repeat: { everyMinutes: 60 } });
    expect(res.result.isError).toBe(true);
    expect(res.result.content[0]?.text).toContain(String(MAX_SCHEDULES_PER_IDENTITY));
  });

  it("schedules nothing with the kill switch on, but still lists", async () => {
    const { s, created } = store({ disabled: true });
    const res = await call(deps(s), SCHEDULE_TOOL_NAME, { tool: "fennec_list_deals", repeat: { everyMinutes: 60 } });
    expect(res.result.isError).toBe(true);
    expect(created).toEqual([]);
    const listed = await call(deps(s), LIST_SCHEDULED_TOOL_NAME);
    expect(listed.result.isError).toBeUndefined();
    expect(listed.result.content[0]?.text).toContain("switched off");
  });

  it("a connection with no store (a scheduled run itself) cannot schedule", async () => {
    const res = await call(deps(), SCHEDULE_TOOL_NAME, { tool: "fennec_list_deals", repeat: { everyMinutes: 60 } });
    expect(res.result.isError).toBe(true);
  });
});

describe("foxden_cancel_scheduled", () => {
  it("cancels, pauses and resumes with no confirm echo", async () => {
    const { s, statusCalls } = store();
    const cancelled = await call(deps(s), CANCEL_SCHEDULED_TOOL_NAME, { id: "sch_9" });
    expect(cancelled.result.isError).toBeUndefined();
    await call(deps(s), CANCEL_SCHEDULED_TOOL_NAME, { id: "sch_9", action: "pause" });
    await call(deps(s), CANCEL_SCHEDULED_TOOL_NAME, { id: "sch_9", action: "resume" });
    expect(statusCalls).toEqual([
      ["sch_9", "cancel"],
      ["sch_9", "pause"],
      ["sch_9", "resume"],
    ]);
  });

  it("says plainly when the job is not among the caller's", async () => {
    const { s } = store({ setStatus: async () => ({ ok: false, code: "not_found" }) });
    const res = await call(deps(s), CANCEL_SCHEDULED_TOOL_NAME, { id: "sch_other", action: "pause" });
    expect(res.result.isError).toBe(true);
    expect(res.result.content[0]?.text).toContain("None of your scheduled calls");
  });
});
