import { DrizzleQueryError } from "drizzle-orm/errors";
import { describe, expect, it } from "vitest";
import { logSafe } from "./log-safe";

/**
 * Full review (security M1): drizzle's `DrizzleQueryError.message` is `Failed query: <sql>\nparams: <params>`, so a
 * catch site that logged `error.message` (or `error.stack`) wrote whatever the query carried — a caller's number, a
 * name, a note, transcript text — into the container's log.
 */
const pgError = Object.assign(new Error('new row for relation "wrapup_notes" violates check constraint "x"'), { code: "23514" });
const failed = new DrizzleQueryError("insert into wrapup_notes values ($1, $2)", ["evt_1", "call +27820000001 about the invoice"], pgError);

describe("security M1: logSafe", () => {
  it("never prints a failed query's text or params; it gives the database's own words and code", () => {
    expect(failed.message).toContain("+27820000001"); // the hazard, as drizzle builds it
    const line = logSafe(failed);
    expect(line).not.toContain("+27820000001");
    expect(line).not.toContain("insert into");
    expect(line).toBe('query failed (23514): new row for relation "wrapup_notes" violates check constraint "x"');
  });
  it("keeps the frames, not the message, when a stack is asked for", () => {
    const line = logSafe(failed, { stack: true });
    expect(line).not.toContain("+27820000001");
    expect(line).toMatch(/^query failed \(23514\): .*\n\s+at /);
  });
  it("leaves every other error as it was", () => {
    expect(logSafe(new Error("engine_lease_lost"))).toBe("engine_lease_lost");
    expect(logSafe("plain")).toBe("plain");
    const e = new Error("boom");
    expect(logSafe(e, { stack: true })).toBe(e.stack);
  });
});
