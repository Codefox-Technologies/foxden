import { describe, expect, it } from "vitest";
import { lineDiff } from "@/lib/mcp/diff";

/**
 * Security review S2: `lineDiff` ran node-diff3's `diffComm`, super-quadratic on repeated
 * lines, synchronously in the app process for the compare page's raw view and MCP's `diff_versions`. A
 * 6 KB doc of 3,000 identical lines, well inside the 2 MB cap, blocked the event loop for 13 s; 5,000
 * lines (10 KB) for about a minute. It now runs the bounded diff (lib/doc/diff.ts).
 */
describe("lineDiff on repeated lines", () => {
  it("diffs 3,000 identical lines (6 KB) in under a second", () => {
    const before = Array(3000).fill("x").join("\n");
    const after = `${before}\ny`;
    expect(Buffer.byteLength(before)).toBeLessThan(10_000);
    const started = Date.now();
    lineDiff(before, after);
    expect(Date.now() - started).toBeLessThan(1000);
  }, 120_000);
});
