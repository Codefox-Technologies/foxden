import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { clearsToOn } = await import("./readers");

describe("a setting's Clear confirm", () => {
  it("says a key that switches something off turns it back on when cleared, and any other stops what depends on it", () => {
    for (const key of ["DISABLED_MODULES", "MCP_DISABLED", "LLM_GATEWAY_DISABLED", "SUITE_MCP_SCHEDULER_DISABLED"]) expect(clearsToOn(key), key).toBe(true);
    for (const key of ["TWILIO_AUTH_TOKEN", "CAPE_DIAL", "DISABLEDISH", "REDISABLED_X"]) expect(clearsToOn(key), key).toBe(false);
  });
});
