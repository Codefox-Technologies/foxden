import { describe, expect, it, vi } from "vitest";
import { logAccessDecision } from "../src/auth/grants.ts";

describe("logAccessDecision", () => {
  const logger = () => ({ warn: vi.fn() });

  it("denies and logs when the decision does not allow", () => {
    const log = logger();
    expect(logAccessDecision("usr_1", { allow: false, wouldDeny: true, reason: "grant_revoked" }, log)).toBe(false);
    expect(log.warn).toHaveBeenCalledWith("[access] denying usr_1: grant_revoked");
  });

  it("allows but logs under shadow mode, so an operator can check for false positives first", () => {
    const log = logger();
    expect(logAccessDecision("usr_1", { allow: true, wouldDeny: true, reason: "grant_expired" }, log)).toBe(true);
    expect(log.warn).toHaveBeenCalledWith("[access] would deny usr_1: grant_expired");
  });

  it("is silent on a plain allow", () => {
    const log = logger();
    expect(logAccessDecision("usr_1", { allow: true, wouldDeny: false, reason: null }, log)).toBe(true);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("logs the id and never the address", () => {
    const log = logger();
    logAccessDecision("usr_1", { allow: false, wouldDeny: true, reason: "no_grant" }, log);
    expect(String(log.warn.mock.calls[0]?.[0])).not.toContain("@");
  });
});
