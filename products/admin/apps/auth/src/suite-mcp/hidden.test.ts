import { describe, expect, it } from "vitest";
import { isHidden } from "./hidden";

describe("retired tools", () => {
  it("hides a tool whose own description starts with RETIRED, and nothing else", () => {
    expect(isHidden("pulse_probe_list_schedules", "RETIRED: always returns an error; do not call.")).toBe(true);
    expect(isHidden("pulse_list_work_items", "Lists items. Not RETIRED.")).toBe(false);
    expect(isHidden("pulse_list_work_items", undefined)).toBe(false);
  });
});
