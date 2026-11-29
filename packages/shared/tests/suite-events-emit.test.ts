import { describe, expect, it, vi } from "vitest";
import { emitSuiteEventVia, type SuiteEventEmitPort } from "../src/contracts/suite-events-emit.ts";
import type { SuiteEvent } from "../src/contracts/suite-events.ts";

const lead = { type: "fennec.lead.created" as const, subject: { leadId: "led_1" }, data: { source: "web_form" } };

function port(over: Partial<SuiteEventEmitPort> = {}) {
  const rows: SuiteEvent[] = [];
  const p: SuiteEventEmitPort = {
    enabled: () => true,
    newEventId: () => "soe_generated01",
    orgId: null,
    insert: async (event) => {
      rows.push(event);
    },
    ...over,
  };
  return { p, rows };
}

describe("emitSuiteEventVia", () => {
  it("writes nothing while Admin is not connected", async () => {
    const { p, rows } = port({ enabled: () => false });
    expect(await emitSuiteEventVia(p, lead)).toBe(false);
    expect(rows).toHaveLength(0);
  });

  it("builds against the catalogue and hands the event to insert", async () => {
    const { p, rows } = port();
    expect(await emitSuiteEventVia(p, lead)).toBe(true);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "soe_generated01", type: "fennec.lead.created", product: "fennec", orgId: null });
  });

  it("logs and drops a payload the catalogue refuses, never throws", async () => {
    const log = vi.fn();
    const { p, rows } = port({ log });
    const bad = { ...lead, data: { source: "x", body: "free text" } };
    expect(await emitSuiteEventVia(p, bad)).toBe(false);
    expect(rows).toHaveLength(0);
    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls[0]?.[0]).not.toContain("free text");
  });

  it("lets a failed insert through: the domain transaction is already aborted", async () => {
    const { p } = port({
      insert: async () => {
        throw new Error("db down");
      },
    });
    await expect(emitSuiteEventVia(p, lead)).rejects.toThrow("db down");
  });
});
