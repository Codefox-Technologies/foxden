import { describe, expect, it } from "vitest";
import { z } from "zod/v3";
import { boundedArray } from "../src/validation/bounded-array.ts";
import { mcpEventBatchSchema } from "../src/contracts/mcp-events.ts";
import { bugReportSubmissionSchema } from "../src/contracts/bug-report.ts";

const huge = () => {
  const value = new Array(10_000_000);
  Object.defineProperty(value, 0, { get() { throw new Error("oversized element was read"); } });
  return value;
};

describe("oversized array denial of service (GHSA-mrhx-c7xc-m3w5)", () => {
  it("refuses before reading any element or running a refinement", async () => {
    let calls = 0;
    const schema = boundedArray(z.string().refine(() => { calls++; return true; }), 2, 1);
    expect(schema.safeParse(huge()).success).toBe(false);
    expect((await schema.safeParseAsync(huge())).success).toBe(false);
    expect(calls).toBe(0);
    expect(schema.safeParse([]).success).toBe(false);
    expect(schema.parse(["one", "two"])).toEqual(["one", "two"]);
    expect(schema.safeParse("wrong type").success).toBe(false);
  });

  it("protects the actual unauthenticated MCP batch validation boundary", () => {
    const result = mcpEventBatchSchema.safeParse({ v: 1, events: huge() });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues).toMatchObject([{ code: "too_big", path: ["events"] }]);
  });

  it("protects screenshots and browser error arrays before report parsing", () => {
    const base = { kind: "bug", severity: "normal", description: "A test issue", context: { capturedAt: new Date().toISOString() } };
    for (const payload of [
      { ...base, screenshots: huge() },
      { ...base, context: { ...base.context, errors: huge() } },
      { ...base, context: { ...base.context, requests: huge() } },
    ]) expect(() => bugReportSubmissionSchema.safeParse(payload)).not.toThrow();
  });
});
