import { describe, expect, it } from "vitest";
import { canOpenAiSettings } from "@/lib/ai/reasons";

describe("canOpenAiSettings", () => {
  it("is offered to a manager while AI is available", () => {
    expect(canOpenAiSettings("admin", { aiBlocked: null })).toBe(true);
  });
  it("is not offered while Admin has no AI for Culpeo, whatever the reason", () => {
    for (const aiBlocked of ["ai_unavailable", "admin_ai_off", "admin_no_model", "admin_refused"] as const) {
      expect(canOpenAiSettings("admin", { aiBlocked })).toBe(false);
    }
  });
  it("is not offered to a member or before the policy has loaded", () => {
    expect(canOpenAiSettings("member", { aiBlocked: null })).toBe(false);
    expect(canOpenAiSettings("admin", null)).toBe(false);
    expect(canOpenAiSettings("admin", undefined)).toBe(false);
  });
});
