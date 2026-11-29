import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { createMcpAuditRail, type McpAuditTables } from "../src/mcp/audit-rail.ts";

/**
 * The rail's own tests. Corsac and Pampas each carried this logic and neither
 * unit-tested it — a copy-paste of 359 lines is also a copy-paste of nobody's
 * coverage. What is checked here is everything that does not need Postgres:
 * which table each directive kind lands on, that the console being unwired
 * makes every path inert, and that maintenance is single-flighted and
 * throttled. The SQL itself is exercised by each product's integration suite.
 */

/** Fake tables: the rail only ever names columns, never reads them. */
const tables = {
  callOut: { id: "callOut.id", payload: "callOut.payload", createdAt: "c", postedAt: "p", attempts: "a", lastError: "e" },
  directiveCursor: { id: "cursor.id", cursor: "cursor.cursor", updatedAt: "u" },
  disabledKeys: { keyRef: "k", reason: "r", appliedAt: "t" },
  disabledIdentities: { identityRef: "i", reason: "r", appliedAt: "t" },
  disabledTools: { tool: "t", reason: "r", appliedAt: "t" },
  toolCallLimits: { tool: "t", callsPerDay: "n", appliedAt: "t" },
} as unknown as McpAuditTables;

interface Write {
  op: "insert" | "update" | "delete";
  table: unknown;
  values?: Record<string, unknown>;
  upsert?: boolean;
  where?: unknown;
}

/** The bound parameters of a captured predicate (the fake columns render as parameters too). */
const paramsOf = (where: unknown) => new PgDialect().sqlToQuery(where as SQL).params;

/**
 * A stand-in for drizzle's builders: every chain the rail uses, ending in a
 * thenable. `rows` is what the next select resolves to.
 */
function fakeDb(rows: unknown[][] = []) {
  const writes: Write[] = [];
  const selectWheres: unknown[] = [];
  const queue = [...rows];
  const selectResult = () => Promise.resolve(queue.shift() ?? []);

  const selectChain = () => {
    const chain: Record<string, unknown> = {};
    for (const method of ["from", "orderBy", "limit"]) chain[method] = () => chain;
    chain.where = (w: unknown) => {
      selectWheres.push(w);
      return chain;
    };
    chain.then = (onOk: (v: unknown) => unknown, onErr?: (e: unknown) => unknown) =>
      selectResult().then(onOk, onErr);
    return chain;
  };

  const db = {
    select: () => selectChain(),
    insert: (table: unknown) => ({
      values: (values: Record<string, unknown>) => {
        const write: Write = { op: "insert", table, values };
        writes.push(write);
        const done = Promise.resolve();
        return Object.assign(done, {
          onConflictDoUpdate: () => {
            write.upsert = true;
            return done;
          },
        });
      },
    }),
    update: (table: unknown) => ({
      set: (values: Record<string, unknown>) => {
        writes.push({ op: "update", table, values });
        const done = Promise.resolve();
        return Object.assign(done, { where: () => done });
      },
    }),
    delete: (table: unknown) => {
      const write: Write = { op: "delete", table };
      writes.push(write);
      const done = Promise.resolve();
      return Object.assign(done, {
        where: (w: unknown) => {
          write.where = w;
          return done;
        },
      });
    },
  };

  return { db, writes, selectWheres };
}

const WIRED = () => ({ origin: "https://admin.example.com", secret: "s3cret" });

function rail(opts: { config?: () => { origin: string; secret: string } | null; rows?: unknown[][] } = {}) {
  const { db, writes, selectWheres } = fakeDb(opts.rows);
  let n = 0;
  const instance = createMcpAuditRail({
    app: "corsac",
    db,
    tables,
    config: opts.config ?? WIRED,
    newOutboxId: () => `mco_${++n}`,
  });
  instance._resetPollCacheForTest();
  return { rail: instance, writes, selectWheres };
}

describe("an unwired console", () => {
  it("reports itself unconfigured and does no maintenance", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const { rail: r } = rail({ config: () => null });

    expect(r.mcpAuditConfigured()).toBe(false);
    await r.runMcpMaintenanceIfStale();

    // The whole point: a self-hoster with no admin console runs the MCP server
    // exactly as before — no poll, no flush, no outbound request at all.
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("still records call events locally", async () => {
    // The outbox is the product's own table; it fills whether or not anything
    // ever drains it, so switching the console on later loses nothing.
    const { rail: r, writes } = rail({ config: () => null });
    await r.enqueueMcpCallOut({ tool: "x" } as never);
    expect(writes[0]?.op).toBe("insert");
    expect(writes[0]?.values?.id).toBe("mco_1");
  });
});

describe("applying a directive", () => {
  let r: ReturnType<typeof rail>;
  beforeEach(() => {
    r = rail();
  });

  it("upserts a disable and deletes on the matching enable", async () => {
    await r.rail.applyDirective({ kind: "key.disable", keyRef: "k1", reason: "leaked" } as never);
    await r.rail.applyDirective({ kind: "key.enable", keyRef: "k1" } as never);

    expect(r.writes.map((w) => w.op)).toEqual(["insert", "delete"]);
    expect(r.writes[0]?.upsert, "a re-sent directive must not fail on the unique key").toBe(true);
    expect(r.writes[0]?.table).toBe(tables.disabledKeys);
    expect(r.writes[1]?.table).toBe(tables.disabledKeys);
  });

  it("routes each kind to its own table", async () => {
    await r.rail.applyDirective({ kind: "identity.disable", identityRef: "u1" } as never);
    await r.rail.applyDirective({ kind: "tool.disable", tool: "send" } as never);
    await r.rail.applyDirective({ kind: "app.limit.set", tool: "send", callsPerDay: 20 } as never);

    expect(r.writes.map((w) => w.table)).toEqual([
      tables.disabledIdentities,
      tables.disabledTools,
      tables.toolCallLimits,
    ]);
  });

  it("unsets a ceiling by deleting the row, so presence IS the fact", async () => {
    await r.rail.applyDirective({ kind: "app.limit.set", tool: "send", callsPerDay: null } as never);
    expect(r.writes).toMatchObject([{ op: "delete", table: tables.toolCallLimits }]);
  });

  it("enables the gateway under both of its spellings, and an ordinary key under its own", async () => {
    // Fennec, Cape and Corsac parked `suite-gateway` before the fleet agreed on one keyRef, and every product wrote `codefox_gateway` before the rename.
    await r.rail.applyDirective({ kind: "key.enable", keyRef: "suite-gateway" } as never);
    await r.rail.applyDirective({ kind: "key.enable", keyRef: "csk_1" } as never);
    expect(paramsOf(r.writes[0]?.where)).toEqual(["k", "foxden_gateway", "suite-gateway", "codefox_gateway"]);
    expect(paramsOf(r.writes[1]?.where)).toEqual(["k", "csk_1"]);
  });
});

describe("the request-path read", () => {
  it("refuses on a disabled key, and skips the count query when no ceiling exists", async () => {
    // Four primary-key hits: key, identity, tool, limit. A disabled key is the
    // first row present; the limit row is absent, so no windowed count runs.
    const disabledKey = () => [[{ keyRef: "k1" }], [], [], []];
    const { rail: r } = rail({ rows: disabledKey() });

    const state = await r.readDirectiveState({ keyRef: "k1", identityRef: "u1", tool: "send" });
    expect(state).toEqual({
      keyDisabled: true,
      identityDisabled: false,
      toolDisabled: false,
      toolCallLimit: null,
      toolCallsToday: 0,
    });

    // A second rail: the first one's fake rows are consumed by the read above.
    const { rail: again } = rail({ rows: disabledKey() });
    expect((await again.shouldRefuseCall({ keyRef: "k1", identityRef: "u1", tool: "send" })).refuse).toBe(true);
  });

  it("reads a row parked under the gateway's old spelling as parking the gateway", async () => {
    const { rail: r, selectWheres } = rail({ rows: [[{ keyRef: "suite-gateway" }], [], [], []] });
    const state = await r.readDirectiveState({ keyRef: "foxden_gateway", identityRef: "u1", tool: "send" });
    expect(state.keyDisabled).toBe(true);
    expect(paramsOf(selectWheres[0])).toEqual(["k", "foxden_gateway", "suite-gateway", "codefox_gateway"]);

    // A product key never matches anything but itself, so one key's park cannot spread.
    const { rail: other, selectWheres: w2 } = rail({ rows: [[], [], [], []] });
    await other.readDirectiveState({ keyRef: "suite-gateway-lookalike", identityRef: "u1", tool: "send" });
    expect(paramsOf(w2[0])).toEqual(["k", "suite-gateway-lookalike"]);
  });

  it("counts today's calls only when a ceiling exists", async () => {
    const { rail: r } = rail({ rows: [[], [], [], [{ callsPerDay: 20 }], [{ n: 19 }]] });
    const state = await r.readDirectiveState({ keyRef: "k1", identityRef: "u1", tool: "send" });
    expect(state.toolCallLimit).toBe(20);
    expect(state.toolCallsToday).toBe(19);
  });
});

describe("maintenance", () => {
  // Wall-clock-shaped on purpose: the throttle compares against a poll cache
  // that starts at 0, so a small `nowMs` reads as "polled a moment ago".
  const NOW = 1_700_000_000_000;

  it("runs once a minute at most, and one at a time", async () => {
    // A fresh Response per call: a body can only be read once.
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(() =>
        Promise.resolve(new Response(JSON.stringify({ directives: [], cursor: "x" }), { status: 200 })),
      );
    const { rail: r } = rail({ rows: [[], []] });

    const first = r.runMcpMaintenanceIfStale(NOW);
    // Same tick, second caller: gets the in-flight promise, not a second pass.
    expect(r.runMcpMaintenanceIfStale(NOW)).toBe(first);
    await first;

    const calls = fetchSpy.mock.calls.length;
    // Inside the minute: nothing at all.
    await r.runMcpMaintenanceIfStale(NOW + 30_000);
    expect(fetchSpy.mock.calls.length).toBe(calls);

    await r.runMcpMaintenanceIfStale(NOW + 70_000);
    expect(fetchSpy.mock.calls.length).toBeGreaterThan(calls);

    fetchSpy.mockRestore();
    r._resetPollCacheForTest();
  });

  it("never throws when the console is unreachable", async () => {
    // The MCP handler awaits this before dispatching; a network hiccup must
    // cost a log line, not the request.
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("ECONNREFUSED"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { rail: r } = rail({ rows: [[], []] });

    await expect(r.runMcpMaintenanceIfStale(NOW)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();

    fetchSpy.mockRestore();
    warn.mockRestore();
    r._resetPollCacheForTest();
  });
});
