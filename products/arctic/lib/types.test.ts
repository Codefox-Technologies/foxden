import { describe, expect, it } from "vitest";
import { canViewMeeting, visibilityOf } from "./types";

describe("visibilityOf", () => {
  it("treats a legacy meeting with no visibility as org-visible", () => {
    expect(visibilityOf({})).toBe("org");
    expect(visibilityOf({ visibility: undefined })).toBe("org");
  });

  it("passes through the two real values", () => {
    expect(visibilityOf({ visibility: "org" })).toBe("org");
    expect(visibilityOf({ visibility: "private" })).toBe("private");
  });

  it("treats any non-'private' value as org — only the exact word hides a meeting", () => {
    // A corrupt/renamed value must not become a third, unhandled state; the
    // fail-open direction here is deliberate and matched by every SQL copy of
    // the predicate (`visibility = 'org' or created_by = ?`).
    for (const bogus of ["", "PRIVATE", "secret", "null", "0"]) {
      expect(visibilityOf({ visibility: bogus as never })).toBe("org");
    }
  });
});

describe("canViewMeeting", () => {
  const org = { visibility: "org", createdBy: "u1" } as const;
  const priv = { visibility: "private", createdBy: "u1" } as const;

  it("lets the owner see their own private meeting", () => {
    expect(canViewMeeting(priv, "u1")).toBe(true);
  });

  it("hides a private meeting from everyone else, managers included", () => {
    expect(canViewMeeting(priv, "u2")).toBe(false);
  });

  it("never shows a private meeting to an undefined viewer (system mode)", () => {
    // The single-tenant edge: getSessionCtx() fabricates a context, but any
    // path that reaches here without a user id must not inherit someone's
    // personal calls.
    expect(canViewMeeting(priv, undefined)).toBe(false);
    expect(canViewMeeting({ visibility: "private" }, undefined)).toBe(false);
  });

  it("shows org meetings to everyone, viewer or not", () => {
    expect(canViewMeeting(org, "u1")).toBe(true);
    expect(canViewMeeting(org, "u2")).toBe(true);
    expect(canViewMeeting(org, undefined)).toBe(true);
    expect(canViewMeeting({ createdBy: "u1" }, "u2")).toBe(true);
  });
});
