import { beforeEach, describe, expect, it, vi } from "vitest";

const config = vi.hoisted(() => ({ current: null as { origin: string; secret: string } | null }));
vi.mock("./config", () => ({ suiteEventsConfig: () => config.current }));
vi.mock("@/lib/suite/notify", () => ({ instanceOrgId: () => "org_codefox_ai" }));

import { validateSuiteEvent } from "@codefox/shared/contracts/suite-events.ts";
import { emitSuiteEvent } from "./emit";

function fakeTx() {
  const rows: Array<{ id: string; event: unknown }> = [];
  const tx = {
    insert: () => ({
      values: async (v: { id: string; event: unknown }) => {
        rows.push(v);
      },
    }),
  };
  return { tx: tx as never, rows };
}

const completed = {
  type: "corsac.document.completed" as const,
  subject: { documentId: "doc_abc123" },
  data: { recipientCount: 2 },
};

describe("emitSuiteEvent", () => {
  beforeEach(() => {
    config.current = null;
  });

  it("writes nothing when Admin is not connected", async () => {
    const { tx, rows } = fakeTx();
    await emitSuiteEvent(tx, completed);
    expect(rows).toHaveLength(0);
  });

  it("writes one valid, payload-minimal row when connected", async () => {
    config.current = { origin: "https://admin.example", secret: "s".repeat(32) };
    const { tx, rows } = fakeTx();
    await emitSuiteEvent(tx, completed);
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toMatch(/^soe_/);
    const checked = validateSuiteEvent(rows[0].event);
    expect(checked.ok).toBe(true);
    expect(rows[0].event).toMatchObject({
      type: "corsac.document.completed",
      product: "corsac",
      orgId: "org_codefox_ai",
      subject: { documentId: "doc_abc123" },
      data: { recipientCount: 2 },
    });
  });

  it("swallows a payload the catalogue refuses instead of failing the domain write", async () => {
    config.current = { origin: "https://admin.example", secret: "s".repeat(32) };
    const { tx, rows } = fakeTx();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      emitSuiteEvent(tx, { ...completed, data: { recipientCount: -1 } }),
    ).resolves.toBeUndefined();
    expect(rows).toHaveLength(0);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});
