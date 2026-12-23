import { describe, expect, it } from "vitest";
import { missedInvitees } from "./participant-match";

const invited = [{ email: "nina@example.com", displayName: "Nina Hale", responseStatus: "needsAction" as const, isOrgMember: false }];

describe("who did not join", () => {
  it("is said only of a meeting that is done", () => {
    for (const status of ["upcoming", "scheduled", "in_call", "recording", "cancelled", "failed", "not_recorded"] as const) {
      expect(missedInvitees(status, invited, [])).toEqual([]);
    }
    expect(missedInvitees("done", invited, [])).toHaveLength(1);
  });
});
